import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import type { CaptureImageSink, CaptureStoredImage } from '../../capture';
import type { QuizAutoAnswerService } from '../application/quizAutoAnswer.service';

/**
 * `CaptureImageSink` adapter for the quiz auto-answer service (planning-30122026 02 §2).
 * Thin and defensive: `CaptureService.notify` is synchronous before the upload response,
 * so both handlers must never throw and never await the AI.
 */
export class CaptureQuizAutoSink implements CaptureImageSink {
  constructor(private readonly auto: Pick<QuizAutoAnswerService, 'onImageStored' | 'onImageDeleted'>) {}

  imageStored(image: CaptureStoredImage): void {
    try {
      this.auto.onImageStored(image);
    } catch (err) {
      logger.warn(`[quiz-auto] imageStored listener failed: ${errorMessage(err)}`);
    }
  }

  imageDeleted(folder: string, index: number, name: string): void {
    try {
      this.auto.onImageDeleted(folder, index, name);
    } catch (err) {
      logger.warn(`[quiz-auto] imageDeleted listener failed: ${errorMessage(err)}`);
    }
  }
}
