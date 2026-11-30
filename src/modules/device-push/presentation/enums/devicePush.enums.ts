/** Paths of the device-push module (planning-30112026-watchy-socket-push/02 §3). */
export enum DevicePushPath {
  DEVICE_SOCKET = '/ws/device',
  ADMIN_SOCKET = '/ws/admin',
  DEVICES = '/api/devices',
  DEVICE_PREFIX = '/api/devices/',
  EVENTS = '/api/devices/events',
  /** Monitoring on/off switch. */
  SWITCH = '/api/devices/switch',
}

/** Last path segment of `/api/devices/:id/<action>`. */
export enum DeviceAction {
  MESSAGES = 'messages',
  DISCONNECT = 'disconnect',
  BLOCK = 'block',
  UNBLOCK = 'unblock',
  COMMANDS = 'commands',
}
