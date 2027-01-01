import type OpenAI from 'openai';
import type { ResponseInputItem, ResponseOutputItem } from 'openai/resources/responses/responses';
import { retryTransient, withTimeout } from '../../../../shared/resilience';
import { toResponsesHistory, toResponsesUserMessage } from '../../../ai';
import { isOpenAIReasoningModel } from '../../../ai/infrastructure/helpers/openaiTuning.helper';
import type { TextDeltaListener } from '../../../ai/domain/interfaces/aiProvider.port';
import { AGENT_TRANSPORT_ATTEMPTS, ModelTurnKind, type AgentToolDefinition, type ModelTurn, type ToolCallingSession, type ToolOutput, type TurnOptions } from '../../domain';
import { PromptContent } from '../../../ai/domain/interfaces/promptContent.interface';
import { ToolModelTimeouts } from '../interfaces/openaiResponsesToolModel.interface';
import { RESPONSES_COMPLETED_EVENT, RESPONSES_FUNCTION_CALL, RESPONSES_TEXT_DELTA_EVENT } from '../constants/openaiResponsesToolModel.constants';
import { toolChoiceFor } from '../helpers/openaiResponsesToolModel.helper';

/** A streamed turn, assembled from its delta events (`response.completed` carries the whole response). */
interface StreamedTurn {
  text: string;
  output: ResponseOutputItem[];
  usage: { inputTokens: number; outputTokens: number };
}

export class OpenAIResponsesSession implements ToolCallingSession {
  /** Full transcript resent each turn (stateless; no server-side conversation needed). */
  private readonly input: ResponseInputItem[];
  private readonly tools: OpenAI.Responses.FunctionTool[];

  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
    private readonly options: ToolModelTimeouts,
    systemPrompt: string,
    content: PromptContent,
    tools: AgentToolDefinition[],
  ) {
    this.input = [
      { role: 'system', content: [{ type: 'input_text', text: systemPrompt }] },
      ...toResponsesHistory(content.history),
      toResponsesUserMessage(content),
    ];
    this.tools = tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: false }));
  }

  async next(toolOutputs: ToolOutput[], options: TurnOptions, onDelta?: TextDeltaListener): Promise<ModelTurn> {
    for (const { callId, output } of toolOutputs) this.input.push({ type: 'function_call_output', call_id: callId, output });

    const request = {
      model: this.model, input: this.input, tools: this.tools, tool_choice: toolChoiceFor(options),
      ...(this.options.maxOutputTokens ? { max_output_tokens: this.options.maxOutputTokens } : {}),
      ...(options.lowLatency && this.options.reasoningEffort && isOpenAIReasoningModel(this.model)
        ? { reasoning: { effort: this.options.reasoningEffort } }
        : {}),
    };
    if (onDelta) return this.streamTurn(request, options, onDelta);

    const response = await retryTransient(
      () => withTimeout(
        this.client.responses.create(request),
        this.options.timeoutMs,
        `openai/${this.model} (agent)`,
      ),
      { maxAttempts: AGENT_TRANSPORT_ATTEMPTS, sleep: this.options.sleep },
    );

    // Echo every output item (reasoning included) so the next turn sees the full transcript.
    this.input.push(...(response.output as ResponseOutputItem[] as ResponseInputItem[]));
    const usage = { inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 };
    const calls = response.output
      .filter((item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === RESPONSES_FUNCTION_CALL)
      .map((item) => ({ id: item.call_id, name: item.name, arguments: item.arguments }));

    if (options.allowTools && calls.length > 0) return { kind: ModelTurnKind.TOOL_CALLS, calls, usage };
    return { kind: ModelTurnKind.FINAL, text: response.output_text ?? '', usage };
  }

  /**
   * Same turn, streamed: text deltas go to `onDelta` as they arrive and the finished turn is assembled from the
   * closing `response.completed` event (no retry — a retried stream would resend text the client already saw).
   */
  private async streamTurn(
    request: Omit<OpenAI.Responses.ResponseCreateParamsStreaming, 'stream'>,
    options: TurnOptions,
    onDelta: TextDeltaListener,
  ): Promise<ModelTurn> {
    const streamed = await withTimeout(
      this.collect(request, onDelta),
      this.options.timeoutMs,
      `openai/${this.model} (agent)`,
    );
    this.input.push(...(streamed.output as ResponseInputItem[]));
    const calls = streamed.output
      .filter((item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === RESPONSES_FUNCTION_CALL)
      .map((item) => ({ id: item.call_id, name: item.name, arguments: item.arguments }));

    if (options.allowTools && calls.length > 0) return { kind: ModelTurnKind.TOOL_CALLS, calls, usage: streamed.usage };
    return { kind: ModelTurnKind.FINAL, text: streamed.text, usage: streamed.usage };
  }

  private async collect(
    request: Omit<OpenAI.Responses.ResponseCreateParamsStreaming, 'stream'>,
    onDelta: TextDeltaListener,
  ): Promise<StreamedTurn> {
    const stream = await this.client.responses.create({ ...request, stream: true });
    let text = '';
    let completed: OpenAI.Responses.Response | undefined;
    for await (const event of stream) {
      if (event.type === RESPONSES_TEXT_DELTA_EVENT) {
        text += event.delta;
        onDelta(event.delta);
      } else if (event.type === RESPONSES_COMPLETED_EVENT) {
        completed = event.response;
      }
    }
    return {
      text: completed?.output_text ?? text,
      output: (completed?.output ?? []) as ResponseOutputItem[],
      usage: {
        inputTokens: completed?.usage?.input_tokens ?? 0,
        outputTokens: completed?.usage?.output_tokens ?? 0,
      },
    };
  }
}
