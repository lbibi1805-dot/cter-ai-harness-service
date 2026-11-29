import { ArtifactKind, type StoredArtifact } from '../../conversation-store';
import {
  ASK_MORE_INFO_LINE,
  BUG_ID_PREFIX,
  CODE_ERROR_MAX_CHARS,
  CODE_EVIDENCE_MAX_CHARS,
  FILES_HEADER,
  FOCUS_RECENT_TURNS,
  HASH_CHARS,
  JOURNAL_HEADER,
  LANGUAGE_BY_EXTENSION,
  OMITTED_LINE,
  OUTLINE_BUDGET_SHARE,
  OUTLINE_MAX_LINES,
  OUTLINE_PATTERN,
  PATCH_FORMAT_NOTE,
  PLAN_HEADER,
  PLAN_TITLE_MAX_CHARS,
  STEP_ID_PREFIX,
  WORKSPACE_HEADER,
  WORKSPACE_VERSION,
} from './constants/codeWorkspace.constants';
import { AttemptResult, BugStatus, CodeOrigin, FactStatus, HintLevel, PatchRejection, PlanStepStatus, WorkspaceChangeType } from './enums/context.enums';
import { normalizeText } from './helpers/textMatch.helper';
import type {
  BugAttempt,
  CodeSettings,
  CodeWorkspace,
  NewCodeFile,
  PatchOutcome,
  RenderedWorkspace,
  WorkspaceBug,
  WorkspaceChange,
  WorkspaceCommit,
  WorkspaceCommitState,
  WorkspaceFile,
  WorkspaceFileContent,
} from './interfaces/codeWorkspace.interface';
import type { ConversationLedger } from './interfaces/factLedger.interface';

/**
 * Code Workspace State (planning 22/11 context v2 — 07): the pinned coding memory of a conversation — the current
 * version of each file (content = `code_file` artifact, append-only), the task plan and the debug journal. Every
 * change is staged during the turn and committed deterministically with it (I3); a patch only applies on the
 * current version and must match exactly once (I2); nothing is ever cut silently when rendering (I5); debug
 * attempts are never deleted (I6). Pure: no I/O, ids and hashes are computed here or injected.
 */

const STATUSES = { step: new Set<string>(Object.values(PlanStepStatus)), bug: new Set<string>(Object.values(BugStatus)), attempt: new Set<string>(Object.values(AttemptResult)) };
const ORIGINS = new Set<string>(Object.values(CodeOrigin));

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown, max = Number.MAX_SAFE_INTEGER): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function int(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function emptyWorkspace(): CodeWorkspace {
  return { v: WORKSPACE_VERSION, files: [], plan: null, bugs: [], nextBugId: 1, nextStepId: 1, updatedAtTurn: 0 };
}

/** `conversations.workspace` as stored (the store default `{"v":1}` included) → a valid workspace. */
export function parseWorkspace(raw: unknown): CodeWorkspace {
  const r = record(raw);
  if (!r) return emptyWorkspace();
  const files: WorkspaceFile[] = (Array.isArray(r.files) ? r.files : []).flatMap((x) => {
    const f = record(x);
    if (!f || !str(f.path) || !str(f.artifactId)) return [];
    return [{
      path: str(f.path), version: int(f.version, 1), artifactId: str(f.artifactId), hash: str(f.hash), chars: int(f.chars),
      language: str(f.language), origin: ORIGINS.has(str(f.origin)) ? (f.origin as CodeOrigin) : CodeOrigin.USER_PASTE,
      changedAtTurn: int(f.changedAtTurn), purpose: str(f.purpose),
    }];
  });
  const p = record(r.plan);
  const plan = p ? {
    goal: str(p.goal),
    steps: (Array.isArray(p.steps) ? p.steps : []).flatMap((x) => {
      const s = record(x);
      return s && str(s.id) && str(s.title) && STATUSES.step.has(str(s.status))
        ? [{ id: str(s.id), title: str(s.title), status: s.status as PlanStepStatus, changedAtTurn: int(s.changedAtTurn) }] : [];
    }),
  } : null;
  const bugs: WorkspaceBug[] = (Array.isArray(r.bugs) ? r.bugs : []).flatMap((x) => {
    const b = record(x);
    if (!b || !str(b.id) || !str(b.signature) || !STATUSES.bug.has(str(b.status))) return [];
    const attempts: BugAttempt[] = (Array.isArray(b.attempts) ? b.attempts : []).flatMap((y) => {
      const a = record(y);
      return a && STATUSES.attempt.has(str(a.result)) ? [{
        turn: int(a.turn), change: str(a.change), hypothesis: str(a.hypothesis), result: a.result as AttemptResult,
        ...(str(a.evidence) ? { evidence: str(a.evidence) } : {}),
      }] : [];
    });
    return [{
      id: str(b.id), signature: str(b.signature), status: b.status as BugStatus, openedAtTurn: int(b.openedAtTurn), lastError: str(b.lastError),
      attempts, ...(str(b.file) ? { file: str(b.file) } : {}), ...(str(b.hypothesis) ? { hypothesis: str(b.hypothesis) } : {}),
      ...(int(b.closedAtTurn) ? { closedAtTurn: int(b.closedAtTurn) } : {}),
    }];
  });
  return {
    v: WORKSPACE_VERSION, files, plan, bugs, nextBugId: Math.max(int(r.nextBugId, 1), bugs.length + 1),
    nextStepId: Math.max(int(r.nextStepId, 1), (plan?.steps.length ?? 0) + 1), updatedAtTurn: int(r.updatedAtTurn),
  };
}

export function isEmptyWorkspace(ws: CodeWorkspace): boolean {
  return ws.files.length === 0 && !ws.plan && ws.bugs.length === 0;
}

/** FNV-1a (two 32-bit lanes): a stable content fingerprint without crypto (dedupe only, not security). */
export function contentHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, HASH_CHARS);
}

