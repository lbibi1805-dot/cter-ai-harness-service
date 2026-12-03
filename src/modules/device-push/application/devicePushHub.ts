import { randomBytes } from 'crypto';
import { ConflictError, NotFoundError, ServiceDisabledError } from '../../../shared/errors';
import {
  DeviceCloseCode,
  DeviceCommandName,
  DeviceEventType,
  FrameType,
  createDeviceMessage,
  secretEquals,
  type DeviceMessage,
  type DeviceSessionFrame,
  type DeviceSnapshot,
  type HelloFrame,
} from '../domain';
import type { DeviceEventBus } from './deviceEventBus';
import type { AttachResult, DevicePushHubSettings, SendMessageResult } from './interfaces/devicePushHub.interface';
import type { IDeviceSocket } from './interfaces/deviceSocket.interface';
import type { DeviceRecord } from './interfaces/deviceRecord.interface';

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/**
 * One session and one mailbox per configured device. The gateway authenticates the socket
 * (`hello`), then hands it here; admin REST calls send, kick, block and command.
 * Single instance only (T7): a second harness instance would not see these sessions.
 */
export class DevicePushHub {
  /** Changes on every boot: tells a device that seq restarted (its `lastSeq` no longer applies). */
  readonly epoch: string;
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly activeListeners = new Set<(active: boolean) => void>();
  private activeFlag = true;
  private switchedAtMs: number | null = null;

  constructor(
    private readonly settings: DevicePushHubSettings,
    private readonly events: DeviceEventBus,
    private readonly now: () => number = Date.now,
  ) {
    this.epoch = `${this.now().toString(36)}${randomBytes(3).toString('hex')}`;
    for (const deviceId of settings.tokens.keys()) {
      this.devices.set(deviceId, {
        socket: null, blocked: false, connectedAtMs: null, lastSeenMs: null,
        fw: null, batt: null, rssi: null, mode: null, nextSeq: 1, lastAckedSeq: 0, mailbox: [],
      });
    }
  }

  get deviceCount(): number {
    return this.devices.size;
  }

  get onlineCount(): number {
    let online = 0;
    for (const record of this.devices.values()) if (record.socket?.isOpen) online++;
    return online;
  }

  /** Monitoring on/off switch (RAM; a restart turns it back on). */
  get active(): boolean {
    return this.activeFlag;
  }

  get switchedAt(): string | null {
    return iso(this.switchedAtMs);
  }

  /** Off: every device socket is closed 4503 and new `hello`s are refused; REST send/command answer 503. */
  setActive(active: boolean): void {
    if (active === this.activeFlag) return;
    this.activeFlag = active;
    this.switchedAtMs = this.now();
    if (!active) {
      for (const record of this.devices.values()) {
        const socket = record.socket;
        record.socket = null;
        socket?.close(DeviceCloseCode.DISABLED, 'device push disabled');
      }
    }
    this.events.emit(active ? DeviceEventType.PUSH_ENABLED : DeviceEventType.PUSH_DISABLED);
    for (const listener of this.activeListeners) listener(active);
  }

  onActiveChange(listener: (active: boolean) => void): void {
    this.activeListeners.add(listener);
  }

  /** Token check for a `hello` (constant time). Logs `auth.failed` without the token. */
  authenticate(hello: HelloFrame): boolean {
    const ok = secretEquals(hello.token, this.settings.tokens.get(hello.deviceId));
    if (!ok) this.events.emit(DeviceEventType.AUTH_FAILED, hello.deviceId, { reason: this.devices.has(hello.deviceId) ? 'bad_token' : 'unknown_device' });
    return ok;
  }

