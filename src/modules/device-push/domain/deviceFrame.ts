import { DEVICE_ID_PATTERN } from './constants/devicePush.constants';
import { ByeReason, FrameType } from './enums/devicePush.enums';
import type { AdminAuthFrame, DeviceInboundFrame } from './interfaces/devicePush.interface';

/** Short labels only: the token never makes it into a log or an error. */
const MAX_LABEL_CHARS = 32;
const BYE_REASONS = new Set<string>(Object.values(ByeReason));

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const optionalInt = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) ? value : undefined);
const optionalLabel = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value.slice(0, MAX_LABEL_CHARS) : undefined);

/** Parses one text frame from a device (untrusted). Null = malformed or unknown type. */
export function parseDeviceFrame(raw: string): DeviceInboundFrame | null {
  const frame = parseObject(raw);
  if (!frame) return null;
  switch (frame.type) {
    case FrameType.HELLO: {
      const { deviceId, token } = frame;
      if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) return null;
      if (typeof token !== 'string' || !token) return null;
      const lastSeq = optionalInt(frame.lastSeq);
      return {
        type: FrameType.HELLO,
        deviceId,
        token,
        lastSeq: lastSeq !== undefined && lastSeq >= 0 ? lastSeq : 0,
        ...(optionalLabel(frame.fw) ? { fw: optionalLabel(frame.fw) } : {}),
        ...(optionalLabel(frame.epoch) ? { epoch: optionalLabel(frame.epoch) } : {}),
        ...(optionalInt(frame.batt) !== undefined ? { batt: optionalInt(frame.batt) } : {}),
        ...(optionalInt(frame.rssi) !== undefined ? { rssi: optionalInt(frame.rssi) } : {}),
      };
    }
    case FrameType.ACK: {
      const seq = optionalInt(frame.seq);
      return seq !== undefined && seq > 0 ? { type: FrameType.ACK, seq } : null;
    }
    case FrameType.STATUS:
      return {
        type: FrameType.STATUS,
        ...(optionalInt(frame.batt) !== undefined ? { batt: optionalInt(frame.batt) } : {}),
        ...(optionalInt(frame.rssi) !== undefined ? { rssi: optionalInt(frame.rssi) } : {}),
        ...(optionalLabel(frame.mode) ? { mode: optionalLabel(frame.mode) } : {}),
      };
    case FrameType.BYE:
      return { type: FrameType.BYE, reason: typeof frame.reason === 'string' && BYE_REASONS.has(frame.reason) ? (frame.reason as ByeReason) : ByeReason.USER };
    default:
      return null;
  }
}

/** First frame on `/ws/admin`: `{ "type": "auth", "token": "<ADMIN_TOKEN>" }`. */
export function parseAdminAuthFrame(raw: string): AdminAuthFrame | null {
  const frame = parseObject(raw);
  if (!frame || frame.type !== FrameType.AUTH || typeof frame.token !== 'string' || !frame.token) return null;
  return { type: FrameType.AUTH, token: frame.token };
}
