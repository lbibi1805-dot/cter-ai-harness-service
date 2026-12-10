import type { QuizSelection, QuizSkipReason } from '../enums/quiz.enums';

/** One option as stage ① read it; `label` is what is printed (null when nothing is printed). */
export interface ExtractedOption {
  label: string | null;
  text: string;
}

/** One question as stage ① read it (never trusted: the gate decides whether it is complete). */
export interface ExtractedQuestion {
  /** Raw question number as printed ("Question 3", "3"); null when the image shows none. */
  questionIndex: string | null;
  stem: string;
  options: ExtractedOption[];
  selection: QuizSelection;
  cutOff: boolean;
  unreadable: string[];
}

export interface QuizOption {
  /** Normalized label: A, B, C… */
  label: string;
  text: string;
}

/** A question that passed the gate G1–G6: labels are A, B, C… and the selection is decided. */
export interface CompleteQuestion {
  questionIndex: string;
  stem: string;
  options: QuizOption[];
  /** SINGLE or MULTIPLE (UNKNOWN is resolved to SINGLE, Q7). */
  selection: QuizSelection;
}

export interface SkippedQuestion {
  /** Normalized question number, or null when the image has none. */
  questionIndex: string | null;
  reasons: QuizSkipReason[];
}

export interface GateResult {
  complete: CompleteQuestion[];
  skipped: SkippedQuestion[];
}

/** One pair of the response body (02 §2). */
export interface QuizAnswer {
  questionIndex: string;
  /** One label (single) or labels in option order (multiple). */
  answers: string | string[];
}

/** What the agent returned for one question, before the stage ③ check. */
export interface ProposedAnswer {
  questionIndex: string | null;
  labels: string[];
}

export interface AnswerCheckResult {
  answers: QuizAnswer[];
  skipped: SkippedQuestion[];
}
