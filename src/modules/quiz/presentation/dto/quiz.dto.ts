/** `images[]` item of `POST /api/quiz/answer`. */
export interface RawQuizImage {
  data?: unknown;
  mimeType?: unknown;
}

/** `captures[]` item: a photo already uploaded through `/api/captures`. */
export interface RawQuizCapture {
  folder?: unknown;
  index?: unknown;
  name?: unknown;
}

/** One pair of the 200 body (02 §2): one question → this object at the root; several → an array of them. */
export interface QuizAnswerDto {
  question_index: string;
  answers: string | string[];
}

export interface QuizSkippedDto {
  question_index: string | null;
  reasons: string[];
}

/** 422 body (Q6): every question was incomplete or got no valid answer. */
export interface QuizIncompleteDto {
  error: string;
  skipped: QuizSkippedDto[];
}

export interface QuizOptionDto {
  label: string | null;
  text: string;
}

/** A question as stage ① read it (before the gate). */
export interface QuizExtractedDto {
  question_index: string | null;
  stem: string;
  options: QuizOptionDto[];
  selection: string;
  cut_off: boolean;
  unreadable: string[];
}

/** A question that passed the gate (labels normalized to A, B, C…). */
export interface QuizCompleteDto {
  question_index: string;
  stem: string;
  options: QuizOptionDto[];
  selection: string;
}

export interface QuizAgentStepDto {
  tool: string;
  args: Record<string, unknown>;
  sources: string[];
  duration_ms: number;
  error?: string;
}

/** The normal body: 200 (one pair or an array) or 422. */
export type QuizResultDto = QuizAnswerDto | QuizAnswerDto[] | QuizIncompleteDto;

/** `trace` of a `?trace=1` response (04-trace-view §2.1). */
export interface QuizTraceDto {
  total_ms: number;
  read: { ms: number; raw_text: string; questions: QuizExtractedDto[] };
  gate: { complete: QuizCompleteDto[]; skipped: QuizSkippedDto[] };
  answer: { ms: number; mode: string; raw_text: string; tool_calls: number; search_calls: number; sources: string[]; steps: QuizAgentStepDto[] } | null;
  check: { answers: QuizAnswerDto[]; skipped: QuizSkippedDto[] } | null;
}

/** Body with `?trace=1`: the normal body (200 or 422) under `result`, plus the trace. */
export interface QuizTracedDto {
  result: QuizResultDto;
  trace: QuizTraceDto;
}
