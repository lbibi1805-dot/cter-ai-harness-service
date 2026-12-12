import { ForbiddenError, ServiceDisabledError, UpstreamError } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import type { PromptImage } from '../../ai/domain/interfaces/promptContent.interface';
import { checkAnswers, checkCompleteness, type CompleteQuestion, type SkippedQuestion } from '../domain';
import { QUIZ_ANSWER_STEP, QUIZ_PURPOSE, QUIZ_READ_STEP } from './constants/quizService.constants';
import { QUIZ_AGENT_SYSTEM_PROMPT, QUIZ_EXTRACT_SYSTEM_PROMPT, QUIZ_SINGLE_SHOT_SYSTEM_PROMPT } from './constants/quizPrompts.constants';
import { QuizAnswerMode, QuizOutcome } from './enums/quizAnswer.enums';
import { parseExtraction, parseProposedAnswers } from './helpers/quizParse.helper';
import type { FoundAnswers, QuizAnswerOptions, QuizAnswerRequest, QuizAnswerResult, QuizServiceDeps, QuizServiceSettings, QuizTrace } from './interfaces/quizAnswer.interface';
import { QuizPromptBuilder } from './quizPrompt.builder';

/**
 * Quiz Answer Agent (planning-07122026-quiz-answer-agent 02 §4): ① read the images (one model call, no tools)
 * → completeness gate G1–G6 (code) → ② agentic RAG on the complete questions only (single-shot fallback)
 * → ③ answer check (code). Nothing is stored; capture photos cost one R2 GET each, inline images none.
 * Every result carries a `trace` of the stages (04-trace-view); the HTTP layer sends it only on `?trace=1` + ADMIN_TOKEN.
 */
export class QuizAnswerService {
  private readonly prompts = new QuizPromptBuilder();
  private readonly now: () => number;

  constructor(
    private readonly settings: QuizServiceSettings,
    private readonly deps: QuizServiceDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  ensureEnabled(): void {
    if (!this.settings.enabled) throw new ServiceDisabledError('Quiz API disabled: set CHAT_API_TOKEN on the server');
  }

  async answer(request: QuizAnswerRequest, options: QuizAnswerOptions = { trace: false, admin: false }): Promise<QuizAnswerResult> {
    this.ensureEnabled();
    if (options.trace && !options.admin) throw new ForbiddenError('Quiz trace needs ADMIN_TOKEN (set on the server and sent as the Bearer token)');
    if (!this.settings.aiConfigured) throw new ServiceDisabledError('Quiz API: no key configured for the agent model (OPENAI_API_KEY or OPENROUTER_API_KEY)');
    const startedAt = this.now();
    const label = `${QUIZ_PURPOSE}-${startedAt}`;
    const images = [...request.images, ...(await this.readCaptures(request))];

    const readAt = this.now();
    const read = await this.deps.model.ask({
      systemPrompt: QUIZ_EXTRACT_SYSTEM_PROMPT,
      text: this.prompts.extractText(images.length, request.question),
      images,
      label: `${label}-${QUIZ_READ_STEP}`,
    });
    const extracted = parseExtraction(read);
    if (!extracted) throw new UpstreamError('Quiz: the image reading step did not return JSON');
    const gate = checkCompleteness(extracted);
    const trace: QuizTrace = {
      totalMs: 0,
      read: { ms: this.now() - readAt, rawText: read, questions: extracted },
      gate: { complete: gate.complete, skipped: gate.skipped },
      answer: null,
      check: null,
    };
    if (gate.complete.length === 0) return this.incomplete(label, extracted.length, gate.skipped, null, this.finish(trace, startedAt));

    const answerAt = this.now();
    const found = await this.findAnswers(gate.complete, images, request.question, label);
    trace.answer = { ms: this.now() - answerAt, mode: found.mode, rawText: found.text, toolCalls: found.toolCalls, searchCalls: found.searchCalls, sources: found.sources, steps: found.steps };
    const checked = checkAnswers(gate.complete, parseProposedAnswers(found.text));
    trace.check = { answers: checked.answers, skipped: checked.skipped };
    const skipped = [...gate.skipped, ...checked.skipped];
    if (checked.answers.length === 0) return this.incomplete(label, extracted.length, skipped, found.mode, this.finish(trace, startedAt));
    logger.info(`[quiz] ${label} — ${extracted.length} question(s) read, ${checked.answers.length} answered, ${skipped.length} skipped, mode ${found.mode}`);
    return { outcome: QuizOutcome.ANSWERED, answers: checked.answers, skipped, mode: found.mode, trace: this.finish(trace, startedAt) };
  }

  /** Capture photos in request order, after the inline images; 503 when the capture module is off. */
  private async readCaptures(request: QuizAnswerRequest): Promise<PromptImage[]> {
    if (request.captures.length === 0) return [];
    const source = this.deps.images;
    if (!source) throw new ServiceDisabledError('Quiz API: captures need the capture module (CAPTURE_API_KEY)');
    return Promise.all(request.captures.map((ref) => source.read(ref)));
  }

  /** Stage ②: the agent with the vault tools; when it cannot run or fails, the same model answers without tools. */
  private async findAnswers(questions: CompleteQuestion[], images: PromptImage[], context: string | undefined, label: string): Promise<FoundAnswers> {
    const text = this.prompts.answerText(questions, context);
    const call = { text, images, label: `${label}-${QUIZ_ANSWER_STEP}` };
    const agent = await this.deps.agent.run({ ...call, systemPrompt: QUIZ_AGENT_SYSTEM_PROMPT });
    if (agent) {
      logger.info(`[quiz] ${label} — agent: ${agent.toolCalls} tool call(s), ${agent.searchCalls} search_vault, sources: ${agent.sources.join(', ') || 'none'}`);
      return { text: agent.text, mode: QuizAnswerMode.AGENT, toolCalls: agent.toolCalls, searchCalls: agent.searchCalls, sources: agent.sources, steps: agent.steps };
    }
    logger.warn(`[quiz] ${label} — agent unavailable, answering single-shot (no vault lookup)`);
    const reply = await this.deps.model.ask({ ...call, systemPrompt: QUIZ_SINGLE_SHOT_SYSTEM_PROMPT });
    return { text: reply, mode: QuizAnswerMode.SINGLE_SHOT, toolCalls: 0, searchCalls: 0, sources: [], steps: [] };
  }

  private incomplete(label: string, read: number, skipped: SkippedQuestion[], mode: QuizAnswerMode | null, trace: QuizTrace): QuizAnswerResult {
    logger.info(`[quiz] ${label} — ${read} question(s) read, none answered, ${skipped.length} skipped`);
    return { outcome: QuizOutcome.INCOMPLETE, skipped, mode, trace };
  }

  private finish(trace: QuizTrace, startedAt: number): QuizTrace {
    return { ...trace, totalMs: this.now() - startedAt };
  }
}
