import type { AIProvider } from '../../../ai/domain/enums/ai.enums';
import type { PromptContent } from '../../../ai/domain/interfaces/promptContent.interface';
import type { AnswerStream } from '../../../ai/application/interfaces/aiInvocation.interface';
import type { AgentFallbackReason, AgentRunResult, ToolCallingModelFactory } from '../../domain';
import type { AgentRunner } from '../agentRunner.service';

/** A runner limited to the vault research tools (no diagram / code / dataset tools) and the tool-model factory. */
export interface PromptedAgentCapability {
  runner: AgentRunner;
  createModel: ToolCallingModelFactory;
}

/** One agent run with the caller's own system prompt (e.g. the quiz flow), not the chat persona. */
export interface PromptedAgentRequest {
  provider: AIProvider;
  model: string;
  systemPrompt: string;
  content: PromptContent;
  label: string;
  /** Streams the answer text; a failed run resets what was already sent. */
  stream?: AnswerStream;
  /** See AgentRunRequest.lowLatency. */
  lowLatency?: boolean;
}

/** `ok: false` = the agent could not run or failed; the caller decides its own fallback. */
export type PromptedAgentOutcome =
  | { ok: true; run: AgentRunResult }
  | { ok: false; reason: AgentFallbackReason };
