import * as http from 'http';
import type { AddressInfo } from 'net';
import type { Duplex } from 'stream';
import { applyCors } from '../shared/http/cors';
import { HttpMethod, HttpStatus } from '../shared/http/enums/http.enums';
import { sendError } from '../shared/http/response';
import type { Router } from '../shared/http/router';
import type { UpgradeHandler } from '../shared/http/interfaces/upgrade.interface';
import { logger } from '../shared/logging/logger';
import { URL_BASE } from './constants/bootstrap.constants';

/**
 * Thin dispatcher: CORS, preflight, then the first module router that owns
 * the path. Each module's router handles auth, methods and errors itself.
 * WebSocket `Upgrade` requests go to the first UpgradeHandler that owns the path
 * (planning-30112026-watchy-socket-push); any other upgrade is cut.
 */
export class HttpServer {
  private readonly server: http.Server;

  constructor(
    private readonly port: number,
    private readonly routers: readonly Router[],
    private readonly corsOrigins: readonly string[],
    private readonly upgradeHandlers: readonly UpgradeHandler[] = [],
  ) {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => this.upgrade(req, socket, head));
  }

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.server.listen(this.port, () => {
        logger.info(`API server listening on port ${this.port}`);
        resolve();
      });
    });
  }

  /** The bound address (port 0 in tests picks a free port). */
  address(): AddressInfo | string | null {
    return this.server.address();
  }

  close(): Promise<void> {
    // Open WebSockets keep the server alive: close them first.
    for (const handler of this.upgradeHandlers) handler.close();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => undefined);
    const url = new URL(req.url ?? '/', URL_BASE);
    const handler = this.upgradeHandlers.find((candidate) => candidate.matches(url.pathname));
    if (!handler) {
      socket.destroy();
      return;
    }
    handler.handle(req, socket, head);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    applyCors(req, res, this.corsOrigins);
    if (req.method === HttpMethod.OPTIONS) {
      res.writeHead(HttpStatus.NO_CONTENT);
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', URL_BASE);
    const router = this.routers.find((candidate) => candidate.matches(url.pathname));
    if (!router) return sendError(res, HttpStatus.NOT_FOUND, 'Not found');
    await router.dispatch(req, res, url);
  }
}
