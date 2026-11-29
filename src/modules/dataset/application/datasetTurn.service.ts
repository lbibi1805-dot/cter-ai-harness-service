import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { DATASET_LOG_TAG, DatasetTask, isConversationKey, isDatasetId, type DatasetManifest } from '../domain';
import { DATASET_ANSWER, DATASET_SKILL_IDS } from './constants/datasetTurn.constants';
import { SUMMARY_MAX_COLUMNS } from './constants/inspect.constants';
import { summarize, type DatasetIngestService } from './datasetIngest.service';
import type { DatasetQueryService } from './datasetQuery.service';
import { formatProfileSummary } from './helpers/inspectFormatter.helper';
import { DatasetSwitch } from './datasetSwitch.service';
import { untracedNumbers } from './helpers/numberAudit.helper';
import type { ChartRef, DatasetSettings, DatasetSummary, DatasetTurnInput, IngestRequest } from './interfaces/datasetService.interface';
import type { DatasetSkillSource, DatasetToolFactory, DatasetTurns, PreparedDatasetTurn } from './interfaces/datasetTurn.interface';

/**
 * Datasets in a conversation (02 §4 + "hold context", user request 29/11): a dataset attached once stays
 * available in every later turn of the same conversation — chat (server-side conversation id) and Canvas
 * (`canvas-<account>-<conversation>`) — through the R2 conversation index, with no Neon query (AC9).
 * Each turn gets the profile summaries + the per-turn dataset tools; `/inspect` is answered from the
 * cached report without a model (Q5, AC4).
 */
export class DatasetTurnService implements DatasetTurns {
  constructor(
    private readonly ingestService: DatasetIngestService,
    private readonly queries: DatasetQueryService,
    private readonly createTools: DatasetToolFactory,
    private readonly skills: DatasetSkillSource,
    private readonly settings: DatasetSettings,
    private readonly switcher: DatasetSwitch = new DatasetSwitch(true, null),
  ) {}

  get maxPerRequest(): number {
    return this.settings.maxPerRequest;
  }

  ingest(request: IngestRequest): Promise<DatasetSummary> {
    return this.ingestService.ingest(request);
  }

  chart(datasetId: string, chartId: string): Promise<Buffer | null> {
    return this.queries.chart(datasetId, chartId);
  }

  async prepare(input: DatasetTurnInput): Promise<PreparedDatasetTurn | null> {
    // Switched off on the monitoring: plain turns (like DATASET_ENABLED=false); commands get one line why.
    if (!this.switcher.active) return input.task ? this.direct(input.task, [], DATASET_ANSWER.switchedOff, []) : null;
    const manifests = await this.datasetsOf(input);
    if (manifests.length === 0) {
      if (!input.task) return null;
      return this.direct(input.task, [], DATASET_ANSWER.noDataset, []);
    }
    const datasets = manifests.map((m) => summarize(m, false));
    if (input.task === DatasetTask.INSPECT) {
      const reports = await Promise.all(manifests.map((m) => this.queries.inspect(m.id)));
      const charts = manifests.flatMap((m) => m.inspectCharts.map((chartId, i) => ({ datasetId: m.id, chartId, title: `${m.sourceName} — histogram ${i + 1}` })));
      return this.direct(input.task, datasets, reports.join('\n\n---\n\n'), charts);
    }
    const summaries = await Promise.all(manifests.map(async (m) => formatProfileSummary(m, await this.queries.profile(m.id), SUMMARY_MAX_COLUMNS)));
    const skillIds = [DATASET_SKILL_IDS.context, ...(input.task === DatasetTask.EDA || input.task === DatasetTask.MODEL ? [DATASET_SKILL_IDS[input.task]] : [])];
    const skills = skillIds.map((id) => this.skills?.(id) ?? null);
    if (skills.some((s) => s === null)) logger.warn(`${DATASET_LOG_TAG} prompt registry has no ${skillIds.filter((_, i) => skills[i] === null).join(', ')} — dataset turn without its skill text`);
    const style = input.task === DatasetTask.MODEL ? `\nmodel_style: ${input.modelStyle ?? 'none'}` : '';
    const contextBlock = [
      ...skills.filter((s): s is string => !!s),
      `<datasets>\n${summaries.join('\n\n')}\n</datasets>${style}`,
    ].join('\n\n');
    const { tools, session } = this.createTools(manifests.map((m) => m.id), this.settings.maxChartsPerAnswer);
    return {
      datasets, ...(input.task ? { task: input.task } : {}), directCharts: [], contextBlock, tools, forceAgent: true,
      charts: () => [...session.charts],
      finish: ({ answerText, label }) => {
        const missing = untracedNumbers(answerText, session.outputs);
        if (missing.length) logger.warn(`${DATASET_LOG_TAG} ${label} ${missing.length} number(s) not found in any dataset tool output: ${missing.slice(0, 10).join(', ')}`);
      },
    };
  }

  private direct(task: DatasetTask, datasets: DatasetSummary[], text: string, charts: ChartRef[]): PreparedDatasetTurn {
    return { datasets, task, directAnswer: text, directCharts: charts, contextBlock: '', tools: [], forceAgent: false, charts: () => [], finish: () => undefined };
  }

  /** Explicit ids first (this turn's uploads), then the conversation's datasets, newest first, ≤ DATASET_MAX_PER_REQUEST. */
  private async datasetsOf(input: DatasetTurnInput): Promise<DatasetManifest[]> {
    const ids: string[] = [];
    for (const id of input.datasetIds ?? []) if (isDatasetId(id) && !ids.includes(id)) ids.push(id);
    if (input.conversationKey && isConversationKey(input.conversationKey)) {
      try {
        const entries = await this.ingestService.conversationDatasets(input.conversationKey);
        for (const entry of [...entries].reverse()) if (!ids.includes(entry.datasetId)) ids.push(entry.datasetId);
      } catch (err) {
        logger.warn(`${DATASET_LOG_TAG} conversation index unavailable (${errorMessage(err)}) — using only this turn's datasets`);
      }
    }
    const manifests: DatasetManifest[] = [];
    for (const id of ids.slice(0, this.settings.maxPerRequest * 2)) {
      try {
        const manifest = await this.queries.manifest(id);
        if (input.conversationKey && isConversationKey(input.conversationKey) && !manifest.conversations.includes(input.conversationKey)) {
          await this.ingestService.attach(manifest, input.conversationKey);
        }
        manifests.push(manifest);
      } catch (err) {
        logger.info(`${DATASET_LOG_TAG} ${id} skipped: ${errorMessage(err)}`);
      }
      if (manifests.length >= this.settings.maxPerRequest) break;
    }
    return manifests;
  }
}
