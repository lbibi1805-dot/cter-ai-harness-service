import type { AgentTool } from '../../../agent/domain/interfaces/agentTool.interface';
import type { DatasetTask } from '../../domain';
import type { ChartRef, DatasetSummary, DatasetTurnFinish, DatasetTurnInput, IngestRequest } from './datasetService.interface';

/** What the dataset tools of one turn produced. */
export interface DatasetToolSession {
  readonly charts: ChartRef[];
  readonly outputs: string[];
}

/** Port: the presentation layer builds the per-turn tools (wired in the module index). */
export type DatasetToolFactory = (datasetIds: readonly string[], maxCharts: number) => { tools: AgentTool[]; session: DatasetToolSession };

/** Prompt files by id (`prompts/skills/dataset/*`); null without the prompt registry. */
export type DatasetSkillSource = ((id: string) => string | null) | null;

/** A chat / Canvas turn that involves datasets (02 §4 "Nối vào luồng có sẵn"). */
export interface PreparedDatasetTurn {
  datasets: DatasetSummary[];
  task?: DatasetTask;
  /** `/inspect` (no LLM, AC4) or "no dataset yet": send this as the answer. */
  directAnswer?: string;
  /** Charts that go with the direct answer (Inspect histograms). */
  directCharts: ChartRef[];
  /** Appended to the question: profile summaries (never raw rows) + the task's skill. */
  contextBlock: string;
  tools: AgentTool[];
  /** Dataset turns answer in agent mode (tools); the answer service still falls back to single-shot. */
  forceAgent: boolean;
  /** Charts rendered by the tools during the run. */
  charts(): ChartRef[];
  /** Logs numbers of the answer that no tool output contained (03 §2, warning only). */
  finish(outcome: DatasetTurnFinish): void;
}

/** What chat and the Canvas poller depend on (structural; implemented by DatasetTurnService). */
export interface DatasetTurns {
  /** Null = the turn has nothing to do with datasets: answer exactly as before. */
  prepare(input: DatasetTurnInput): Promise<PreparedDatasetTurn | null>;
  /** Ingests an attachment / upload and links it to the conversation. */
  ingest(request: IngestRequest): Promise<DatasetSummary>;
  chart(datasetId: string, chartId: string): Promise<Buffer | null>;
  readonly maxPerRequest: number;
}
