export enum QuizApiPath {
  ANSWER = '/api/quiz/answer',
}

/** Response headers (exposed to browsers through CORS). */
export enum QuizHeader {
  /** Questions left out of the body (incomplete or no valid answer, Q6). */
  SKIPPED = 'X-Quiz-Skipped',
  /** `agent` or `single-shot` (agent failed, answered without the vault). */
  MODE = 'X-Quiz-Mode',
}

/** `error` of the 422 body. */
export enum QuizErrorCode {
  INCOMPLETE_QUESTION = 'incomplete_question',
}
