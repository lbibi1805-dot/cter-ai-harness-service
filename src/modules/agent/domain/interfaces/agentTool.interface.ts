import type { CitedChunk } from '../../../retrieval/domain/interfaces/retrieval.interface';
import type { AgentToolName, ToolBudgetGroup } from '../enums/agent.enums';

export interface ToolResult {
  /** Text handed back to the model. */
  content: string;
  /** Vault files this result actually showed the model — the only citable sources. */
  sources: string[];
  /** Passages shown to the model, kept for evaluation traces (faithfulness, context precision). */
  contexts?: CitedChunk[];
}

export interface AgentToolDefinition {
  name: AgentToolName;
  description: string;
  /** JSON Schema of the arguments object. */
  parameters: Record<string, unknown>;
}

/**
 * A capability the model may call. Research tools are read-only; a code workspace tool may only STAGE a change in
 * its own request-scoped session — the caller commits it with the turn (context v2 — 07 I3). No other side effect.
 */
export interface AgentTool extends AgentToolDefinition {
  /** Budget the call counts against; absent = research (AGENT_MAX_TOOL_CALLS). */
  readonly budgetGroup?: ToolBudgetGroup;
  /** Its output is vault content: the runner wraps it in the reference-material label (12/11 02 Bước 3). */
  readonly referenceMaterial?: boolean;
  execute(args: Record<string, unknown>): Promise<ToolResult>;
}
