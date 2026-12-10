import type { PromptImage } from '../../ai';
import type { QuizCaptureRef, QuizImageSourcePort } from '../application/interfaces/quizAnswer.interface';
import type { CaptureKeyReader } from './interfaces/quizModel.interface';

/** Capture photos by key: one R2 GET (Class B) each, never PUT / LIST (02 §6). */
export class CaptureQuizImageSource implements QuizImageSourcePort {
  constructor(private readonly captures: CaptureKeyReader) {}

  async read(ref: QuizCaptureRef): Promise<PromptImage> {
    const file = await this.captures.readImageByKey(ref.folder, ref.index, ref.name);
    return { data: file.body, mimeType: file.mimeType };
  }
}
