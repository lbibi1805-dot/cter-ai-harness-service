import { ValidationError } from '../../../../shared/errors';
import { HttpStatus } from '../../../../shared/http/enums/http.enums';
import { PayloadTooLargeError } from '../../../../shared/http/errors/body.errors';
import type { PromptImage } from '../../../ai';
import { QuizOutcome } from '../../application/enums/quizAnswer.enums';
import type { IncomingMessage } from 'http';
import { HttpHeader } from '../../../../shared/http/enums/http.enums';
import type { QueryParams } from '../../../../shared/http/interfaces/router.interface';
import type { QuizAgentStep, QuizAnswerOptions, QuizAnswerRequest, QuizAnswerResult, QuizCaptureRef, QuizTrace } from '../../application/interfaces/quizAnswer.interface';
import type { CompleteQuestion, ExtractedQuestion, QuizAnswer, SkippedQuestion } from '../../domain';
import {
  BASE64_PATTERN,
  BASE64_WHITESPACE,
  MAX_QUIZ_IMAGES,
  MAX_QUIZ_IMAGE_BYTES,
  MAX_QUIZ_QUESTION_CHARS,
  QUIZ_IMAGE_MIME_TYPES,
  QUIZ_TRACE_ON_VALUES,
} from '../constants/quiz.constants';
import type { QuizAgentStepDto, QuizAnswerDto, QuizCompleteDto, QuizExtractedDto, QuizResultDto, QuizSkippedDto, QuizTraceDto, RawQuizCapture, RawQuizImage } from '../dto/quiz.dto';
import { QuizErrorCode, QuizHeader, QuizQueryParam } from '../enums/quiz.enums';
import { isAdminAuthorized } from '../helpers/quizAuth.helper';
import type { QuizHttpResponse } from '../interfaces/quizResponse.interface';

/** Shape validation of a `POST /api/quiz/answer` body (02 §1); 400 / 413 on a bad body. */
export function toQuizAnswerRequest(body: unknown): QuizAnswerRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Body must be a JSON object');
  const raw = body as Record<string, unknown>;
  const rawImages = listOf(raw.images, 'images');
  const rawCaptures = listOf(raw.captures, 'captures');
  const total = rawImages.length + rawCaptures.length;
  if (total === 0) throw new ValidationError('Send at least one image: images (base64) and/or captures');
  if (total > MAX_QUIZ_IMAGES) throw new ValidationError(`At most ${MAX_QUIZ_IMAGES} images per request, images + captures (got ${total})`);

  const images = rawImages.map((image, i) => toImage(image as RawQuizImage, i));
  const bytes = images.reduce((sum, image) => sum + image.data.length, 0);
  if (bytes > MAX_QUIZ_IMAGE_BYTES) throw new PayloadTooLargeError(MAX_QUIZ_IMAGE_BYTES);

  if (raw.question !== undefined && raw.question !== null && typeof raw.question !== 'string') throw new ValidationError('question must be a string');
  const question = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (question.length > MAX_QUIZ_QUESTION_CHARS) throw new ValidationError(`question is longer than ${MAX_QUIZ_QUESTION_CHARS} characters`);
  return {
    images,
    captures: rawCaptures.map((capture, i) => toCapture(capture as RawQuizCapture, i)),
    ...(question ? { question } : {}),
  };
}

/**
 * `?trace=1` and whether the Bearer token is ADMIN_TOKEN (04-trace-view). Unset ADMIN_TOKEN → never admin,
 * so the trace stays fail-closed even though the route itself is fail-open without tokens.
 */
export function toQuizAnswerOptions(req: IncomingMessage, query: QueryParams, adminToken: string | undefined): QuizAnswerOptions {
  const trace = QUIZ_TRACE_ON_VALUES.includes((query[QuizQueryParam.TRACE] ?? '').trim().toLowerCase());
  const admin = isAdminAuthorized(req.headers[HttpHeader.AUTHORIZATION], adminToken);
  return { trace, admin };
}

/** Normal body, or `{ result, trace }` with the same status when the trace was asked for. */
export function toQuizResponse(result: QuizAnswerResult, options: QuizAnswerOptions): QuizHttpResponse {
  const response = toQuizBody(result);
  return options.trace ? { ...response, body: { result: response.body, trace: toTraceDto(result.trace) } } : response;
}

