import type { AIProvider } from '../../../ai';

/** The agent model the quiz reuses for both stages (no new model, 02 §5): provider + resolved model id. */
export interface QuizModelTarget {
  provider: AIProvider;
  model: string;
}

/** The capture module's direct read (one GET, no catalog LIST). */
export interface CaptureKeyReader {
  readImageByKey(folder: unknown, index: unknown, name: string): Promise<{ body: Buffer; mimeType: string }>;
}
