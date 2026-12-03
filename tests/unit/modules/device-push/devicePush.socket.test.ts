import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'net';
import { WebSocket } from 'ws';
import { HttpServer } from '../../../../src/bootstrap/httpServer';
import { createDevicePushModule, type DevicePushSettings } from '../../../../src/modules/device-push';
import { HttpMethod } from '../../../../src/shared/http/enums/http.enums';
import { exactPath } from '../../../../src/shared/http/helpers/router.helper';
import { sendJson } from '../../../../src/shared/http/response';
import { Router } from '../../../../src/shared/http/router';

const ADMIN = 'admin-secret-token';
const DEVICE_TOKEN = 'd'.repeat(40);

function settings(tokens: Record<string, string>, overrides: Partial<DevicePushSettings> = {}): DevicePushSettings {
  return {
    tokens: new Map(Object.entries(tokens)), heartbeatSec: 120, helloTimeoutMs: 300, mailboxSize: 20,
    messageTtlSec: 3600, maxTextBytes: 512, adminLogSize: 200, ...overrides,
  };
}

/** A WebSocket client that records frames and the close code. */
class Client {
  readonly frames: Record<string, any>[] = [];
  readonly ws: WebSocket;
  readonly opened: Promise<void>;
  readonly closed: Promise<{ code: number; reason: string }>;
  private waiters: Array<() => void> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => { this.ws.once('open', () => resolve()); this.ws.once('error', reject); });
    this.closed = new Promise((resolve) => this.ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    this.ws.on('message', (data) => {
      this.frames.push(JSON.parse(data.toString()));
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  send(frame: object) { this.ws.send(JSON.stringify(frame)); }

  async waitFor(predicate: (frame: Record<string, any>) => boolean, timeoutMs = 2000): Promise<Record<string, any>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.frames.find(predicate);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`timeout waiting for frame; got ${JSON.stringify(this.frames)}`);
      await new Promise<void>((resolve) => { this.waiters.push(resolve); setTimeout(resolve, 50); });
    }
  }
}

