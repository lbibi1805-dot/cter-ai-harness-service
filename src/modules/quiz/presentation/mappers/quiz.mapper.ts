import { ValidationError } from '../../../../shared/errors';
import { HttpStatus } from '../../../../shared/http/enums/http.enums';
import { PayloadTooLargeError } from '../../../../shared/http/errors/body.errors';
import type { PromptImage } from '../../../ai';
import { QuizOutcome } from '../../application/enums/quizAnswer.enums';
import type { QuizAnswerRequest, QuizAnswerResult, QuizCaptureRef } from '../../application/interfaces/quizAnswer.interface';
import type { QuizAnswer, SkippedQuestion } from '../../domain';
import {
  BASE64_PATTERN,
  BASE64_WHITESPACE,
  MAX_QUIZ_IMAGES,
  MAX_QUIZ_IMAGE_BYTES,
  MAX_QUIZ_QUESTION_CHARS,
  QUIZ_IMAGE_MIME_TYPES,
} from '../constants/quiz.constants';
import type { QuizAnswerDto, QuizSkippedDto, RawQuizCapture, RawQuizImage } from '../dto/quiz.dto';
import { QuizErrorCode, QuizHeader } from '../enums/quiz.enums';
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

/** 200: one answer → the object at the root, several → an array (Q2). 422: nothing answered (Q6). */
export function toQuizResponse(result: QuizAnswerResult): QuizHttpResponse {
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
