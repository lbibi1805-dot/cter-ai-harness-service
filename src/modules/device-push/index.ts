import { Router } from '../../shared/http/router';
import { logger } from '../../shared/logging/logger';
import { DeviceEventBus } from './application/deviceEventBus';
import { DevicePushHub } from './application/devicePushHub';
import { DevicePushController } from './presentation/devicePush.controller';
import { createDevicePushRoutes } from './presentation/devicePush.routes';
import { DeviceGateway } from './presentation/deviceGateway';
import type { DevicePushModule, DevicePushModuleDeps, DevicePushSettings } from './interfaces/devicePushModule.interface';

export type { DevicePushModule, DevicePushModuleDeps, DevicePushSettings } from './interfaces/devicePushModule.interface';

/**
 * Harness → Watchy push over WebSocket (planning-30112026-watchy-socket-push): `/ws/device`, `/ws/admin`,
 * admin REST `/api/devices*`. Everything lives in RAM — never Neon / R2 / Pinecone.
 */
export function createDevicePushModule(settings: DevicePushSettings, deps: DevicePushModuleDeps = {}): DevicePushModule {
  const now = deps.now ?? Date.now;
  const enabled = settings.tokens.size > 0;
  const events = enabled ? new DeviceEventBus(settings.adminLogSize, now) : null;
  const hub = events
    ? new DevicePushHub(
      { tokens: settings.tokens, heartbeatSec: settings.heartbeatSec, mailboxSize: settings.mailboxSize, messageTtlSec: settings.messageTtlSec, maxTextBytes: settings.maxTextBytes },
      events,
      now,
    )
    : null;
  if (hub) logger.info(`[device-push] enabled · ${hub.deviceCount} device(s) · heartbeat ${settings.heartbeatSec}s${deps.adminToken ? '' : ' · ADMIN_TOKEN unset: /ws/admin refused'}`);
  else logger.info('[device-push] DEVICE_PUSH_TOKENS not set — /ws/device and /api/devices disabled');
  const gateway = new DeviceGateway(hub, events, { helloTimeoutMs: settings.helloTimeoutMs, heartbeatSec: settings.heartbeatSec, adminToken: deps.adminToken });
  const router = new Router(createDevicePushRoutes(new DevicePushController(hub, events, settings.heartbeatSec)), deps.adminToken);
  return { hub, events, router, gateway };
}

export { DevicePushHub } from './application/devicePushHub';
export { DeviceEventBus } from './application/deviceEventBus';
export type * from './application/interfaces/devicePushHub.interface';
export type { IDeviceSocket } from './application/interfaces/deviceSocket.interface';
export { DevicePushPath, DeviceAction } from './presentation/enums/devicePush.enums';
export * from './domain';
