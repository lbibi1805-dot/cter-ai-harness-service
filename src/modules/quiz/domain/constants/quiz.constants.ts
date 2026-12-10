/** G3: a choice question needs at least two options. */
export const QUIZ_MIN_OPTIONS = 2;

/** Option labels in order (A…Z): G4 requires labels to follow this sequence from A. */
export const QUIZ_OPTION_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The question number printed on the image: the first run of digits ("Question 12" → "12"). */
export const QUIZ_INDEX_DIGITS = /\d+/;

/** Punctuation around a printed label ("a.", "(B)", "C)") is dropped before the label is read. */
export const QUIZ_LABEL_NOISE = /[^A-Za-z0-9]/g;

/** A label after cleaning: exactly one letter. */
export const QUIZ_LABEL_LETTER = /^[A-Za-z]$/;
