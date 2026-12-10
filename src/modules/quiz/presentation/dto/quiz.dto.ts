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
