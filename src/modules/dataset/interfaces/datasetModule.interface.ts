import type { Router } from '../../../shared/http/router';
import type { ObjectStorage } from '../../../shared/storage';
import type { DatasetIngestService } from '../application/datasetIngest.service';
import type { DatasetQueryService } from '../application/datasetQuery.service';
import type { DatasetRetentionService } from '../application/datasetRetention.service';
import type { DatasetSettings } from '../application/interfaces/datasetService.interface';
import type { DatasetSkillSource, DatasetTurns } from '../application/interfaces/datasetTurn.interface';
import type { ChartRenderer } from '../domain';

export interface DatasetModuleConfig {
  settings: DatasetSettings;
  /** `/api/datasets` auth; unset = routes answer 401 (fails closed like /api/chat). */
  chatApiToken?: string;
}

export interface DatasetModuleDeps {
  storage: ObjectStorage;
  skills: DatasetSkillSource;
  /** Tests: a fake renderer (null = no charts). */
  charts?: ChartRenderer | null;
  now?: () => Date;
}

export interface DatasetModule {
  enabled: boolean;
  /** Null when DATASET_ENABLED=false: chat / poller behave exactly as before. */
  turns: DatasetTurns | null;
  ingest: DatasetIngestService | null;
  queries: DatasetQueryService | null;
  retention: DatasetRetentionService | null;
  router: Router;
  /** Starts the TTL sweep timer (unref'd); returns a stop function. */
  startRetention(): () => void;
}