export function languageOf(path: string, fallback = ''): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return LANGUAGE_BY_EXTENSION[ext] ?? (fallback || ext);
}

/** Normalized path: forward slashes, no leading `./`. */
export function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function occurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let i = haystack.indexOf(needle); i >= 0; i = haystack.indexOf(needle, i + needle.length)) count++;
  return count;
}

/** SEARCH/REPLACE on one text (Aider-style, 07 I2): `search` must occur exactly once. CRLF is treated as LF. */
export function applyPatch(code: string, search: string, replace: string): PatchOutcome {
  const text = code.replace(/\r\n/g, '\n');
  const needle = search.replace(/\r\n/g, '\n');
  if (!needle) return { ok: false, reason: PatchRejection.EMPTY, detail: 'search is empty' };
  const count = occurrences(text, needle);
  if (count === 0) return { ok: false, reason: PatchRejection.NO_MATCH, detail: 'search text not found in the current version' };
  if (count > 1) return { ok: false, reason: PatchRejection.MANY_MATCHES, detail: `search text occurs ${count} times — make it unique` };
  const at = text.indexOf(needle);
  return { ok: true, code: text.slice(0, at) + replace.replace(/\r\n/g, '\n') + text.slice(at + needle.length) };
}

/**
 * Static verify, step 1 of Q7 (no parser in the runtime): (), {}, [] balance outside strings, template literals
 * and comments. Catches the usual broken patch (a lost closing brace) without running anything.
 */
