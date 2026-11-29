import { Router } from '../../shared/http/router';
import { logger } from '../../shared/logging/logger';
import { DatasetIngestService } from './application/datasetIngest.service';
import { DatasetQueryService } from './application/datasetQuery.service';
import { DatasetRetentionService } from './application/datasetRetention.service';
import { DatasetTurnService } from './application/datasetTurn.service';
import { RETENTION_FIRST_DELAY_MS, RETENTION_INTERVAL_MS } from './application/constants/retention.constants';
import type { DatasetToolFactory } from './application/interfaces/datasetTurn.interface';
import { DATASET_LOG_TAG } from './domain';
import { CanvasChartRenderer } from './infrastructure/canvasChartRenderer.adapter';
import { ObjectStorageDatasetRepository } from './infrastructure/objectStorageDatasetRepository.adapter';
import { TabularReaderRegistry } from './infrastructure/tabularReaderRegistry';
import { DatasetController } from './presentation/dataset.controller';
import { createDatasetAdminRoutes, createDatasetRoutes } from './presentation/dataset.routes';
import { DatasetAdminController } from './presentation/datasetAdmin.controller';
import { DatasetSwitch } from './application/datasetSwitch.service';
import { createDatasetTools } from './presentation/tools/dataset.tools';
import { DatasetToolContext } from './presentation/tools/datasetToolContext';
import type { DatasetModule, DatasetModuleConfig, DatasetModuleDeps } from './interfaces/datasetModule.interface';

export type { DatasetModule, DatasetModuleConfig, DatasetModuleDeps } from './interfaces/datasetModule.interface';
export type * from './application/interfaces/datasetService.interface';
export type * from './application/interfaces/datasetTurn.interface';
export { DatasetIngestService } from './application/datasetIngest.service';
export { DatasetQueryService } from './application/datasetQuery.service';
export { DatasetTurnService } from './application/datasetTurn.service';
export { DatasetRetentionService } from './application/datasetRetention.service';
export { DatasetSwitch } from './application/datasetSwitch.service';
export type * from './application/interfaces/datasetSwitch.interface';
export { DATASET_INSPECT_MODEL, DATASET_ANSWER } from './application/constants/datasetTurn.constants';
export { formatInspect, formatProfileSummary } from './application/helpers/inspectFormatter.helper';
export { untracedNumbers } from './application/helpers/numberAudit.helper';
export { TabularReaderRegistry } from './infrastructure/tabularReaderRegistry';
export { IconvEncodingDetector } from './infrastructure/encodingDetector.adapter';
export { ObjectStorageDatasetRepository } from './infrastructure/objectStorageDatasetRepository.adapter';
export { CanvasChartRenderer } from './infrastructure/canvasChartRenderer.adapter';
export { DatasetAdminPath, DatasetApiPath } from './presentation/enums/dataset.enums';
export { chartUrl, toChartDto } from './presentation/dataset.controller';
export type { DatasetChartDto, DatasetUploadResponseDto, DatasetDetailResponseDto } from './presentation/dto/dataset.dto';
export * from './domain';

/**
 * Tabular ingest → Inspect → EDA → data modelling (planning-29112026-tabular-ingest-eda). DATASET_ENABLED=false
 * keeps the routes answering 503 and gives chat / poller no `turns`, so attachments stay `[attachment: …]` notes.
 */
export function createDatasetModule(config: DatasetModuleConfig, deps: DatasetModuleDeps): DatasetModule {
  const { settings } = config;
  if (!settings.enabled) {
    logger.info(`${DATASET_LOG_TAG} DATASET_ENABLED=false — /api/datasets disabled, table attachments stay notes`);
    const controller = new DatasetController(null, null, settings.limits.maxBytes);
    const off = new DatasetSwitch(false, null);
    return {
      enabled: false, turns: null, ingest: null, queries: null, retention: null, switcher: off,
      router: new Router(createDatasetRoutes(controller), config.chatApiToken),
      adminRouter: new Router(createDatasetAdminRoutes(new DatasetAdminController(off)), config.adminToken),
      startRetention: () => () => undefined,
      loadSwitch: async () => undefined,
    };
  }
  const repository = new ObjectStorageDatasetRepository(deps.storage);
  const charts = deps.charts === undefined ? new CanvasChartRenderer() : deps.charts;
  const reader = new TabularReaderRegistry(settings.limits);
  let queries: DatasetQueryService | null = null;
  const switcher = new DatasetSwitch(true, repository, () => queries?.cacheBytes ?? 0, deps.now);
  const ingest = new DatasetIngestService(repository, reader, charts, settings, deps.now, switcher);
  queries = new DatasetQueryService(repository, charts, settings);
  const query = queries;
  const createTools: DatasetToolFactory = (datasetIds, maxCharts) => {
    const context = new DatasetToolContext(datasetIds, maxCharts);
    return { tools: createDatasetTools(query, ingest, context), session: context };
  };
  const turns = new DatasetTurnService(ingest, query, createTools, deps.skills, settings, switcher);
  const retention = new DatasetRetentionService(repository, settings.ttlDays, deps.now);
  const controller = new DatasetController(ingest, query, settings.limits.maxBytes, switcher);
  logger.info(`${DATASET_LOG_TAG} enabled · storage ${deps.storage.location} · max ${Math.round(settings.limits.maxBytes / 1048576)} MB / ${settings.limits.maxRows} rows / ${settings.limits.maxSheets} sheets · chunks ${settings.chunkRows} rows · cache ${settings.cacheMb} MB · TTL ${settings.ttlDays} d${config.chatApiToken ? '' : ' · CHAT_API_TOKEN unset: /api/datasets answers 401'}${config.adminToken ? '' : ' · ADMIN_TOKEN unset: monitoring switch answers 401'}`);
  return {
    enabled: true, turns, ingest, queries: query, retention, switcher,
    router: new Router(createDatasetRoutes(controller), config.chatApiToken),
    adminRouter: new Router(createDatasetAdminRoutes(new DatasetAdminController(switcher)), config.adminToken),
    loadSwitch: () => switcher.load(),
    startRetention: () => {
      const first = setTimeout(() => void retention.sweep(), RETENTION_FIRST_DELAY_MS);
      const every = setInterval(() => void retention.sweep(), RETENTION_INTERVAL_MS);
      first.unref();
      every.unref();
      return () => {
        clearTimeout(first);
        clearInterval(every);
      };
    },
  };
}
