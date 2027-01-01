import { describe, it, expect } from 'vitest';
import { AIProvider, type AnswerStream, type ModelCatalog } from '../../../../../src/modules/ai';
import { AgentToolName, AnswerMode, ModelTurnKind, type AgentTool, type Answerer, type ToolCallingModel, type TurnOptions } from '../../../../../src/modules/agent/domain';
import { AgentRunner } from '../../../../../src/modules/agent/application/agentRunner.service';
import { PromptedAgentService } from '../../../../../src/modules/agent/application/promptedAgent.service';
import { ChatService } from '../../../../../src/modules/chat/application/chat.service';
import type { ChatQuestion } from '../../../../../src/modules/chat/application/interfaces/chat.interface';

const SKILL = 'covestro-interview';
const BUDGET = { maxToolCalls: 3, minToolCalls: 1, maxDurationMs: 10_000, maxToolResultChars: 100 };
const USAGE = { inputTokens: 10, outputTokens: 2 };
const QUESTION = { provider: AIProvider.OPENAI, mode: AnswerMode.AGENT, skill: SKILL, content: { textContent: 'Q', imageBuffers: [] } } as unknown as ChatQuestion;
const searchTool = { name: AgentToolName.SEARCH_VAULT, description: '', parameters: {}, execute: async () => ({ content: 'x', sources: [] }) } as unknown as AgentTool;

/** Streams two deltas, then answers (or fails after the first delta). */
function setup(options: { fail?: boolean; lowLatency?: boolean } = {}) {
  const turns: TurnOptions[] = [];
  const events: string[] = [];
  const model: ToolCallingModel = {
    model: 'gpt-6-astra',
    startSession: () => ({
      next: async (_outputs, turn, onDelta) => {
        turns.push(turn);
        if (turn.requireTool) return { kind: ModelTurnKind.TOOL_CALLS, calls: [{ id: 'c', name: AgentToolName.SEARCH_VAULT, arguments: '{}' }], usage: USAGE };
        onDelta?.('Overall ');
        if (options.fail) throw new Error('stream cut');
        onDelta?.('answer');
        events.push('model-finished');
        return { kind: ModelTurnKind.FINAL, text: 'Overall answer', usage: USAGE };
      },
    }),
  };
  const answers: Answerer = {
    answer: async (request) => {
      request.stream?.delta('fallback');
      return { text: 'fallback', model: 'gpt-6-astra', attempts: 1, contexts: [], mode: AnswerMode.AGENT };
    },
  };
  const chat = new ChatService(
    answers,
    { resolve: () => 'gpt-6-astra', isAllowed: () => true, allowedModels: () => [] } as unknown as ModelCatalog,
    {
      enabled: true, agentEnabled: true, isProviderConfigured: () => true,
      prompted: new PromptedAgentService({ runner: new AgentRunner([searchTool], BUDGET), createModel: async () => ({ supported: true, model }) }),
      skills: new Map([[SKILL, { buildSystemPrompt: async () => 'prompt', ...(options.lowLatency ? { lowLatency: true } : {}) }]]),
    },
  );
  const stream: AnswerStream = { delta: (text) => events.push(text), reset: () => events.push('reset') };
  return { chat, stream, events, turns };
}

describe('ChatService skill route: streaming', () => {
  it('streams the answer while the model writes and reports the timings', async () => {
    const { chat, stream, events, turns } = setup({ lowLatency: true });
    const answer = await chat.ask(QUESTION, stream);
    expect(events).toEqual(['Overall ', 'answer', 'model-finished']);
    expect(answer.answer.text).toBe('Overall answer');
    expect(answer.answer.timings).toMatchObject({ ttftMs: expect.any(Number), totalMs: expect.any(Number), inputTokens: 10, outputTokens: 2 });
    expect(turns).toEqual([{ allowTools: true, requireTool: false, lowLatency: true }]);
  });

  it('keeps the forced tool call for a skill that is not low latency', async () => {
    const { chat, stream, turns } = setup();
    await chat.ask(QUESTION, stream);
    expect(turns.map((turn) => turn.requireTool)).toEqual([true, false]);
    expect(turns[0]).not.toHaveProperty('lowLatency');
  });

  it('drops the partial text before the normal path answers when the skill run fails', async () => {
    const { chat, stream, events } = setup({ fail: true, lowLatency: true });
    const answer = await chat.ask(QUESTION, stream);
    expect(events).toEqual(['Overall ', 'reset', 'fallback']);
    expect(answer.answer.text).toBe('fallback');
  });
});
