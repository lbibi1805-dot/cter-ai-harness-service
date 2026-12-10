import { QUIZ_INDEX_DIGITS, QUIZ_LABEL_LETTER, QUIZ_LABEL_NOISE, QUIZ_OPTION_LABELS } from '../constants/quiz.constants';

/** "Question 12" / "12." / "Câu 12" → "12"; null when there is no number (G1). */
export function normalizeQuestionIndex(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const digits = QUIZ_INDEX_DIGITS.exec(raw)?.[0];
  return digits ? String(Number(digits)) : null;
}

/** "a." / "(B)" / " c) " → "A" / "B" / "C"; null when it is not a single letter. */
export function normalizeLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(QUIZ_LABEL_NOISE, '');
  return QUIZ_LABEL_LETTER.test(cleaned) ? cleaned.toUpperCase() : null;
}

/** The label of the option at `position` (0 → "A"). */
export function labelAt(position: number): string {
  return QUIZ_OPTION_LABELS[position] ?? '';
}
