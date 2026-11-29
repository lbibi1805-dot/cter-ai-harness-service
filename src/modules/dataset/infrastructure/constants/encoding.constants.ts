/** Bytes looked at for detection (decoding always covers the whole file). */
export const ENCODING_SAMPLE_BYTES = 256 * 1024;
export const MAX_CHARDET_CANDIDATES = 3;
/** Western + Vietnamese Excel exports: always scored next to chardet's guesses. */
export const ALWAYS_TRIED_ENCODINGS: readonly string[] = [
  'windows-1252', 'iso-8859-1', 'windows-1258', 'iso-8859-2', 'windows-1250', 'windows-1251', 'koi8-r', 'iso-8859-7',
  'shift_jis', 'euc-jp', 'gb18030', 'big5', 'euc-kr',
];
/** chardet confidence (0–100) is divided by this before it is added to the text score. */
export const STATISTICAL_WEIGHT = 300;
/** Text-quality scores closer than this are a tie (decided by chardet, then by the preference order above). */
export const QUALITY_TIE = 0.01;
/** Combined scores closer than this are an exact tie. */
export const SCORE_EPSILON = 1e-6;
/** TCVN3 / VNI win when they give this many more Vietnamese-only letters per 100 characters… */
export const LEGACY_VIETNAMESE_MARGIN = 3;
/** …and at least this share of their words look well formed. */
export const LEGACY_MIN_PLAUSIBLE = 0.9;
/** BOM-less UTF-16/32 is tried when more than this share of bytes is NUL. */
export const WIDE_NUL_RATIO = 0.05;
export const WIDE_MIN_SCORE = 0.3;
/** "Nearly UTF-8": at most this many broken sequences (or this share of characters). */
export const MAX_BROKEN_UTF8 = 3;
export const BROKEN_UTF8_RATIO = 0.005;
/** Below this the profile gets `low_encoding_confidence`. */
export const LOW_ENCODING_CONFIDENCE = 0.6;
