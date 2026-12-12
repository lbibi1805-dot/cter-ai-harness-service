export enum QuizApiPath {
  ANSWER = '/api/quiz/answer',
}

/** Query parameters of `POST /api/quiz/answer`. */
export enum QuizQueryParam {
  /** `trace=1`: add the stage-by-stage trace (ADMIN_TOKEN only, 04-trace-view). */
  TRACE = 'trace',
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
