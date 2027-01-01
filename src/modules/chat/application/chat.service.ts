import { ServiceDisabledError, UpstreamError, errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { attempt } from '../../../shared/resilience/attempt';
import { AnswerMode, type Answerer, type AnswerResult } from '../../agent/domain';
import { EssayRequestMode, EssayTrigger, detectEssayQuestion, type EssayDetails, type EssayRequestOptions } from '../../essay';
import { AttemptOutcome, UnsupportedModelError, perProvider, type AnswerStream, type ModelCatalog } from '../../ai';
import { stripTrailingReferences } from '../../retrieval/application/citationPrompt.builder';
import { fencePlantUmlBlocks } from '../../../shared/text';
import { WORKSPACE_ANSWER_MODEL } from './constants/directAnswer.constants';
import { buildAnswerSources } from './helpers/chatSources.helper';
import { tokenUsage } from './helpers/chatTokens.helper';
import { datasetAttachments } from './helpers/chatAttachments.helper';
import { ChatServiceOptions, ChatStatus, ChatQuestion, ChatAnswer } from './interfaces/chat.interface';
import { DATASET_INSPECT_MODEL, type PreparedDatasetTurn } from '../../dataset';
import { runSkill } from './helpers/skillRouter.helper';

/**
 * Direct chat for clients that talk to the backend over HTTP instead of a
 * Canvas conversation. Same answer pipeline (RAG, model fallback, agent mode)
 * as the conversation poller; nothing is written to Canvas or the state file.
 */
export class ChatService {
  private sequence = 0;

  constructor(
    private readonly answers: Answerer,
    private readonly catalog: ModelCatalog,
    private readonly options: ChatServiceOptions,
  ) {}

  status(): ChatStatus {
    this.ensureEnabled();
    return {
      agentEnabled: this.options.agentEnabled,
      conversations: !!this.options.turns,
      providers: perProvider(this.options.isProviderConfigured),
      defaultModels: perProvider((provider) => this.catalog.defaultModel(provider)),
      models: perProvider((provider) => this.catalog.allowedModels(provider)),
      datasets: {
        enabled: !!this.options.datasets,
        maxBytes: this.options.datasetMaxBytes ?? 0,
        maxPerRequest: this.options.datasets?.maxPerRequest ?? 0,
      },
    };
  }

  /** Same model rules as a Canvas [CFH:REQUEST]; any AI failure becomes an UpstreamError (HTTP 502). */
  /** With `stream`, single-shot answers are reported chunk by chunk (agent mode still answers at the end). */
  /**
   * With the conversation store: 1 DB read before (context), 1 DB transaction after (the turn);
   * a store failure never fails the answer.
   */
  async ask(question: ChatQuestion, stream?: AnswerStream): Promise<ChatAnswer> {
    this.ensureEnabled();
    const { provider, requestedModel, mode } = question;
    const model = this.catalog.resolve(provider, requestedModel);
    if (requestedModel !== undefined && !this.catalog.isAllowed(provider, model)) {
      throw new UnsupportedModelError(provider, model, this.catalog.allowedModels(provider));
    }

    const label = `chat-api-${Date.now()}-${++this.sequence}`;
    const started = Date.now();
    let ttftMs: number | undefined;
    const timedStream: AnswerStream | undefined = stream && {
      ...stream,
      delta: (text) => {
        ttftMs ??= Date.now() - started;
        stream.delta(text);
      },
    };

    // Skill routing (planning-31122026-covestro-interview-skill): short-circuit to PromptedAgentService.
    if (question.skill && this.options.prompted && this.options.skills) {
      const skillAnswer = await runSkill({
        skill: question.skill, provider, model, content: question.content, label,
        prompted: this.options.prompted, skills: this.options.skills,
        ...(timedStream ? { stream: timedStream } : {}),
      });
      if (skillAnswer) {
        const durationMs = Date.now() - started;
        const usage = skillAnswer.agent?.usage;
        const result = {
          ...skillAnswer,
          text: fencePlantUmlBlocks(stripTrailingReferences(skillAnswer.text)),
          timings: {
            ...(ttftMs !== undefined ? { ttftMs } : {}),
            totalMs: durationMs,
            attempts: [{ model: skillAnswer.model, outcome: AttemptOutcome.OK, ms: durationMs }],
            ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
          },
        };
        const sources = buildAnswerSources(result);
        logger.info(`[chat-api] ${label} skill:${question.skill} answered with ${provider}/${result.model} in ${durationMs}ms${ttftMs !== undefined ? `, ttft ${ttftMs}ms` : ''}`);
        return { question, model, answer: result, durationMs, sources };
      }
      logger.info(`[chat-api] ${label} skill:${question.skill} not handled — falling through to normal path`);
    }

    // Essay Mode is decided before the turn opens: its aux session then serves the artifact resolver AND the
    // essay analysis, so an essay costs at most one aux call before writing.
    const essayOptions = this.essayOptionsFor(question);
    const essayAux = essayOptions ? this.options.essayAux?.({ imageCount: question.content.imageBuffers.length }) ?? null : null;
    const turn = this.options.turns
      ? await this.options.turns.begin({
          conversationId: question.conversationId,
          question: question.content.textContent,
          images: question.content.imageBuffers,
          clientHistory: question.content.history ?? [],
          ...(question.refArtifactIds?.length ? { refArtifactIds: question.refArtifactIds } : {}),
          ...(essayAux ? { auxResolver: essayAux } : {}),
          ...(question.contextMode ? { contextMode: question.contextMode } : {}),
          ...(question.replyToMessageId ? { replyToMessageId: question.replyToMessageId } : {}),
        })
      : null;
    // Provider prompt-cache routing (OpenAI prompt_cache_key): one key per conversation.
    const cacheKey = turn?.conversationId ?? question.conversationId;
    // planning-29112026-tabular-ingest-eda: this question's datasets + the conversation's earlier ones (hold context).
    const datasets = essayOptions ? null : await this.prepareDatasets(question, cacheKey, label);
    const baseContent = turn?.content ?? question.content;
    const content = datasets?.contextBlock
      ? { ...baseContent, textContent: [baseContent.textContent, datasets.contextBlock].filter(Boolean).join('\n\n') }
      : baseContent;
    const answerMode = datasets?.forceAgent ? AnswerMode.AGENT : mode;
    const extraTools = [...(turn?.agentTools ?? []), ...(datasets?.tools ?? [])];

    const essay = essayOptions ? this.options.essay! : null;
    // A workspace command (context v2 — 07 I9) or `/inspect` (no LLM, Q5) has its answer already: no model call.
    const direct = turn?.directAnswer ?? datasets?.directAnswer;
    const directModel = turn?.directAnswer !== undefined ? WORKSPACE_ANSWER_MODEL : DATASET_INSPECT_MODEL;
    if (direct !== undefined) timedStream?.delta(direct);
    // Essay Mode (15): its own pipeline instead of the answerer; agent mode is never combined with it.
    const answer = direct !== undefined
      ? { ok: true as const, value: { text: direct, model: directModel, attempts: 0, contexts: [], mode: AnswerMode.SINGLE_SHOT } as AnswerResult & { essay?: EssayDetails } }
      : essay && essayOptions
      ? await attempt(() => essay.write({
        provider, model, content, label, options: essayOptions, stream: timedStream,
        ...(cacheKey ? { cacheKey } : {}),
        ...(essayAux ? { sharedAnalysis: essayAux } : {}),
      })
        .then((written): AnswerResult & { essay: EssayDetails } => ({ ...written, mode: AnswerMode.SINGLE_SHOT })))
      : await attempt((): Promise<AnswerResult & { essay?: EssayDetails }> => this.answers.answer({
        provider, model, content, label, mode: answerMode, stream: timedStream,
        ...(cacheKey ? { cacheKey } : {}),
        ...(extraTools.length ? { extraTools } : {}),
      }));
    if (!answer.ok) {
      logger.warn(`[chat-api] ${label} failed for ${provider}/${model}: ${errorMessage(answer.error)}`);
      throw new UpstreamError(`AI request failed: ${errorMessage(answer.error)}`, undefined, { cause: answer.error });
    }
    const durationMs = Date.now() - started;
    // The prompt no longer asks for `## References` (sources are listed by the client); drop one the model still wrote.
    const { essay: essayDetails, ...answered } = answer.value;
    // Bare `@startuml … @enduml` → ```plantuml fence (essay path too) so clients render it; idempotent.
    const result = { ...answered, text: fencePlantUmlBlocks(stripTrailingReferences(answered.text)) };
    const answeredMode = essayDetails ? EssayRequestMode.ESSAY : answer.value.mode ?? answerMode;
    if (datasets && direct === undefined) datasets.finish({ answerText: result.text, label });
    const charts = datasets ? [...datasets.directCharts, ...datasets.charts()] : [];
    const sources = buildAnswerSources(result);
    logger.info(`[chat-api] ${label} answered with ${provider}/${answer.value.model} (${answeredMode}) in ${durationMs}ms${ttftMs !== undefined ? `, ttft ${ttftMs}ms` : ''}`);

    const userAttachments = datasetAttachments(question.datasetIds, datasets?.datasets);
    const conversation = turn
      ? await turn.finish({
          text: result.text,
          provider,
          model: answer.value.model,
          mode: answeredMode,
          durationMs,
          ttftMs,
          sources: result.contexts ?? [],
          ...tokenUsage(result),
          ...(userAttachments.length ? { userAttachments } : {}),
        })
      : undefined;
    return {
      question, model, answer: result, durationMs, sources, ...(conversation ? { conversation } : {}), ...(essayDetails ? { essay: essayDetails } : {}),
      ...(datasets?.datasets.length ? { datasets: datasets.datasets } : {}), ...(charts.length ? { charts } : {}),
    };
  }

  /** Null = no dataset involved (or the dataset store failed): the question is answered exactly as before. */
  private async prepareDatasets(question: ChatQuestion, conversationKey: string | undefined, label: string): Promise<PreparedDatasetTurn | null> {
    const datasets = this.options.datasets;
    if (!datasets) {
      if (question.datasetTask || question.datasetIds?.length) logger.info(`[chat-api] ${label} dataset request but DATASET_ENABLED=false — answering normally`);
      return null;
    }
    const prepared = await attempt(() => datasets.prepare({
      question: question.content.textContent,
      ...(conversationKey ? { conversationKey } : {}),
      ...(question.datasetIds?.length ? { datasetIds: question.datasetIds } : {}),
      ...(question.datasetTask ? { task: question.datasetTask } : {}),
      ...(question.modelStyle ? { modelStyle: question.modelStyle } : {}),
    }));
    if (!prepared.ok) {
      logger.warn(`[chat-api] ${label} datasets unavailable (${errorMessage(prepared.error)}) — answering without them`);
      return null;
    }
    return prepared.value;
  }

  /** Explicit `/essay` / `mode: "essay"`, or (ESSAY_MODE_ENABLED) the conservative detector; null without the essay pipeline. */
  private essayOptionsFor(question: ChatQuestion): EssayRequestOptions | null {
    const essay = this.options.essay;
    if (!essay) {
      if (question.essay) logger.info('[chat-api] essay requested but Essay Mode is unavailable (no retrieval) — answering normally');
      return null;
    }
    if (question.essay) return question.essay;
    return essay.autoDetect && detectEssayQuestion(question.content.textContent) ? { trigger: EssayTrigger.AUTO, strict: false } : null;
  }

  /** The API spends AI credits, so without CHAT_API_TOKEN it fails closed (HTTP 503) before reading the request. */
  ensureEnabled(): void {
    if (!this.options.enabled) throw new ServiceDisabledError('Chat API disabled: set CHAT_API_TOKEN on the server');
  }
}
