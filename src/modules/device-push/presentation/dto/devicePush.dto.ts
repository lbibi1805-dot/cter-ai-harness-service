import type { DeviceEvent, DeviceSnapshot } from '../../domain';

/** `GET /api/devices` */
export interface DeviceListResponse {
  epoch: string;
  devices: DeviceSnapshot[];
}

/** `GET /api/devices/events` */
export interface DeviceEventsResponse {
  events: DeviceEvent[];
}

/** `POST /api/devices/:id/disconnect|block|unblock` */
export interface DeviceActionResponse {
  ok: true;
  deviceId: string;
  /** Whether a live socket was closed by this call. */
  wasOnline?: boolean;
}

/** `POST /api/devices/:id/commands` body. */
export interface DeviceCommandRequest {
  name: string;
}
