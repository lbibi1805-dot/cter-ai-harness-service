import type { Router } from '../../../shared/http/router';
import type { UpgradeHandler } from '../../../shared/http/interfaces/upgrade.interface';
import type { DeviceEventBus } from '../application/deviceEventBus';
import type { DevicePushHub } from '../application/devicePushHub';

/** DEVICE_PUSH_* (planning-30112026-watchy-socket-push/02 §6). */
export interface DevicePushSettings {
  /** DEVICE_PUSH_TOKENS parsed: deviceId → token (secret). Empty = module off (REST 503, upgrade 503). */
  tokens: ReadonlyMap<string, string>;
  heartbeatSec: number;
  helloTimeoutMs: number;
  mailboxSize: number;
  messageTtlSec: number;
  maxTextBytes: number;
  adminLogSize: number;
}

export interface DevicePushModuleDeps {
  /** ADMIN_TOKEN: REST Bearer + first frame of `/ws/admin`. */
  adminToken?: string;
  /** Test hook. */
  now?: () => number;
}

export interface DevicePushModule {
  /** Null when DEVICE_PUSH_TOKENS is empty. */
  hub: DevicePushHub | null;
  events: DeviceEventBus | null;
  router: Router;
  /** `/ws/device` + `/ws/admin`; pass to the HttpServer. */
  gateway: UpgradeHandler;
}
