import { attemptSync } from '../../../shared/resilience/attempt';
import { CODE_ERROR_SIGNATURES, STACK_FILE_PATTERN, STACK_PACKAGES } from './constants/codeErrorSignatures.constants';
import {
  BARE_PATH_PATTERN,
  CODE_ERROR_MAX_CHARS,
  CODE_INTENT_WORDS,
  CODE_LIKE_PATTERN,
  CODE_REF,
  DECLARED_NAME_PATTERN,
  FOCUS_RECENT_TURNS,
  FOLLOW_UP_MAX_CHARS,
  FOLLOW_UP_WORDS,
  FENCE_PATTERN,
  FIRST_LINE_PATH_PATTERN,
  FIXED_CUES,
  INFO_BASE_PATTERN,
  INFO_PATH_PATTERN,
  PATCH_BLOCK_PATTERN,
  QUESTION_FILE_PATTERN,
} from './constants/codeWorkspace.constants';
import { contentHash, languageOf, normalizePath } from './codeWorkspace';
import { BugStatus, ChatIntent, CodeOrigin, PlanStepStatus, WorkspaceChangeType, WorkspaceCommand } from './enums/context.enums';
import { containsWord, normalizeText } from './helpers/textMatch.helper';
import type {
  CodeBlock,
  CodeIntake,
  CodeWorkspace,
  ParsedWorkspaceCommand,
  ReportedError,
  StackFact,
  WorkspaceChange,
} from './interfaces/codeWorkspace.interface';

/**
 * Deterministic reading of chat text for the code workspace (planning 22/11 context v2 — 07 §5.1): fenced blocks
 * with their path / base version / SEARCH-REPLACE patches, known error signatures, stack facts of a pasted
 * package.json, the coding intent and the workspace commands. No model call; pure.
 */

const COMMANDS = new Map<string, WorkspaceCommand>(Object.values(WorkspaceCommand).map((c) => [`/${c}`, c]));

/** Every fenced block of a text, with the path and base version its info string / first line declare. */
export function parseCodeBlocks(text: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  for (const match of text.replace(/\r\n/g, '\n').matchAll(FENCE_PATTERN)) {
    const info = match[3].trim();
    const code = match[4];
    const [first = ''] = info.split(/\s+/);
    const firstIsPath = BARE_PATH_PATTERN.test(first);
    const declared = INFO_PATH_PATTERN.exec(info)?.[2] ?? (firstIsPath ? first : info.split(/\s+/).slice(1).find((t) => BARE_PATH_PATTERN.test(t)));
    const fromLine = declared ? undefined : FIRST_LINE_PATH_PATTERN.exec(code.split('\n')[0] ?? '')?.[1];
    const path = declared ?? fromLine;
    const base = INFO_BASE_PATTERN.exec(info)?.[1];
    const language = firstIsPath || first.includes('=') ? (path ? languageOf(path) : '') : first.toLowerCase();
    blocks.push({ language, code, ...(path ? { path: normalizePath(path) } : {}), ...(base ? { baseVersion: Number(base) } : {}) });
  }
  return blocks;
}

/** SEARCH/REPLACE pairs inside one block (empty = the block is a whole file). */
export function patchesOf(block: CodeBlock): { search: string; replace: string }[] {
  return [...block.code.matchAll(PATCH_BLOCK_PATTERN)].map((m) => ({ search: m[1], replace: m[2] }));
}

/** Text outside the fenced blocks. */
function prose(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(FENCE_PATTERN, '\n');
}

/** Known error messages in a text (stack traces are often pasted in a plain fence: the whole text is scanned). */
export function reportedErrors(text: string, ws: CodeWorkspace): ReportedError[] {
  const found: ReportedError[] = [];
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const known = CODE_ERROR_SIGNATURES.find((s) => s.pattern.test(line));
    if (!known || found.some((f) => f.signature === known.signature)) continue;
    const at = text.indexOf(line);
    const window = text.slice(at, at + CODE_ERROR_MAX_CHARS);
    const stackFile = STACK_FILE_PATTERN.exec(window);
    const file = stackFile ? ws.files.find((f) => f.path.endsWith(stackFile[1]) || stackFile[1].endsWith(f.path))?.path ?? stackFile[1] : undefined;
    found.push({ signature: known.signature, hypothesis: known.hypothesis, text: window.trim(), ...(file ? { file: `${file}:${stackFile![2]}` } : {}) });
  }
  return found;
}

