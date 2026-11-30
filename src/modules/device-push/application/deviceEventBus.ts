import type { DeviceEvent, DeviceEventDetail, DeviceEventType } from '../domain';
import type { DeviceEventListener } from './interfaces/devicePushHub.interface';

/**
 * Live log for `/ws/admin`: a RAM ring of the last N events plus fan-out to listeners.
 * Never persisted and never carries a token.
 */
export class DeviceEventBus {
  private readonly ring: DeviceEvent[] = [];
  private readonly listeners = new Set<DeviceEventListener>();
  private nextId = 1;

  constructor(
    private readonly capacity: number,
    private readonly now: () => number = Date.now,
  ) {}

  emit(type: DeviceEventType, deviceId?: string, detail?: DeviceEventDetail): DeviceEvent {
    const event: DeviceEvent = {
      id: this.nextId++,
      at: new Date(this.now()).toISOString(),
      type,
      ...(deviceId ? { deviceId } : {}),
      ...(detail ? { detail } : {}),
    };
    this.ring.push(event);
    if (this.ring.length > this.capacity) this.ring.splice(0, this.ring.length - this.capacity);
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* a broken admin socket must not stop the hub */ }
    }
    return event;
  }

  /** Newest `limit` events, oldest first. */
  snapshot(limit = this.capacity): DeviceEvent[] {
    return this.ring.slice(-Math.max(0, Math.min(limit, this.capacity)));
  }

  subscribe(listener: DeviceEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }
}
