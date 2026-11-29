import { describe, expect, it, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChatService, type ChatTurns } from '../../../../src/modules/chat';
import { toChatAnswerDto, toChatQuestion } from '../../../../src/modules/chat/presentation/mappers/chat.mapper';
import { ModelCatalog } from '../../../../src/modules/ai';
import { AgentToolName, AnswerMode, type AnswerRequest, type Answerer } from '../../../../src/modules/agent/domain';
import { ConversationPoller, canvasConversationUuid, type ConversationMessage } from '../../../../src/modules/conversation';
import { CanvasChartRenderer, DATASET_INSPECT_MODEL, DatasetTask, createDatasetModule, type DatasetModule } from '../../../../src/modules/dataset';
import type { CanvasAccountConfig } from '../../../../src/shared/canvas/interfaces/canvasAccount.interface';
import { StateManager } from '../../../../src/shared/state/processingStateStore';
import { FakeObjectStorage } from '../../../support/countingAdapters';
import { buildTestAiConfig } from '../../../support/configFixture';
import { FIXED_NOW, datasetSettings, fixture } from '../../../support/datasetFixture';

const SKILLS: Record<string, string> = { 'skill.dataset.context': 'CONTEXT', 'skill.dataset.eda': 'EDA', 'skill.dataset.model': 'MODEL' };

function datasets(storage: FakeObjectStorage, inspectCharts = 0): DatasetModule {
  return createDatasetModule(
    { settings: datasetSettings({ inspectCharts }), chatApiToken: 't' },
    { storage, skills: (id) => SKILLS[id] ?? null, charts: new CanvasChartRenderer(), now: () => FIXED_NOW },
  );
}

/** A fake model that, in agent mode, calls the dataset tools it was given (like a real tool loop would). */
function recordingAnswerer() {
  const requests: AnswerRequest[] = [];
  const answers: Answerer = {
    answer: async (request) => {
      requests.push(request);
      const chart = request.extraTools?.find((t) => t.name === AgentToolName.DATASET_CHART);
      const profile = request.extraTools?.find((t) => t.name === AgentToolName.DATASET_PROFILE);
      let text = 'trả lời thường';
      if (profile && chart) {
        const p = await profile.execute({ table: 'orders', columns: ['so_luong'] });
        await chart.execute({ kind: 'histogram', table: 'orders', column: 'so_luong' });
        text = `max so_luong = ${JSON.parse(p.content).columnProfiles[0].numeric.max}`;
      }
      return { text, model: request.model, attempts: 1, contexts: [], mode: request.mode ?? AnswerMode.SINGLE_SHOT };
    },
  };
  return { answers, requests };
}

