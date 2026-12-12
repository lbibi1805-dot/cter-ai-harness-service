import type { PromptImage } from '../../../ai/domain/interfaces/promptContent.interface';
import type { CompleteQuestion, ExtractedQuestion, QuizAnswer, SkippedQuestion } from '../../domain';
import type { QuizAnswerMode, QuizOutcome } from '../enums/quizAnswer.enums';

/** A photo already uploaded through `/api/captures` (R2 `captures/{folder}/{index}/{name}`). */
export interface QuizCaptureRef {
  folder: string;
  index: number;
  name: string;
}

export interface QuizAnswerRequest {
  /** Inline images (never touch R2), processed first. */
  images: PromptImage[];
  /** Capture photos, read with one GET each, processed after `images`. */
  captures: QuizCaptureRef[];
  /** Optional context / subject, helps the agent search the vault. */
  question?: string;
}

/** Per-request options parsed from the query / headers (04-trace-view). */
export interface QuizAnswerOptions {
  /** `?trace=1`: the caller wants the stage-by-stage trace in the response. */
  trace: boolean;
  /** The request carries ADMIN_TOKEN (false when ADMIN_TOKEN is not set: trace is fail-closed). */
  admin: boolean;
}

/** One agent tool call, as the trace shows it. */
export interface QuizAgentStep {
  tool: string;
  args: Record<string, unknown>;
  sources: string[];
  durationMs: number;
  error?: string;
}

/** What each stage produced for one request (04-trace-view §2.1); only sent back with `?trace=1`. */
export interface QuizTrace {
  totalMs: number;
  /** Stage ①: the questions as the model read them, before the gate. */
  read: { ms: number; rawText: string; questions: ExtractedQuestion[] };
  gate: { complete: CompleteQuestion[]; skipped: SkippedQuestion[] };
  /** Stage ②; null when no question passed the gate. */
  answer: { ms: number; mode: QuizAnswerMode; rawText: string; toolCalls: number; searchCalls: number; sources: string[]; steps: QuizAgentStep[] } | null;
  /** Stage ③; null when stage ② did not run. */
  check: { answers: QuizAnswer[]; skipped: SkippedQuestion[] } | null;
}

export type QuizAnswerResult =
  | { outcome: QuizOutcome.ANSWERED; answers: QuizAnswer[]; skipped: SkippedQuestion[]; mode: QuizAnswerMode; trace: QuizTrace }
  /** `mode` is null when no question reached stage ②. */
  | { outcome: QuizOutcome.INCOMPLETE; skipped: SkippedQuestion[]; mode: QuizAnswerMode | null; trace: QuizTrace };

/** One model call with the quiz's own system prompt (no chat persona, no per-call RAG). */
export interface QuizModelCall {
  systemPrompt: string;
  text: string;
  images: PromptImage[];
  label: string;
}

/** Single-shot model (stage ① and the stage ② fallback): the configured agent model, no tools. */
export interface QuizModelPort {
  ask(call: QuizModelCall): Promise<string>;
}

/** Stage ② outcome inside the service: the agent's reply, or the single-shot fallback (no tools). */
export interface FoundAnswers {
  text: string;
  mode: QuizAnswerMode;
  toolCalls: number;
  searchCalls: number;
  sources: string[];
  steps: QuizAgentStep[];
}

export interface QuizAgentReply {
  text: string;
  toolCalls: number;
  /** `search_vault` calls among `toolCalls` (AC10). */
  searchCalls: number;
  sources: string[];
  steps: QuizAgentStep[];
}

/** Agentic RAG with the vault tools; null = the agent could not run or failed (the service falls back). */
export interface QuizAgentPort {
  run(call: QuizModelCall): Promise<QuizAgentReply | null>;
}

/** Reads a capture photo by its key; null in the deps = capture module off (requests with `captures` → 503). */
export interface QuizImageSourcePort {
  read(ref: QuizCaptureRef): Promise<PromptImage>;
}

export interface QuizServiceSettings {
  /** CHAT_API_TOKEN set (the route spends AI credits). */
  enabled: boolean;
  /** A key (direct or OpenRouter) exists for the agent model's provider. */
  aiConfigured: boolean;
}

export interface QuizServiceDeps {
  model: QuizModelPort;
  agent: QuizAgentPort;
  images: QuizImageSourcePort | null;
  now?: () => number;
}
