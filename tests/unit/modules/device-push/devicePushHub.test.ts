import { describe, expect, it } from 'vitest';
import {
  DeviceCloseCode, DeviceCommandName, DeviceEventBus, DeviceEventType, DevicePushHub, FrameType,
  type HelloFrame, type IDeviceSocket,
} from '../../../../src/modules/device-push';

const TOKEN = 't'.repeat(32);

class FakeSocket implements IDeviceSocket {
  sent: Record<string, unknown>[] = [];
  closed: { code: number; reason: string } | null = null;
  get isOpen() { return this.closed === null; }
  sendJson(frame: object) { if (this.isOpen) this.sent.push(frame as Record<string, unknown>); }
  close(code: number, reason: string) { if (!this.closed) this.closed = { code, reason }; }
  msgs() { return this.sent.filter((f) => f.type === FrameType.MSG); }
}

function setup(overrides: { mailboxSize?: number; ttlSec?: number } = {}) {
  let clock = 1_000_000;
  const now = () => clock;
  const events = new DeviceEventBus(50, now);
  const hub = new DevicePushHub(
    { tokens: new Map([['watchy-01', TOKEN], ['sim-01', TOKEN]]), heartbeatSec: 120, mailboxSize: overrides.mailboxSize ?? 20, messageTtlSec: overrides.ttlSec ?? 3600, maxTextBytes: 512 },
    events,
    now,
  );
  const hello = (extra: Partial<HelloFrame> = {}): HelloFrame => ({ type: FrameType.HELLO, deviceId: 'sim-01', token: TOKEN, lastSeq: 0, ...extra });
  const connect = (extra: Partial<HelloFrame> = {}) => {
    const socket = new FakeSocket();
    hub.attach(socket, hello(extra));
    return socket;
  };
  return { hub, events, hello, connect, advance: (ms: number) => { clock += ms; } };
}

const types = (events: DeviceEventBus) => events.snapshot().map((e) => e.type);

