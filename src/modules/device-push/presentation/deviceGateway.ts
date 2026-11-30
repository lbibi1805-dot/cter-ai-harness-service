import { STATUS_CODES, type IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { HttpStatus } from '../../../shared/http/enums/http.enums';
import type { UpgradeHandler } from '../../../shared/http/interfaces/upgrade.interface';
import { logger } from '../../../shared/logging/logger';
import type { DeviceEventBus } from '../application/deviceEventBus';
import type { DevicePushHub } from '../application/devicePushHub';
import {
  DEVICE_PUSH_MAX_INBOUND_FRAME_BYTES,
  DeviceCloseCode,
  DeviceEventType,
  FrameType,
  parseAdminAuthFrame,
  parseDeviceFrame,
  secretEquals,
} from '../domain';
import { WsSocketAdapter } from '../infrastructure/wsSocketAdapter';
import { DEVICE_PUSH_MAX_ADMIN_SOCKETS, DEVICE_PUSH_SHUTDOWN_TERMINATE_MS, DEVICE_PUSH_SOCKETS_PER_DEVICE } from './constants/devicePush.constants';
import { DevicePushPath } from './enums/devicePush.enums';
import type { DeviceGatewaySettings } from './interfaces/deviceGateway.interface';

const URL_BASE = 'http://localhost';
const text = (data: RawData) => (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer)).toString('utf-8');

