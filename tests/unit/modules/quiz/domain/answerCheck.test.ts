import { describe, it, expect } from 'vitest';
import { QuizSelection, QuizSkipReason, checkAnswers, type CompleteQuestion } from '../../../../../src/modules/quiz/domain';

const OPTIONS = ['A', 'B', 'C', 'D'].map((label) => ({ label, text: `option ${label}` }));
const single: CompleteQuestion = { questionIndex: '1', stem: 's', options: OPTIONS, selection: QuizSelection.SINGLE };
const multiple: CompleteQuestion = { questionIndex: '2', stem: 'm', options: OPTIONS, selection: QuizSelection.MULTIPLE };

describe('checkAnswers (02 §7)', () => {
  it('returns one label as a string for a single-choice question', () => {
    expect(checkAnswers([single], [{ questionIndex: '1', labels: ['b'] }]).answers).toEqual([{ questionIndex: '1', answers: 'B' }]);
  });

  it('returns labels deduped in option order as an array for a multiple-choice question', () => {
    const { answers } = checkAnswers([multiple], [{ questionIndex: 'Question 2', labels: ['D', 'a', 'D.'] }]);
    expect(answers).toEqual([{ questionIndex: '2', answers: ['A', 'D'] }]);
  });

  it('keeps an array even when only one label is right on a multiple-choice question (Q3)', () => {
    expect(checkAnswers([multiple], [{ questionIndex: '2', labels: ['C'] }]).answers).toEqual([{ questionIndex: '2', answers: ['C'] }]);
  });

  it.each([
    ['an unknown label', [{ questionIndex: '1', labels: ['E'] }]],
    ['two labels on a single-choice question', [{ questionIndex: '1', labels: ['A', 'B'] }]],
    ['no labels', [{ questionIndex: '1', labels: [] }]],
    ['no entry for the question', [{ questionIndex: '9', labels: ['A'] }]],
    ['option text instead of a label', [{ questionIndex: '1', labels: ['option A'] }]],
  ])('skips the question with no_answer for %s', (_label, proposed) => {
    const result = checkAnswers([single], proposed);
    expect(result.answers).toEqual([]);
    expect(result.skipped).toEqual([{ questionIndex: '1', reasons: [QuizSkipReason.NO_ANSWER] }]);
  });

  it('keeps question order and ignores answers for questions that did not pass the gate', () => {
    const result = checkAnswers([single, multiple], [{ questionIndex: '2', labels: ['B'] }, { questionIndex: '7', labels: ['A'] }, { questionIndex: '1', labels: ['C'] }]);
    expect(result.answers).toEqual([{ questionIndex: '1', answers: 'C' }, { questionIndex: '2', answers: ['B'] }]);
  });
});
