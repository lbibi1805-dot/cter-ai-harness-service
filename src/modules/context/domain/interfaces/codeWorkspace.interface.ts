import type { AttemptResult, BugStatus, CodeOrigin, PatchRejection, PlanStepStatus, WorkspaceChangeType, WorkspaceCommand } from '../enums/context.enums';

/** One path of the workspace: its CURRENT version (the content is the `code_file` artifact `artifactId`). */
export interface WorkspaceFile {
  path: string;
  version: number;
  artifactId: string;
  /** sha256 prefix of the content (dedupe: the same paste twice is not a new version). */
  hash: string;
  chars: number;
  language: string;
  origin: CodeOrigin;
  changedAtTurn: number;
  /** One line: first exported symbol (deterministic, no LLM). */
  purpose: string;
}

export interface PlanStep {
  id: string;
  title: string;
  status: PlanStepStatus;
  changedAtTurn: number;
}

export interface TaskPlan {
  goal: string;
  steps: PlanStep[];
}

export interface BugAttempt {
  turn: number;
  /** "patch Cart.tsx v3→v4" or what the assistant said it changed. */
  change: string;
  hypothesis: string;
  result: AttemptResult;
  /** What the user reported back (error text, "chạy được rồi"). */
  evidence?: string;
}

export interface WorkspaceBug {
  id: string;
  signature: string;
  status: BugStatus;
  openedAtTurn: number;
  file?: string;
  /** Last error text, verbatim (≤ CODE_ERROR_MAX_CHARS). */
  lastError: string;
  hypothesis?: string;
  attempts: BugAttempt[];
  closedAtTurn?: number;
}

/** `conversations.workspace` (07 §2): pinned, never compacted. */
export interface CodeWorkspace {
  v: 1;
  files: WorkspaceFile[];
  plan: TaskPlan | null;
  bugs: WorkspaceBug[];
  nextBugId: number;
  nextStepId: number;
  /** Turn of the last change (prompt heading: "cập nhật T14"). */
  updatedAtTurn: number;
}

/** A path with its current text, as the assembler and the tools see it. */
export interface WorkspaceFileContent {
  file: WorkspaceFile;
  code: string;
}

export interface FileChange {
  type: WorkspaceChangeType.FILE;
  path: string;
  code: string;
  language: string;
  origin: CodeOrigin;
  /** Required when the path exists: must be its current version (07 I2). */
  baseVersion?: number;
}

export interface PatchChange {
  type: WorkspaceChangeType.PATCH;
  path: string;
  baseVersion: number;
  search: string;
  replace: string;
}

export interface PlanChange {
  type: WorkspaceChangeType.PLAN;
  goal?: string;
  steps: { id?: string; title: string; status: PlanStepStatus }[];
}

export interface AttemptChange {
  type: WorkspaceChangeType.ATTEMPT;
  bugId?: string;
  signature: string;
  hypothesis: string;
  change: string;
}

export interface ErrorReportChange {
  type: WorkspaceChangeType.ERROR_REPORT;
  signature: string;
  error: string;
  hypothesis?: string;
  file?: string;
}

export interface FixedReportChange {
  type: WorkspaceChangeType.FIXED_REPORT;
  evidence: string;
}

export interface ForgetChange {
  type: WorkspaceChangeType.FORGET;
  path: string;
}

export interface BugCloseChange {
  type: WorkspaceChangeType.BUG_CLOSE;
  bugId: string;
}

export type WorkspaceChange = FileChange | PatchChange | PlanChange | AttemptChange | ErrorReportChange | FixedReportChange | ForgetChange | BugCloseChange;

/** A new `code_file` version to store as an artifact. */
export interface NewCodeFile {
  artifactId: string;
  path: string;
  version: number;
  baseVersion: number | null;
  code: string;
  language: string;
  origin: CodeOrigin;
}

export interface WorkspaceCommit {
  workspace: CodeWorkspace;
  files: NewCodeFile[];
  /** Changes refused, with the reason (logged + in the manifest; the turn is never failed). */
  rejected: string[];
  changed: boolean;
}

export type PatchOutcome = { ok: true; code: string } | { ok: false; reason: PatchRejection; detail: string };

/** CODE_* settings (06 §3). */
export interface CodeSettings {
  enabled: boolean;
  maxFiles: number;
  fileMaxChars: number;
  focusMaxChars: number;
  stateWaitMs: number;
  debugRenderAttempts: number;
  debugMaxFailed: number;
}

/** What the ⑤'' block showed (manifest `workspace`, 07 §6). */
export interface RenderedWorkspace {
  text: string;
  rev: number;
  focus: string[];
  outline: string[];
  omitted: string[];
}

/** A fenced block of a message. */
export interface CodeBlock {
  language: string;
  code: string;
  path?: string;
  baseVersion?: number;
}

/** An error the user reported (stack trace / message), matched against the known signatures. */
export interface ReportedError {
  signature: string;
  hypothesis: string;
  text: string;
  file?: string;
}

/** A stack fact read from a pasted package.json (ledger op with evidence, 07 §5.3). */
export interface StackFact {
  key: string;
  statement: string;
  evidence: string;
}

/** Deterministic reading of a question (07 §5.1 intake). */
export interface CodeIntake {
  files: FileChange[];
  errors: ReportedError[];
  stackFacts: StackFact[];
  /** The user says the last fix worked ("chạy được rồi"). */
  fixed: boolean;
}

export interface ParsedWorkspaceCommand {
  command: WorkspaceCommand;
  /** `/file <path>`, `/forget <path>`, `/bug close <id>`. */
  argument: string;
}

/** Working state of one `commitWorkspace` call (staged changes apply on top of each other). */
export interface WorkspaceCommitState {
  ws: CodeWorkspace;
  /** path → current text during the commit. */
  code: Map<string, string>;
  /** path → version before this commit (stale-base check). */
  committed: Map<string, number>;
  touched: Map<string, { origin: CodeOrigin; language: string }>;
  rejected: string[];
  recordedAttempt: boolean;
}
