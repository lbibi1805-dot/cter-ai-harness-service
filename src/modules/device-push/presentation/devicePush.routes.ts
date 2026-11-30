import { HttpMethod } from '../../../shared/http/enums/http.enums';
import { exactPath } from '../../../shared/http/helpers/router.helper';
import type { PathMatcher, Route } from '../../../shared/http/interfaces/router.interface';
import type { DevicePushController } from './devicePush.controller';
import { DeviceAction, DevicePushPath } from './enums/devicePush.enums';

/** `/api/devices/{id}/{action}` → `{ id }`. */
function deviceActionPath(action: DeviceAction): PathMatcher {
  return (pathname) => {
    if (!pathname.startsWith(DevicePushPath.DEVICE_PREFIX)) return null;
    const segments = pathname.slice(DevicePushPath.DEVICE_PREFIX.length).split('/');
    if (segments.length !== 2 || !segments[0] || segments[1] !== action) return null;
    return { id: decodeURIComponent(segments[0]) };
  };
}

/** Every route is admin-only (Bearer ADMIN_TOKEN). */
export function createDevicePushRoutes(controller: DevicePushController): Route[] {
  return [
    { method: HttpMethod.GET, match: exactPath(DevicePushPath.DEVICES), requiresAuth: true, handler: controller.list },
    { method: HttpMethod.GET, match: exactPath(DevicePushPath.EVENTS), requiresAuth: true, handler: controller.eventLog },
    { method: HttpMethod.GET, match: exactPath(DevicePushPath.SWITCH), requiresAuth: true, handler: controller.switchStatus },
    { method: HttpMethod.POST, match: exactPath(DevicePushPath.SWITCH), requiresAuth: true, handler: controller.setSwitch },
    { method: HttpMethod.POST, match: deviceActionPath(DeviceAction.MESSAGES), requiresAuth: true, handler: controller.sendMessage },
    { method: HttpMethod.POST, match: deviceActionPath(DeviceAction.DISCONNECT), requiresAuth: true, handler: controller.disconnect },
    { method: HttpMethod.POST, match: deviceActionPath(DeviceAction.BLOCK), requiresAuth: true, handler: controller.block },
    { method: HttpMethod.POST, match: deviceActionPath(DeviceAction.UNBLOCK), requiresAuth: true, handler: controller.unblock },
    { method: HttpMethod.POST, match: deviceActionPath(DeviceAction.COMMANDS), requiresAuth: true, handler: controller.command },
  ];
}
