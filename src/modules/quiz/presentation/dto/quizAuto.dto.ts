import type { QuizAnswerDto, QuizSkippedDto, QuizTraceDto } from './quiz.dto';

/** `capture` of a quiz auto-answer record (camelCase like the capture API). */
export interface QuizAutoCaptureDto {
  folder: string;
  index: number;
  name: string;
  seq: number;
  mimeType: string;
  bytes: number;
}

export interface QuizAutoErrorDto {
  code: string;
  message: string;
}

/** One auto-answer result as returned by the list/detail/retry routes (02 §6.2). */
export interface QuizAutoResultDto {
  id: string;
  seq: number;
  status: string;
  capture: QuizAutoCaptureDto;
  answers: QuizAnswerDto[];
  skipped: QuizSkippedDto[];
  mode: string | null;
  imageDeleted: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  error: QuizAutoErrorDto | null;
}

export interface QuizAutoStatsDto {
  enabled: boolean;
  queued: number;
  running: number;
  answered: number;
  incomplete: number;
  failed: number;
  stored: number;
  maxPending: number;
  historySize: number;
}

/** `GET /api/quiz/auto-results` body (02 §6.2). */
export interface QuizAutoListDto {
  enabled: boolean;
  results: QuizAutoResultDto[];
  cursor: number;
  hasMore: boolean;
  stats: QuizAutoStatsDto;
}

/** `GET /api/quiz/auto-results/{id}` body; `trace` only with `?trace=1`. */
export interface QuizAutoDetailDto {
  result: QuizAutoResultDto;
  trace?: QuizTraceDto | null;
}

/** `POST /api/quiz/auto-results/{id}/retry` body: the new queued record. */
export interface QuizAutoRetryDto {
  result: QuizAutoResultDto;
}
