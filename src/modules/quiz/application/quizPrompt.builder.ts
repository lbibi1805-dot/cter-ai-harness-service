import type { CompleteQuestion } from '../domain';
import { QUIZ_CONTEXT_HEADER, QUIZ_QUESTIONS_HEADER } from './constants/quizPrompts.constants';

/** User texts of the two stages; the system prompts are constants (quizPrompts.constants.ts). */
export class QuizPromptBuilder {
  /** Stage ①: how many images there are, in order, plus the optional context. */
  extractText(imageCount: number, context?: string): string {
    const lines = [`${imageCount} image(s) attached, numbered 1..${imageCount} in the order given. Transcribe the questions.`];
    if (context) lines.push('', QUIZ_CONTEXT_HEADER, context);
    return lines.join('\n');
  }

  /** Stage ②: the complete questions as JSON (normalized labels A, B, C…) plus the optional context. */
  answerText(questions: CompleteQuestion[], context?: string): string {
    const payload = questions.map((q) => ({
      question_index: q.questionIndex,
      selection: q.selection,
      stem: q.stem,
      options: q.options.map((o) => ({ label: o.label, text: o.text })),
    }));
    const lines = [QUIZ_QUESTIONS_HEADER, JSON.stringify(payload, null, 2)];
    if (context) lines.push('', QUIZ_CONTEXT_HEADER, context);
    return lines.join('\n');
  }
}
