export enum CaptureApiPath {
  LIST = '/api/captures',
  FOLDERS = '/api/captures/folders',
  BATCHES = '/api/captures/batches',
  BATCH_PREFIX = '/api/captures/batches/',
  IMAGES_SUFFIX = '/images',
  /** Third segment of `DELETE /api/captures/batches/{folder}/{index}/images/{name}`. */
  IMAGES_SEGMENT = 'images',
  FILES_PREFIX = '/api/captures/files/',
  /** Key-free read of exactly one configured folder (prototype LDB → cter-capture-client). */
  PUBLIC_VIEW = '/api/captures/view',
  PUBLIC_VIEW_PREFIX = '/api/captures/view/',
  /** Client button → harness relay (public, rate limited). */
  TRIGGER = '/api/captures/trigger',
  /** Tool polling endpoint; GET atomically takes the pending command. */
  TRIGGER_PENDING = '/api/captures/trigger/pending',
}

/** Where the per-image delete token (returned by the upload) may be sent. */
export enum CaptureDeleteTokenSource {
  HEADER = 'x-delete-token',
  QUERY = 'token',
}

/** Where the shared key may be sent (header for apps, query for `<img src>`). */
export enum CaptureKeySource {
  HEADER = 'x-capture-key',
  QUERY = 'key',
}
