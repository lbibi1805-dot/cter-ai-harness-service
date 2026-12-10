import { QUIZ_MIN_OPTIONS } from './constants/quiz.constants';
import { QuizSelection, QuizSkipReason } from './enums/quiz.enums';
import { labelAt, normalizeLabel, normalizeQuestionIndex } from './helpers/quiz.helper';
import type { CompleteQuestion, ExtractedQuestion, GateResult, QuizOption } from './interfaces/quiz.interface';

/**
 * Completeness gate (planning-07122026-quiz-answer-agent 02 §3): the model only reports what it sees,
 * this code decides which questions are complete enough to answer. A question failing any rule G1–G6
 * is skipped with every reason it failed; it never reaches the agent and never appears in the body.
 * Order is kept (Q4): complete questions come out in the order stage ① listed them.
 */
export function checkCompleteness(questions: ExtractedQuestion[]): GateResult {
  const result: GateResult = { complete: [], skipped: [] };
  const seen = new Set<string>();
  for (const question of questions) {
    const questionIndex = normalizeQuestionIndex(question.questionIndex);
    const { options, reasons } = gateReasons(question, questionIndex);
    if (reasons.length > 0) {
      result.skipped.push({ questionIndex, reasons });
      continue;
    }
    // G1 passed, so the index is set. A second complete copy (same question photographed twice) is dropped.
    if (seen.has(questionIndex!)) {
      result.skipped.push({ questionIndex, reasons: [QuizSkipReason.DUPLICATE_INDEX] });
      continue;
    }
    seen.add(questionIndex!);
    result.complete.push(toComplete(question, questionIndex!, options));
  }
  return result;
}

function gateReasons(question: ExtractedQuestion, questionIndex: string | null): { options: QuizOption[]; reasons: QuizSkipReason[] } {
  const reasons: QuizSkipReason[] = [];
  if (!questionIndex) reasons.push(QuizSkipReason.MISSING_INDEX); // G1
  if (!question.stem.trim()) reasons.push(QuizSkipReason.MISSING_STEM); // G2
  if (question.options.length < QUIZ_MIN_OPTIONS) reasons.push(QuizSkipReason.TOO_FEW_OPTIONS); // G3
  const options = labelOptions(question);
  if (!options) reasons.push(QuizSkipReason.OPTION_GAP); // G4
  if (question.options.some((option) => !option.text.trim())) reasons.push(QuizSkipReason.EMPTY_OPTION); // G5
  if (question.cutOff) reasons.push(QuizSkipReason.OPTION_CUT_OFF); // G6
  if (question.unreadable.length > 0) reasons.push(QuizSkipReason.UNREADABLE); // G6
  return { options: options ?? [], reasons };
}

/**
 * G4: printed labels normalized (a → A, "(b)" → B) must read A, B, C… in a row. When no option has a
 * printed label they are assigned A, B, C… in order of appearance (Q4); a mix of printed and missing
 * labels, a gap or a duplicate fails (null).
 */
function labelOptions(question: ExtractedQuestion): QuizOption[] | null {
  const printed = question.options.map((option) => normalizeLabel(option.label));
  const nonePrinted = printed.every((label) => label === null);
  const labels = nonePrinted ? question.options.map((_, i) => labelAt(i)) : printed;
  const inSequence = labels.every((label, i) => label !== null && label === labelAt(i));
  if (!inSequence) return null;
  return question.options.map((option, i) => ({ label: labels[i]!, text: option.text.trim() }));
}

function toComplete(question: ExtractedQuestion, questionIndex: string, options: QuizOption[]): CompleteQuestion {
  // Q7: no single / multiple hint on the image → single.
  const selection = question.selection === QuizSelection.MULTIPLE ? QuizSelection.MULTIPLE : QuizSelection.SINGLE;
  return { questionIndex, stem: question.stem.trim(), options, selection };
}
