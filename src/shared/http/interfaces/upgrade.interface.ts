import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';

/**
 * Owner of HTTP `Upgrade` requests (WebSocket) for some paths. The HttpServer asks each handler
 * in order; a path no handler owns gets its socket destroyed.
 */
export interface UpgradeHandler {
  matches(pathname: string): boolean;
  handle(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Closes the open sockets (server shutdown / tests); the HTTP server cannot close while they live. */
  close(): void;
}
