/** ARTIFACT_RESOLVER_MODE (note 17 §7). */
export enum ArtifactResolverMode {
  /** Old behaviour: a design word inlines the latest c4_spec, an image word re-attaches the latest user images. */
  OFF = 'off',
  /** Rule scoring only (ambiguous → ask back with a default). */
  RULES = 'rules',
  /** Rules, then the aux resolver when the rules are not sure (falls back to RULES without an aux resolver). */
  RULES_AUX = 'rules+aux',
}

/** Time/order words of a reference ("bản trước đó", "đầu tiên", "khác gì bản trước"). */
export enum TemporalCue {
  LATEST = 'latest',
  /** Parent of the newest version when there is a chain, otherwise the newest. */
  PREVIOUS = 'previous',
  FIRST = 'first',
  /** Head of the version chain AND its parent. */
  COMPARE = 'compare',
}

/** Tools the agent can call to read this conversation's artifacts (note 17 step 8). */
export enum ArtifactToolName {
  LIST_ARTIFACTS = 'list_artifacts',
  GET_ARTIFACT = 'get_artifact',
}

/** `get_artifact` part argument. */
export enum ArtifactPart {
  ALL = 'all',
  SPEC = 'spec',
  PUML = 'puml',
  OCR = 'ocr',
}

/** How a design note's data_json was produced. */
export enum DesignNoteSource {
  HEURISTIC = 'heuristic',
  AUX = 'aux',
}

/** What a Fact Ledger entry is (planning 22/11 context v2 — 04 §2). */
export enum FactKind {
  DECISION = 'decision',
  CONSTRAINT = 'constraint',
  REQUIREMENT = 'requirement',
  PREFERENCE = 'preference',
  FACT = 'fact',
  /** Suggested by the assistant: not a decision until the user accepts it (04 N3). */
  PROPOSAL = 'proposal',
  /** "Giả sử…", "nếu như…": never a decision. */
  HYPOTHESIS = 'hypothesis',
}

/** Lifecycle of a fact; facts are never deleted (append-only, 04 N1). */
export enum FactStatus {
  ACTIVE = 'active',
  /** Replaced by a newer fact (`supersededBy`). */
  SUPERSEDED = 'superseded',
  /** Withdrawn with no replacement. */
  RETRACTED = 'retracted',
}

/** Who stated the fact. */
export enum FactSource {
  USER = 'user',
  ASSISTANT = 'assistant',
}

/** Operation the aux model proposes on the ledger; the domain applies and validates it (04 N2). */
export enum LedgerOpType {
  ADD = 'ADD',
  SUPERSEDE = 'SUPERSEDE',
  RETRACT = 'RETRACT',
  NOOP = 'NOOP',
}

/** CONTEXT_LEDGER_TRIGGER: when the ledger job calls the aux model. */
export enum LedgerTrigger {
  /** After every turn with user text (quality first). */
  ALWAYS = 'always',
  /** Only when a pending user turn has an affirm/change cue ("dùng", "không", "đổi", "actually"…). */
  CUE = 'cue',
}

/** Layers named in the context manifest (07 §6). */
export enum ContextLayer {
  SUMMARY = 'summary',
  HISTORY = 'history',
  REGISTRY = 'registry',
  STATE = 'state',
  /** ⑤'' code skills + WORKSPACE (07 §4). */
  WORKSPACE = 'workspace',
  JIT = 'jit',
  QUESTION = 'question',
}

/** What a chat turn is about (context v2 — 07). Decided by rules in the context domain (routing depends on context). */
export enum ChatIntent {
  QA = 'qa',
  /** Coding help: renders the ⑤'' WORKSPACE block, adds the code skills and the code tools. */
  CODE_GUIDE = 'code_guide',
}

/** Where a version of a workspace file came from. */
export enum CodeOrigin {
  /** Pasted by the user in the question. */
  USER_PASTE = 'user_paste',
  /** A full file the assistant wrote in its answer (```lang path=… base=vN). */
  ASSISTANT_BLOCK = 'assistant_block',
  /** A SEARCH/REPLACE patch (answer or `propose_patch` tool) applied on the current version. */
  ASSISTANT_PATCH = 'assistant_patch',
}

export enum PlanStepStatus {
  TODO = 'todo',
  DOING = 'doing',
  DONE = 'done',
  DROPPED = 'dropped',
}

export enum BugStatus {
  OPEN = 'open',
  FIXED = 'fixed',
  WONTFIX = 'wontfix',
}

/** Outcome of one debug attempt; never deleted (07 I6). */
export enum AttemptResult {
  /** Waiting for the user to run it. */
  PENDING = 'pending',
  FAILED = 'failed',
  FIXED = 'fixed',
  /** That error is gone but another one appeared. */
  PARTIAL = 'partial',
}

/** A change to the workspace, staged during the turn and committed with it (07 I3). */
export enum WorkspaceChangeType {
  FILE = 'file',
  PATCH = 'patch',
  PLAN = 'plan',
  ATTEMPT = 'attempt',
  ERROR_REPORT = 'error_report',
  FIXED_REPORT = 'fixed_report',
  FORGET = 'forget',
  BUG_CLOSE = 'bug_close',
}

/** Workspace commands typed in the chat (07 I9); answered without a model. */
export enum WorkspaceCommand {
  STATE = 'state',
  FILE = 'file',
  FORGET = 'forget',
  BUG = 'bug',
}

/** Why a patch was refused (the model reads it and retries — 07 I2). */
export enum PatchRejection {
  UNKNOWN_FILE = 'unknown-file',
  STALE_BASE = 'stale-base',
  NO_MATCH = 'no-match',
  MANY_MATCHES = 'many-matches',
  UNBALANCED = 'unbalanced-brackets',
  TOO_LARGE = 'too-large',
  FILE_LIMIT = 'file-limit',
  EMPTY = 'empty',
}

/** `code.hint_level` (05 §1): how much code the assistant may write. */
export enum HintLevel {
  CONCEPT = 0,
  HINT = 1,
  PSEUDO = 2,
  FULL = 3,
}
