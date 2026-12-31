import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { ObjectPrefix, type ObjectStorage } from '../../../shared/storage';
import type { QuizAutoRecord, QuizAutoRepository } from '../application/interfaces/quizAuto.interface';
import type { QuizTrace } from '../application/interfaces/quizAnswer.interface';

const RECORDS_PREFIX = `${ObjectPrefix.QUIZ_AUTO}records/`;
const TRACES_PREFIX = `${ObjectPrefix.QUIZ_AUTO}traces/`;

function recordKey(id: string): string {
  return `${RECORDS_PREFIX}${id}.json`;
}

function traceKey(id: string): string {
  return `${TRACES_PREFIX}${id}.json`;
}

/** Minimal shape check so a corrupt object never reaches the store (logged and skipped). */
function parseRecord(text: string): QuizAutoRecord | null {
  try {
    const value = JSON.parse(text) as Partial<QuizAutoRecord> | null;
    if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.capture || typeof value.status !== 'string') return null;
    return value as QuizAutoRecord;
  } catch {
    return null;
  }
}

function parseTrace(text: string): QuizTrace | null {
  try {
    const value = JSON.parse(text) as Partial<QuizTrace> | null;
    if (!value || typeof value !== 'object' || !value.read || !value.gate) return null;
    return value as QuizTrace;
  } catch {
    return null;
  }
}

/**
 * `QuizAutoRepository` over the app's `ObjectStorage` (same bucket as vault/datasets, R2 in prod, local disk in dev):
 * records under `quiz-auto/records/{id}.json`, traces under `quiz-auto/traces/{id}.json` (Q4).
 */
export class ObjectStorageQuizAutoRepository implements QuizAutoRepository {
  constructor(private readonly storage: ObjectStorage) {}

  async putRecord(record: QuizAutoRecord): Promise<void> {
    await this.storage.put(recordKey(record.id), JSON.stringify(record), { contentType: 'application/json' });
  }

  async putTrace(id: string, trace: QuizTrace): Promise<void> {
    await this.storage.put(traceKey(id), JSON.stringify(trace), { contentType: 'application/json' });
  }

  async getTrace(id: string): Promise<QuizTrace | null> {
    const object = await this.storage.get(traceKey(id));
    if (!object) return null;
    const trace = parseTrace(object.body.toString('utf-8'));
    if (!trace) {
      logger.warn(`[quiz-auto] corrupt trace ignored id=${id}`);
      return null;
    }
    return trace;
  }

  /** One LIST + one GET per object; corrupt objects are logged and skipped so boot still works. */
  async listRecords(): Promise<QuizAutoRecord[]> {
    const objects = await this.storage.list(RECORDS_PREFIX);
    const records = await Promise.all(objects.map(async (info) => {
      try {
        const object = await this.storage.get(info.key);
        if (!object) return null;
        const record = parseRecord(object.body.toString('utf-8'));
        if (!record) {
          logger.warn(`[quiz-auto] corrupt record ignored key=${info.key}`);
          return null;
        }
        return record;
      } catch (err) {
        logger.warn(`[quiz-auto] could not read record key=${info.key}: ${errorMessage(err)}`);
        return null;
      }
    }));
    return records.filter((record): record is QuizAutoRecord => record !== null);
  }

  async delete(id: string): Promise<void> {
    await this.storage.deleteMany([recordKey(id), traceKey(id)]);
  }
}
