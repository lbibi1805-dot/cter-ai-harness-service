import OpenAI from 'openai';
import { type Sleep } from '../../../../shared/resilience';
import type { OpenAIReasoningEffort } from '../../../ai/domain/enums/latency.enums';
import { OpenRouterModelDirectory, type AiConfig } from '../../../ai';

export interface DirectToolModelOptions {
  apiKey: string;
  timeoutMs: number;
  /** AI_MAX_OUTPUT_TOKENS (08 Bước 2): `max_output_tokens` of every agent turn. */
  maxOutputTokens?: number;
  /** OPENAI_REASONING_EFFORT for `lowLatency` turns. */
  reasoningEffort?: OpenAIReasoningEffort;
  /** Test hook: point the SDK at a fake OpenAI-compatible server. */
  baseURL?: string;
  sleep?: Sleep;
}

export interface OpenRouterToolModelOptions {
  client: OpenAI;
  config: AiConfig;
  sleep?: Sleep;
  /** Test hook; production asks OpenRouter's model listing. */
  directory?: Pick<OpenRouterModelDirectory, 'supportsTools'>;
}
