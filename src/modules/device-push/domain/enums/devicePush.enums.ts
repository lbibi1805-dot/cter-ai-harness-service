/** `type` of a JSON text frame on `/ws/device` and `/ws/admin` (planning-30112026-watchy-socket-push/02 §2). */
export enum FrameType {
  // device → server
  HELLO = 'hello',
  ACK = 'ack',
  STATUS = 'status',
  BYE = 'bye',
  // server → device
  WELCOME = 'welcome',
  MSG = 'msg',
  CMD = 'cmd',
  /** Sent right before a server-initiated close: some clients (arduinoWebSockets) never see the close code. */
  CLOSING = 'closing',
  // admin socket
  AUTH = 'auth',
  READY = 'ready',
  EVENT = 'event',
}

/** WebSocket close codes the device understands (02 §2). 1001 is the RFC "going away" on server restart. */
export enum DeviceCloseCode {
  GOING_AWAY = 1001,
  KICKED = 4001,
  BLOCKED = 4003,
  AUTH_FAILED = 4401,
  REPLACED = 4409,
  /** Admin turned device push off on monitoring: wait long before retrying. */
  DISABLED = 4503,
}

/** Commands an admin can push to a device (`cmd` frame). */
export enum DeviceCommandName {
  /** Leave live mode and go back to deep sleep (RTC fallback sync). */
  SLEEP = 'sleep',
  /** Redraw the screen. */
  REDRAW = 'redraw',
}

/** Why a device says `bye` before closing. */
export enum ByeReason {
  LOW_BATTERY = 'low_battery',
  USER = 'user',
  SLEEP_CMD = 'sleep_cmd',
}

/** Live-log event names streamed on `/ws/admin`. */
export enum DeviceEventType {
  CONNECTED = 'device.connected',
  DISCONNECTED = 'device.disconnected',
  REPLACED = 'device.replaced',
  KICKED = 'device.kicked',
  BLOCKED = 'device.blocked',
  UNBLOCKED = 'device.unblocked',
  STATUS = 'device.status',
  BYE = 'device.bye',
  AUTH_FAILED = 'auth.failed',
  FRAME_INVALID = 'frame.invalid',
  MESSAGE_QUEUED = 'message.queued',
  MESSAGE_SENT = 'message.sent',
  MESSAGE_ACKED = 'message.acked',
  MESSAGE_EXPIRED = 'message.expired',
  MESSAGE_DROPPED = 'message.dropped',
  COMMAND_SENT = 'command.sent',
  PUSH_ENABLED = 'push.enabled',
  PUSH_DISABLED = 'push.disabled',
}
