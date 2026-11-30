import type { ByeReason, DeviceCommandName, DeviceEventType, FrameType } from '../enums/devicePush.enums';

/** One message waiting in a device's mailbox until the device acks it. */
export interface DeviceMessage {
  /** Increases per device within one server boot (`epoch`). */
  seq: number;
  id: string;
  text: string;
  /** `text` without Vietnamese diacritics / non-ASCII: the watch's GFX fonts have no such glyphs. */
  textAscii: string;
  ttlSec: number;
  vibrate: boolean;
  createdAtMs: number;
  expiresAtMs: number;
}

/** Limits applied to an admin draft. */
export interface DeviceMessageLimits {
  maxTextBytes: number;
  defaultTtlSec: number;
}

/** What an admin sends (`POST /api/devices/:id/messages`). */
export interface DeviceMessageDraft {
  text: string;
  ttlSec?: number;
  vibrate?: boolean;
}

export interface HelloFrame {
  type: FrameType.HELLO;
  deviceId: string;
  token: string;
  fw?: string;
  /** Last seq the device has shown; only meaningful when `epoch` matches the server's. */
  lastSeq: number;
  /** Server boot id from the last `welcome`; a different one means the seq counter restarted. */
  epoch?: string;
  batt?: number;
  rssi?: number;
}

export interface AckFrame {
  type: FrameType.ACK;
  seq: number;
}

export interface StatusFrame {
  type: FrameType.STATUS;
  batt?: number;
  rssi?: number;
  mode?: string;
}

export interface ByeFrame {
  type: FrameType.BYE;
  reason: ByeReason;
}

export interface AdminAuthFrame {
  type: FrameType.AUTH;
  token: string;
}

/** Frames a device may send after `hello`. */
export type DeviceSessionFrame = AckFrame | StatusFrame | ByeFrame;
export type DeviceInboundFrame = HelloFrame | DeviceSessionFrame;

/** Values a live-log event may carry; never a token. */
export type DeviceEventDetail = Record<string, string | number | boolean | null>;

export interface DeviceEvent {
  /** Increasing id, lets a client merge the REST snapshot and the socket stream. */
  id: number;
  at: string;
  type: DeviceEventType;
  deviceId?: string;
  detail?: DeviceEventDetail;
}

/** One row of `GET /api/devices`. */
export interface DeviceSnapshot {
  deviceId: string;
  online: boolean;
  blocked: boolean;
  connectedAt: string | null;
  lastSeen: string | null;
  fw: string | null;
  batt: number | null;
  rssi: number | null;
  mode: string | null;
  pending: number;
  lastSeq: number;
}

export interface DeviceCommand {
  name: DeviceCommandName;
}
