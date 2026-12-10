import { QuizSelection, QuizSkipReason } from './enums/quiz.enums';
import { normalizeLabel, normalizeQuestionIndex } from './helpers/quiz.helper';
import type { AnswerCheckResult, CompleteQuestion, ProposedAnswer, QuizAnswer } from './interfaces/quiz.interface';

/**
 * Stage ③ (02 §7): keeps an answer only when it names labels of that very question — single: exactly
 * one label (a string); multiple: at least one, deduped, in option order (always a string[], Q3).
 * Anything else (no entry, unknown label, two labels for a single-choice question) skips the question
 * with `no_answer`. Answers for questions that did not pass the gate are ignored.
 */
export function checkAnswers(questions: CompleteQuestion[], proposed: ProposedAnswer[]): AnswerCheckResult {
  const result: AnswerCheckResult = { answers: [], skipped: [] };
  for (const question of questions) {
    const entry = proposed.find((p) => normalizeQuestionIndex(p.questionIndex) === question.questionIndex);
    const answer = entry ? toAnswer(question, entry.labels) : null;
    if (answer) result.answers.push(answer);
    else result.skipped.push({ questionIndex: question.questionIndex, reasons: [QuizSkipReason.NO_ANSWER] });
  }
  return result;
}

function toAnswer(question: CompleteQuestion, rawLabels: string[]): QuizAnswer | null {
  const order = question.options.map((option) => option.label);
  const labels = rawLabels.map((raw) => normalizeLabel(raw));
  if (labels.length === 0 || labels.some((label) => label === null || !order.includes(label))) return null;
  const distinct = order.filter((label) => labels.includes(label));
  if (question.selection === QuizSelection.MULTIPLE) return { questionIndex: question.questionIndex, answers: distinct };
  return distinct.length === 1 ? { questionIndex: question.questionIndex, answers: distinct[0] } : null;
}
