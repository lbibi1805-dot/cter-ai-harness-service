import { describe, expect, it } from 'vitest';
import {
  ByeReason, FrameType, createDeviceMessage, parseAdminAuthFrame, parseDeviceFrame, parseDeviceTokens, secretEquals, toDeviceAscii,
} from '../../../../src/modules/device-push';

const TOKEN = 'a'.repeat(32);
const LIMITS = { maxTextBytes: 64, defaultTtlSec: 60 };

describe('device-push domain', () => {
  it('strips Vietnamese diacritics for the e-paper font', () => {
    expect(toDeviceAscii('Đáp án: Câu 1 – đúng ✓\r\nHết')).toBe('Dap an: Cau 1 ? dung ?\nHet');
  });

  it('validates admin drafts', () => {
    const message = createDeviceMessage({ text: '  Xin chào  ' }, 7, LIMITS, 1_000);
    expect(message).toMatchObject({ seq: 7, text: 'Xin chào', textAscii: 'Xin chao', ttlSec: 60, vibrate: true, expiresAtMs: 61_000 });
    expect(() => createDeviceMessage({ text: '' }, 1, LIMITS, 0)).toThrow(/text is required/);
    expect(() => createDeviceMessage({ text: 'ă'.repeat(40) }, 1, LIMITS, 0)).toThrow(/80 bytes/);
    expect(() => createDeviceMessage({ text: 'x', ttlSec: 0 }, 1, LIMITS, 0)).toThrow(/ttlSec/);
    expect(() => createDeviceMessage({ text: 'x', vibrate: 'yes' }, 1, LIMITS, 0)).toThrow(/vibrate/);
    expect(() => createDeviceMessage(null, 1, LIMITS, 0)).toThrow(/JSON object/);
  });

  it('parses device frames defensively', () => {
    expect(parseDeviceFrame(JSON.stringify({ type: 'hello', deviceId: 'watchy-01', token: TOKEN, lastSeq: 3, fw: '0.2.0', batt: 4010, epoch: 'e1' })))
      .toEqual({ type: FrameType.HELLO, deviceId: 'watchy-01', token: TOKEN, lastSeq: 3, fw: '0.2.0', batt: 4010, epoch: 'e1' });
    expect(parseDeviceFrame(JSON.stringify({ type: 'hello', deviceId: '../x', token: TOKEN }))).toBeNull();
    expect(parseDeviceFrame(JSON.stringify({ type: 'hello', deviceId: 'w', token: TOKEN, lastSeq: -5 }))?.type).toBe(FrameType.HELLO);
    expect(parseDeviceFrame(JSON.stringify({ type: 'ack', seq: 0 }))).toBeNull();
    expect(parseDeviceFrame(JSON.stringify({ type: 'ack', seq: 4 }))).toEqual({ type: FrameType.ACK, seq: 4 });
    expect(parseDeviceFrame(JSON.stringify({ type: 'bye', reason: 'weird' }))).toEqual({ type: FrameType.BYE, reason: ByeReason.USER });
    expect(parseDeviceFrame('not json')).toBeNull();
    expect(parseDeviceFrame('[1]')).toBeNull();
    expect(parseDeviceFrame(JSON.stringify({ type: 'msg' }))).toBeNull();
    expect(parseAdminAuthFrame(JSON.stringify({ type: 'auth', token: 'x' }))).toEqual({ type: FrameType.AUTH, token: 'x' });
    expect(parseAdminAuthFrame(JSON.stringify({ type: 'hello' }))).toBeNull();
  });

  it('parses DEVICE_PUSH_TOKENS without leaking tokens in errors', () => {
    expect([...parseDeviceTokens(`watchy-01:${TOKEN}, sim-01:${'b'.repeat(40)}`).keys()]).toEqual(['watchy-01', 'sim-01']);
    expect(parseDeviceTokens(undefined).size).toBe(0);
    expect(() => parseDeviceTokens('watchy-01:short-secret')).toThrow(/at least 32/);
    try { parseDeviceTokens('watchy-01:short-secret'); } catch (err) { expect(String(err)).not.toContain('short-secret'); }
    expect(() => parseDeviceTokens(`a:${TOKEN},a:${TOKEN}`)).toThrow(/twice/);
    expect(() => parseDeviceTokens(TOKEN)).toThrow(/deviceId:token/);
  });

  it('compares secrets in constant time and fails closed', () => {
    expect(secretEquals(TOKEN, TOKEN)).toBe(true);
    expect(secretEquals(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(secretEquals(TOKEN, undefined)).toBe(false);
  });
});