/** Plain HTTP answer on a socket that will not be upgraded. */
function refuse(socket: Duplex, status: HttpStatus): void {
  socket.write(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * `wss /ws/device` (watch + simulator) and `wss /ws/admin` (monitoring live log) on the API port.
 * Auth lives in the first frame (`hello` / `auth`), never in the URL: browsers cannot set headers
 * on a WebSocket and query strings end up in proxy logs. Fail-closed: no hub = 503.
 */
export class DeviceGateway implements UpgradeHandler {
  private readonly deviceServer = new WebSocketServer({ noServer: true, maxPayload: DEVICE_PUSH_MAX_INBOUND_FRAME_BYTES });
  private readonly adminServer = new WebSocketServer({ noServer: true, maxPayload: DEVICE_PUSH_MAX_INBOUND_FRAME_BYTES });
  private readonly alive = new WeakMap<WebSocket, boolean>();
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    private readonly hub: DevicePushHub | null,
    private readonly events: DeviceEventBus | null,
    private readonly settings: DeviceGatewaySettings,
  ) {
    // Monitoring switch: off stops the ping timer at once; on restarts it if sockets are open.
    hub?.onActiveChange((active) => {
      if (!active) this.stopHeartbeat();
      else if (this.deviceServer.clients.size + this.adminServer.clients.size > 0) this.startHeartbeat();
    });
  }

  matches(pathname: string): boolean {
    return pathname === DevicePushPath.DEVICE_SOCKET || pathname === DevicePushPath.ADMIN_SOCKET;
  }

  handle(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const hub = this.hub;
    const events = this.events;
    if (!hub || !events) return refuse(socket, HttpStatus.SERVICE_UNAVAILABLE);
    const pathname = new URL(req.url ?? '/', URL_BASE).pathname;
    if (pathname === DevicePushPath.DEVICE_SOCKET) {
      if (this.deviceServer.clients.size >= hub.deviceCount * DEVICE_PUSH_SOCKETS_PER_DEVICE) return refuse(socket, HttpStatus.SERVICE_UNAVAILABLE);
      this.deviceServer.handleUpgrade(req, socket, head, (ws) => this.onDevice(ws, hub, events));
    } else {
      if (!this.settings.adminToken) return refuse(socket, HttpStatus.SERVICE_UNAVAILABLE);
      if (this.adminServer.clients.size >= DEVICE_PUSH_MAX_ADMIN_SOCKETS) return refuse(socket, HttpStatus.SERVICE_UNAVAILABLE);
      this.adminServer.handleUpgrade(req, socket, head, (ws) => this.onAdmin(ws, hub, events));
    }
    this.startHeartbeat();
  }

  /** 1001 to everyone, then cut what did not close in time. */
  close(): void {
    this.stopHeartbeat();
    this.hub?.shutdown();
    const all = [...this.deviceServer.clients, ...this.adminServer.clients];
    for (const ws of all) ws.close(DeviceCloseCode.GOING_AWAY, 'server restart');
    if (all.length > 0) setTimeout(() => { for (const ws of all) ws.terminate(); }, DEVICE_PUSH_SHUTDOWN_TERMINATE_MS).unref();
  }

  private onDevice(ws: WebSocket, hub: DevicePushHub, events: DeviceEventBus): void {
    const socket = new WsSocketAdapter(ws);
    let deviceId: string | null = null;
    this.alive.set(ws, true);
    const helloTimer = setTimeout(() => {
      events.emit(DeviceEventType.AUTH_FAILED, undefined, { reason: 'hello_timeout' });
      socket.close(DeviceCloseCode.AUTH_FAILED, 'hello timeout');
    }, this.settings.helloTimeoutMs);

    ws.on('message', (data, isBinary) => {
      const frame = isBinary ? null : parseDeviceFrame(text(data));
      if (deviceId === null) {
        clearTimeout(helloTimer);
        if (!frame || frame.type !== FrameType.HELLO) {
          events.emit(DeviceEventType.AUTH_FAILED, undefined, { reason: 'first_frame_not_hello' });
          socket.close(DeviceCloseCode.AUTH_FAILED, 'hello required');
          return;
        }
        if (!hub.authenticate(frame)) {
          socket.close(DeviceCloseCode.AUTH_FAILED, 'auth failed');
          return;
        }
        if (hub.attach(socket, frame).accepted) {
          deviceId = frame.deviceId;
          logger.info(`[device-push] ${deviceId} connected (fw ${frame.fw ?? '-'})`);
        }
        return;
      }
      if (!frame || frame.type === FrameType.HELLO) {
        events.emit(DeviceEventType.FRAME_INVALID, deviceId, { binary: isBinary });
        return;
      }
      hub.onFrame(deviceId, socket, frame);
    });
    ws.on('pong', () => {
      this.alive.set(ws, true);
      if (deviceId) hub.touch(deviceId, socket);
    });
    ws.on('close', (code, reason) => {
      clearTimeout(helloTimer);
      if (!deviceId) return;
      hub.detach(deviceId, socket, code, reason.toString('utf-8'));
      logger.info(`[device-push] ${deviceId} disconnected (${code})`);
    });
    // Oversized frame (> maxPayload) or protocol error: `ws` closes the socket itself (1009 / 1002).
    ws.on('error', () => undefined);
  }

  private onAdmin(ws: WebSocket, hub: DevicePushHub, events: DeviceEventBus): void {
    const socket = new WsSocketAdapter(ws);
    let unsubscribe: (() => void) | null = null;
    this.alive.set(ws, true);
    const authTimer = setTimeout(() => socket.close(DeviceCloseCode.AUTH_FAILED, 'auth timeout'), this.settings.helloTimeoutMs);

    ws.on('message', (data, isBinary) => {
      if (unsubscribe) return; // the live log is read-only: admin actions go through REST
      clearTimeout(authTimer);
      const frame = isBinary ? null : parseAdminAuthFrame(text(data));
      if (!frame || !secretEquals(frame.token, this.settings.adminToken)) {
        events.emit(DeviceEventType.AUTH_FAILED, undefined, { reason: 'admin_auth', channel: 'admin' });
        socket.close(DeviceCloseCode.AUTH_FAILED, 'auth failed');
        return;
      }
      socket.sendJson({ type: FrameType.READY, epoch: hub.epoch, devices: hub.list(), events: events.snapshot() });
      unsubscribe = events.subscribe((event) => socket.sendJson({ type: FrameType.EVENT, event }));
    });
    ws.on('pong', () => this.alive.set(ws, true));
    ws.on('close', () => {
      clearTimeout(authTimer);
      unsubscribe?.();
    });
    ws.on('error', () => undefined);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /** Whether the ping timer runs (tests). */
  get heartbeatActive(): boolean {
    return this.heartbeat !== null;
  }

  /** RFC 6455 ping every heartbeatSec; a socket that missed the previous pong is cut. Also expires mailboxes. */
  private startHeartbeat(): void {
    if (this.heartbeat || !this.hub?.active) return;
    this.heartbeat = setInterval(() => {
      for (const ws of [...this.deviceServer.clients, ...this.adminServer.clients]) {
        if (this.alive.get(ws) === false) {
          ws.terminate();
          continue;
        }
        this.alive.set(ws, false);
        ws.ping();
      }
      this.hub?.sweep();
    }, this.settings.heartbeatSec * 1000);
    this.heartbeat.unref();
  }
}
