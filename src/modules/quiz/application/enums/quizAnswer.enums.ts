/** How the answers were found (`X-Quiz-Mode` header). */
export enum QuizAnswerMode {
  /** Agentic RAG: search_vault / read_document / list_folder. */
  AGENT = 'agent',
  /** The agent could not run or failed: same model, no tools, no vault lookup. */
  SINGLE_SHOT = 'single-shot',
}

/** Outcome of one request: 200 with a body, or 422 when no question is complete and answered (Q6). */
export enum QuizOutcome {
  ANSWERED = 'answered',
  INCOMPLETE = 'incomplete',
}
