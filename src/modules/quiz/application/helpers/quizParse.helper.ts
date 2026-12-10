import { extractJsonObject } from '../../../../shared/text';
import { QuizSelection, type ExtractedOption, type ExtractedQuestion, type ProposedAnswer } from '../../domain';

const SELECTIONS = new Set<string>(Object.values(QuizSelection));

/**
 * Stage ① answer → questions. Tolerant about shapes (a missing field becomes "absent", which the gate
 * then rejects) but strict about JSON: null when there is no `{ "questions": [...] }` object (→ 502).
 * Questions are ordered by image number, then as listed (Q4).
 */
export function parseExtraction(text: string): ExtractedQuestion[] | null {
  const json = extractJsonObject(text);
  if (!json || !Array.isArray(json.questions)) return null;
  return json.questions
    .filter((raw): raw is Record<string, unknown> => !!raw && typeof raw === 'object')
    .map((raw, position) => ({ raw, position, image: typeof raw.image === 'number' && Number.isFinite(raw.image) ? raw.image : 0 }))
    .sort((a, b) => a.image - b.image || a.position - b.position)
    .map(({ raw }) => toExtractedQuestion(raw));
}

/** Stage ② answer → proposed answers; anything unreadable is simply missing (→ `no_answer` in stage ③). */
export function parseProposedAnswers(text: string): ProposedAnswer[] {
  const json = extractJsonObject(text);
  if (!json || !Array.isArray(json.answers)) return [];
  return json.answers
    .filter((raw): raw is Record<string, unknown> => !!raw && typeof raw === 'object')
    .map((raw) => ({ questionIndex: indexText(raw.question_index), labels: labelsOf(raw.answers) }));
}

function toExtractedQuestion(raw: Record<string, unknown>): ExtractedQuestion {
  const options = Array.isArray(raw.options) ? raw.options : [];
  return {
    questionIndex: indexText(raw.question_index),
    stem: typeof raw.stem === 'string' ? raw.stem : '',
    options: options.map(toOption),
    selection: typeof raw.selection === 'string' && SELECTIONS.has(raw.selection) ? (raw.selection as QuizSelection) : QuizSelection.UNKNOWN,
    cutOff: raw.cut_off === true,
    unreadable: Array.isArray(raw.unreadable) ? raw.unreadable.filter((note): note is string => typeof note === 'string' && note.trim() !== '') : [],
  };
}

function toOption(raw: unknown): ExtractedOption {
  if (!raw || typeof raw !== 'object') return { label: null, text: '' };
  const option = raw as Record<string, unknown>;
  return {
    label: typeof option.label === 'string' && option.label.trim() ? option.label : null,
    text: typeof option.text === 'string' ? option.text : '',
  };
}

function indexText(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return typeof raw === 'string' && raw.trim() ? raw : null;
}

function labelsOf(raw: unknown): string[] {
  if (typeof raw === 'string') return [raw];
  return Array.isArray(raw) ? raw.filter((label): label is string => typeof label === 'string') : [];
}