/** `code.framework=react@18.3` etc. from a pasted package.json (one fact per key, evidence = the dependency line). */
export function stackFactsOf(text: string): StackFact[] {
  const facts: StackFact[] = [];
  for (const block of parseCodeBlocks(text).filter((b) => b.language === 'json' || b.path?.endsWith('package.json') || /"dependencies"\s*:/.test(b.code))) {
    const parsed = attemptSync(() => JSON.parse(block.code) as Record<string, unknown>);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object') continue;
    const json = parsed.value;
    const deps = { ...(json.dependencies as Record<string, unknown> ?? {}), ...(json.devDependencies as Record<string, unknown> ?? {}) };
    for (const pkg of STACK_PACKAGES) {
      const version = deps[pkg.name];
      if (typeof version !== 'string' || facts.some((f) => f.key === pkg.key)) continue;
      const clean = version.replace(/^[\^~>=<\s]+/, '');
      facts.push({ key: pkg.key, statement: `${pkg.label}@${clean}`, evidence: `"${pkg.name}": "${version}"` });
    }
  }
  return facts;
}

function saysFixed(text: string): boolean {
  return containsWord(normalizeText(prose(text)), FIXED_CUES);
}

/**
 * The user turn (07 §5.1): pasted files (a block with a path, or the one file the question names), reported errors,
 * "it works now", stack facts. A pasted block without any path stays plain history (no guessed file names).
 */
export function intakeQuestion(question: string, ws: CodeWorkspace): CodeIntake {
  const blocks = parseCodeBlocks(question).filter((b) => patchesOf(b).length === 0);
  const named = [...new Set([...prose(question).matchAll(QUESTION_FILE_PATTERN)].map((m) => normalizePath(m[1])))];
  const unnamed = blocks.filter((b) => !b.path);
  const files = blocks.flatMap((b) => {
    const path = b.path ?? (unnamed.length === 1 && named.length === 1 && b === unnamed[0] ? resolveNamed(named[0], ws) : undefined);
    if (!path || path.endsWith('package.json') || reportedErrors(b.code, ws).length > 0) return [];
    return [{ type: WorkspaceChangeType.FILE as const, path, code: b.code, language: b.language || languageOf(path), origin: CodeOrigin.USER_PASTE }];
  });
  const errors = reportedErrors(question, ws);
  return { files, errors, stackFacts: stackFactsOf(question), fixed: errors.length === 0 && saysFixed(question) };
}

/** A bare file name ("Cart.tsx") resolves to the workspace path that ends with it, else stays as typed. */
function resolveNamed(name: string, ws: CodeWorkspace): string {
  return ws.files.find((f) => f.path === name || f.path.endsWith(`/${name}`))?.path ?? name;
}

/** The intake as workspace changes, in commit order (pastes, then the reports that judge the pending attempt). */
export function intakeChanges(intake: CodeIntake): WorkspaceChange[] {
  return [
    ...intake.files,
    ...intake.errors.map((e): WorkspaceChange => ({ type: WorkspaceChangeType.ERROR_REPORT, signature: e.signature, error: e.text, hypothesis: e.hypothesis, ...(e.file ? { file: e.file } : {}) })),
    ...(intake.fixed ? [{ type: WorkspaceChangeType.FIXED_REPORT as const, evidence: 'người dùng báo đã chạy được' }] : []),
  ];
}

/**
 * The assistant's answer (single-shot path, 07 §5.1 fallback — and the agent path's final text): a block with a path
 * is a whole new version (`base=vN` required for an existing file) or, with SEARCH/REPLACE, a patch on `base=vN`.
 */
