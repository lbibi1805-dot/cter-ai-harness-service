import type { ChartRef, DatasetSummary } from '../../application/interfaces/datasetService.interface';
import type { DatasetManifest, DatasetProfile } from '../../domain';

/** `POST /api/datasets` → 201. */
export interface DatasetUploadResponseDto {
  dataset: DatasetSummary;
}

/** `GET /api/datasets/{id}`. */
export interface DatasetDetailResponseDto {
  manifest: DatasetManifest;
  profile: DatasetProfile;
}

/** A chart attached to a chat answer: GET `url` with the chat token to fetch the PNG. */
export interface DatasetChartDto extends ChartRef {
  url: string;
}
