const BYTES_PER_MB = 1024 * 1024;

/** Images per request, inline + captures (02 §1.2): same value as MAX_CHAT_IMAGES' default, protects latency. */
export const MAX_QUIZ_IMAGES = 10;

/** Decoded inline image bytes per request (≈ 20 MB, the chat limit). Over it → 413. */
export const MAX_QUIZ_IMAGE_BYTES = 20 * BYTES_PER_MB;

/** Raw JSON body limit: base64 is 4/3 of the bytes, plus room for the rest of the body. */
export const MAX_QUIZ_BODY_BYTES = Math.ceil((MAX_QUIZ_IMAGE_BYTES * 4) / 3) + BYTES_PER_MB;

/** Inline image types the contract accepts (02 §1.1). */
export const QUIZ_IMAGE_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg'];

/** Plain base64 (no `data:` prefix), padding optional; whitespace is removed first. */
export const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export const BASE64_WHITESPACE = /\s+/g;

/** `question` (context) length cap: it is a hint for the vault search, not a document. */
export const MAX_QUIZ_QUESTION_CHARS = 2000;

/** `?trace=` values that turn the trace on; anything else is ignored (as if absent). */
export const QUIZ_TRACE_ON_VALUES: readonly string[] = ['1', 'true'];
