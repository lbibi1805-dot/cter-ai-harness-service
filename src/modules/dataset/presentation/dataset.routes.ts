import { HttpMethod } from '../../../shared/http/enums/http.enums';
import { exactPath, wildcardPath } from '../../../shared/http/helpers/router.helper';
import type { Route } from '../../../shared/http/interfaces/router.interface';
import type { DatasetController } from './dataset.controller';
import type { DatasetAdminController } from './datasetAdmin.controller';
import { DatasetAdminPath, DatasetApiPath } from './enums/dataset.enums';

/** Every route needs `Authorization: Bearer <CHAT_API_TOKEN>` (05 T5/T6). */
export function createDatasetRoutes(controller: DatasetController): Route[] {
  return [
    { method: HttpMethod.POST, match: exactPath(DatasetApiPath.UPLOAD), requiresAuth: true, handler: controller.upload },
    { method: HttpMethod.GET, match: wildcardPath(DatasetApiPath.ITEM_PREFIX), requiresAuth: true, handler: controller.read },
  ];
}

/** `Authorization: Bearer <ADMIN_TOKEN>` (monitoring UI). */
export function createDatasetAdminRoutes(controller: DatasetAdminController): Route[] {
  return [
    { method: HttpMethod.GET, match: exactPath(DatasetAdminPath.STATUS), requiresAuth: true, handler: controller.status },
    { method: HttpMethod.POST, match: exactPath(DatasetAdminPath.ACTIVE), requiresAuth: true, handler: controller.setActive },
  ];
}
