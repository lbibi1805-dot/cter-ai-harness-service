import type { DeviceEvent, HelloFrame } from '../../domain';
import type { IDeviceSocket } from './deviceSocket.interface';

export interface DevicePushHubSettings {
  /** deviceId → token. Empty = module disabled (the hub is not built). */
  tokens: ReadonlyMap<string, string>;
  heartbeatSec: number;
  mailboxSize: number;
  messageTtlSec: number;
  maxTextBytes: number;
}

/** Result of `POST /api/devices/:id/messages`. */
export interface SendMessageResult {
  seq: number;
  id: string;
  /** True when the message went out on an open socket right away (still waits for `ack`). */
  delivered: boolean;
  pending: number;
}

export interface AttachResult {
  accepted: boolean;
  replayed: number;
}

/** What the gateway hands the hub after a valid `hello`. */
export interface DeviceAttach {
  socket: IDeviceSocket;
  hello: HelloFrame;
}

/** Listener notified on every event (the admin socket fan-out). */
export type DeviceEventListener = (event: DeviceEvent) => void;