  /** After a valid `hello`: replaces an older session, sends `welcome`, replays the mailbox. */
  attach(socket: IDeviceSocket, hello: HelloFrame): AttachResult {
    const record = this.require(hello.deviceId);
    if (!this.activeFlag) {
      socket.close(DeviceCloseCode.DISABLED, 'device push disabled');
      return { accepted: false, replayed: 0 };
    }
    if (record.blocked) {
      this.events.emit(DeviceEventType.BLOCKED, hello.deviceId, { refused: true });
      socket.close(DeviceCloseCode.BLOCKED, 'blocked');
      return { accepted: false, replayed: 0 };
    }
    if (record.socket && record.socket !== socket && record.socket.isOpen) {
      const old = record.socket;
      record.socket = null;
      old.close(DeviceCloseCode.REPLACED, 'replaced');
      this.events.emit(DeviceEventType.REPLACED, hello.deviceId);
    }
    const nowMs = this.now();
    record.socket = socket;
    record.connectedAtMs = nowMs;
    record.lastSeenMs = nowMs;
    record.fw = hello.fw ?? record.fw;
    record.batt = hello.batt ?? record.batt;
    record.rssi = hello.rssi ?? record.rssi;
    this.expire(hello.deviceId, record);
    // Same boot: what the device already showed counts as acked (it may have lost the socket before its ack arrived).
    if (hello.epoch === this.epoch && hello.lastSeq > 0) this.ackUpTo(hello.deviceId, record, hello.lastSeq, 'hello');

    const replay = [...record.mailbox];
    socket.sendJson({ type: FrameType.WELCOME, serverTime: new Date(nowMs).toISOString(), heartbeatSec: this.settings.heartbeatSec, replay: replay.length, epoch: this.epoch });
    for (const message of replay) this.deliver(hello.deviceId, socket, message, true);
    this.events.emit(DeviceEventType.CONNECTED, hello.deviceId, {
      fw: record.fw, batt: record.batt, rssi: record.rssi, lastSeq: hello.lastSeq, sameEpoch: hello.epoch === this.epoch, replayed: replay.length,
    });
    return { accepted: true, replayed: replay.length };
  }

  /** A frame after `hello`, from the socket currently bound to `deviceId` (older sockets are ignored). */
  onFrame(deviceId: string, socket: IDeviceSocket, frame: DeviceSessionFrame): void {
    const record = this.devices.get(deviceId);
    if (!record || record.socket !== socket) return;
    record.lastSeenMs = this.now();
    switch (frame.type) {
      case FrameType.ACK:
        this.ackUpTo(deviceId, record, frame.seq, 'ack');
        return;
      case FrameType.STATUS:
        record.batt = frame.batt ?? record.batt;
        record.rssi = frame.rssi ?? record.rssi;
        record.mode = frame.mode ?? record.mode;
        this.events.emit(DeviceEventType.STATUS, deviceId, { batt: record.batt, rssi: record.rssi, mode: record.mode });
        return;
      case FrameType.BYE:
        this.events.emit(DeviceEventType.BYE, deviceId, { reason: frame.reason });
        return;
    }
  }

  /** Any pong / frame counts as "seen". */
  touch(deviceId: string, socket: IDeviceSocket): void {
    const record = this.devices.get(deviceId);
    if (record && record.socket === socket) record.lastSeenMs = this.now();
  }

  /** The socket closed (any side). Only the current socket of the device marks it offline. */
  detach(deviceId: string, socket: IDeviceSocket, code: number, reason: string): void {
    const record = this.devices.get(deviceId);
    if (!record || record.socket !== socket) return;
    record.socket = null;
    this.events.emit(DeviceEventType.DISCONNECTED, deviceId, { code, reason: reason.slice(0, 64) });
  }

  /** Queues a message; sends it right away when the device is online. Offline = stays in the mailbox. */
  send(deviceId: string, draft: unknown): SendMessageResult {
    this.requireActive();
    const record = this.require(deviceId);
    this.expire(deviceId, record);
    const message = createDeviceMessage(draft, record.nextSeq, { maxTextBytes: this.settings.maxTextBytes, defaultTtlSec: this.settings.messageTtlSec }, this.now());
    record.nextSeq++;
    record.mailbox.push(message);
    while (record.mailbox.length > this.settings.mailboxSize) {
      const dropped = record.mailbox.shift()!;
      this.events.emit(DeviceEventType.MESSAGE_DROPPED, deviceId, { seq: dropped.seq, reason: 'mailbox_full' });
    }
    this.events.emit(DeviceEventType.MESSAGE_QUEUED, deviceId, { seq: message.seq, bytes: Buffer.byteLength(message.text, 'utf-8'), ttlSec: message.ttlSec });
    const socket = record.socket?.isOpen ? record.socket : null;
    if (socket) this.deliver(deviceId, socket, message, false);
    return { seq: message.seq, id: message.id, delivered: !!socket, pending: record.mailbox.length };
  }

