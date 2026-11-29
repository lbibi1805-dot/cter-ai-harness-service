import { AgentToolName, ToolBudgetGroup, type AgentTool, type ToolResult } from '../../../agent/domain';
import type { CodeWorkspaceSession } from '../../application/codeWorkspaceSession';
import { PlanStepStatus } from '../../domain/enums/context.enums';
import {
  LIST_FILES_DESCRIPTION,
  PROPOSE_PATCH_DESCRIPTION,
  READ_FILE_DESCRIPTION,
  RECORD_ATTEMPT_DESCRIPTION,
  SEARCH_WORKSPACE_DESCRIPTION,
  UPDATE_PLAN_DESCRIPTION,
} from './constants/codeTools.constants';

const STEP_STATUSES = Object.values(PlanStepStatus) as string[];

function str(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' ? value : undefined;
}

function result(content: string): ToolResult {
  return { content, sources: [] };
}

function tool(name: AgentToolName, description: string, parameters: Record<string, unknown>, run: (args: Record<string, unknown>) => string): AgentTool {
  return { name, description, parameters, budgetGroup: ToolBudgetGroup.CODE, execute: async (args) => result(run(args)) };
}

const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

/**
 * Code workspace tools of one coding turn (context v2 — 07 §5.1), `ToolBudgetGroup.CODE`. They only read the
 * session or stage into it; `propose_patch` is left out below hint level L3 (05 §1: hints, no code).
 */
export function createCodeTools(session: CodeWorkspaceSession, options: { allowPatch: boolean }): AgentTool[] {
  const tools: AgentTool[] = [
    tool(AgentToolName.LIST_FILES, LIST_FILES_DESCRIPTION, object({}), () => session.listFiles()),
    tool(AgentToolName.READ_FILE, READ_FILE_DESCRIPTION, object({ path: { type: 'string' }, range: { type: 'string' } }, ['path']),
      (a) => session.readFile(str(a, 'path') ?? '', str(a, 'range')).text),
    tool(AgentToolName.SEARCH_WORKSPACE, SEARCH_WORKSPACE_DESCRIPTION, object({ query: { type: 'string' } }, ['query']), (a) => session.search(str(a, 'query') ?? '')),
    tool(AgentToolName.RECORD_ATTEMPT, RECORD_ATTEMPT_DESCRIPTION,
      object({ bugId: { type: 'string' }, signature: { type: 'string' }, hypothesis: { type: 'string' }, change: { type: 'string' } }, ['hypothesis', 'change']),
      (a) => session.recordAttempt({ ...(str(a, 'bugId') ? { bugId: str(a, 'bugId') } : {}), signature: str(a, 'signature') ?? '', hypothesis: str(a, 'hypothesis') ?? '', change: str(a, 'change') ?? '' })),
    tool(AgentToolName.UPDATE_PLAN, UPDATE_PLAN_DESCRIPTION,
      object({ goal: { type: 'string' }, steps: { type: 'array', items: object({ id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string', enum: STEP_STATUSES } }, ['title', 'status']) } }, ['steps']),
      (a) => {
        const steps = (Array.isArray(a.steps) ? a.steps : []).flatMap((s) => {
          const r = s as Record<string, unknown>;
          return typeof r?.title === 'string' && STEP_STATUSES.includes(String(r.status))
            ? [{ ...(typeof r.id === 'string' ? { id: r.id } : {}), title: r.title, status: r.status as PlanStepStatus }] : [];
        });
        return session.updatePlan(str(a, 'goal'), steps);
      }),
  ];
  if (options.allowPatch) {
    tools.push(tool(AgentToolName.PROPOSE_PATCH, PROPOSE_PATCH_DESCRIPTION,
      object({ path: { type: 'string' }, baseVersion: { type: 'integer' }, search: { type: 'string' }, replace: { type: 'string' }, newFile: { type: 'string' } }, ['path']),
      (a) => {
        const base = a.baseVersion;
        return session.proposePatch({
          path: str(a, 'path') ?? '', ...(typeof base === 'number' ? { baseVersion: base } : {}),
          ...(str(a, 'search') !== undefined ? { search: str(a, 'search') } : {}), ...(str(a, 'replace') !== undefined ? { replace: str(a, 'replace') } : {}),
          ...(str(a, 'newFile') !== undefined ? { newFile: str(a, 'newFile') } : {}),
        }).text;
      }));
  }
  return tools;
}
