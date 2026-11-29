import { randomUUID } from 'crypto';
import { ArtifactKind, MessageRole, type ConversationSnapshot } from '../../conversation-store';
import type { AgentTool } from '../../agent/domain';
import { createCodeTools } from '../infrastructure/agentTools/codeTools';
import { answerChanges, chatIntentOf, intakeChanges, intakeQuestion, parseWorkspaceCommand } from '../domain/codeIntake';
import {
  commitWorkspace,
  currentContents,
  hintLevelOf,
  isEmptyWorkspace,
  normalizePath,
  parseWorkspace,
  renderWorkspace,
  selectFocus,
} from '../domain/codeWorkspace';
import { activeFacts } from '../domain/factLedger';
import { BugStatus, ChatIntent, CodeOrigin, FactKind, FactSource, HintLevel, LedgerOpType, WorkspaceChangeType, WorkspaceCommand } from '../domain/enums/context.enums';
import { containsWord, normalizeText } from '../domain/helpers/textMatch.helper';
import type { CodeSettings, CodeWorkspace, NewCodeFile, ParsedWorkspaceCommand, WorkspaceChange } from '../domain/interfaces/codeWorkspace.interface';
import type { ConversationLedger, LedgerOp } from '../domain/interfaces/factLedger.interface';
import { CodeWorkspaceSession } from './codeWorkspaceSession';
import { CODE_PROMPT_IDS, REVIEW_WORDS, WORKSPACE_ANSWER } from './constants/codeTurn.constants';
import { withNewFiles } from './helpers/codeTurn.helper';
import type { CodePromptSource, CodeTurnCommit, CodeTurnPlan, WorkspaceCommandAnswer } from './interfaces/codeTurn.interface';
import type { RecordedArtifact } from './interfaces/conversationTurn.interface';

/**
 * The coding side of a chat turn (planning 22/11 context v2 — 07): reads the question deterministically (pastes,
 * errors, "it works now", package.json), shows the pinned WORKSPACE with the code skills, gives the agent the
 * code tools, and at the end commits the answer's patches/files together with the turn (I3). Workspace commands
 * (`/state`, `/file`, `/forget`, `/bug close`) are answered here without a model (I9).
 */
export class CodeTurnService {
  constructor(
    private readonly settings: CodeSettings,
    private readonly prompts: CodePromptSource | null,
    private readonly newId: () => string = randomUUID,
  ) {}

  get enabled(): boolean {
    return this.settings.enabled;
  }

  /** A workspace command typed in the chat; null when the question is not one (or the feature is off). */
  command(question: string): ParsedWorkspaceCommand | null {
    return this.settings.enabled ? parseWorkspaceCommand(question) : null;
  }

  /**
   * `begin` side: intent, the user's own changes (previewed so the prompt already shows a pasted file as its new
   * version), the ⑤'' block and the code tools. Null for a non-coding turn.
   */
  prepare(input: {
    snapshot: ConversationSnapshot | null; question: string; turn: number; ledger: ConversationLedger; replyText?: string; staleLine?: string;
  }): CodeTurnPlan | null {
    if (!this.settings.enabled) return null;
    const base = parseWorkspace(input.snapshot?.workspace ?? null);
    const baseRev = input.snapshot?.workspaceRev ?? 0;
    const intent = chatIntentOf(input.question, base, true, input.turn);
    if (intent !== ChatIntent.CODE_GUIDE) return null;
    const contents = currentContents(base, input.snapshot?.artifacts ?? []);
    const intake = intakeQuestion(input.question, base);
    const user = commitWorkspace(base, contents, intakeChanges(intake), input.turn, this.settings, this.newId);
    const previewContents = withNewFiles(user.workspace, contents, user.files);
    const focus = selectFocus(user.workspace, { question: input.question, currentTurn: input.turn, ...(input.replyText ? { replyText: input.replyText } : {}) });
    const rendered = isEmptyWorkspace(user.workspace) ? null : renderWorkspace(user.workspace, baseRev, previewContents, focus, this.settings, input.staleLine);
    const hint = hintLevelOf(input.ledger);
    const session = new CodeWorkspaceSession(user.workspace, previewContents, this.settings.fileMaxChars);
    const tools: AgentTool[] = createCodeTools(session, { allowPatch: hint >= HintLevel.FULL });
    const block = [this.skills(input.question, user.workspace, input.ledger, intake.stackFacts.some((f) => f.statement.startsWith('react'))), rendered?.text ?? '']
      .filter((s) => s.trim()).join('\n\n');
    return {
      intent, turn: input.turn, base, baseRev, preview: user.workspace, previewContents, userFiles: user.files, rejected: user.rejected,
      block, rendered, session, tools, stackFacts: intake.stackFacts, changed: user.changed, hint,
    };
  }

  /**
   * `finish` side (I3): the tools' staged changes, then the answer's own blocks for paths the tools did not touch
   * (single-shot path, or a final answer that repeats the patch), committed on the preview.
   */
  finish(plan: CodeTurnPlan, answer: string): CodeTurnCommit {
    const staged = plan.session?.staged ?? [];
    const touched = new Set(staged.flatMap((c) => ('path' in c ? [normalizePath(c.path)] : [])));
    const fromAnswer = answerChanges(answer).filter((c) => !('path' in c) || !touched.has(normalizePath(c.path)));
    const assistant = commitWorkspace(plan.preview, plan.previewContents, [...staged, ...fromAnswer], plan.turn, this.settings, this.newId);
    const changed = plan.changed || assistant.changed;
    return {
      files: [...plan.userFiles, ...assistant.files], workspace: assistant.workspace, changed,
      rev: changed ? plan.baseRev + 1 : plan.baseRev, rejected: [...plan.rejected, ...assistant.rejected],
    };
  }

