import type { QuizAutoRecord, QuizAutoRepository } from '../application/interfaces/quizAuto.interface';
import type { QuizTrace } from '../application/interfaces/quizAnswer.interface';

/** Used when auto-answer is off or object storage is not wired: every read is empty, every write is ignored. */
export class NoopQuizAutoRepository implements QuizAutoRepository {
  async putRecord(_record: QuizAutoRecord): Promise<void> {}
  async putTrace(_id: string, _trace: QuizTrace): Promise<void> {}
  async getTrace(_id: string): Promise<QuizTrace | null> { return null; }
  async listRecords(): Promise<QuizAutoRecord[]> { return []; }
  async delete(_id: string): Promise<void> {}
}
