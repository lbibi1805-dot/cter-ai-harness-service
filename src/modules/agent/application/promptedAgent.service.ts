import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { attempt } from '../../../shared/resilience/attempt';
import { AgentFallbackReason } from '../domain';
import type { PromptedAgentCapability, PromptedAgentOutcome, PromptedAgentRequest } from './interfaces/promptedAgent.interface';

/**
 * Runs the agent loop (vault research tools only) with a system prompt chosen by the caller
 * (planning-07122026-quiz-answer-agent 02 §5). Unlike AnswerService it never falls back by itself:
 * the outcome says why the agent did not answer and the caller picks its own single-shot path.
 * In chat it only serves skill requests (e.g. the Covestro interview).
 */
export class PromptedAgentService {
  constructor(private readonly capability: PromptedAgentCapability | null) {}

  get enabled(): boolean {
    return this.capability !== null;
  }

  async run(request: PromptedAgentRequest): Promise<PromptedAgentOutcome> {
    if (!this.capability) return { ok: false, reason: AgentFallbackReason.AGENT_DISABLED };
    const resolution = await this.capability.createModel(request.provider, request.model);
    if (!resolution.supported) return { ok: false, reason: resolution.reason };
    const run = await attempt(() => this.capability!.runner.run({
      model: resolution.model,
      systemPrompt: request.systemPrompt,
      content: request.content,
      label: request.label,
      ...(request.stream ? { stream: request.stream } : {}),
      ...(request.lowLatency ? { lowLatency: true } : {}),
    }));
    if (!run.ok) {
      logger.warn(`[agent] ${request.label} failed (${errorMessage(run.error)})`);
      // The caller answers again from scratch: drop any text the client already shows.
      request.stream?.reset();
      return { ok: false, reason: AgentFallbackReason.AGENT_FAILED };
    }
    return { ok: true, run: run.value };
  }
}
