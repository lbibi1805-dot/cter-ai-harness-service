/** DEVICE_PUSH_* defaults (planning-30112026-watchy-socket-push/02 §6). */
export const DEFAULT_DEVICE_PUSH_HEARTBEAT_SEC = 120;
export const DEFAULT_DEVICE_PUSH_HELLO_TIMEOUT_MS = 5_000;
export const DEFAULT_DEVICE_PUSH_MAILBOX_SIZE = 20;
export const DEFAULT_DEVICE_PUSH_MESSAGE_TTL_SEC = 3_600;
export const DEFAULT_DEVICE_PUSH_MAX_TEXT_BYTES = 512;
export const DEFAULT_DEVICE_PUSH_ADMIN_LOG_SIZE = 200;

/** A device id: what `kDeviceId` holds on the watch and what the admin routes use. */
export const DEVICE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
/** Every device token is a random secret of at least this many characters. */
export const DEVICE_TOKEN_MIN_LENGTH = 32;
/** Inbound frames (device → server, admin → server) are tiny; anything larger is rejected by `ws` (02 §7 T6). */
export const DEVICE_PUSH_MAX_INBOUND_FRAME_BYTES = 1_024;
/** Longest `ttlSec` an admin may ask for (1 day): the mailbox lives in RAM anyway. */
export const DEVICE_PUSH_MAX_TTL_SEC = 86_400;
/** Character used for anything `textAscii` cannot show (the GFX fonts only carry printable ASCII). */
export const DEVICE_ASCII_REPLACEMENT = '?';