/** /api/chat with datasets (02 §4, D9) and server-side conversations (hold context). */
describe('chat + datasets', () => {
  let storage: FakeObjectStorage;
  let module: DatasetModule;
  beforeEach(() => {
    storage = new FakeObjectStorage(() => FIXED_NOW.getTime());
    module = datasets(storage, 1);
  });

  function service(answers: Answerer, turns?: ChatTurns) {
    return new ChatService(answers, new ModelCatalog(buildTestAiConfig()), {
      enabled: true, agentEnabled: true, isProviderConfigured: () => true, datasets: module.turns!, datasetMaxBytes: 1234, ...(turns ? { turns } : {}),
    });
  }

  it('/inspect is answered from the report with no model call; charts + datasets in the DTO', async () => {
    const { answers, requests } = recordingAnswerer();
    const uploaded = await module.turns!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const answer = await service(answers).ask(toChatQuestion({ provider: 'gemini', question: '/inspect', datasetIds: [uploaded.id] }));
    expect(requests).toHaveLength(0);
    const dto = toChatAnswerDto(answer);
    expect(dto.model).toBe(DATASET_INSPECT_MODEL);
    expect(dto.text).toContain('Inspect — orders.csv');
    expect(dto.datasets![0].id).toBe(uploaded.id);
    expect(dto.charts![0].url).toBe(`/api/datasets/${uploaded.id}/charts/${dto.charts![0].chartId}`);
  });

  it('/eda: agent mode, profile summary + skill in the prompt, dataset tools, the tools’ charts in the DTO', async () => {
    const { answers, requests } = recordingAnswerer();
    const uploaded = await module.turns!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const answer = await service(answers).ask(toChatQuestion({ provider: 'gemini', question: '/eda số lượng có gì lạ?', datasetIds: [uploaded.id] }));
    expect(requests[0].mode).toBe(AnswerMode.AGENT);
    expect(requests[0].content.textContent.startsWith('số lượng có gì lạ?')).toBe(true);
    expect(requests[0].content.textContent).toContain('EDA');
    expect(requests[0].content.textContent).toContain(`Dataset \`${uploaded.id}\``);
    expect(answer.answer.text).toBe('max so_luong = 500');
    expect(toChatAnswerDto(answer).charts).toHaveLength(1);
  });

  it('server-side conversation: the dataset uploaded in turn 1 is still there in turn 2 without datasetIds', async () => {
    const { answers, requests } = recordingAnswerer();
    const turns: ChatTurns = {
      begin: async (input) => ({
        conversationId: '11111111-1111-4111-8111-111111111111', content: { textContent: input.question, imageBuffers: [] },
        finish: async () => ({ conversationId: '11111111-1111-4111-8111-111111111111', messageId: 'm', persisted: true }),
      }),
    };
    const chat = service(answers, turns);
    const uploaded = await module.turns!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    await chat.ask(toChatQuestion({ provider: 'gemini', question: 'tổng quan', datasetIds: [uploaded.id] }));
    await chat.ask(toChatQuestion({ provider: 'gemini', question: 'còn tỉnh nào bán nhiều nhất?', conversationId: '11111111-1111-4111-8111-111111111111' }));
    expect(requests[1].content.textContent).toContain(`Dataset \`${uploaded.id}\``);
    expect(requests[1].extraTools?.some((t) => t.name === AgentToolName.DATASET_AGGREGATE)).toBe(true);
  });

  it('a normal question without datasets is untouched; status reports dataset limits', async () => {
    const { answers, requests } = recordingAnswerer();
    const chat = service(answers);
    await chat.ask(toChatQuestion({ provider: 'gemini', question: 'xin chào', mode: 'single-shot' }));
    expect(requests[0].mode).toBe(AnswerMode.SINGLE_SHOT);
    expect(requests[0].extraTools).toBeUndefined();
    expect(chat.status().datasets).toEqual({ enabled: true, maxBytes: 1234, maxPerRequest: 5 });
  });

  it('mapper: datasetIds / task validation; /inspect alone is a valid question', () => {
    expect(toChatQuestion({ provider: 'gemini', question: '/inspect' }).datasetTask).toBe(DatasetTask.INSPECT);
    expect(toChatQuestion({ provider: 'gemini', question: '', task: 'model', datasetIds: ['ds_0123456789abcdef01234567'] }).datasetTask).toBe(DatasetTask.MODEL);
    expect(() => toChatQuestion({ provider: 'gemini', question: 'x', datasetIds: ['../etc'] })).toThrow(/not a dataset id/);
    expect(() => toChatQuestion({ provider: 'gemini', question: 'x', datasetIds: 'ds_x' })).toThrow(/must be an array/);
    expect(toChatQuestion({ provider: 'gemini', question: '/essay viết', task: 'eda' }).datasetTask).toBeUndefined();
  });
});

const ACCOUNT: CanvasAccountConfig = { url: 'https://canvas.test', apiKey: 'tok', index: 1 };
const CANVAS_CONV = 42;

class FakeCanvas {
  messages: ConversationMessage[] = [];
  replies: { body: string; attachments?: string[] }[] = [];
  uploads: { name: string; type: string; size: number }[] = [];
  files = new Map<string, Buffer>();
  private nextId = 1000;
  private clock = 0;
  at() {
    return new Date(Date.UTC(2026, 10, 29, 0, 0, ++this.clock)).toISOString();
  }
  async listSettingsConversations() { return [{ id: 10, subject: '[CFH:SETTINGS] Canvas Settings' }]; }
  async readSettings() { return { activeConversationId: CANVAS_CONV, sawSystemPrompt: false }; }
  async listMessages() { return this.messages; }
  async addReply(_c: number, body: string, attachments?: string[]) {
    this.replies.push({ body, ...(attachments ? { attachments } : {}) });
    this.messages.push({ id: this.nextId++, body, createdAt: this.at(), attachments: [] });
  }
  async uploadAttachment(name: string, type: string, bytes: Buffer) {
    this.uploads.push({ name, type, size: bytes.length });
    return `file-${this.uploads.length}`;
  }
  async downloadAttachment(url: string) { return this.files.get(url) ?? Buffer.alloc(0); }
  request(id: number, question: string, headers: Record<string, string> = {}, files: { name: string; type: string; bytes: Buffer }[] = []) {
    const attachments = files.map((f, i) => {
      const url = `https://canvas.test/files/${id}-${i}`;
      this.files.set(url, f.bytes);
      return { id: `${id}-${i}`, filename: f.name, url, contentType: f.type };
    });
    const head = Object.entries({ provider: 'gemini', ...headers }).map(([k, v]) => `${k}: ${v}`).join('\n');
    this.messages.push({ id, body: `[CFH:REQUEST]\n${head}\n\n${question}`, createdAt: this.at(), attachments });
  }
}

