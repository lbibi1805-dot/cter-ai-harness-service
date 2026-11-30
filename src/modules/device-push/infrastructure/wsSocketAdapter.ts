import { WebSocket } from 'ws';
import type { IDeviceSocket } from '../application/interfaces/deviceSocket.interface';
import { FrameType } from '../domain';

/** Close reasons are limited to 123 bytes by RFC 6455. */
const MAX_CLOSE_REASON_CHARS = 120;

/** `ws` library socket → IDeviceSocket port. */
export class WsSocketAdapter implements IDeviceSocket {
  constructor(private readonly socket: WebSocket) {}

  get isOpen(): boolean {
    return this.socket.readyState === WebSocket.OPEN;
  }

  sendJson(frame: object): void {
    if (this.isOpen) this.socket.send(JSON.stringify(frame));
  }

  /** `closing {code}` first: the firmware library hides the close code, and the backoff depends on it. */
  close(code: number, reason: string): void {
    this.sendJson({ type: FrameType.CLOSING, code, reason: reason.slice(0, MAX_CLOSE_REASON_CHARS) });
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) {
      this.socket.close(code, reason.slice(0, MAX_CLOSE_REASON_CHARS));
    }
  }
}