  /** Close 4001: the device reconnects by itself (backoff). */
  kick(deviceId: string): boolean {
    const record = this.require(deviceId);
    const socket = record.socket;
    this.events.emit(DeviceEventType.KICKED, deviceId, { online: !!socket });
    if (!socket) return false;
    socket.close(DeviceCloseCode.KICKED, 'kicked');
    return true;
  }

  /** Close 4003 and refuse every `hello` until unblocked. */
  block(deviceId: string): boolean {
    const record = this.require(deviceId);
    record.blocked = true;
    const socket = record.socket;
    this.events.emit(DeviceEventType.BLOCKED, deviceId, { online: !!socket });
    if (socket) socket.close(DeviceCloseCode.BLOCKED, 'blocked');
    return !!socket;
  }

  unblock(deviceId: string): void {
    this.require(deviceId).blocked = false;
    this.events.emit(DeviceEventType.UNBLOCKED, deviceId);
  }

  /** `cmd` frame; only to an online device (commands are not queued). */
  command(deviceId: string, name: DeviceCommandName): void {
    this.requireActive();
    const record = this.require(deviceId);
    if (!record.socket?.isOpen) throw new ConflictError(`${deviceId} is offline: commands are not queued`);
    record.socket.sendJson({ type: FrameType.CMD, name });
    this.events.emit(DeviceEventType.COMMAND_SENT, deviceId, { name });
  }

  /** Drops expired messages of every device (heartbeat tick). */
  sweep(): void {
    for (const [deviceId, record] of this.devices) this.expire(deviceId, record);
  }

  list(): DeviceSnapshot[] {
    return [...this.devices].map(([deviceId, record]) => ({
      deviceId,
      online: !!record.socket?.isOpen,
      blocked: record.blocked,
      connectedAt: record.socket ? iso(record.connectedAtMs) : null,
      lastSeen: iso(record.lastSeenMs),
      fw: record.fw,
      batt: record.batt,
      rssi: record.rssi,
      mode: record.mode,
      pending: record.mailbox.length,
      lastSeq: record.lastAckedSeq,
    }));
  }

  has(deviceId: string): boolean {
    return this.devices.has(deviceId);
  }

  /** Server shutdown: close 1001 so devices back off and reconnect after the redeploy. */
  shutdown(): void {
    for (const record of this.devices.values()) {
      const socket = record.socket;
      record.socket = null;
      socket?.close(DeviceCloseCode.GOING_AWAY, 'server restart');
    }
  }

  private requireActive(): void {
    if (!this.activeFlag) throw new ServiceDisabledError('device push is switched off on monitoring');
  }

  private require(deviceId: string): DeviceRecord {
    const record = this.devices.get(deviceId);
    if (!record) throw new NotFoundError(`unknown device "${deviceId}" (not in DEVICE_PUSH_TOKENS)`);
    return record;
  }

  private deliver(deviceId: string, socket: IDeviceSocket, message: DeviceMessage, replay: boolean): void {
    socket.sendJson({
      type: FrameType.MSG, seq: message.seq, id: message.id, text: message.text, textAscii: message.textAscii,
      ttlSec: message.ttlSec, vibrate: message.vibrate,
    });
    this.events.emit(DeviceEventType.MESSAGE_SENT, deviceId, { seq: message.seq, replay });
  }

  private ackUpTo(deviceId: string, record: DeviceRecord, seq: number, via: 'ack' | 'hello'): void {
    // In-order delivery over one TCP stream: an ack covers every earlier seq.
    while (record.mailbox.length > 0 && record.mailbox[0].seq <= seq) {
      const acked = record.mailbox.shift()!;
      this.events.emit(DeviceEventType.MESSAGE_ACKED, deviceId, { seq: acked.seq, via });
    }
    if (seq > record.lastAckedSeq && seq < record.nextSeq) record.lastAckedSeq = seq;
  }

  private expire(deviceId: string, record: DeviceRecord): void {
    const nowMs = this.now();
    const kept = record.mailbox.filter((message) => {
      if (message.expiresAtMs > nowMs) return true;
      this.events.emit(DeviceEventType.MESSAGE_EXPIRED, deviceId, { seq: message.seq });
      return false;
    });
    record.mailbox = kept;
  }
}
