import type { AgentTool } from '../../../agent/domain';
import type { CodeWorkspaceSession } from '../codeWorkspaceSession';
import type { ChatIntent, HintLevel } from '../../domain/enums/context.enums';
import type { CodeWorkspace, NewCodeFile, RenderedWorkspace, StackFact, WorkspaceFileContent } from '../../domain/interfaces/codeWorkspace.interface';

/** What a coding turn prepared in `begin` (07 §5.1) and needs again in `finish`. */
export interface CodeTurnPlan {
  intent: ChatIntent;
  turn: number;
  /** Workspace as stored (before this turn). */
  base: CodeWorkspace;
  baseRev: number;
  /** After the user's pastes / reports of this question (what the prompt shows). */
  preview: CodeWorkspace;
  previewContents: WorkspaceFileContent[];
  /** `code_file` rows of the user's pastes (written with the turn). */
  userFiles: NewCodeFile[];
  rejected: string[];
  /** ⑤'' block (skills + WORKSPACE); '' for a non-coding turn. */
  block: string;
  rendered: RenderedWorkspace | null;
  session: CodeWorkspaceSession | null;
  tools: AgentTool[];
  stackFacts: StackFact[];
  /** The user's changes moved the workspace (pastes, reports): it must be written even if the answer changes nothing. */
  changed: boolean;
  /** `code.hint_level` of the ledger (05 §1); below L3 there is no `propose_patch`. */
  hint: HintLevel;
}

/** What `finish` writes: every new `code_file` and the workspace row (rev + 1) when anything changed. */
export interface CodeTurnCommit {
  files: NewCodeFile[];
  workspace: CodeWorkspace;
  changed: boolean;
  rev: number;
  rejected: string[];
}

/** A workspace command answered without a model (07 I9). */
export interface WorkspaceCommandAnswer {
  text: string;
  commit: CodeTurnCommit | null;
}

/** Text of a prompt file by id (`skill.code.guide`, `domain.react`); null when the registry is off. */
export type CodePromptSource = (id: string) => string | null;