/** 200: one answer → the object at the root, several → an array (Q2). 422: nothing answered (Q6). */
function toQuizBody(result: QuizAnswerResult): QuizHttpResponse<QuizResultDto> {
  const headers: Record<string, string> = { [QuizHeader.SKIPPED]: String(result.skipped.length) };
  if (result.mode) headers[QuizHeader.MODE] = result.mode;
  if (result.outcome === QuizOutcome.INCOMPLETE) {
    return {
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      body: { error: QuizErrorCode.INCOMPLETE_QUESTION, skipped: result.skipped.map(toSkippedDto) },
      headers,
    };
  }
  const answers = result.answers.map(toAnswerDto);
  return { status: HttpStatus.OK, body: answers.length === 1 ? answers[0] : answers, headers };
}

function listOf(value: unknown, field: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ValidationError(`${field} must be an array`);
  return value;
}

function toImage(image: RawQuizImage, i: number): PromptImage {
  const shape = `images[${i}] must be { data: <base64 without data: prefix>, mimeType: "${QUIZ_IMAGE_MIME_TYPES.join('" | "')}" }`;
  if (!image || typeof image !== 'object' || typeof image.data !== 'string' || typeof image.mimeType !== 'string') throw new ValidationError(shape);
  const mimeType = image.mimeType.trim().toLowerCase();
  if (!QUIZ_IMAGE_MIME_TYPES.includes(mimeType)) throw new ValidationError(shape);
  const base64 = image.data.replace(BASE64_WHITESPACE, '');
  if (!BASE64_PATTERN.test(base64)) throw new ValidationError(`images[${i}].data is not valid base64`);
  const data = Buffer.from(base64, 'base64');
  if (data.length === 0) throw new ValidationError(`images[${i}].data is empty`);
  return { data, mimeType };
}

function toCapture(capture: RawQuizCapture, i: number): QuizCaptureRef {
  const valid = !!capture && typeof capture === 'object'
    && typeof capture.folder === 'string' && capture.folder.trim() !== ''
    && typeof capture.index === 'number' && Number.isInteger(capture.index)
    && typeof capture.name === 'string' && capture.name.trim() !== '';
  if (!valid) throw new ValidationError(`captures[${i}] must be { folder: string, index: integer, name: string }`);
  return { folder: (capture.folder as string).trim(), index: capture.index as number, name: (capture.name as string).trim() };
}

function toAnswerDto(answer: QuizAnswer): QuizAnswerDto {
  return { question_index: answer.questionIndex, answers: answer.answers };
}

function toSkippedDto(skipped: SkippedQuestion): QuizSkippedDto {
  return { question_index: skipped.questionIndex, reasons: skipped.reasons };
}

export function toTraceDto(trace: QuizTrace): QuizTraceDto {
  return {
    total_ms: trace.totalMs,
    read: { ms: trace.read.ms, raw_text: trace.read.rawText, questions: trace.read.questions.map(toExtractedDto) },
    gate: { complete: trace.gate.complete.map(toCompleteDto), skipped: trace.gate.skipped.map(toSkippedDto) },
    answer: trace.answer && {
      ms: trace.answer.ms,
      mode: trace.answer.mode,
      raw_text: trace.answer.rawText,
      tool_calls: trace.answer.toolCalls,
      search_calls: trace.answer.searchCalls,
      sources: trace.answer.sources,
      steps: trace.answer.steps.map(toStepDto),
    },
    check: trace.check && { answers: trace.check.answers.map(toAnswerDto), skipped: trace.check.skipped.map(toSkippedDto) },
  };
}

function toExtractedDto(question: ExtractedQuestion): QuizExtractedDto {
  return {
    question_index: question.questionIndex,
    stem: question.stem,
    options: question.options.map(({ label, text }) => ({ label, text })),
    selection: question.selection,
    cut_off: question.cutOff,
    unreadable: question.unreadable,
  };
}

function toCompleteDto(question: CompleteQuestion): QuizCompleteDto {
  return {
    question_index: question.questionIndex,
    stem: question.stem,
    options: question.options.map(({ label, text }) => ({ label, text })),
    selection: question.selection,
  };
}

function toStepDto(step: QuizAgentStep): QuizAgentStepDto {
  return { tool: step.tool, args: step.args, sources: step.sources, duration_ms: step.durationMs, ...(step.error ? { error: step.error } : {}) };
}