export function bracketsBalanced(code: string): boolean {
  const pairs: Record<string, string> = { ')': '(', '}': '{', ']': '[' };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    const next = code[i + 1];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && next === '/') { const end = code.indexOf('\n', i); i = end < 0 ? code.length : end; continue; }
    if (c === '/' && next === '*') { const end = code.indexOf('*/', i + 2); i = end < 0 ? code.length : end + 1; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(' || c === '{' || c === '[') stack.push(c);
    else if (c in pairs) { if (stack.pop() !== pairs[c]) return false; }
  }
  return stack.length === 0 && quote === null;
}

/** One line per declaration (exports, components, hooks, functions, types) — the "outline" tier of I5. */
export function outlineOf(code: string): string[] {
  return code.split(/\r?\n/).filter((line) => OUTLINE_PATTERN.test(line)).slice(0, OUTLINE_MAX_LINES).map((line) => oneLine(line.replace(/\{\s*$/, ''), 140));
}

export function purposeOf(code: string): string {
  return outlineOf(code)[0] ?? oneLine(code.split(/\r?\n/).find((l) => l.trim()) ?? '', 100);
}

/** Current text of every workspace file, from the `code_file` artifacts the snapshot loaded. Missing rows are skipped. */
export function currentContents(ws: CodeWorkspace, artifacts: readonly StoredArtifact[]): WorkspaceFileContent[] {
  const byId = new Map(artifacts.filter((a) => a.kind === ArtifactKind.CODE_FILE).map((a) => [a.id, a]));
  return ws.files.flatMap((file) => {
    const code = (record(byId.get(file.artifactId)?.dataJson)?.code);
    return typeof code === 'string' ? [{ file, code }] : [];
  });
}

/** Active `code.hint_level` of the ledger (L0–L3); full when none (05 §1). */
export function hintLevelOf(ledger: ConversationLedger): HintLevel {
  const fact = [...ledger.facts].reverse().find((f) => f.status === FactStatus.ACTIVE && f.key === 'code.hint_level');
  const level = fact ? /\bL?([0-3])\b/.exec(fact.statement)?.[1] : undefined;
  return level === undefined ? HintLevel.FULL : (Number(level) as HintLevel);
}

function latestPending(ws: CodeWorkspace): { bug: WorkspaceBug; attempt: BugAttempt } | null {
  let best: { bug: WorkspaceBug; attempt: BugAttempt } | null = null;
  for (const bug of ws.bugs.filter((b) => b.status === BugStatus.OPEN)) {
    for (const attempt of bug.attempts) if (attempt.result === AttemptResult.PENDING && (!best || attempt.turn >= best.attempt.turn)) best = { bug, attempt };
  }
  return best;
}

function openBug(w: WorkspaceCommitState, signature: string, error: string, turn: number, file?: string, hypothesis?: string): WorkspaceBug {
  const existing = w.ws.bugs.find((b) => b.status === BugStatus.OPEN && b.signature === signature);
  if (existing) {
    existing.lastError = error.slice(0, CODE_ERROR_MAX_CHARS);
    if (file) existing.file = file;
    return existing;
  }
  const bug: WorkspaceBug = {
    id: `${BUG_ID_PREFIX}${w.ws.nextBugId++}`, signature, status: BugStatus.OPEN, openedAtTurn: turn, lastError: error.slice(0, CODE_ERROR_MAX_CHARS), attempts: [],
    ...(file ? { file } : {}), ...(hypothesis ? { hypothesis } : {}),
  };
  w.ws.bugs.push(bug);
  return bug;
}

function stageText(w: WorkspaceCommitState, path: string, text: string, origin: CodeOrigin, language: string, settings: CodeSettings): void {
  if (text.length > settings.fileMaxChars) {
    w.rejected.push(`${path}: ${PatchRejection.TOO_LARGE} (${text.length} > ${settings.fileMaxChars} chars — paste only the relevant component)`);
    return;
  }
  const known = w.code.has(path);
  if (!known && w.code.size >= settings.maxFiles) {
    w.rejected.push(`${path}: ${PatchRejection.FILE_LIMIT} (${settings.maxFiles} files) — /forget one first`);
    return;
  }
  w.code.set(path, text);
  w.touched.set(path, { origin, language });
}

function applyChange(w: WorkspaceCommitState, change: WorkspaceChange, turn: number, settings: CodeSettings): void {
  switch (change.type) {
    case WorkspaceChangeType.FORGET: {
      const path = normalizePath(change.path);
      if (!w.code.delete(path)) w.rejected.push(`/forget ${path}: ${PatchRejection.UNKNOWN_FILE}`);
      w.touched.delete(path);
      w.ws.files = w.ws.files.filter((f) => f.path !== path);
      return;
    }
    case WorkspaceChangeType.BUG_CLOSE: {
      const bug = w.ws.bugs.find((b) => b.id.toUpperCase() === change.bugId.toUpperCase());
      if (!bug || bug.status !== BugStatus.OPEN) { w.rejected.push(`/bug close ${change.bugId}: not an open bug`); return; }
      bug.status = BugStatus.WONTFIX;
      bug.closedAtTurn = turn;
      return;
    }
    case WorkspaceChangeType.FILE: {
      const path = normalizePath(change.path);
      const current = w.committed.get(path);
      // 07 I2: a new full version of an existing file must say which version it was written on.
      if (current !== undefined && change.origin !== CodeOrigin.USER_PASTE && change.baseVersion !== current) {
        w.rejected.push(`${path}: ${PatchRejection.STALE_BASE} (base v${change.baseVersion ?? '?'} ≠ current v${current})`);
        return;
      }
      if (change.origin !== CodeOrigin.USER_PASTE && !bracketsBalanced(change.code)) {
        w.rejected.push(`${path}: ${PatchRejection.UNBALANCED}`);
        return;
      }
      stageText(w, path, change.code.replace(/\r\n/g, '\n'), change.origin, change.language || languageOf(path), settings);
      return;
    }
    case WorkspaceChangeType.PATCH: {
      const path = normalizePath(change.path);
      const current = w.committed.get(path);
      const text = w.code.get(path);
      if (text === undefined || current === undefined) { w.rejected.push(`${path}: ${PatchRejection.UNKNOWN_FILE}`); return; }
      if (change.baseVersion !== current) { w.rejected.push(`${path}: ${PatchRejection.STALE_BASE} (base v${change.baseVersion} ≠ current v${current})`); return; }
      const patched = applyPatch(text, change.search, change.replace);
      if (!patched.ok) { w.rejected.push(`${path}: ${patched.reason} — ${patched.detail}`); return; }
      if (!bracketsBalanced(patched.code)) { w.rejected.push(`${path}: ${PatchRejection.UNBALANCED} after the patch`); return; }
      const file = w.ws.files.find((f) => f.path === path);
      stageText(w, path, patched.code, CodeOrigin.ASSISTANT_PATCH, file?.language ?? languageOf(path), settings);
      return;
    }
    case WorkspaceChangeType.PLAN: {
      const plan = w.ws.plan ?? { goal: '', steps: [] };
      if (change.goal?.trim()) plan.goal = oneLine(change.goal, PLAN_TITLE_MAX_CHARS * 2);
      for (const step of change.steps) {
        const title = oneLine(step.title, PLAN_TITLE_MAX_CHARS);
        const existing = plan.steps.find((s) => (step.id && s.id.toUpperCase() === step.id.toUpperCase()) || (!step.id && normalizeText(s.title) === normalizeText(title)));
        if (existing) {
          if (existing.status !== step.status || (title && existing.title !== title)) existing.changedAtTurn = turn;
          existing.status = step.status;
          if (title) existing.title = title;
        } else if (title) {
          plan.steps.push({ id: `${STEP_ID_PREFIX}${w.ws.nextStepId++}`, title, status: step.status, changedAtTurn: turn });
        }
      }
      w.ws.plan = plan;
      return;
    }
    case WorkspaceChangeType.ATTEMPT: {
      const byId = change.bugId ? w.ws.bugs.find((b) => b.id.toUpperCase() === change.bugId!.toUpperCase() && b.status === BugStatus.OPEN) : undefined;
      const bug = byId ?? openBug(w, oneLine(change.signature || 'unknown error', 160), change.signature, turn);
      if (change.hypothesis) bug.hypothesis = oneLine(change.hypothesis, 300);
      bug.attempts.push({ turn, change: oneLine(change.change, 300), hypothesis: oneLine(change.hypothesis, 300), result: AttemptResult.PENDING });
      w.recordedAttempt = true;
      return;
    }
    case WorkspaceChangeType.ERROR_REPORT: {
      // 07 §5.2: the user's report decides the pending attempt — same error ⇒ failed, another ⇒ partial + a new bug.
      const pending = latestPending(w.ws);
      const evidence = oneLine(change.error, CODE_EVIDENCE_MAX_CHARS);
      if (pending && pending.bug.signature === change.signature) {
        pending.attempt.result = AttemptResult.FAILED;
        pending.attempt.evidence = evidence;
        pending.bug.lastError = change.error.slice(0, CODE_ERROR_MAX_CHARS);
        return;
      }
      if (pending) {
        pending.attempt.result = AttemptResult.PARTIAL;
        pending.attempt.evidence = evidence;
      }
      openBug(w, change.signature, change.error, turn, change.file, change.hypothesis);
      return;
    }
    case WorkspaceChangeType.FIXED_REPORT: {
      const pending = latestPending(w.ws);
      if (!pending) return;
      pending.attempt.result = AttemptResult.FIXED;
      pending.attempt.evidence = oneLine(change.evidence, CODE_EVIDENCE_MAX_CHARS);
      pending.bug.status = BugStatus.FIXED;
      pending.bug.closedAtTurn = turn;
      return;
    }
  }
}

/**
 * Applies the turn's staged changes in order (user intake first, then the assistant's) and returns the new
 * workspace plus one `code_file` row per changed path (a path changed twice in a turn is ONE new version). Invalid
 * changes are refused with a reason, never applied. An assistant file change while a bug is open and no attempt was
 * recorded becomes a pending attempt automatically (I6 also holds on the single-shot path).
 */
export function commitWorkspace(
  current: CodeWorkspace, contents: readonly WorkspaceFileContent[], changes: readonly WorkspaceChange[], turn: number, settings: CodeSettings,
  newId: () => string,
): WorkspaceCommit {
  const ws: CodeWorkspace = JSON.parse(JSON.stringify(current)) as CodeWorkspace;
  const w: WorkspaceCommitState = {
    ws, code: new Map(contents.map((c) => [c.file.path, c.code])), committed: new Map(current.files.map((f) => [f.path, f.version])),
    touched: new Map(), rejected: [], recordedAttempt: false,
  };
  for (const change of changes) applyChange(w, change, turn, settings);

  const files: NewCodeFile[] = [];
  for (const [path, meta] of w.touched) {
    const text = w.code.get(path)!;
    const hash = contentHash(text);
    const existing = ws.files.find((f) => f.path === path);
    if (existing && existing.hash === hash) continue; // the same text again is not a new version
    const version = (existing?.version ?? 0) + 1;
    const artifactId = newId();
    files.push({ artifactId, path, version, baseVersion: existing ? existing.version : null, code: text, language: meta.language, origin: meta.origin });
    const entry: WorkspaceFile = { path, version, artifactId, hash, chars: text.length, language: meta.language, origin: meta.origin, changedAtTurn: turn, purpose: purposeOf(text) };
    ws.files = existing ? ws.files.map((f) => (f.path === path ? entry : f)) : [...ws.files, entry];
  }
  const assistantFiles = files.filter((f) => f.origin !== CodeOrigin.USER_PASTE);
  const open = [...ws.bugs].reverse().find((b) => b.status === BugStatus.OPEN);
  if (open && assistantFiles.length > 0 && !w.recordedAttempt) {
    open.attempts.push({
      turn, result: AttemptResult.PENDING, hypothesis: open.hypothesis ?? '',
      change: assistantFiles.map((f) => `patch ${f.path} v${f.baseVersion ?? 0}→v${f.version}`).join(', '),
    });
  }
  const changed = JSON.stringify(ws) !== JSON.stringify(current);
  if (changed) ws.updatedAtTurn = turn;
  return { workspace: ws, files, rejected: w.rejected, changed };
}

/** Basename match: "Cart.tsx" in a question points at `src/components/Cart.tsx`. */
function mentioned(text: string, path: string): boolean {
  const haystack = text.toLowerCase();
  const base = path.split('/').pop()!.toLowerCase();
  return haystack.includes(path.toLowerCase()) || new RegExp(`(?<![\\w.-])${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(haystack);
}

/**
 * Focus order (07 §4, deterministic): files named in the question / its stack trace → files of open bugs → files
 * changed in the last turns → files named in the replied-to message → the rest, newest change first.
 */
export function selectFocus(ws: CodeWorkspace, cues: { question: string; replyText?: string; currentTurn: number }): string[] {
  const rank = (f: WorkspaceFile): number => {
    if (mentioned(cues.question, f.path)) return 0;
    if (ws.bugs.some((b) => b.status === BugStatus.OPEN && b.file && mentioned(b.file, f.path))) return 1;
    if (f.changedAtTurn >= cues.currentTurn - FOCUS_RECENT_TURNS) return 2;
    if (cues.replyText && mentioned(cues.replyText, f.path)) return 3;
    return 4;
  };
  return [...ws.files].sort((a, b) => rank(a) - rank(b) || b.changedAtTurn - a.changedAtTurn || a.path.localeCompare(b.path)).map((f) => f.path);
}

const ATTEMPT_MARK: Record<AttemptResult, string> = {
  [AttemptResult.PENDING]: '⏳', [AttemptResult.FAILED]: '❌', [AttemptResult.FIXED]: '✅', [AttemptResult.PARTIAL]: '◐',
};

function journalLines(ws: CodeWorkspace, settings: CodeSettings): string[] {
  const open = ws.bugs.filter((b) => b.status === BugStatus.OPEN);
  const closed = ws.bugs.filter((b) => b.status !== BugStatus.OPEN).slice(-3);
  const lines: string[] = [];
  for (const bug of [...open].reverse()) {
    lines.push(`- [${bug.id}] OPEN (T${bug.openedAtTurn}) "${oneLine(bug.signature, 160)}"${bug.file ? ` · ${bug.file}` : ''}`);
    if (bug.lastError) lines.push(`  - Lỗi gần nhất: ${oneLine(bug.lastError, 300)}`);
    // I6: every failed attempt of an open bug is shown (newest ones within the cap, the rest counted).
    const shown = bug.attempts.slice(-Math.max(1, settings.debugRenderAttempts));
    if (bug.attempts.length > shown.length) lines.push(`  - … ${bug.attempts.length - shown.length} lần thử cũ hơn (đều đã ghi)`);
    for (const a of shown) lines.push(`  - T${a.turn} ${ATTEMPT_MARK[a.result]} ${a.change}${a.hypothesis ? ` — vì: ${a.hypothesis}` : ''}${a.evidence ? ` → ${a.evidence}` : ''}`);
    if (bug.hypothesis) lines.push(`  - Giả thuyết hiện tại: ${bug.hypothesis}`);
    const failed = bug.attempts.filter((a) => a.result === AttemptResult.FAILED).length;
    if (failed >= settings.debugMaxFailed) lines.push(`  ${ASK_MORE_INFO_LINE(bug.id, failed)}`);
  }
  for (const bug of closed) {
    const fix = [...bug.attempts].reverse().find((a) => a.result === AttemptResult.FIXED);
    lines.push(`- [${bug.id}] ${bug.status.toUpperCase()} (T${bug.openedAtTurn}) ${oneLine(bug.signature, 120)}${fix ? ` — fix T${fix.turn}: ${fix.change}` : ''}`);
  }
  return lines;
}

/**
 * Layer ⑤'' (07 §4, I5): plan, every path (index), focus files verbatim within CODE_FOCUS_MAX_CHARS, outlines for
 * the rest within a share of it, and a ⚠ line naming every file shown as index only. Nothing is dropped silently.
 */
export function renderWorkspace(
  ws: CodeWorkspace, rev: number, contents: readonly WorkspaceFileContent[], focusOrder: readonly string[], settings: CodeSettings, staleLine?: string,
): RenderedWorkspace {
  if (isEmptyWorkspace(ws)) return { text: '', rev, focus: [], outline: [], omitted: [] };
  const byPath = new Map(contents.map((c) => [c.file.path, c]));
  const lines: string[] = [WORKSPACE_HEADER(rev, ws.updatedAtTurn)];
  if (staleLine) lines.push(staleLine);
  if (ws.plan && (ws.plan.goal || ws.plan.steps.length)) {
    lines.push(PLAN_HEADER);
    if (ws.plan.goal) lines.push(`Goal: ${ws.plan.goal}`);
    const doing = ws.plan.steps.find((s) => s.status === PlanStepStatus.DOING);
    for (const s of ws.plan.steps) lines.push(`- [${s.id}] ${s.status.padEnd(7)} ${s.title}${s === doing ? '   ← bước hiện tại' : ''}`);
  }
  const focus: string[] = [];
  const outline: string[] = [];
  const omitted: string[] = [];
  const verbatim: string[] = [];
  let budget = settings.focusMaxChars;
  let outlineBudget = Math.floor(settings.focusMaxChars * OUTLINE_BUDGET_SHARE);
  const index: string[] = [];
  // I5: every path is listed — the focus order first, then any file it does not name.
  const order = [...focusOrder, ...ws.files.map((f) => f.path).filter((p) => !focusOrder.includes(p))];
  for (const path of order) {
    const content = byPath.get(path);
    const f = content?.file ?? ws.files.find((x) => x.path === path);
    if (!f) continue;
    const head = `- ${f.path} v${f.version} (T${f.changedAtTurn}, ${f.origin})`;
    if (content && content.code.length <= budget) {
      budget -= content.code.length;
      focus.push(`${f.path}@v${f.version}`);
      index.push(`${head} — FOCUS, nguyên văn bên dưới`);
      verbatim.push(`--- ${f.path} v${f.version} ---`, '```' + f.language, content.code, '```');
      continue;
    }
    const sig = content ? outlineOf(content.code) : [];
    const outlineText = sig.join('; ');
    if (sig.length && outlineText.length <= outlineBudget) {
      outlineBudget -= outlineText.length;
      outline.push(`${f.path}@v${f.version}`);
      index.push(`${head} — outline: ${outlineText}`);
      continue;
    }
    omitted.push(`${f.path} v${f.version}`);
    index.push(`${head} — ${f.purpose || 'index only'}`);
  }
  if (ws.files.length) {
    lines.push(FILES_HEADER(ws.files.length), ...index);
    if (omitted.length) lines.push(OMITTED_LINE(omitted));
    lines.push(PATCH_FORMAT_NOTE);
  }
  const journal = journalLines(ws, settings);
  if (journal.length) lines.push(JOURNAL_HEADER, ...journal);
  if (verbatim.length) lines.push(...verbatim);
  return { text: lines.join('\n'), rev, focus, outline, omitted };
}
