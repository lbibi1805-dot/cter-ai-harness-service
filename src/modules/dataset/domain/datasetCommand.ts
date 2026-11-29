import { DatasetTask, ModelStyle } from './enums/dataset.enums';

export interface DatasetCommand {
  task: DatasetTask;
  /** Question text after the command (may be empty). */
  question: string;
  modelStyle?: ModelStyle;
}

const COMMAND = /^\/(inspect|eda|model)\b\s*/i;

/** `/inspect`, `/eda <câu hỏi>`, `/model [oltp|star] …` at the start of a question (cloak / extension). Null otherwise. */
export function parseDatasetCommand(text: string): DatasetCommand | null {
  const trimmed = text.trim();
  const match = trimmed.match(COMMAND);
  if (!match) return null;
  const task = match[1].toLowerCase() as DatasetTask;
  let question = trimmed.slice(match[0].length).trim();
  let modelStyle: ModelStyle | undefined;
  if (task === DatasetTask.MODEL) {
    const style = question.match(/^(oltp|star)\b\s*/i);
    if (style) {
      modelStyle = style[1].toLowerCase() as ModelStyle;
      question = question.slice(style[0].length).trim();
    }
  }
  return { task, question, ...(modelStyle ? { modelStyle } : {}) };
}

/** `task:` header / body field → task; unknown values are ignored (old clients, typos). */
export function parseDatasetTask(raw: unknown): DatasetTask | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim().toLowerCase();
  return (Object.values(DatasetTask) as string[]).includes(value) ? (value as DatasetTask) : undefined;
}

/** `ds_` + 24 hex: random, not guessable (05 T5). */
export function isDatasetId(value: unknown): value is string {
  return typeof value === 'string' && /^ds_[0-9a-f]{24}$/.test(value);
}

/** Chart ids `ch_` + 16 hex. */
export function isChartId(value: unknown): value is string {
  return typeof value === 'string' && /^ch_[0-9a-f]{16}$/.test(value);
}

/** Conversation keys: a chat conversation UUID or `canvas-<account>-<conversationId>`. */
export function isConversationKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(value);
}
