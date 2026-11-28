/**
 * In-memory relay between `cter-capture-client` (button) and `cter-ldb-capture`
 * (tool polling from behind NAT). One command at a time, short TTL, rate limited.
 * Deliberately not persisted: a Render restart drops the command and the phone
 * simply sends it again.
 */
export interface CaptureTriggerSettings {
  enabled: boolean;
  /** Folder/index the tool will upload into; the client never supplies them. */
  folder: string;
  index: number;
  ttlMs: number;
  minIntervalMs: number;
}

export interface CaptureTriggerCommand {
  id: string;
  folder: string;
  index: number;
  createdAt: string;
  expiresAt: string;
}

export interface CaptureTriggerRequest {
  accepted: boolean;
  alreadyQueued: boolean;
  retryAfterMs: number;
  command: CaptureTriggerCommand | null;
}

interface PendingCommand {
  command: CaptureTriggerCommand;
  expiresAtMs: number;
}

export class CaptureTriggerQueue {
  private pending: PendingCommand | null = null;
  private lastAcceptedMs: number | null = null;
  private sequence = 0;

  constructor(
    private readonly settings: CaptureTriggerSettings,
    private readonly now: () => number = Date.now,
  ) {}

  /** A new command, or the still-live one if the user tapped again. */
  request(): CaptureTriggerRequest {
    const nowMs = this.now();
    const since = this.lastAcceptedMs === null ? Number.POSITIVE_INFINITY : nowMs - this.lastAcceptedMs;
    if (since < this.settings.minIntervalMs) {
      return { accepted: false, alreadyQueued: false, retryAfterMs: Math.ceil(this.settings.minIntervalMs - since), command: null };
    }
    if (this.pending && this.pending.expiresAtMs > nowMs) {
      return { accepted: true, alreadyQueued: true, retryAfterMs: 0, command: this.pending.command };
    }

    const expiresAtMs = nowMs + this.settings.ttlMs;
    const command: CaptureTriggerCommand = {
      id: `trg-${nowMs.toString(36)}-${++this.sequence}`,
      folder: this.settings.folder,
      index: this.settings.index,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
    this.pending = { command, expiresAtMs };
    this.lastAcceptedMs = nowMs;
    return { accepted: true, alreadyQueued: false, retryAfterMs: 0, command };
  }

  /** Atomic take: the tool must not capture twice for one tap. */
  consume(): CaptureTriggerCommand | null {
    const slot = this.pending;
    if (!slot) return null;
    this.pending = null;
    return slot.expiresAtMs > this.now() ? slot.command : null;
  }
}
