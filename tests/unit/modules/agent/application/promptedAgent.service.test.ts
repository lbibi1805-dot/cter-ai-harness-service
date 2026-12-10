import { describe, it, expect } from 'vitest';
import { AIProvider } from '../../../../../src/modules/ai';
import { AgentFallbackReason, AgentToolName, ModelTurnKind, type AgentTool, type ToolCallingModel } from '../../../../../src/modules/agent/domain';
import { AgentRunner } from '../../../../../src/modules/agent/application/agentRunner.service';
import { PromptedAgentService } from '../../../../../src/modules/agent/application/promptedAgent.service';

const REQUEST = { provider: AIProvider.OPENAI, model: 'gpt-6-astra', systemPrompt: 'quiz system', content: { textContent: 'Q', imageBuffers: [] }, label: 'quiz' };
const BUDGET = { maxToolCalls: 3, minToolCalls: 1, maxDurationMs: 10_000, maxToolResultChars: 100 };

const searchTool: AgentTool = {
  name: AgentToolName.SEARCH_VAULT, description: 'search', parameters: { type: 'object', properties: {} },
  execute: async () => ({ content: 'found', sources: ['notes.md'] }),
} as unknown as AgentTool;

function model(seen: string[], fail = false): ToolCallingModel {
  let turn = 0;
  return {
    model: 'gpt-6-astra',
    startSession: (systemPrompt) => {
      seen.push(systemPrompt);
      return {
        next: async () => {
          if (fail) throw new Error('HTTP 500');
          turn++;
          if (turn === 1) return { kind: ModelTurnKind.TOOL_CALLS, calls: [{ id: 'c1', name: AgentToolName.SEARCH_VAULT, arguments: '{"query":"x"}' }], usage: { inputTokens: 1, outputTokens: 1 } };
          return { kind: ModelTurnKind.FINAL, text: '{"answers":[]}', usage: { inputTokens: 1, outputTokens: 1 } };
        },
      };
    },
  };
}

describe('PromptedAgentService', () => {
  it('runs the agent with the caller system prompt and reports the tool steps', async () => {
    const seen: string[] = [];
    const svc = new PromptedAgentService({ runner: new AgentRunner([searchTool], BUDGET), createModel: async () => ({ supported: true, model: model(seen) }) });
    const outcome = await svc.run(REQUEST);
    expect(seen).toEqual(['quiz system']);
    expect(outcome.ok && outcome.run.steps.map((s) => s.tool)).toEqual([AgentToolName.SEARCH_VAULT]);
    expect(outcome.ok && outcome.run.sourcesRead).toEqual(['notes.md']);
  });

  it('reports why it did not answer instead of falling back by itself', async () => {
    expect(await new PromptedAgentService(null).run(REQUEST)).toEqual({ ok: false, reason: AgentFallbackReason.AGENT_DISABLED });
    const unsupported = new PromptedAgentService({ runner: new AgentRunner([], BUDGET), createModel: async () => ({ supported: false, reason: AgentFallbackReason.UNSUPPORTED_MODEL }) });
    expect(await unsupported.run(REQUEST)).toEqual({ ok: false, reason: AgentFallbackReason.UNSUPPORTED_MODEL });
    const failing = new PromptedAgentService({ runner: new AgentRunner([searchTool], BUDGET), createModel: async () => ({ supported: true, model: model([], true) }) });
    expect(await failing.run(REQUEST)).toEqual({ ok: false, reason: AgentFallbackReason.AGENT_FAILED });
  });
});
