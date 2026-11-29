import { DatasetTask } from '../../domain';

/** Prompt ids (`prompts/skills/dataset/*.md`). */
export const DATASET_SKILL_IDS = {
  context: 'skill.dataset.context',
  [DatasetTask.EDA]: 'skill.dataset.eda',
  [DatasetTask.MODEL]: 'skill.dataset.model',
} as const;

/** Model recorded for an answer written without a model (`/inspect`). */
export const DATASET_INSPECT_MODEL = 'dataset-inspect';

export const DATASET_ANSWER = {
  noDataset: 'Chưa có file dữ liệu nào trong cuộc trò chuyện này. Đính kèm file CSV / Excel / JSON / Parquet… rồi gõ lại lệnh (ví dụ `/inspect`).',
  unavailable: (reason: string) => `Không đọc được dữ liệu đã đính kèm: ${reason}`,
  switchedOff: 'Tính năng dữ liệu bảng đang tạm tắt trên monitoring (để tiết kiệm tài nguyên server). Bật lại ở Control Center → Dữ liệu bảng rồi gõ lại lệnh.',
} as const;
