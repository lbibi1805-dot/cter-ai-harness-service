import { logger } from '../../../../shared/logging/logger';
import { AnswerMode, type AnswerResult } from '../../../agent/domain';
import type { PromptedAgentService } from '../../../agent/application/promptedAgent.service';
import type { AIProvider } from '../../../ai/domain/enums/ai.enums';
import type { AnswerStream } from '../../../ai/application/interfaces/aiInvocation.interface';
import type { PromptContent } from '../../../ai/domain/interfaces/promptContent.interface';
import type { SkillHandler } from '../interfaces/chat.interface';

export interface SkillRouterInput {
  skill: string;
  provider: AIProvider;
  model: string;
  content: PromptContent;
  label: string;
  prompted: PromptedAgentService;
  skills: Map<string, SkillHandler>;
  /** Chat API only: the answer text chunk by chunk (Canvas replies are posted whole). */
  stream?: AnswerStream;
}

/**
 * Routes a skill request to the PromptedAgentService. Returns an AnswerResult on success, null if the
 * skill is unknown or the agent couldn't run (the caller should fall through to the normal path).
 */
export async function runSkill(input: SkillRouterInput): Promise<AnswerResult | null> {
  const handler = input.skills.get(input.skill);
  if (!handler) {
    logger.warn(`[skill] ${input.label} unknown skill "${input.skill}"`);
    return null;
  }
  if (!input.prompted.enabled) {
    logger.warn(`[skill] ${input.label} agent disabled — cannot run skill "${input.skill}"`);
    return null;
  }
  const systemPrompt = await handler.buildSystemPrompt();
  const outcome = await input.prompted.run({
    provider: input.provider,
    model: input.model,
    systemPrompt,
    content: input.content,
    label: `${input.label}:skill:${input.skill}`,
    ...(input.stream ? { stream: input.stream } : {}),
    ...(handler.lowLatency ? { lowLatency: true } : {}),
  });
  if (!outcome.ok) {
    logger.warn(`[skill] ${input.label} skill "${input.skill}" agent failed: ${outcome.reason}`);
    return null;
  }
  const { run } = outcome;
  return {
    text: run.text,
    model: run.model,
    attempts: 1,
    contexts: run.contexts,
    mode: AnswerMode.AGENT,
    agent: {
      stopReason: run.stopReason,
      toolCalls: run.steps.length,
      sourcesRead: run.sourcesRead,
      usage: run.usage,
      steps: run.steps,
      modelCalls: run.modelCalls,
      durationMs: run.durationMs,
    },
  };
}
