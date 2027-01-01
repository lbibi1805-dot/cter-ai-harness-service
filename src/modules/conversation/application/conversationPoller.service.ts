import type { CanvasAccountConfig } from '../../../shared/canvas/interfaces/canvasAccount.interface';
import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { attempt } from '../../../shared/resilience/attempt';
import type { StateManager } from '../../../shared/state/processingStateStore';
import { AnswerMode, type AnswerResult, type Answerer } from '../../agent/domain';
import type { PreparedChatTurn } from '../../chat';
import { ConversationRole, normalizeHistory, type AIProvider, type ModelCatalog, type PromptContent, type PromptImage } from '../../ai';
import { KEEP_CURSOR, PollJobName, type PollJob, type PollJobResult } from '../../polling/domain';
import type { ConversationGateway } from '../domain/interfaces/canvasConversation.port';
import {
  DEFAULT_IMAGE_MIME,
  IMAGE_MIME_PREFIX,
  IMAGE_PNG_MIME,
  MAX_CONV_PER_ROUND,
  SETTINGS_CACHE_TTL_MS,
  SETTINGS_CONVERSATION_MARKER,
  UNKNOWN_PROVIDER,
} from '../domain/constants/conversation.constants';
import { ConversationReplyStatus } from '../domain/enums/conversation.enums';
import { buildReply } from '../domain/conversationMessage';
import { answeredTurnsBefore, buildConvStateKey, findPendingRequests } from '../domain/pendingRequests';
import { CANVAS_WORKSPACE_MODEL } from '../domain/constants/conversation.constants';
import { canvasConversationUuid, toTurnOutcome } from './helpers/canvasContext.helper';
import { DATASET_INSPECT_MODEL, DatasetRejectedError, parseDatasetCommand, parseDatasetTask } from '../../dataset';
import type { ChartRef, DatasetTurnInput, PreparedDatasetTurn } from '../../dataset';
import { ConversationMessage } from '../domain/interfaces/conversationMessage.interface';
import { CachedSettings, ConversationPollerDeps, RequestTask } from './interfaces/conversationPoller.interface';
import { ProcessingStatus } from '../../../shared/state/enums/processingRecord.enums';
import { runSkill } from '../../chat/application/helpers/skillRouter.helper';

/**
 * Extension chat: polls the active Canvas conversation for [CFH:REQUEST]
 * messages without a matching [CFH:REPLY] and answers each with a text reply.
 */
export class ConversationPoller implements PollJob {
  readonly name = PollJobName.CONVERSATION;
  private readonly settingsCache = new Map<number, CachedSettings>();
  private readonly now: () => number;

