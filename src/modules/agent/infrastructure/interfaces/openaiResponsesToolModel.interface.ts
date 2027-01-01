import { type Sleep } from '../../../../shared/resilience';
import type { OpenAIReasoningEffort } from '../../../ai/domain/enums/latency.enums';

export interface ToolModelTimeouts {
  timeoutMs: number;
  sleep?: Sleep;
  /** AI_MAX_OUTPUT_TOKENS sent as `max_output_tokens` (08 Bước 2); absent = the model's default. */
  maxOutputTokens?: number;
  /** OPENAI_REASONING_EFFORT, sent on `lowLatency` turns of reasoning models only. */
  reasoningEffort?: OpenAIReasoningEffort;
}
