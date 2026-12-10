import { describe, it, expect } from 'vitest';
import { QuizSelection, QuizSkipReason, checkCompleteness, type ExtractedQuestion } from '../../../../../src/modules/quiz/domain';

function question(overrides: Partial<ExtractedQuestion> = {}): ExtractedQuestion {
  return {
    questionIndex: 'Question 1',
    stem: 'Which layer owns business rules?',
    options: [{ label: 'A', text: 'Domain' }, { label: 'B', text: 'Presentation' }, { label: 'C', text: 'Infrastructure' }],
    selection: QuizSelection.SINGLE,
    cutOff: false,
    unreadable: [],
    ...overrides,
  };
}

describe('checkCompleteness (02 §3, G1–G6)', () => {
  it('lets a complete question through with its printed number and A, B, C labels', () => {
    const { complete, skipped } = checkCompleteness([question()]);
    expect(skipped).toEqual([]);
    expect(complete).toEqual([{
      questionIndex: '1',
      stem: 'Which layer owns business rules?',
      options: [{ label: 'A', text: 'Domain' }, { label: 'B', text: 'Presentation' }, { label: 'C', text: 'Infrastructure' }],
      selection: QuizSelection.SINGLE,
    }]);
  });

  it.each([
    ['G1 no printed number', { questionIndex: null }, QuizSkipReason.MISSING_INDEX],
    ['G1 a label without digits', { questionIndex: 'Question' }, QuizSkipReason.MISSING_INDEX],
    ['G2 no stem', { stem: '  ' }, QuizSkipReason.MISSING_STEM],
    ['G3 one option', { options: [{ label: 'A', text: 'Only' }] }, QuizSkipReason.TOO_FEW_OPTIONS],
    ['G4 a gap (A, B, D)', { options: [{ label: 'A', text: 'a' }, { label: 'B', text: 'b' }, { label: 'D', text: 'd' }] }, QuizSkipReason.OPTION_GAP],
    ['G4 a duplicate label', { options: [{ label: 'A', text: 'a' }, { label: 'A', text: 'b' }] }, QuizSkipReason.OPTION_GAP],
    ['G4 not starting at A', { options: [{ label: 'B', text: 'b' }, { label: 'C', text: 'c' }] }, QuizSkipReason.OPTION_GAP],
    ['G4 printed and missing labels mixed', { options: [{ label: 'A', text: 'a' }, { label: null, text: 'b' }] }, QuizSkipReason.OPTION_GAP],
    ['G5 an option without text', { options: [{ label: 'A', text: 'a' }, { label: 'B', text: ' ' }] }, QuizSkipReason.EMPTY_OPTION],
    ['G6 cut off', { cutOff: true }, QuizSkipReason.OPTION_CUT_OFF],
    ['G6 unreadable part', { unreadable: ['option C blurred'] }, QuizSkipReason.UNREADABLE],
  ])('skips a question with %s', (_label, overrides, reason) => {
    const { complete, skipped } = checkCompleteness([question(overrides as Partial<ExtractedQuestion>)]);
    expect(complete).toEqual([]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].reasons).toContain(reason);
  });

  it('reports every failed rule of one question', () => {
    const { skipped } = checkCompleteness([question({ questionIndex: null, cutOff: true, options: [{ label: 'A', text: 'a' }] })]);
    expect(skipped[0]).toEqual({ questionIndex: null, reasons: [QuizSkipReason.MISSING_INDEX, QuizSkipReason.TOO_FEW_OPTIONS, QuizSkipReason.OPTION_CUT_OFF] });
  });

  it('normalizes lowercase / punctuated labels (a. → A, (b) → B)', () => {
    const { complete } = checkCompleteness([question({ options: [{ label: 'a.', text: 'x' }, { label: '(b)', text: 'y' }, { label: 'c)', text: 'z' }] })]);
    expect(complete[0].options.map((o) => o.label)).toEqual(['A', 'B', 'C']);
  });

  it('assigns A, B, C in order when the image prints no labels (Q4)', () => {
    const { complete } = checkCompleteness([question({ options: [{ label: null, text: 'x' }, { label: null, text: 'y' }] })]);
    expect(complete[0].options).toEqual([{ label: 'A', text: 'x' }, { label: 'B', text: 'y' }]);
  });

  it('answers UNKNOWN selection as single (Q7) and keeps MULTIPLE', () => {
    const { complete } = checkCompleteness([
      question({ questionIndex: '1', selection: QuizSelection.UNKNOWN }),
      question({ questionIndex: '2', selection: QuizSelection.MULTIPLE }),
    ]);
    expect(complete.map((q) => q.selection)).toEqual([QuizSelection.SINGLE, QuizSelection.MULTIPLE]);
  });

  it('keeps image order and drops a second complete copy of the same number', () => {
    const { complete, skipped } = checkCompleteness([
      question({ questionIndex: 'Câu 3' }), question({ questionIndex: '1' }), question({ questionIndex: '03' }),
    ]);
    expect(complete.map((q) => q.questionIndex)).toEqual(['3', '1']);
    expect(skipped).toEqual([{ questionIndex: '3', reasons: [QuizSkipReason.DUPLICATE_INDEX] }]);
  });
});
