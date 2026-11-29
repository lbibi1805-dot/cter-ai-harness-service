import { NotFoundError, ServiceDisabledError, ValidationError } from '../../../shared/errors';
import { readRawBody } from '../../../shared/http/body';
import { HttpHeader, HttpStatus } from '../../../shared/http/enums/http.enums';
import type { RouteContext } from '../../../shared/http/interfaces/router.interface';
import { sendJson } from '../../../shared/http/response';
import type { DatasetIngestService } from '../application/datasetIngest.service';
import type { DatasetQueryService } from '../application/datasetQuery.service';
import type { DatasetSwitch } from '../application/datasetSwitch.service';
import type { ChartRef } from '../application/interfaces/datasetService.interface';
import { isChartId, isConversationKey, isDatasetId } from '../domain';
import type { DatasetChartDto, DatasetDetailResponseDto, DatasetUploadResponseDto } from './dto/dataset.dto';
import { DatasetApiPath, DatasetUploadParam } from './enums/dataset.enums';

const MARKDOWN = 'text/markdown; charset=utf-8';
const PNG = 'image/png';
const PRIVATE_CACHE = 'private, max-age=3600';

/** URL a client fetches a chart from (same CHAT_API_TOKEN). */
export function chartUrl(chart: ChartRef): string {
  return `${DatasetApiPath.ITEM_PREFIX}${chart.datasetId}/${DatasetApiPath.CHARTS_SEGMENT}/${chart.chartId}`;
}

export function toChartDto(chart: ChartRef): DatasetChartDto {
  return { ...chart, url: chartUrl(chart) };
}

function fileName(ctx: RouteContext): string {
  const header = ctx.req.headers[DatasetUploadParam.NAME_HEADER];
  const raw = ctx.query[DatasetUploadParam.NAME] ?? (typeof header === 'string' ? decodeURIComponent(header) : undefined);
  const name = raw?.trim().replace(/[\\/]+/g, '_').slice(0, 200);
  if (!name) throw new ValidationError('file name required: ?name=<file> or header X-File-Name');
  return name;
}

/**
 * `/api/datasets*` (02 §4, D9): raw-binary upload for the cloak (no file inside the /api/chat JSON), manifest +
 * profile, the Inspect markdown and chart PNGs. CHAT_API_TOKEN on every route (checked by the Router).
 */
export class DatasetController {
  constructor(
    private readonly ingest: DatasetIngestService | null,
    private readonly queries: DatasetQueryService | null,
    private readonly maxBytes: number,
    private readonly switcher: DatasetSwitch | null = null,
  ) {}

  /** `POST /api/datasets?name=sales.xlsx[&encoding=][&conversationId=]` with the file as the body → 201 summary. */
  upload = async (ctx: RouteContext): Promise<void> => {
    const ingest = this.enabled(this.ingest);
    const name = fileName(ctx);
    const conversationId = ctx.query[DatasetUploadParam.CONVERSATION_ID]?.trim();
    if (conversationId && !isConversationKey(conversationId)) throw new ValidationError('conversationId is not valid');
    const body = await readRawBody(ctx.req, this.maxBytes);
    const encoding = ctx.query[DatasetUploadParam.ENCODING]?.trim();
    const dataset = await ingest.ingest({ bytes: body, fileName: name, ...(encoding ? { encoding } : {}), ...(conversationId ? { conversationKey: conversationId } : {}) });
    const response: DatasetUploadResponseDto = { dataset };
    sendJson(ctx.res, HttpStatus.CREATED, response);
  };

  /** `GET /api/datasets/{id}`, `/{id}/inspect`, `/{id}/charts/{chartId}`. */
  read = async (ctx: RouteContext): Promise<void> => {
    const queries = this.enabled(this.queries);
    const [id, segment, chartId, ...rest] = (ctx.params.path ?? '').split('/');
    if (!isDatasetId(id) || rest.length) throw new NotFoundError('Not found');
    if (!segment) {
      const response: DatasetDetailResponseDto = { manifest: await queries.manifest(id), profile: await queries.profile(id) };
      return sendJson(ctx.res, HttpStatus.OK, response);
    }
    if (segment === DatasetApiPath.INSPECT_SEGMENT && !chartId) {
      const markdown = await queries.inspect(id);
      ctx.res.writeHead(HttpStatus.OK, { [HttpHeader.CONTENT_TYPE]: MARKDOWN, [HttpHeader.CACHE_CONTROL]: PRIVATE_CACHE });
      ctx.res.end(markdown);
      return;
    }
    if (segment === DatasetApiPath.CHARTS_SEGMENT && isChartId(chartId)) {
      const png = await queries.chart(id, chartId);
      if (!png) throw new NotFoundError(`chart ${chartId} not found`);
      ctx.res.writeHead(HttpStatus.OK, { [HttpHeader.CONTENT_TYPE]: PNG, [HttpHeader.CACHE_CONTROL]: PRIVATE_CACHE });
      ctx.res.end(png);
      return;
    }
    throw new NotFoundError('Not found');
  };

  private enabled<T>(service: T | null): T {
    if (!service) throw new ServiceDisabledError('Datasets disabled: set DATASET_ENABLED=true (and CHAT_API_TOKEN) on the server');
    if (this.switcher && !this.switcher.active) throw new ServiceDisabledError('Datasets switched off on the monitoring (Control Center → Dữ liệu bảng)');
    return service;
  }
}
