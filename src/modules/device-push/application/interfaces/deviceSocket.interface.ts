/** Port over one open WebSocket (the hub never imports the `ws` library). */
export interface IDeviceSocket {
  /** False once the socket is closing or closed. */
  readonly isOpen: boolean;
  /** Sends one JSON text frame. No-op when closed. */
  sendJson(frame: object): void;
  close(code: number, reason: string): void;
}