describe('device push over real sockets', () => {
  let server: HttpServer | null = null;
  const clients: Client[] = [];

  async function start(push: DevicePushSettings) {
    const module = createDevicePushModule(push, { adminToken: ADMIN });
    const ping = new Router([{ method: HttpMethod.GET, match: exactPath('/ping'), handler: async ({ res }) => sendJson(res, 200, { ok: true }) }], undefined);
    server = new HttpServer(0, [ping, module.router], [], [module.gateway]);
    await server.start();
    const port = (server.address() as AddressInfo).port;
    return { module, http: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}` };
  }

  const open = (url: string) => { const c = new Client(url); clients.push(c); return c; };
  const api = async (base: string, path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await server?.close();
    server = null;
  });

  it('hello → welcome, push → msg → ack, live log over /ws/admin (AC1, AC2, AC6)', async () => {
    const { http, ws } = await start(settings({ 'sim-01': DEVICE_TOKEN }));
    const admin = open(`${ws}/ws/admin`);
    await admin.opened;
    admin.send({ type: 'auth', token: ADMIN });
    const ready = await admin.waitFor((f) => f.type === 'ready');
    expect(ready.devices).toEqual([expect.objectContaining({ deviceId: 'sim-01', online: false })]);

    const device = open(`${ws}/ws/device`);
    await device.opened;
    device.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 0, fw: 'sim' });
    await device.waitFor((f) => f.type === 'welcome');
    await admin.waitFor((f) => f.type === 'event' && f.event.type === 'device.connected');
    expect((await api(http, '/api/devices')).body.devices[0]).toMatchObject({ online: true, fw: 'sim' });

    const sent = await api(http, '/api/devices/sim-01/messages', { method: 'POST', body: JSON.stringify({ text: 'Đáp án: C' }) });
    expect(sent).toMatchObject({ status: 202, body: { seq: 1, delivered: true } });
    const msg = await device.waitFor((f) => f.type === 'msg');
    expect(msg).toMatchObject({ seq: 1, text: 'Đáp án: C', textAscii: 'Dap an: C' });
    device.send({ type: 'ack', seq: 1 });
    await admin.waitFor((f) => f.type === 'event' && f.event.type === 'message.acked');
    expect(JSON.stringify(admin.frames)).not.toContain(DEVICE_TOKEN);

    const log = await api(http, '/api/devices/events?limit=50');
    expect(log.body.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['device.connected', 'message.sent', 'message.acked']));
  });

  it('mailbox replay after reconnect; kick 4001; block 4003; unblock (AC3, AC4)', async () => {
    const { http, ws } = await start(settings({ 'sim-01': DEVICE_TOKEN }));
    for (const text of ['1', '2', '3']) await api(http, '/api/devices/sim-01/messages', { method: 'POST', body: JSON.stringify({ text }) });
    const device = open(`${ws}/ws/device`);
    await device.opened;
    device.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 0 });
    await device.waitFor((f) => f.type === 'msg' && f.seq === 3);
    expect(device.frames.filter((f) => f.type === 'msg').map((f) => f.seq)).toEqual([1, 2, 3]);

    expect((await api(http, '/api/devices/sim-01/disconnect', { method: 'POST' })).body.wasOnline).toBe(true);
    expect((await device.closed).code).toBe(4001);
    expect(device.frames.at(-1)).toMatchObject({ type: 'closing', code: 4001 });

    const second = open(`${ws}/ws/device`);
    await second.opened;
    second.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 3, epoch: device.frames[0].epoch });
    await second.waitFor((f) => f.type === 'welcome');
    await api(http, '/api/devices/sim-01/block', { method: 'POST' });
    expect((await second.closed).code).toBe(4003);

    const refused = open(`${ws}/ws/device`);
    await refused.opened;
    refused.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 3 });
    expect((await refused.closed).code).toBe(4003);

    await api(http, '/api/devices/sim-01/unblock', { method: 'POST' });
    const back = open(`${ws}/ws/device`);
    await back.opened;
    back.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 3, epoch: device.frames[0].epoch });
    expect(await back.waitFor((f) => f.type === 'welcome')).toMatchObject({ replay: 0 });
  });

  it('wrong token, no hello in time, or a non-hello first frame → 4401 (AC5)', async () => {
    const { ws, module } = await start(settings({ 'sim-01': DEVICE_TOKEN }));
    const wrong = open(`${ws}/ws/device`);
    await wrong.opened;
    wrong.send({ type: 'hello', deviceId: 'sim-01', token: 'x'.repeat(40), lastSeq: 0 });
    expect((await wrong.closed).code).toBe(4401);

    const silent = open(`${ws}/ws/device`);
    await silent.opened;
    expect((await silent.closed).code).toBe(4401);

    const rude = open(`${ws}/ws/device`);
    await rude.opened;
    rude.send({ type: 'ack', seq: 1 });
    expect((await rude.closed).code).toBe(4401);

    const badAdmin = open(`${ws}/ws/admin`);
    await badAdmin.opened;
    badAdmin.send({ type: 'auth', token: 'nope' });
    expect((await badAdmin.closed).code).toBe(4401);

    const reasons = module.events!.snapshot().filter((e) => e.type === 'auth.failed').map((e) => e.detail?.reason);
    expect(reasons).toEqual(expect.arrayContaining(['bad_token', 'hello_timeout', 'first_frame_not_hello', 'admin_auth']));
  });

  it('monitoring switch: off closes devices 4503, refuses hello, stops pings, send 503; on restores (switch)', async () => {
    const { http, ws, module } = await start(settings({ 'sim-01': DEVICE_TOKEN }));
    const gateway = module.gateway as unknown as { heartbeatActive: boolean };
    const device = open(`${ws}/ws/device`);
    await device.opened;
    device.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 0 });
    await device.waitFor((f) => f.type === 'welcome');
    expect(gateway.heartbeatActive).toBe(true);
    expect((await api(http, '/api/devices/switch')).body).toMatchObject({ active: true, devices: 1, online: 1 });

    const off = await api(http, '/api/devices/switch', { method: 'POST', body: JSON.stringify({ active: false }) });
    expect(off.body).toMatchObject({ active: false, online: 0 });
    expect((await device.closed).code).toBe(4503);
    expect(device.frames.at(-1)).toMatchObject({ type: 'closing', code: 4503 });
    expect(gateway.heartbeatActive).toBe(false);
    expect((await api(http, '/api/devices/sim-01/messages', { method: 'POST', body: '{"text":"x"}' })).status).toBe(503);

    const again = open(`${ws}/ws/device`);
    await again.opened;
    again.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 0 });
    expect((await again.closed).code).toBe(4503);
    expect(gateway.heartbeatActive).toBe(false);

    expect((await api(http, '/api/devices/switch', { method: 'POST', body: JSON.stringify({ active: true }) })).body.active).toBe(true);
    const back = open(`${ws}/ws/device`);
    await back.opened;
    back.send({ type: 'hello', deviceId: 'sim-01', token: DEVICE_TOKEN, lastSeq: 0 });
    await back.waitFor((f) => f.type === 'welcome');
    expect(gateway.heartbeatActive).toBe(true);
    expect((await api(http, '/api/devices/switch', { method: 'POST', body: '{"active":"no"}' })).status).toBe(400);
  });

  it('oversized inbound frames are rejected by the socket layer', async () => {
    const { ws } = await start(settings({ 'sim-01': DEVICE_TOKEN }));
    const device = open(`${ws}/ws/device`);
    await device.opened;
    device.ws.send('x'.repeat(4096));
    expect((await device.closed).code).toBe(1009);
  });

  it('without DEVICE_PUSH_TOKENS: REST 503, upgrade refused, other routes fine (AC7)', async () => {
    const { http, ws } = await start(settings({}));
    expect((await api(http, '/api/devices')).status).toBe(503);
    expect((await api(http, '/api/devices/sim-01/messages', { method: 'POST', body: '{"text":"x"}' })).status).toBe(503);
    const device = open(`${ws}/ws/device`);
    await expect(device.opened).rejects.toThrow(/503/);
    const res = await fetch(`${http}/ping`);
    expect(res.status).toBe(200);
  });

  it('other upgrade paths are cut; admin REST needs the token', async () => {
    const { http, ws } = await start(settings({ 'sim-01': DEVICE_TOKEN }));
    const stray = open(`${ws}/ws/other`);
    await expect(stray.opened).rejects.toThrow();
    const res = await fetch(`${http}/api/devices`);
    expect(res.status).toBe(401);
  });
});
