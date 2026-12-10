import { ServiceDisabledError, UpstreamError } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import type { PromptImage } from '../../ai/domain/interfaces/promptContent.interface';
import { checkAnswers, checkCompleteness, type CompleteQuestion, type SkippedQuestion } from '../domain';
import { QUIZ_ANSWER_STEP, QUIZ_PURPOSE, QUIZ_READ_STEP } from './constants/quizService.constants';
import { QUIZ_AGENT_SYSTEM_PROMPT, QUIZ_EXTRACT_SYSTEM_PROMPT, QUIZ_SINGLE_SHOT_SYSTEM_PROMPT } from './constants/quizPrompts.constants';
import { QuizAnswerMode, QuizOutcome } from './enums/quizAnswer.enums';
import { parseExtraction, parseProposedAnswers } from './helpers/quizParse.helper';
import type { QuizAnswerRequest, QuizAnswerResult, QuizServiceDeps, QuizServiceSettings } from './interfaces/quizAnswer.interface';
import { QuizPromptBuilder } from './quizPrompt.builder';

/**
 * Quiz Answer Agent (planning-07122026-quiz-answer-agent 02 §4): ① read the images (one model call, no tools)
 * → completeness gate G1–G6 (code) → ② agentic RAG on the complete questions only (single-shot fallback)
 * → ③ answer check (code). Nothing is stored; capture photos cost one R2 GET each, inline images none.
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

  async answer(request: QuizAnswerRequest): Promise<QuizAnswerResult> {
    this.ensureEnabled();
    if (!this.settings.aiConfigured) throw new ServiceDisabledError('Quiz API: no key configured for the agent model (OPENAI_API_KEY or OPENROUTER_API_KEY)');
    const label = `${QUIZ_PURPOSE}-${this.now()}`;
    const images = [...request.images, ...(await this.readCaptures(request))];

    const read = await this.deps.model.ask({
      systemPrompt: QUIZ_EXTRACT_SYSTEM_PROMPT,
      text: this.prompts.extractText(images.length, request.question),
      images,
      label: `${label}-${QUIZ_READ_STEP}`,
    });
    const extracted = parseExtraction(read);
    if (!extracted) throw new UpstreamError('Quiz: the image reading step did not return JSON');
    const gate = checkCompleteness(extracted);
    if (gate.complete.length === 0) return this.incomplete(label, extracted.length, gate.skipped, null);

    const found = await this.findAnswers(gate.complete, images, request.question, label);
    const checked = checkAnswers(gate.complete, parseProposedAnswers(found.text));
    const skipped = [...gate.skipped, ...checked.skipped];
    if (checked.answers.length === 0) return this.incomplete(label, extracted.length, skipped, found.mode);
    logger.info(`[quiz] ${label} — ${extracted.length} question(s) read, ${checked.answers.length} answered, ${skipped.length} skipped, mode ${found.mode}`);
    return { outcome: QuizOutcome.ANSWERED, answers: checked.answers, skipped, mode: found.mode };
  }

  /** Capture photos in request order, after the inline images; 503 when the capture module is off. */
  private async readCaptures(request: QuizAnswerRequest): Promise<PromptImage[]> {
    if (request.captures.length === 0) return [];
    const source = this.deps.images;
    if (!source) throw new ServiceDisabledError('Quiz API: captures need the capture module (CAPTURE_API_KEY)');
    return Promise.all(request.captures.map((ref) => source.read(ref)));
  }

  /** Stage ②: the agent with the vault tools; when it cannot run or fails, the same model answers without tools. */
  private async findAnswers(questions: CompleteQuestion[], images: PromptImage[], context: string | undefined, label: string): Promise<{ text: string; mode: QuizAnswerMode }> {
    const text = this.prompts.answerText(questions, context);
    const call = { text, images, label: `${label}-${QUIZ_ANSWER_STEP}` };
    const agent = await this.deps.agent.run({ ...call, systemPrompt: QUIZ_AGENT_SYSTEM_PROMPT });
    if (agent) {
      logger.info(`[quiz] ${label} — agent: ${agent.toolCalls} tool call(s), ${agent.searchCalls} search_vault, sources: ${agent.sources.join(', ') || 'none'}`);
      return { text: agent.text, mode: QuizAnswerMode.AGENT };
    }
    logger.warn(`[quiz] ${label} — agent unavailable, answering single-shot (no vault lookup)`);
    return { text: await this.deps.model.ask({ ...call, systemPrompt: QUIZ_SINGLE_SHOT_SYSTEM_PROMPT }), mode: QuizAnswerMode.SINGLE_SHOT };
  }

  private incomplete(label: string, read: number, skipped: SkippedQuestion[], mode: QuizAnswerMode | null): QuizAnswerResult {
    logger.info(`[quiz] ${label} — ${read} question(s) read, none answered, ${skipped.length} skipped`);
    return { outcome: QuizOutcome.INCOMPLETE, skipped, mode };
  }
}
