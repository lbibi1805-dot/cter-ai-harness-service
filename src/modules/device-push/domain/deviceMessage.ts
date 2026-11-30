import { randomUUID } from 'crypto';
import { ValidationError } from '../../../shared/errors';
import { DEVICE_ASCII_REPLACEMENT, DEVICE_PUSH_MAX_TTL_SEC } from './constants/devicePush.constants';
import type { DeviceMessage, DeviceMessageDraft, DeviceMessageLimits } from './interfaces/devicePush.interface';

const COMBINING_MARKS = /[\u0300-\u036f]/g;
const NON_PRINTABLE_ASCII = /[^\x20-\x7e\n]/g;

/**
 * `text` the watch can draw: Vietnamese diacritics removed (đ → d), line breaks kept,
 * anything else outside printable ASCII becomes `?` (FreeMonoBold9pt7b has glyphs 0x20–0x7E only).
 */
export function toDeviceAscii(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .replace(NON_PRINTABLE_ASCII, DEVICE_ASCII_REPLACEMENT);
}

/** Validates an admin draft (untrusted JSON) into a message with the given seq. */
export function createDeviceMessage(draft: unknown, seq: number, limits: DeviceMessageLimits, nowMs: number): DeviceMessage {
  if (!draft || typeof draft !== 'object') throw new ValidationError('body must be a JSON object { "text": "..." }');
  const { text, ttlSec, vibrate } = draft as Partial<Record<keyof DeviceMessageDraft, unknown>>;
  if (typeof text !== 'string' || !text.trim()) throw new ValidationError('text is required');
  const normalized = text.normalize('NFC').trim();
  const bytes = Buffer.byteLength(normalized, 'utf-8');
  if (bytes > limits.maxTextBytes) throw new ValidationError(`text is ${bytes} bytes, the limit is ${limits.maxTextBytes} (DEVICE_PUSH_MAX_TEXT_BYTES)`);
  if (ttlSec !== undefined && (typeof ttlSec !== 'number' || !Number.isInteger(ttlSec) || ttlSec < 1 || ttlSec > DEVICE_PUSH_MAX_TTL_SEC)) {
    throw new ValidationError(`ttlSec must be an integer between 1 and ${DEVICE_PUSH_MAX_TTL_SEC}`);
  }
  if (vibrate !== undefined && typeof vibrate !== 'boolean') throw new ValidationError('vibrate must be a boolean');
  const ttl = (ttlSec as number | undefined) ?? limits.defaultTtlSec;
  return {
    seq,
    id: randomUUID(),
    text: normalized,
    textAscii: toDeviceAscii(normalized),
    ttlSec: ttl,
    vibrate: (vibrate as boolean | undefined) ?? true,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttl * 1000,
  };
}
