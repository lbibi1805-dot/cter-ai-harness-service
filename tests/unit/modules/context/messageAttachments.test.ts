import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { AIProvider, ModelCatalog } from '../../../../src/modules/ai';
import { AnswerMode, type Answerer } from '../../../../src/modules/agent/domain';
import { ChatService } from '../../../../src/modules/chat';
import { datasetAttachments } from '../../../../src/modules/chat/application/helpers/chatAttachments.helper';
import { createContextModule, DEFAULT_CONTEXT_SETTINGS, type AuxModel } from '../../../../src/modules/context';
import { ConversationService, InMemoryConversationStore, MessageAttachmentKind, NeonConversationStore, type ConversationStore } from '../../../../src/modules/conversation-store';
import type { DatasetSummary, DatasetTurns, PreparedDatasetTurn } from '../../../../src/modules/dataset';
import { FakeObjectStorage } from '../../../support/countingAdapters';
import { PgliteSqlClient } from '../../../support/pgliteSqlClient';
import { buildTestAiConfig } from '../../../support/configFixture';

/** Data files sent with a question are stored on the user message (migration 012) and come back on GET. */

function summary(id: string, name: string, tables: number, totalRows: number): DatasetSummary {
  return {
    id, name, format: 'csv' as DatasetSummary['format'], tables: Array.from({ length: tables }, () => ({}) as DatasetSummary['tables'][number]),
    totalRows, warnings: 0, reused: false, createdAt: '2026-12-01T00:00:00.000Z',
  };
}

const SALES = summary('ds_sales', 'sales.xlsx', 2, 81);
const OLD = summary('ds_old', 'old.csv', 1, 5);

/** Dataset port double: returns the conversation's datasets (incl. an earlier one), like hold-context does. */
const fakeDatasets: DatasetTurns = {
  maxPerRequest: 4,
  prepare: async (input) => (input.datasetIds?.length
    ? {
      datasets: [OLD, SALES], directCharts: [], contextBlock: 'PROFILE', tools: [], forceAgent: false,
      charts: () => [], finish: () => undefined,
    } satisfies PreparedDatasetTurn
    : null),
  ingest: async () => SALES,
  chart: async () => null,
};

const aux: AuxModel = { name: 'fake/aux', complete: async () => 'ok' };

function makeChat(store: ConversationStore) {
  const storage = new FakeObjectStorage();
  const conversations = new ConversationService(store, storage);
  const context = createContextModule(
    { settings: DEFAULT_CONTEXT_SETTINGS, aux: { provider: AIProvider.GEMINI, model: 'aux' }, timeouts: { imageNoteMs: 1000, imageNoteSyncMs: 1000, rewriteMs: 1000, compactMs: 1000 }, systemPrompt: 'STATIC SYSTEM' },
    { invocation: null as never, store, conversations, isProviderConfigured: () => true, auxModel: aux },
  );
  const answers: Answerer = { answer: async (req) => ({ text: 'Ä‘Ã£ Ä‘á»c', model: req.model, attempts: 1, contexts: [], mode: AnswerMode.SINGLE_SHOT }) };
  const chat = new ChatService(answers, new ModelCatalog(buildTestAiConfig()), {
    enabled: true, agentEnabled: false, isProviderConfigured: () => true, turns: context.turns, datasets: fakeDatasets,
  });
  const ask = async (question: string, datasetIds?: string[], conversationId?: string) => {
    const result = await chat.ask({
      provider: AIProvider.GEMINI, mode: AnswerMode.SINGLE_SHOT, content: { textContent: question, imageBuffers: [], history: [] },
      includeTrace: false, stream: false, ...(datasetIds ? { datasetIds } : {}), ...(conversationId ? { conversationId } : {}),
    });
    await context.turns.idle();
    return result;
  };
  return { ask, conversations };
}

describe('datasetAttachments helper', () => {
  it('keeps only the ids this request named, in request order, without duplicates or unknown ids', () => {
    expect(datasetAttachments(['ds_sales', 'ds_missing', 'ds_sales'], [OLD, SALES])).toEqual([
      { kind: MessageAttachmentKind.DATASET, name: 'sales.xlsx', datasetId: 'ds_sales', tables: 2, rows: 81 },
    ]);
    expect(datasetAttachments(undefined, [SALES])).toEqual([]);
    expect(datasetAttachments(['ds_sales'], undefined)).toEqual([]);
  });
});

let pg: PgliteSqlClient;
beforeAll(async () => { pg = new PgliteSqlClient(); });
afterAll(async () => { await pg.close(); });

describe.each([
  ['Neon SQL (PGlite)', () => new NeonConversationStore(pg)],
  ['in-memory', () => new InMemoryConversationStore()],
])('message attachments â€” %s', (_name, makeStore) => {
  beforeEach(async () => {
    await pg.db.exec('DROP TABLE IF EXISTS artifacts; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS conversations;');
  }, 60_000); // PGlite boots its WASM on the first query

  it('a question sent with a data file keeps a file entry on its user message; other messages have none', async () => {
    const c = makeChat(makeStore());
    const first = await c.ask('TÃ³m táº¯t file nÃ y', ['ds_sales']);
    const id = first.conversation!.conversationId;
    expect(first.conversation).toMatchObject({ persisted: true });
    await c.ask('cáº£m Æ¡n', undefined, id);

    const view = await c.conversations.get(id);
    const [askedWithFile, answer, plain] = view.messages;
    expect(askedWithFile).toMatchObject({ role: 'user', attachments: [{ kind: 'dataset', name: 'sales.xlsx', datasetId: 'ds_sales', tables: 2, rows: 81 }] });
    expect(answer.attachments).toBeNull();
    expect(plain.attachments).toBeNull();
  });
});

