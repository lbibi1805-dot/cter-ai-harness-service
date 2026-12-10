/** What the image says about how many options to pick (stage ① report). */
export enum QuizSelection {
  SINGLE = 'single',
  MULTIPLE = 'multiple',
  /** No radio / checkbox / "select all" hint: answered as SINGLE (Q7). */
  UNKNOWN = 'unknown',
}

/** Why a question is left out of the body (02 §3 gate G1–G6, §7 answer check). Sent back in the 422 `skipped` list. */
export enum QuizSkipReason {
  /** G1: no question number printed on the image (Q1). */
  MISSING_INDEX = 'missing_index',
  /** G2: no question text. */
  MISSING_STEM = 'missing_stem',
  /** G3: fewer than QUIZ_MIN_OPTIONS options. */
  TOO_FEW_OPTIONS = 'too_few_options',
  /** G4: labels not A, B, C… in a row (gap, duplicate, mixed printed / unprinted labels). */
  OPTION_GAP = 'option_gap',
  /** G5: an option without text. */
  EMPTY_OPTION = 'empty_option',
  /** G6: the question or an option is cut at the image edge. */
  OPTION_CUT_OFF = 'option_cut_off',
  /** G6: part of it could not be read (blur, glare, covered). */
  UNREADABLE = 'unreadable',
  /** Same question number as an earlier complete question (e.g. photographed twice): the first one is kept. */
  DUPLICATE_INDEX = 'duplicate_index',
  /** Stage ③: the agent gave no valid answer for it (unknown label, wrong count). */
  NO_ANSWER = 'no_answer',
}
