import { ServiceDisabledError, ValidationError } from '../../../shared/errors';
import { readJsonBody } from '../../../shared/http/body';
import { HttpStatus } from '../../../shared/http/enums/http.enums';
import type { RouteContext } from '../../../shared/http/interfaces/router.interface';
import { sendJson } from '../../../shared/http/response';
import type { DeviceEventBus } from '../application/deviceEventBus';
import type { DevicePushHub } from '../application/devicePushHub';
import { DeviceCommandName, DEVICE_ID_PATTERN } from '../domain';
import { DEVICE_PUSH_DEFAULT_EVENTS_LIMIT, DEVICE_PUSH_JSON_BODY_LIMIT } from './constants/devicePush.constants';
import type { DeviceActionResponse, DeviceCommandRequest, DeviceEventsResponse, DeviceListResponse, DeviceSwitchRequest, DeviceSwitchResponse } from './dto/devicePush.dto';

const COMMANDS = new Set<string>(Object.values(DeviceCommandName));

/**
 * Admin REST of the device push (Bearer ADMIN_TOKEN, checked by the Router).
 * Without DEVICE_PUSH_TOKENS every route answers 503 (fail-closed).
 */
export class DevicePushController {
  constructor(
    private readonly hub: DevicePushHub | null,
    private readonly events: DeviceEventBus | null,
    private readonly heartbeatSec: number,
  ) {}

  /** `GET /api/devices/switch` — RAM only, safe to poll. */
  switchStatus = async (ctx: RouteContext): Promise<void> => {
    sendJson(ctx.res, HttpStatus.OK, this.switchBody(this.enabled()));
  };

  /** `POST /api/devices/switch` `{ active }` — off closes every device socket (4503) and stops the ping timer. */
  setSwitch = async (ctx: RouteContext): Promise<void> => {
    const hub = this.enabled();
    const body = (await readJsonBody(ctx.req, DEVICE_PUSH_JSON_BODY_LIMIT)) as Partial<DeviceSwitchRequest> | null;
    const active = body && typeof body === 'object' ? body.active : undefined;
    if (typeof active !== 'boolean') throw new ValidationError('active must be true or false');
    hub.setActive(active);
    sendJson(ctx.res, HttpStatus.OK, this.switchBody(hub));
  };

  private switchBody(hub: DevicePushHub): DeviceSwitchResponse {
    return { active: hub.active, switchedAt: hub.switchedAt, devices: hub.deviceCount, online: hub.onlineCount, heartbeatSec: this.heartbeatSec };
  }

  /** `GET /api/devices` */
  list = async (ctx: RouteContext): Promise<void> => {
    const hub = this.enabled();
    const body: DeviceListResponse = { epoch: hub.epoch, devices: hub.list() };
    sendJson(ctx.res, HttpStatus.OK, body);
  };

  /** `GET /api/devices/events?limit=` — snapshot of the live-log ring. */
  eventLog = async (ctx: RouteContext): Promise<void> => {
    this.enabled();
    const limit = Math.max(1, parseInt(ctx.query.limit ?? '', 10) || DEVICE_PUSH_DEFAULT_EVENTS_LIMIT);
    const body: DeviceEventsResponse = { events: this.events!.snapshot(limit) };
    sendJson(ctx.res, HttpStatus.OK, body);
  };

  /** `POST /api/devices/:id/messages` `{ text, ttlSec?, vibrate? }` → 202 `{ seq, id, delivered, pending }`. */
  sendMessage = async (ctx: RouteContext): Promise<void> => {
    const hub = this.enabled();
    const deviceId = this.deviceId(ctx);
    const draft = await readJsonBody(ctx.req, DEVICE_PUSH_JSON_BODY_LIMIT);
    sendJson(ctx.res, HttpStatus.ACCEPTED, hub.send(deviceId, draft));
  };

  /** `POST /api/devices/:id/disconnect` — close 4001, the device reconnects by itself. */
  disconnect = async (ctx: RouteContext): Promise<void> => {
    const hub = this.enabled();
    const deviceId = this.deviceId(ctx);
    this.reply(ctx, { ok: true, deviceId, wasOnline: hub.kick(deviceId) });
  };

  /** `POST /api/devices/:id/block` — close 4003 and refuse reconnects. */
  block = async (ctx: RouteContext): Promise<void> => {
    const hub = this.enabled();
    const deviceId = this.deviceId(ctx);
    this.reply(ctx, { ok: true, deviceId, wasOnline: hub.block(deviceId) });
  };

  /** `POST /api/devices/:id/unblock` */
  unblock = async (ctx: RouteContext): Promise<void> => {
    const hub = this.enabled();
    const deviceId = this.deviceId(ctx);
    hub.unblock(deviceId);
    this.reply(ctx, { ok: true, deviceId });
  };

  /** `POST /api/devices/:id/commands` `{ name: "sleep" | "redraw" }` — online devices only (409 otherwise). */
  command = async (ctx: RouteContext): Promise<void> => {
    const hub = this.enabled();
    const deviceId = this.deviceId(ctx);
    const body = (await readJsonBody(ctx.req, DEVICE_PUSH_JSON_BODY_LIMIT)) as Partial<DeviceCommandRequest> | null;
    const name = body && typeof body === 'object' ? body.name : undefined;
    if (typeof name !== 'string' || !COMMANDS.has(name)) throw new ValidationError(`name must be one of ${[...COMMANDS].join(', ')}`);
    hub.command(deviceId, name as DeviceCommandName);
    sendJson(ctx.res, HttpStatus.ACCEPTED, { ok: true, deviceId, name });
  };

  private reply(ctx: RouteContext, body: DeviceActionResponse): void {
    sendJson(ctx.res, HttpStatus.OK, body);
  }

  private enabled(): DevicePushHub {
    if (!this.hub || !this.events) throw new ServiceDisabledError('device push is disabled: set DEVICE_PUSH_TOKENS');
    return this.hub;
  }

  /** `:id` from `{id}/{action}`. */
  private deviceId(ctx: RouteContext): string {
    const deviceId = ctx.params.id ?? '';
    if (!DEVICE_ID_PATTERN.test(deviceId)) throw new ValidationError('invalid device id');
    return deviceId;
  }
}
