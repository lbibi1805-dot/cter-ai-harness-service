/** Lifecycle of one auto-answer job / result (02 §4.1). */
export enum QuizAutoStatus {
  QUEUED = 'queued',
  RUNNING = 'running',
  ANSWERED = 'answered',
  INCOMPLETE = 'incomplete',
  FAILED = 'failed',
}

/** Short, stable failure code; the monitoring UI maps it to a Vietnamese message (03 §5). */
export enum QuizAutoErrorCode {
  QUEUE_FULL = 'queue_full',
  INTERRUPTED = 'interrupted',
  IMAGE_NOT_FOUND = 'image_not_found',
  QUIZ_DISABLED = 'quiz_disabled',
  INVALID_IMAGE = 'invalid_image',
  UPSTREAM_ERROR = 'upstream_error',
  TIMEOUT = 'timeout',
  INTERNAL_ERROR = 'internal_error',
}