function poller(module: DatasetModule | null, answers: Answerer) {
  const canvas = new FakeCanvas();
  const state = new StateManager(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-ds-')), 'processed.json'));
  state.load();
  const job = new ConversationPoller(new ModelCatalog(buildTestAiConfig()), state, answers, {
    createClient: () => canvas as never, ...(module?.turns ? { datasets: module.turns } : {}),
  });
  return { canvas, poll: () => job.pollAccountConversations(ACCOUNT) };
}

/** I1: Canvas attachment → dataset → REPLY, entirely through Canvas (AC8), holding the conversation's datasets. */
describe('Canvas poller + datasets (I1)', () => {
  it('XLSX attachment + task: inspect → REPLY with the Inspect report, no model call, charts as attachments', async () => {
    const storage = new FakeObjectStorage(() => FIXED_NOW.getTime());
    const { answers, requests } = recordingAnswerer();
    const { canvas, poll } = poller(datasets(storage, 2), answers);
    canvas.request(1, '', { task: 'inspect' }, [{ name: 'sales.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: fixture('sales.xlsx') }]);
    await poll();
    expect(requests).toHaveLength(0);
    expect(canvas.replies[0].body).toContain('model: dataset-inspect');
    expect(canvas.replies[0].body).toContain('Inspect — sales.xlsx');
    expect(canvas.replies[0].attachments).toEqual(['file-1', 'file-2']);
    expect(canvas.uploads.every((u) => u.type === 'image/png' && u.size > 0)).toBe(true);
    // Indexed under the same key as the server-side conversation of this Canvas conversation.
    expect([...storage.objects.keys()]).toContain(`datasets/_conversations/${canvasConversationUuid(ACCOUNT.index, CANVAS_CONV)}.json`);
  });

  it('a later /eda request without attachment still sees the dataset (hold context) and gets chart attachments', async () => {
    const storage = new FakeObjectStorage(() => FIXED_NOW.getTime());
    const { answers, requests } = recordingAnswerer();
    const { canvas, poll } = poller(datasets(storage), answers);
    canvas.request(1, 'đây là dữ liệu', {}, [{ name: 'orders.csv', type: 'text/csv', bytes: fixture('orders.csv') }]);
    await poll();
    expect(requests[0].content.textContent).toMatch(/\[dataset ds_[0-9a-f]+: orders\.csv · 1 bảng · 61 dòng\]/);
    canvas.request(2, '/eda số lượng bất thường?');
    await poll();
    expect(requests[1].mode).toBe(AnswerMode.AGENT);
    expect(requests[1].content.textContent).toContain('EDA');
    expect(canvas.replies[1].body).toContain('max so_luong = 500');
    expect(canvas.replies[1].attachments).toHaveLength(1);
  });

  it('a non-table file keeps the old note; an unreadable table file says why; datasets off = old behaviour', async () => {
    const storage = new FakeObjectStorage(() => FIXED_NOW.getTime());
    const { answers, requests } = recordingAnswerer();
    const on = poller(datasets(storage), answers);
    on.canvas.request(1, 'xem file', {}, [
      { name: 'report.pdf', type: 'application/pdf', bytes: fixture('not-table.pdf') },
      { name: 'study.sas7bdat', type: 'application/octet-stream', bytes: fixture('study.sas7bdat') },
    ]);
    await on.poll();
    expect(requests[0].content.textContent).toContain('[attachment: report.pdf]');
    expect(requests[0].content.textContent).toMatch(/\[attachment study\.sas7bdat: không đọc được dữ liệu bảng — File SAS/);
    const off = poller(null, answers);
    off.canvas.request(1, 'xem file', {}, [{ name: 'orders.csv', type: 'text/csv', bytes: fixture('orders.csv') }]);
    await off.poll();
    expect(requests[1].content.textContent).toBe('xem file\n[attachment: orders.csv]');
    expect(requests[1].extraTools).toBeUndefined();
    expect(off.canvas.replies[0].attachments).toBeUndefined();
  });
});