  /** I9: `/state`, `/file <path>`, `/forget <path>`, `/bug close <id>` — deterministic answers, recorded as a turn. */
  runCommand(snapshot: ConversationSnapshot | null, parsed: ParsedWorkspaceCommand, turn: number): WorkspaceCommandAnswer {
    if (!snapshot) return { text: WORKSPACE_ANSWER.noConversation, commit: null };
    const ws = parseWorkspace(snapshot.workspace);
    const contents = currentContents(ws, snapshot.artifacts);
    const apply = (change: WorkspaceChange, ok: string): WorkspaceCommandAnswer => {
      const c = commitWorkspace(ws, contents, [change], turn, this.settings, this.newId);
      if (c.rejected.length) return { text: WORKSPACE_ANSWER.refused(c.rejected.join('; ')), commit: null };
      return { text: ok, commit: { files: [], workspace: c.workspace, changed: c.changed, rev: snapshot.workspaceRev + 1, rejected: [] } };
    };
    switch (parsed.command) {
      case WorkspaceCommand.STATE:
        return { text: isEmptyWorkspace(ws) ? WORKSPACE_ANSWER.empty : renderWorkspace(ws, snapshot.workspaceRev, contents, [], { ...this.settings, focusMaxChars: 0 }).text, commit: null };
      case WorkspaceCommand.FILE: {
        if (!parsed.argument) return { text: WORKSPACE_ANSWER.fileUsage, commit: null };
        const path = normalizePath(parsed.argument);
        const hit = contents.find((c) => c.file.path === path || c.file.path.endsWith(`/${path}`));
        if (!hit) return { text: WORKSPACE_ANSWER.unknownFile(parsed.argument), commit: null };
        return { text: `${hit.file.path} · v${hit.file.version} (T${hit.file.changedAtTurn}, ${hit.file.origin})\n\n\`\`\`${hit.file.language} path=${hit.file.path} base=v${hit.file.version}\n${hit.code}\n\`\`\``, commit: null };
      }
      case WorkspaceCommand.FORGET: {
        if (!parsed.argument) return { text: WORKSPACE_ANSWER.forgetUsage, commit: null };
        const path = ws.files.find((f) => f.path === normalizePath(parsed.argument) || f.path.endsWith(`/${normalizePath(parsed.argument)}`))?.path;
        if (!path) return { text: WORKSPACE_ANSWER.unknownFile(parsed.argument), commit: null };
        return apply({ type: WorkspaceChangeType.FORGET, path }, WORKSPACE_ANSWER.forgotten(path));
      }
      case WorkspaceCommand.BUG: {
        const [action, id] = parsed.argument.split(/\s+/);
        if (action?.toLowerCase() !== 'close' || !id) return { text: WORKSPACE_ANSWER.bugUsage, commit: null };
        return apply({ type: WorkspaceChangeType.BUG_CLOSE, bugId: id }, WORKSPACE_ANSWER.bugClosed(id.toUpperCase()));
      }
    }
  }

  /** `code_file` rows for the turn's transaction (ids are the ones the workspace already points at). */
  artifactsOf(files: readonly NewCodeFile[]): RecordedArtifact[] {
    return files.map((f) => ({
      id: f.artifactId,
      kind: ArtifactKind.CODE_FILE,
      owner: f.origin === CodeOrigin.USER_PASTE ? MessageRole.USER : MessageRole.ASSISTANT,
      dataJson: { path: f.path, language: f.language, code: f.code, baseVersion: f.baseVersion, origin: f.origin },
      label: `${f.path} · v${f.version}`,
      version: f.version,
    }));
  }

  /** Ledger ops from a pasted package.json (`code.framework=react@18.3.1`), applied with the aux ops (07 §5.3). */
  stackOps(plan: CodeTurnPlan | null): LedgerOp[] {
    return (plan?.stackFacts ?? []).map((f) => ({ op: LedgerOpType.ADD, key: f.key, statement: f.statement, kind: FactKind.FACT, source: FactSource.USER, evidence: f.evidence, turn: plan!.turn }));
  }

  private skills(question: string, ws: CodeWorkspace, ledger: ConversationLedger, pastedReact: boolean): string {
    if (!this.prompts) return '';
    const framework = activeFacts(ledger).find((f) => f.key === 'code.framework')?.statement ?? '';
    const ids = [
      CODE_PROMPT_IDS.guide,
      ...(ws.bugs.some((b) => b.status === BugStatus.OPEN) ? [CODE_PROMPT_IDS.debug] : []),
      ...(containsWord(normalizeText(question), REVIEW_WORDS) ? [CODE_PROMPT_IDS.review] : []),
      ...(pastedReact || /react/i.test(framework) || ws.files.some((f) => /\.(tsx|jsx)$/.test(f.path)) ? [CODE_PROMPT_IDS.react] : []),
    ];
    return ids.map((id) => this.prompts!(id)).filter((t): t is string => !!t?.trim()).join('\n\n');
  }
}
