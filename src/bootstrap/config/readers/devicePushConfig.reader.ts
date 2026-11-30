import {
  DEFAULT_DEVICE_PUSH_ADMIN_LOG_SIZE,
  DEFAULT_DEVICE_PUSH_HEARTBEAT_SEC,
  DEFAULT_DEVICE_PUSH_HELLO_TIMEOUT_MS,
  DEFAULT_DEVICE_PUSH_MAILBOX_SIZE,
  DEFAULT_DEVICE_PUSH_MAX_TEXT_BYTES,
  DEFAULT_DEVICE_PUSH_MESSAGE_TTL_SEC,
  DEVICE_PUSH_MAX_TTL_SEC,
  parseDeviceTokens,
  type DevicePushSettings,
} from '../../../modules/device-push';
import { readInt, readOptionalString } from '../../../shared/config/env';
import { ConfigurationError, errorMessage } from '../../../shared/errors';

function inRange(name: string, fallback: number, min: number, max: number): number {
  const value = readInt(name, fallback);
  if (value < min || value > max) throw new ConfigurationError(`${name} must be between ${min} and ${max}, got ${value}`);
  return value;
}

/**
 * Harness → Watchy WebSocket push (planning-30112026-watchy-socket-push/02 §6).
 * DEVICE_PUSH_TOKENS is the switch: unset = module off. A malformed list fails at startup.
 */
export function readDevicePushConfig(): DevicePushSettings {
  let tokens: Map<string, string>;
  try {
    tokens = parseDeviceTokens(readOptionalString('DEVICE_PUSH_TOKENS'));
  } catch (err) {
    throw new ConfigurationError(`DEVICE_PUSH_TOKENS: ${errorMessage(err)}`);
  }
  return {
    tokens,
    // Upper bound keeps the ping under typical proxy idle timeouts (Render's exact value: UNVERIFIED, P3 measures it).
    heartbeatSec: inRange('DEVICE_PUSH_HEARTBEAT_SEC', DEFAULT_DEVICE_PUSH_HEARTBEAT_SEC, 10, 280),
    helloTimeoutMs: inRange('DEVICE_PUSH_HELLO_TIMEOUT_MS', DEFAULT_DEVICE_PUSH_HELLO_TIMEOUT_MS, 1_000, 30_000),
    mailboxSize: inRange('DEVICE_PUSH_MAILBOX_SIZE', DEFAULT_DEVICE_PUSH_MAILBOX_SIZE, 1, 200),
    messageTtlSec: inRange('DEVICE_PUSH_MESSAGE_TTL_SEC', DEFAULT_DEVICE_PUSH_MESSAGE_TTL_SEC, 10, DEVICE_PUSH_MAX_TTL_SEC),
    maxTextBytes: inRange('DEVICE_PUSH_MAX_TEXT_BYTES', DEFAULT_DEVICE_PUSH_MAX_TEXT_BYTES, 16, 900),
    adminLogSize: inRange('DEVICE_PUSH_ADMIN_LOG_SIZE', DEFAULT_DEVICE_PUSH_ADMIN_LOG_SIZE, 10, 2_000),
  };
}
