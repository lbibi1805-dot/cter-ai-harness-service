/** Admin JSON bodies are tiny (text ≤ DEVICE_PUSH_MAX_TEXT_BYTES plus a few fields). */
export const DEVICE_PUSH_JSON_BODY_LIMIT = 16 * 1024;
/** `/ws/admin` sockets open at the same time (monitoring tabs). */
export const DEVICE_PUSH_MAX_ADMIN_SOCKETS = 8;
/** `/ws/device` sockets per configured device: room for one replacing connection (4409) in flight. */
export const DEVICE_PUSH_SOCKETS_PER_DEVICE = 2;
/** After a 1001 close on shutdown, sockets that did not finish the close handshake are cut. */
export const DEVICE_PUSH_SHUTDOWN_TERMINATE_MS = 1_000;
export const DEVICE_PUSH_DEFAULT_EVENTS_LIMIT = 100;