  constructor(
    private readonly catalog: ModelCatalog,
    private readonly state: StateManager,
    private readonly answers: Answerer,
    private readonly deps: ConversationPollerDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  /** Conversations are matched REQUEST↔REPLY in full every time, so no cursor is needed. */
  async run(account: CanvasAccountConfig): Promise<PollJobResult> {
    await this.pollAccountConversations(account);
    return KEEP_CURSOR;
  }

  async pollAccountConversations(account: CanvasAccountConfig): Promise<void> {
    const started = Date.now();
    const client = this.deps.createClient(account);

    const settingsConversationId = await this.findSettingsConversation(account, client);
    if (settingsConversationId === null) return;
    const activeConversationId = await this.readActiveConversation(account, client, settingsConversationId);
    if (activeConversationId === null) return;

    const messages = await attempt(() => client.listMessages(activeConversationId));
    if (!messages.ok) {
      logger.warn(`[conv] account #${account.index} list messages failed: ${errorMessage(messages.error)}`);
      return;
    }
    const pending = findPendingRequests(messages.value).slice(0, MAX_CONV_PER_ROUND);
    if (pending.length === 0) {
      logger.info(`[conv] account #${account.index} conv ${activeConversationId} — no pending requests`);
      return;
    }

    let answered = 0;
    for (const request of pending) {
      const key = buildConvStateKey(account.index, activeConversationId, request.message.id);
      if (await this.processOne({ request, conversationId: activeConversationId, account, client, key, messages: messages.value })) answered++;
    }
    logger.info(`[conv] account #${account.index} conv ${activeConversationId} — answered ${answered}/${pending.length} in ${Date.now() - started}ms`);
  }

  private async findSettingsConversation(account: CanvasAccountConfig, client: ConversationGateway): Promise<number | null> {
    const cached = this.settingsCache.get(account.index);
    if (cached && cached.expiresAt > this.now()) return cached.conversationId;

    const matches = await attempt(() => client.listSettingsConversations(SETTINGS_CONVERSATION_MARKER));
    if (!matches.ok) {
      logger.warn(`[conv] account #${account.index} settings discovery failed: ${errorMessage(matches.error)}`);
      return null;
    }
    const [newest] = matches.value;
    if (!newest) {
      this.settingsCache.delete(account.index);
      logger.info(`[conv] account #${account.index} no settings conversation — skipping`);
      return null;
    }
    this.settingsCache.set(account.index, { conversationId: newest.id, expiresAt: this.now() + SETTINGS_CACHE_TTL_MS });
    return newest.id;
  }

  /** A failed read forgets the cached settings conversation (it may have been deleted). */
  private async readActiveConversation(account: CanvasAccountConfig, client: ConversationGateway, settingsConversationId: number): Promise<number | null> {
    const settings = await attempt(() => client.readSettings(settingsConversationId));
    if (!settings.ok) {
      this.settingsCache.delete(account.index);
      logger.warn(`[conv] account #${account.index} read settings failed: ${errorMessage(settings.error)}`);
      return null;
    }
    if (settings.value.sawSystemPrompt) logger.info('[conv] system_prompt setting present — ignored (phase 1), using config.systemPrompt');
    if (!settings.value.activeConversationId) {
      logger.info(`[conv] account #${account.index} no active_conversation_id set — skipping`);
      return null;
    }
    return settings.value.activeConversationId;
  }

  /**
   * True when the message reached a terminal state (replied, or marked failed
   * after an invalid-format reply). False on a transient failure: the record
   * stays PROCESSING so the stale reset retries it later.
   */
  private async processOne(task: RequestTask): Promise<boolean> {
    const { key, account } = task;
    if (this.state.isProcessed(key, key)) {
      logger.info(`[conv] skip ${key} (in-state)`);
      return false;
    }
    this.record(key, account, ProcessingStatus.PROCESSING, 0);

    const handled = await attempt(() => this.answerRequest(task));
    if (!handled.ok) logger.warn(`[conv] ${key} transient failure, will retry next round: ${errorMessage(handled.error)}`);
    return handled.ok;
  }

  private async answerRequest(task: RequestTask): Promise<void> {
    const { request, key } = task;
    if (!request.valid) {
      return this.rejectRequest(task, request.provider || UNKNOWN_PROVIDER, request.model ?? '', request.invalidReason ?? 'Invalid request format.');
    }

    const provider = request.provider as AIProvider;
    const model = this.catalog.resolve(provider, request.model);
    if (request.model !== undefined && !this.catalog.isAllowed(provider, model)) {
      const allowed = this.catalog.allowedModels(provider).join(', ');
      logger.info(`[conv] ${key} invalid model ${provider}/${model}`);
      return this.rejectRequest(task, provider, model, `Model \`${model}\` is not supported for provider **${provider}**. Allowed: ${allowed}`);
    }

    // planning-29112026-tabular-ingest-eda: `/inspect|/eda|/model` or header `task:`; stripped from the question.
    const command = this.deps.datasets ? parseDatasetCommand(request.question) : null;
    const question = command ? command.question : request.question;
    // Same key as the server-side conversation (UUID v5 of the Canvas conversation): datasets stay with it.
    const datasetKey = canvasConversationUuid(task.account.index, task.conversationId);
    const { content, datasetIds } = await this.buildContent(request.message, question, task.client, datasetKey);
    const datasets = await this.prepareDatasets(task, { datasetIds, question, conversationKey: datasetKey, task: command?.task ?? parseDatasetTask(request.task), modelStyle: command?.modelStyle });
    const started = this.now();

    // Skill routing (planning-31122026-covestro-interview-skill): short-circuit to PromptedAgentService.
    if (request.skill && this.deps.prompted && this.deps.skills) {
      const skillAnswer = await runSkill({
        skill: request.skill, provider, model, content, label: key,
        prompted: this.deps.prompted, skills: this.deps.skills,
      });
      if (skillAnswer) {
        const reply = buildReply({
          requestId: request.message.id, status: ConversationReplyStatus.DONE,
          provider, model: skillAnswer.model, content: skillAnswer.text, mode: skillAnswer.mode,
        });
        await task.client.addReply(task.conversationId, reply);
        this.record(key, task.account, ProcessingStatus.DONE, 0);
        logger.info(`[conv] ${key} skill:${request.skill} answered with ${provider}/${skillAnswer.model}`);
        return;
      }
      logger.info(`[conv] ${key} skill:${request.skill} not handled — falling through to normal path`);
    }

    // Context engineering v2 on Canvas (08): the same server-side memory as /api/chat; entry stays the Canvas poll.
    const turn = await this.beginTurn(task, content);
    const direct = turn?.directAnswer ?? datasets?.directAnswer;
    const answerContent = turn?.content ?? content;
    const tools = [...(turn?.agentTools ?? []), ...(datasets?.tools ?? [])];
    // AI and reply-post failures throw: the record stays PROCESSING and is retried later.
    const answer: AnswerResult = direct !== undefined
      ? { text: direct, model: turn?.directAnswer !== undefined ? CANVAS_WORKSPACE_MODEL : DATASET_INSPECT_MODEL, attempts: 1, contexts: [], mode: AnswerMode.SINGLE_SHOT }
      : await this.answers.answer({
        provider, model, label: key,
        // A dataset turn answers with the profile summaries + dataset tools (agent mode, single-shot fallback).
        content: datasets?.contextBlock ? { ...answerContent, textContent: [answerContent.textContent, datasets.contextBlock].filter(Boolean).join('\n\n') } : answerContent,
        mode: datasets?.forceAgent ? AnswerMode.AGENT : request.mode,
        ...(this.deps.deadlineMs !== undefined ? { deadlineAt: this.now() + this.deps.deadlineMs } : {}),
        ...(turn ? { cacheKey: turn.conversationId } : {}),
        ...(tools.length ? { extraTools: tools } : {}),
      });
    if (datasets && direct === undefined) datasets.finish({ answerText: answer.text, label: key });
    const attachmentIds = datasets ? await this.uploadCharts(task, [...datasets.directCharts, ...datasets.charts()]) : [];
    const reply = buildReply({
      requestId: request.message.id,
      status: ConversationReplyStatus.DONE,
      provider,
      model: answer.model,
      content: answer.text,
      mode: answer.mode,
    });
    if (attachmentIds.length) await task.client.addReply(task.conversationId, reply, attachmentIds);
    else await task.client.addReply(task.conversationId, reply);
    // The reply is on Canvas: record the turn (a failed write is logged, never re-answers the request).
    if (turn) {
      const recorded = await attempt(() => turn.finish(toTurnOutcome(answer, provider, this.now() - started)));
      if (!recorded.ok) logger.warn(`[conv] ${key} reply posted but the turn was not recorded: ${errorMessage(recorded.error)}`);
    }
    this.record(key, task.account, ProcessingStatus.DONE, answer.attempts - 1);
    logger.info(`[conv] ${key} answered with ${provider}/${answer.model}${turn ? ` (context ${turn.conversationId.slice(0, 8)})` : ''}`);
  }

  /**
   * Opens the server-side turn of this Canvas conversation (CANVAS_CONTEXT_ENABLED + conversation store). Its first
   * turn is seeded with the question/answer pairs already on Canvas. Null = answer as before (stateless): the feature
   * is off, or the store failed / the conversation was deleted on the server — a Canvas request is never lost to it.
   */
  private async beginTurn(task: RequestTask, content: PromptContent): Promise<PreparedChatTurn | null> {
    const turns = this.deps.turns;
    if (!turns) return null;
    const prepared = await attempt(() => turns.begin({
      conversationId: canvasConversationUuid(task.account.index, task.conversationId),
      question: content.textContent,
      images: content.imageBuffers,
      clientHistory: normalizeHistory(answeredTurnsBefore(task.messages, task.request.message.id).flatMap((t) => [
        { role: ConversationRole.USER, text: t.question },
        { role: ConversationRole.ASSISTANT, text: t.answer },
      ])),
    }));
    if (!prepared.ok) {
      logger.warn(`[conv] ${task.key} server-side context unavailable (${errorMessage(prepared.error)}) — answering without it`);
      return null;
    }
    return prepared.value;
  }

  /** Terminal validation failure: reply with the error and mark the request failed. */
  private async rejectRequest(task: RequestTask, provider: string, model: string, reason: string): Promise<void> {
    await task.client.addReply(task.conversationId, buildReply({
      requestId: task.request.message.id,
      status: ConversationReplyStatus.INVALID_FORMAT,
      provider,
      model,
      content: `**ERROR:** ${reason}`,
    }));
    this.record(task.key, task.account, ProcessingStatus.FAILED, 0, reason);
  }

  /**
   * Image attachments go to the model; table data (CSV, Excel, JSON, Parquet…, DATASET_ENABLED) becomes a dataset
   * linked to this conversation; other files become a text note. A failed download / ingest never fails the request.
   */
  private async buildContent(message: ConversationMessage, question: string, client: ConversationGateway, datasetKey: string): Promise<{ content: PromptContent; datasetIds: string[] }> {
    const imageBuffers: PromptImage[] = [];
    const notes: string[] = [];
    const datasetIds: string[] = [];
    const datasets = this.deps.datasets;
    for (const attachment of message.attachments) {
      const download = await attempt(() => client.downloadAttachment(attachment.url));
      if (!download.ok) {
        notes.push(`[attachment ${attachment.filename} unavailable: ${errorMessage(download.error)}]`);
        continue;
      }
      if ((attachment.contentType ?? '').startsWith(IMAGE_MIME_PREFIX)) {
        imageBuffers.push({ data: download.value, mimeType: attachment.contentType ?? DEFAULT_IMAGE_MIME });
        continue;
      }
      if (!datasets) {
        notes.push(`[attachment: ${attachment.filename}]`);
        continue;
      }
      const ingested = await attempt(() => datasets.ingest({ bytes: download.value, fileName: attachment.filename, conversationKey: datasetKey }));
      if (ingested.ok) {
        datasetIds.push(ingested.value.id);
        notes.push(`[dataset ${ingested.value.id}: ${attachment.filename} · ${ingested.value.tables.length} bảng · ${ingested.value.totalRows} dòng]`);
      } else if (ingested.error instanceof DatasetRejectedError && !ingested.error.tabular) {
        notes.push(`[attachment: ${attachment.filename}]`);
      } else {
        const hint = ingested.error instanceof DatasetRejectedError && ingested.error.hint ? ` ${ingested.error.hint}` : '';
        logger.warn(`[conv] dataset ingest of ${attachment.filename} failed: ${errorMessage(ingested.error)}`);
        notes.push(`[attachment ${attachment.filename}: không đọc được dữ liệu bảng — ${errorMessage(ingested.error)}.${hint}]`);
      }
    }
    return { content: { textContent: [question, ...notes].filter(Boolean).join('\n'), imageBuffers }, datasetIds };
  }

  /** Datasets of this Canvas conversation (this message's + earlier ones: "hold context"); null = answer as before. */
  private async prepareDatasets(task: RequestTask, input: DatasetTurnInput): Promise<PreparedDatasetTurn | null> {
    const datasets = this.deps.datasets;
    if (!datasets) return null;
    const prepared = await attempt(() => datasets.prepare(input));
    if (!prepared.ok) {
      logger.warn(`[conv] ${task.key} datasets unavailable (${errorMessage(prepared.error)}) — answering without them`);
      return null;
    }
    return prepared.value;
  }

  /** Charts of a dataset answer → Canvas attachments of the reply (04 §2 "Kết quả dài"); failures only drop the image. */
  private async uploadCharts(task: RequestTask, charts: ChartRef[]): Promise<string[]> {
    const upload = task.client.uploadAttachment?.bind(task.client);
    if (!charts.length || !upload || !this.deps.datasets) return [];
    const ids: string[] = [];
    for (const chart of charts) {
      const uploaded = await attempt(async () => {
        const png = await this.deps.datasets!.chart(chart.datasetId, chart.chartId);
        if (!png) throw new Error('chart not found');
        return upload(`${chart.chartId}.png`, IMAGE_PNG_MIME, png);
      });
      if (uploaded.ok) ids.push(uploaded.value);
      else logger.warn(`[conv] ${task.key} chart ${chart.chartId} not attached: ${errorMessage(uploaded.error)}`);
    }
    return ids;
  }

  /** The state key doubles as the record's file name so a later "rename" check never drops it. */
  private record(key: string, account: CanvasAccountConfig, status: ProcessingStatus, retryCount: number, error?: string): void {
    this.state.setStatus({ fileId: key, fileName: key, accountIndex: account.index, status, retryCount, updatedAt: new Date().toISOString(), error });
  }
}
