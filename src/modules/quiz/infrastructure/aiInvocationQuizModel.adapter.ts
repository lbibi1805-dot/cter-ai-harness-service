import type { AIInvocationService } from '../../ai';
import { QUIZ_PURPOSE } from '../application/constants/quizService.constants';
import type { QuizModelCall, QuizModelPort } from '../application/interfaces/quizAnswer.interface';
import type { QuizModelTarget } from './interfaces/quizModel.interface';

/**
 * Single-shot quiz calls through the AI module's routes (direct OpenAI chain, retries, OpenRouter fallback)
 * with the quiz system prompt, without the chat persona or per-call RAG.
 */
export class AIInvocationQuizModel implements QuizModelPort {
  constructor(
    private readonly invocation: AIInvocationService,
    private readonly target: QuizModelTarget,
  ) {}

  async ask(call: QuizModelCall): Promise<string> {
    const content = { textContent: call.text, imageBuffers: call.images };
    const answer = await this.invocation.answerPrepared(
      { provider: this.target.provider, model: this.target.model, content, label: call.label, purpose: QUIZ_PURPOSE },
      { systemPrompt: call.systemPrompt, content, contexts: [] },
    );
    return answer.text;
  }
}
