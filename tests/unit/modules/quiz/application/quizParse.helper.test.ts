import { describe, it, expect } from 'vitest';
import { parseExtraction, parseProposedAnswers } from '../../../../../src/modules/quiz/application/helpers/quizParse.helper';
import { QuizSelection } from '../../../../../src/modules/quiz/domain';

describe('quiz parse helpers', () => {
  it('reads the stage ① JSON (fenced) and orders questions by image, then as listed', () => {
    const text = '```json\n' + JSON.stringify({
      questions: [
        { image: 2, question_index: '3', stem: 'c', options: [{ label: 'A', text: 'x' }], selection: 'multiple', cut_off: true, unreadable: ['glare'] },
        { image: 1, question_index: 1, stem: 'a', options: [{ label: null, text: 'y' }, 'junk'], selection: 'weird' },
      ],
    }) + '\n```';
    const questions = parseExtraction(text);
    expect(questions).toEqual([
      { questionIndex: '1', stem: 'a', options: [{ label: null, text: 'y' }, { label: null, text: '' }], selection: QuizSelection.UNKNOWN, cutOff: false, unreadable: [] },
      { questionIndex: '3', stem: 'c', options: [{ label: 'A', text: 'x' }], selection: QuizSelection.MULTIPLE, cutOff: true, unreadable: ['glare'] },
    ]);
  });

  it('returns null when stage ① did not answer with { questions: [...] }', () => {
    expect(parseExtraction('I cannot read this image')).toBeNull();
    expect(parseExtraction('{"items":[]}')).toBeNull();
  });

  it('reads stage ② answers given as a string or an array', () => {
    expect(parseProposedAnswers('{"answers":[{"question_index":"1","answers":"A"},{"question_index":2,"answers":["B","D",3]}]}')).toEqual([
      { questionIndex: '1', labels: ['A'] },
      { questionIndex: '2', labels: ['B', 'D'] },
    ]);
    expect(parseProposedAnswers('no json')).toEqual([]);
  });
});