export function answerChanges(answer: string): WorkspaceChange[] {
  return parseCodeBlocks(answer).flatMap((block): WorkspaceChange[] => {
    if (!block.path || block.path.endsWith('package.json')) return [];
    const patches = patchesOf(block);
    if (patches.length > 0) {
      return patches.map((p) => ({ type: WorkspaceChangeType.PATCH, path: block.path!, baseVersion: block.baseVersion ?? -1, search: p.search, replace: p.replace }));
    }
    return [{
      type: WorkspaceChangeType.FILE, path: block.path, code: block.code, language: block.language || languageOf(block.path), origin: CodeOrigin.ASSISTANT_BLOCK,
      ...(block.baseVersion !== undefined ? { baseVersion: block.baseVersion } : {}),
    }];
  });
}

/**
 * Coding intent by rules (07 §4): a code block or a known error, a workspace file named, coding words, code-looking
 * text or a declared name while files are open — or a short follow-up of an active coding session.
 */
export function chatIntentOf(question: string, ws: CodeWorkspace, settingsEnabled: boolean, currentTurn = 0): ChatIntent {
  if (!settingsEnabled) return ChatIntent.QA;
  const text = question.trim();
  if (parseCodeBlocks(text).length > 0 || reportedErrors(text, ws).length > 0) return ChatIntent.CODE_GUIDE;
  const plain = prose(text);
  if (ws.files.some((f) => plain.toLowerCase().includes(f.path.split('/').pop()!.toLowerCase()))) return ChatIntent.CODE_GUIDE;
  // With files open, code-looking text or a name the workspace declares is about the code ("thêm className cho <ul>").
  if (ws.files.length > 0 && (CODE_LIKE_PATTERN.test(plain) || declaredNames(ws).some((n) => containsWord(normalizeText(plain), [normalizeText(n)])))) return ChatIntent.CODE_GUIDE;
  if (containsWord(normalizeText(plain), CODE_INTENT_WORDS.map(normalizeText)) || [...plain.matchAll(QUESTION_FILE_PATTERN)].length > 0) return ChatIntent.CODE_GUIDE;
  // A short follow-up of an active coding session: an open bug, a step in progress, or files changed in the last turns.
  if (text.length > FOLLOW_UP_MAX_CHARS) return ChatIntent.QA;
  // An open bug or a step in progress: any short follow-up continues it ("thử lại", "vẫn vậy").
  if (ws.bugs.some((b) => b.status === BugStatus.OPEN) || ws.plan?.steps.some((s) => s.status === PlanStepStatus.DOING)) return ChatIntent.CODE_GUIDE;
  // Files changed in the last turns: a short follow-up that asks to act on the code ("thêm nút xoá").
  const recent = ws.files.length > 0 && currentTurn > 0 && ws.updatedAtTurn >= currentTurn - FOCUS_RECENT_TURNS;
  return recent && containsWord(normalizeText(plain), FOLLOW_UP_WORDS.map(normalizeText)) ? ChatIntent.CODE_GUIDE : ChatIntent.QA;
}

/** Names declared in the workspace files (from their purpose lines): `Cart`, `useCart`. */
function declaredNames(ws: CodeWorkspace): string[] {
  return ws.files.flatMap((f) => [...f.purpose.matchAll(DECLARED_NAME_PATTERN)].map((m) => m[1]));
}

/** `/state`, `/file <path>`, `/forget <path>`, `/bug close <id>` (07 I9); null for anything else. */
export function parseWorkspaceCommand(question: string): ParsedWorkspaceCommand | null {
  const [head = '', ...rest] = question.trim().split(/\s+/);
  const command = COMMANDS.get(head.toLowerCase());
  return command ? { command, argument: rest.join(' ').trim() } : null;
}

/**
 * 07 I1 for compaction: a fenced block that is (or names) a workspace file becomes `⟦file path vN⟧` — the summary
 * never carries code, and the file stays verbatim in `code_file`.
 */
export function withCodeRefs(text: string, ws: CodeWorkspace): string {
  if (ws.files.length === 0) return text;
  const byHash = new Map(ws.files.map((f) => [f.hash, f]));
  return text.replace(/\r\n/g, '\n').replace(FENCE_PATTERN, (whole, lead: string) => {
    const [block] = parseCodeBlocks(whole.trim());
    const file = block ? (block.path ? ws.files.find((f) => f.path === block.path) : undefined) ?? byHash.get(contentHash(block.code)) : undefined;
    return file ? `${lead}${CODE_REF(file.path, file.version)}` : whole;
  });
}
