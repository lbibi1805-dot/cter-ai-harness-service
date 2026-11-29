import { ValidationError } from '../../../shared/errors';
import { readJsonBody } from '../../../shared/http/body';
import { HttpStatus } from '../../../shared/http/enums/http.enums';
import type { RouteContext } from '../../../shared/http/interfaces/router.interface';
import { sendJson } from '../../../shared/http/response';
import type { DatasetSwitch } from '../application/datasetSwitch.service';

const MAX_BODY_BYTES = 1024;

/**
 * Monitoring switch (06 §2.4): `GET /api/dataset-admin/status` (RAM, last ingest, on/off) and
 * `POST /api/dataset-admin/active {"active": bool}`. ADMIN_TOKEN only (the Router fails closed without it).
 */
export class DatasetAdminController {
  constructor(private readonly switcher: DatasetSwitch) {}

  status = async ({ res }: RouteContext): Promise<void> => {
    sendJson(res, HttpStatus.OK, this.switcher.status());
  };

  setActive = async ({ req, res }: RouteContext): Promise<void> => {
    const body = (await readJsonBody(req, MAX_BODY_BYTES)) as { active?: unknown } | null;
    if (!body || typeof body.active !== 'boolean') throw new ValidationError('body must be {"active": true|false}');
    if (body.active && !this.switcher.status().enabled) throw new ValidationError('DATASET_ENABLED=false on the server: set it to true and redeploy to switch datasets on');
    sendJson(res, HttpStatus.OK, await this.switcher.set(body.active));
  };
}
