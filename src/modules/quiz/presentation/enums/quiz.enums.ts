export enum QuizApiPath {
  ANSWER = '/api/quiz/answer',
  /** Admin-only auto-answer results (planning-30122026): `GET` list, `GET /{id}`, `POST /{id}/retry`. */
  AUTO_RESULTS = '/api/quiz/auto-results',
}

/** Query parameters of the quiz routes. */
export enum QuizQueryParam {
  /** `trace=1`: add the stage-by-stage trace (ADMIN_TOKEN only, 04-trace-view). */
  TRACE = 'trace',
  /** Auto-results list: only records with `seq > after`. */
  AFTER = 'after',
  /** Auto-results list: page size 1–100 (default 20). */
  LIMIT = 'limit',
  /** Auto-results list: filter by capture folder. */
  FOLDER = 'folder',
  /** Auto-results list: filter by record status. */
  STATUS = 'status',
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
