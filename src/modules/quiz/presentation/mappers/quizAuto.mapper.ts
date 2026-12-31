import { ValidationError } from '../../../../shared/errors';
import type { QueryParams } from '../../../../shared/http/interfaces/router.interface';
import { QUIZ_AUTO_LIST_DEFAULT_LIMIT, QUIZ_AUTO_LIST_MAX_LIMIT } from '../../application/constants/quizAuto.constants';
import { QuizAutoStatus } from '../../application/enums/quizAuto.enums';
import type {
  QuizAutoListQuery,
  QuizAutoListResult,
  QuizAutoRecord,
} from '../../application/interfaces/quizAuto.interface';
import type { QuizTrace } from '../../application/interfaces/quizAnswer.interface';
import type { QuizAnswer, SkippedQuestion } from '../../domain';
import { QUIZ_TRACE_ON_VALUES } from '../constants/quiz.constants';
import type { QuizAutoDetailDto, QuizAutoListDto, QuizAutoResultDto, QuizAutoRetryDto } from '../dto/quizAuto.dto';
import type { QuizAnswerDto, QuizSkippedDto } from '../dto/quiz.dto';
import { QuizQueryParam } from '../enums/quiz.enums';
import { toTraceDto } from './quiz.mapper';

const NON_NEGATIVE_INTEGER = /^\d+$/;
const STATUS_VALUES: readonly string[] = Object.values(QuizAutoStatus);

function isoOrNull(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function toAnswerDto(answer: QuizAnswer): QuizAnswerDto {
  return { question_index: answer.questionIndex, answers: answer.answers };
}

function toSkippedDto(skipped: SkippedQuestion): QuizSkippedDto {
  return { question_index: skipped.questionIndex, reasons: skipped.reasons };
}

/** camelCase record of 02 §6.2 (answers keep the `question_index` / `answers` contract of `/api/quiz/answer`). */
export function toQuizAutoResultDto(record: QuizAutoRecord): QuizAutoResultDto {
  return {
    id: record.id,
    seq: record.seq,
    status: record.status,
    capture: {
      folder: record.capture.folder,
      index: record.capture.index,
      name: record.capture.name,
      seq: record.capture.seq,
      mimeType: record.capture.mimeType,
      bytes: record.capture.bytes,
    },
    answers: record.answers.map(toAnswerDto),
    skipped: record.skipped.map(toSkippedDto),
    mode: record.mode,
    imageDeleted: record.imageDeleted,
    createdAt: new Date(record.createdAt).toISOString(),
    startedAt: isoOrNull(record.startedAt),
    finishedAt: isoOrNull(record.finishedAt),
    durationMs: record.durationMs,
    error: record.error ? { code: record.error.code, message: record.error.message } : null,
  };
}

export function toQuizAutoListDto(result: QuizAutoListResult): QuizAutoListDto {
  return {
    enabled: result.enabled,
    results: result.results.map(toQuizAutoResultDto),
    cursor: result.cursor,
    hasMore: result.hasMore,
    stats: result.stats,
  };
}

export function toQuizAutoDetailDto(record: QuizAutoRecord, trace: QuizTrace | null): QuizAutoDetailDto {
  return {
    result: toQuizAutoResultDto(record),
    trace: trace ? toTraceDto(trace) : null,
  };
}

export function toQuizAutoRetryDto(record: QuizAutoRecord): QuizAutoRetryDto {
  return { result: toQuizAutoResultDto(record) };
}

/** `?trace=1` / `true` asks for the trace (same values as `POST /api/quiz/answer`). */
export function isQuizAutoTraceRequested(query: QueryParams): boolean {
  return QUIZ_TRACE_ON_VALUES.includes((query[QuizQueryParam.TRACE] ?? '').trim().toLowerCase());
}

/** Parses `after`, `limit`, `folder`, `status`; any bad value is a 400 (ValidationError). */
export function toQuizAutoListQuery(query: QueryParams): QuizAutoListQuery {
  const result: QuizAutoListQuery = { limit: QUIZ_AUTO_LIST_DEFAULT_LIMIT };

  const afterRaw = query[QuizQueryParam.AFTER];
  if (afterRaw !== undefined && afterRaw.trim() !== '') {
    const text = afterRaw.trim();
    const after = NON_NEGATIVE_INTEGER.test(text) ? Number(text) : NaN;
    if (!Number.isSafeInteger(after)) throw new ValidationError(`${QuizQueryParam.AFTER} must be a non-negative integer`);
    result.after = after;
  }

  const limitRaw = query[QuizQueryParam.LIMIT];
  if (limitRaw !== undefined && limitRaw.trim() !== '') {
    const text = limitRaw.trim();
    const limit = NON_NEGATIVE_INTEGER.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(limit) || limit < 1 || limit > QUIZ_AUTO_LIST_MAX_LIMIT) {
      throw new ValidationError(`${QuizQueryParam.LIMIT} must be an integer between 1 and ${QUIZ_AUTO_LIST_MAX_LIMIT}`);
    }
    result.limit = limit;
  }

  const folderRaw = query[QuizQueryParam.FOLDER];
  if (folderRaw !== undefined) {
    const folder = folderRaw.trim();
    if (!folder) throw new ValidationError(`${QuizQueryParam.FOLDER} must not be empty`);
    result.folder = folder;
  }

  const statusRaw = query[QuizQueryParam.STATUS];
  if (statusRaw !== undefined && statusRaw.trim() !== '') {
    const status = statusRaw.trim();
    if (!STATUS_VALUES.includes(status)) {
      throw new ValidationError(`${QuizQueryParam.STATUS} must be one of ${STATUS_VALUES.join(', ')}`);
    }
    result.status = status as QuizAutoStatus;
  }

  return result;
}
