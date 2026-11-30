import type { DeviceMessage } from '../../domain';
import type { IDeviceSocket } from './deviceSocket.interface';

/** Per-device state, all in RAM (no Neon / R2 / Pinecone: planning-30112026-watchy-socket-push/02 §3). */
export interface DeviceRecord {
  socket: IDeviceSocket | null;
  blocked: boolean;
  connectedAtMs: number | null;
  lastSeenMs: number | null;
  fw: string | null;
  batt: number | null;
  rssi: number | null;
  mode: string | null;
  nextSeq: number;
  lastAckedSeq: number;
  /** Unacked messages, ascending seq, at most `mailboxSize`. */
  mailbox: DeviceMessage[];
}