describe('DevicePushHub', () => {
  it('authenticates by token and logs failures without the token', () => {
    const { hub, events, hello } = setup();
    expect(hub.authenticate(hello())).toBe(true);
    expect(hub.authenticate(hello({ token: 'wrong' }))).toBe(false);
    expect(hub.authenticate(hello({ deviceId: 'ghost' }))).toBe(false);
    const failures = events.snapshot().filter((e) => e.type === DeviceEventType.AUTH_FAILED);
    expect(failures.map((e) => e.detail?.reason)).toEqual(['bad_token', 'unknown_device']);
    expect(JSON.stringify(events.snapshot())).not.toContain(TOKEN);
  });

  it('pushes to an online device right away and clears the mailbox on ack (AC2)', () => {
    const { hub, events, connect } = setup();
    const socket = connect();
    expect(socket.sent[0]).toMatchObject({ type: FrameType.WELCOME, heartbeatSec: 120, replay: 0, epoch: hub.epoch });
    const result = hub.send('sim-01', { text: 'Câu 1: B' });
    expect(result).toMatchObject({ seq: 1, delivered: true, pending: 1 });
    expect(socket.msgs()[0]).toMatchObject({ seq: 1, text: 'Câu 1: B', textAscii: 'Cau 1: B', vibrate: true });
    hub.onFrame('sim-01', socket, { type: FrameType.ACK, seq: 1 });
    expect(hub.list().find((d) => d.deviceId === 'sim-01')).toMatchObject({ online: true, pending: 0, lastSeq: 1 });
    expect(types(events)).toEqual(expect.arrayContaining([DeviceEventType.CONNECTED, DeviceEventType.MESSAGE_QUEUED, DeviceEventType.MESSAGE_SENT, DeviceEventType.MESSAGE_ACKED]));
  });

  it('keeps offline messages and replays them in order, once (AC3)', () => {
    const { hub, connect } = setup();
    const first = connect();
    hub.detach('sim-01', first, 1000, 'bye');
    for (const text of ['a', 'b', 'c']) expect(hub.send('sim-01', { text }).delivered).toBe(false);
    const second = connect();
    expect(second.sent[0]).toMatchObject({ type: FrameType.WELCOME, replay: 3 });
    expect(second.msgs().map((m) => m.seq)).toEqual([1, 2, 3]);
    hub.onFrame('sim-01', second, { type: FrameType.ACK, seq: 3 });
    const third = connect({ lastSeq: 3, epoch: hub.epoch });
    expect(third.msgs()).toHaveLength(0);
  });

  it('treats lastSeq of the same epoch as acked, ignores it after a server restart', () => {
    const { hub, connect } = setup();
    hub.send('sim-01', { text: 'a' });
    hub.send('sim-01', { text: 'b' });
    expect(connect({ lastSeq: 1, epoch: 'old-boot' }).msgs().map((m) => m.seq)).toEqual([1, 2]);
    expect(connect({ lastSeq: 1, epoch: hub.epoch }).msgs().map((m) => m.seq)).toEqual([2]);
  });

  it('replaces an older session of the same device with 4409', () => {
    const { hub, events, connect } = setup();
    const old = connect();
    const fresh = connect();
    expect(old.closed?.code).toBe(DeviceCloseCode.REPLACED);
    // The late close of the old socket must not mark the device offline.
    hub.detach('sim-01', old, DeviceCloseCode.REPLACED, 'replaced');
    expect(hub.list().find((d) => d.deviceId === 'sim-01')?.online).toBe(true);
    hub.onFrame('sim-01', old, { type: FrameType.ACK, seq: 99 });
    expect(fresh.isOpen).toBe(true);
    expect(types(events)).toContain(DeviceEventType.REPLACED);
  });

  it('kick closes 4001; block closes 4003 and refuses reconnects until unblock (AC4)', () => {
    const { hub, connect } = setup();
    const socket = connect();
    expect(hub.kick('sim-01')).toBe(true);
    expect(socket.closed?.code).toBe(DeviceCloseCode.KICKED);
    hub.detach('sim-01', socket, DeviceCloseCode.KICKED, 'kicked');
    const again = connect();
    expect(hub.block('sim-01')).toBe(true);
    expect(again.closed?.code).toBe(DeviceCloseCode.BLOCKED);
    hub.detach('sim-01', again, DeviceCloseCode.BLOCKED, 'blocked');
    const refused = new FakeSocket();
    expect(hub.attach(refused, { type: FrameType.HELLO, deviceId: 'sim-01', token: TOKEN, lastSeq: 0 }).accepted).toBe(false);
    expect(refused.closed?.code).toBe(DeviceCloseCode.BLOCKED);
    hub.unblock('sim-01');
    expect(connect().isOpen).toBe(true);
  });

  it('expires messages after their TTL and drops the oldest when the mailbox is full', () => {
    const { hub, events, connect, advance } = setup({ mailboxSize: 2, ttlSec: 60 });
    hub.send('sim-01', { text: '1' });
    hub.send('sim-01', { text: '2' });
    hub.send('sim-01', { text: '3' });
    expect(hub.list().find((d) => d.deviceId === 'sim-01')?.pending).toBe(2);
    hub.send('sim-01', { text: 'short', ttlSec: 5 });
    advance(10_000);
    hub.sweep();
    expect(connect().msgs().map((m) => m.text)).toEqual(['3']);
    expect(types(events)).toEqual(expect.arrayContaining([DeviceEventType.MESSAGE_DROPPED, DeviceEventType.MESSAGE_EXPIRED]));
  });

  it('commands only go to online devices; unknown devices are 404', () => {
    const { hub, connect } = setup();
    expect(() => hub.command('sim-01', DeviceCommandName.SLEEP)).toThrow(/offline/);
    const socket = connect();
    hub.command('sim-01', DeviceCommandName.SLEEP);
    expect(socket.sent.at(-1)).toEqual({ type: FrameType.CMD, name: 'sleep' });
    expect(() => hub.send('ghost', { text: 'x' })).toThrow(/unknown device/);
  });

  it('records status frames and closes everyone with 1001 on shutdown', () => {
    const { hub, connect } = setup();
    const socket = connect();
    hub.onFrame('sim-01', socket, { type: FrameType.STATUS, batt: 3900, rssi: -61, mode: 'live' });
    expect(hub.list().find((d) => d.deviceId === 'sim-01')).toMatchObject({ batt: 3900, rssi: -61, mode: 'live' });
    hub.shutdown();
    expect(socket.closed?.code).toBe(DeviceCloseCode.GOING_AWAY);
  });

  it('switch off closes sockets 4503 and refuses hello / send / command until on', () => {
    const { hub, events, connect } = setup();
    const socket = connect();
    const changes: boolean[] = [];
    hub.onActiveChange((a) => changes.push(a));
    hub.setActive(false);
    expect(socket.closed?.code).toBe(DeviceCloseCode.DISABLED);
    expect(hub.onlineCount).toBe(0);
    expect(connect().closed?.code).toBe(DeviceCloseCode.DISABLED);
    expect(() => hub.send('sim-01', { text: 'x' })).toThrow(/switched off/);
    expect(() => hub.command('sim-01', DeviceCommandName.REDRAW)).toThrow(/switched off/);
    hub.setActive(false); // no-op
    hub.setActive(true);
    expect(connect().isOpen).toBe(true);
    expect(changes).toEqual([false, true]);
    expect(hub.switchedAt).not.toBeNull();
    expect(types(events)).toEqual(expect.arrayContaining([DeviceEventType.PUSH_DISABLED, DeviceEventType.PUSH_ENABLED]));
  });

  it('the event ring keeps only the newest events', () => {
    const bus = new DeviceEventBus(3);
    for (let i = 0; i < 5; i++) bus.emit(DeviceEventType.STATUS, 'sim-01');
    expect(bus.snapshot().map((e) => e.id)).toEqual([3, 4, 5]);
    expect(bus.snapshot(2).map((e) => e.id)).toEqual([4, 5]);
  });
});
