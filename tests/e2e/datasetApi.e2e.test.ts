import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import { HttpServer } from '../../src/bootstrap/httpServer';
import { createChatModule } from '../../src/modules/chat';
import { ModelCatalog } from '../../src/modules/ai';
import { AgentToolName, AnswerMode, type Answerer } from '../../src/modules/agent/domain';
import { createDatasetModule } from '../../src/modules/dataset';
import { LocalDiskObjectStorage } from '../../src/shared/storage';
import { buildTestAiConfig } from '../support/configFixture';
import { datasetSettings, fixture } from '../support/datasetFixture';

/**
 * E1 offline (05 §4): the real HTTP server with /api/datasets + /api/chat over fetch, local-disk object storage in a
 * temp dir (no R2, no Neon, no network). The answering model is a fake that drives the dataset tools like an agent.
 */
const TOKEN = 'e2e-token';
let server: HttpServer;
let base: string;
let dir: string;
const prompts: string[] = [];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataset-e2e-'));
  const storage = new LocalDiskObjectStorage(dir);
  const datasets = createDatasetModule({ settings: datasetSettings({ inspectCharts: 1 }), chatApiToken: TOKEN }, { storage, skills: () => 'SKILL' });
  const answers: Answerer = {
    answer: async (request) => {
      prompts.push(request.content.textContent);
      const aggregate = request.extraTools?.find((t) => t.name === AgentToolName.DATASET_AGGREGATE);
      const chart = request.extraTools?.find((t) => t.name === AgentToolName.DATASET_CHART);
      if (!aggregate || !chart) return { text: 'no tools', model: request.model, attempts: 1, contexts: [] };
      const result = await aggregate.execute({ table: 'orders', group_by: [{ col: 'trang_thai' }], metrics: [{ fn: 'count', as: 'n' }] });
      await chart.execute({ kind: 'bar', table: 'orders', aggregate: { group_by: [{ col: 'trang_thai' }], metrics: [{ fn: 'count', as: 'n' }] } });
      return { text: result.content, model: request.model, attempts: 1, contexts: [], mode: AnswerMode.AGENT };
    },
  };
  const chat = createChatModule({ chatApiToken: TOKEN }, {
    answers, catalog: new ModelCatalog(buildTestAiConfig()), agentEnabled: true, isProviderConfigured: () => true,
    datasets: datasets.turns!, datasetMaxBytes: datasetSettings().limits.maxBytes,
  });
  server = new HttpServer(0, [chat.router, datasets.router], []);
  await server.start();
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const auth = { Authorization: `Bearer ${TOKEN}` };

describe('E1 — /api/datasets + /api/chat over real HTTP', () => {
  it('upload a CSV and an XLSX, /inspect without a model, then /eda with tools and a chart', async () => {
    const csv = await fetch(`${base}/api/datasets?name=orders.csv`, { method: 'POST', headers: auth, body: new Uint8Array(fixture('orders.csv')) });
    expect(csv.status).toBe(201);
    const csvId = (await csv.json()).dataset.id as string;
    const xlsx = await fetch(`${base}/api/datasets?name=sales.xlsx`, { method: 'POST', headers: auth, body: new Uint8Array(fixture('sales.xlsx')) });
    expect((await xlsx.json()).dataset.tables).toHaveLength(3);

    const inspect = await fetch(`${base}/api/chat`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'gemini', question: '/inspect', datasetIds: [csvId] }) });
    const inspected = await inspect.json();
    expect(inspected.model).toBe('dataset-inspect');
    expect(inspected.text).toContain('Inspect — orders.csv');
    expect(prompts).toHaveLength(0);
    const png = await fetch(`${base}${inspected.charts[0].url}`, { headers: auth });
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await png.arrayBuffer()).subarray(1, 4).toString()).toBe('PNG');

    const eda = await fetch(`${base}/api/chat`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'gemini', question: '/eda trạng thái đơn?', datasetIds: [csvId] }) });
    const answered = await eda.json();
    expect(answered.mode).toBe(AnswerMode.AGENT);
    expect(answered.text).toMatch(/\| trang_thai \| n \|/);
    expect(answered.charts).toHaveLength(1);
    expect(prompts[0]).toContain('SKILL');
  });

  it('streams /inspect as NDJSON too; refuses without token and explains unreadable files', async () => {
    const up = await fetch(`${base}/api/datasets?name=customers.csv`, { method: 'POST', headers: auth, body: new Uint8Array(fixture('customers.csv')) });
    const id = (await up.json()).dataset.id;
    const streamed = await fetch(`${base}/api/chat`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'gemini', question: '/inspect', datasetIds: [id], stream: true }) });
    const lines = (await streamed.text()).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.at(-1).type).toBe('done');
    expect(lines.at(-1).text).toContain('Inspect — customers.csv');
    expect((await fetch(`${base}/api/datasets?name=a.csv`, { method: 'POST', body: 'a,b\n1,2\n' })).status).toBe(401);
    const bomb = await fetch(`${base}/api/datasets?name=zip-bomb.zip`, { method: 'POST', headers: auth, body: new Uint8Array(fixture('zip-bomb.zip')) });
    expect(bomb.status).toBe(400);
    expect((await bomb.json()).error).toMatch(/zip bomb/);
    const status = await (await fetch(`${base}/api/chat/status`, { headers: auth })).json();
    expect(status.datasets).toEqual({ enabled: true, maxBytes: 26214400, maxPerRequest: 5 });
  });
});
