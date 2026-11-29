import { AgentBudget } from '../interfaces/agentBudget.interface';

export const DEFAULT_AGENT_BUDGET: AgentBudget = {
  maxToolCalls: 6,
  minToolCalls: 1,
  maxDurationMs: 180_000,
  maxDiagramValidations: 3,
  // 8 = list + read 2–3 files + search + 1–2 patch attempts + record_attempt (07 §5.1).
  maxCodeToolCalls: 8,
  // profile + 2–4 aggregates + 1–3 charts + relations / python cells (Q8).
  maxDatasetToolCalls: 10,
  maxToolResultChars: 6_000,
};
