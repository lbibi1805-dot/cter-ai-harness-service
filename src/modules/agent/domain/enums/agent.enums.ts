/** How a question is answered. Requested per file (`_agent` suffix) or per chat message (`mode: agent`). */
export enum AnswerMode {
  SINGLE_SHOT = 'single-shot',
  AGENT = 'agent',
}

/** Why the agent loop ended with an answer. */
export enum AgentStopReason {
  FINAL_ANSWER = 'final-answer',
  STEP_LIMIT = 'step-limit',
  TIME_LIMIT = 'time-limit',
}

/** Tool names exposed to the model. Research tools are read-only; code tools only STAGE changes (committed with the turn). */
export enum AgentToolName {
  SEARCH_VAULT = 'search_vault',
  READ_DOCUMENT = 'read_document',
  LIST_FOLDER = 'list_folder',
  /** Conversation artifacts (note 17 step 8), added per request when the conversation store is on. */
  LIST_ARTIFACTS = 'list_artifacts',
  GET_ARTIFACT = 'get_artifact',
  /** Renders a PlantUML block and returns OK or the syntax error (12/11 plan 03 §4); own budget. */
  VALIDATE_DIAGRAM = 'validate_diagram',
  /** Code workspace (context v2 — 07 §5.1), added per request for a coding turn; own budget. */
  LIST_FILES = 'list_files',
  READ_FILE = 'read_file',
  SEARCH_WORKSPACE = 'search_workspace',
  PROPOSE_PATCH = 'propose_patch',
  RECORD_ATTEMPT = 'record_attempt',
  UPDATE_PLAN = 'update_plan',
}

/** Which budget a tool call counts against (12/11 plan 03 §4: diagram checks never use up research calls). */
export enum ToolBudgetGroup {
  /** AGENT_MAX_TOOL_CALLS (default for every tool). */
  RESEARCH = 'research',
  /** AGENT_MAX_DIAGRAM_VALIDATIONS. */
  DIAGRAM = 'diagram',
  /** AGENT_MAX_CODE_TOOL_CALLS (context v2 — 07): workspace tools never use up research calls. */
  CODE = 'code',
}

/** Why an agent request was answered by the single-shot path instead. */
export enum AgentFallbackReason {
  AGENT_DISABLED = 'agent-disabled',
  UNSUPPORTED_PROVIDER = 'unsupported-provider',
  UNSUPPORTED_MODEL = 'unsupported-model',
  AGENT_FAILED = 'agent-failed',
}

export enum ModelTurnKind {
  TOOL_CALLS = 'tool-calls',
  FINAL = 'final',
}

/** Provider-side tool policy for one model turn (OpenAI `tool_choice` values). */
export enum ToolChoice {
  AUTO = 'auto',
  /** The model must call at least one tool this turn. */
  REQUIRED = 'required',
  /** The model must answer in text. */
  NONE = 'none',
}
