import { createHash, timingSafeEqual } from 'crypto';
import { ValidationError } from '../../../shared/errors';
import { DEVICE_ID_PATTERN, DEVICE_TOKEN_MIN_LENGTH } from './constants/devicePush.constants';

/**
 * `DEVICE_PUSH_TOKENS`: `deviceId:token,deviceId:token`. Throws on a malformed entry,
 * a duplicate id or a short token, without ever echoing a token.
 */
export function parseDeviceTokens(raw: string | undefined): Map<string, string> {
  const tokens = new Map<string, string>();
  if (!raw?.trim()) return tokens;
  for (const [index, entry] of raw.split(',').map((item) => item.trim()).filter(Boolean).entries()) {
    const separator = entry.indexOf(':');
    const deviceId = separator > 0 ? entry.slice(0, separator).trim() : '';
    const token = separator > 0 ? entry.slice(separator + 1).trim() : '';
    if (!DEVICE_ID_PATTERN.test(deviceId)) throw new ValidationError(`entry #${index + 1}: expected deviceId:token with deviceId matching ${DEVICE_ID_PATTERN}`);
    if (token.length < DEVICE_TOKEN_MIN_LENGTH) throw new ValidationError(`token of "${deviceId}" must be at least ${DEVICE_TOKEN_MIN_LENGTH} characters`);
    if (tokens.has(deviceId)) throw new ValidationError(`"${deviceId}" is listed twice`);
    tokens.set(deviceId, token);
  }
  return tokens;
}

const digest = (value: string) => createHash('sha256').update(value, 'utf-8').digest();

/** Constant-time comparison (both sides hashed so their lengths always match). */
export function secretEquals(presented: string, expected: string | undefined): boolean {
  if (!expected) return false;
  return timingSafeEqual(digest(presented), digest(expected));
}
