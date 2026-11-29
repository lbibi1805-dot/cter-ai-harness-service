import { applyPatch, bracketsBalanced, languageOf, normalizePath } from '../domain/codeWorkspace';
import { CodeOrigin, PatchRejection, PlanStepStatus, WorkspaceChangeType } from '../domain/enums/context.enums';
import type { CodeWorkspace, WorkspaceChange, WorkspaceFileContent } from '../domain/interfaces/codeWorkspace.interface';
import { CODE_SEARCH_MAX_HITS } from './constants/codeWorkspaceSession.constants';
import type { PatchProposal, SessionReply } from './interfaces/codeWorkspaceSession.interface';

/**
 * The code workspace as one request sees it (context v2 — 07 §5.1): the tools read the CURRENT versions and STAGE
 * changes here; nothing is written until the turn is recorded (I3). A patch is checked on the spot (base version,
 * exactly one match, brackets) so the model reads the refusal and retries within the same run (E9).
 */
export class CodeWorkspaceSession {
  private readonly working = new Map<string, string>();
  private readonly versions = new Map<string, number>();
  private readonly changes: WorkspaceChange[] = [];

  constructor(
    readonly workspace: CodeWorkspace,
    contents: readonly WorkspaceFileContent[],
    private readonly maxFileChars: number,
  ) {
    for (const c of contents) {
      this.working.set(c.file.path, c.code);
      this.versions.set(c.file.path, c.file.version);
    }
  }

  /** What the model staged, in call order (committed by the turn service with the answer). */
  get staged(): readonly WorkspaceChange[] {
    return this.changes;
  }

  listFiles(): string {
    if (this.workspace.files.length === 0) return 'The workspace has no files yet. Ask the user to paste the file (with its path).';
    return this.workspace.files.map((f) => `${f.path} v${f.version} · ${f.chars} chars · ${f.language} · T${f.changedAtTurn} · ${f.purpose}`).join('\n');
  }

  /** Current text with line numbers; `range` = "10-40". Older versions are not kept in the session (only the current one is). */
  readFile(path: string, range?: string): SessionReply {
    const key = this.resolve(path);
    const text = key ? this.working.get(key) : undefined;
    if (!key || text === undefined) return { ok: false, text: `File "${path}" is not in the workspace. Call list_files.` };
    const lines = text.split('\n');
    const [from, to] = (range ?? '').split('-').map((n) => Number.parseInt(n, 10));
    const start = Number.isFinite(from) ? Math.max(1, from) : 1;
    const end = Number.isFinite(to) ? Math.min(lines.length, to) : lines.length;
    const body = lines.slice(start - 1, end).map((line, i) => `${String(start + i).padStart(4)}| ${line}`).join('\n');
    return { ok: true, text: `${key} v${this.versions.get(key)}${this.stagedMark(key)} (lines ${start}-${end} of ${lines.length})\n${body}` };
  }

  /** Plain substring (case-insensitive) over every current file: `path:line: text`. */
  search(query: string): string {
    const needle = query.toLowerCase();
    if (!needle) return 'Empty query.';
    const hits: string[] = [];
    for (const [path, text] of this.working) {
      text.split('\n').forEach((line, i) => {
        if (hits.length < CODE_SEARCH_MAX_HITS && line.toLowerCase().includes(needle)) hits.push(`${path}:${i + 1}: ${line.trim()}`);
      });
    }
    return hits.length ? hits.join('\n') : `No match for "${query}".`;
  }

  /** 07 I2: on the current version only, `search` exactly once; or a new file. Staged, not written. */
  proposePatch(p: PatchProposal): SessionReply {
    const path = normalizePath(p.path);
    const current = this.versions.get(path);
    if (p.newFile !== undefined) {
      if (current !== undefined) return { ok: false, text: `${PatchRejection.STALE_BASE}: ${path} already exists (v${current}) — patch it with search/replace instead.` };
      if (p.newFile.length > this.maxFileChars) return { ok: false, text: `${PatchRejection.TOO_LARGE}: ${p.newFile.length} chars > ${this.maxFileChars}.` };
      if (!bracketsBalanced(p.newFile)) return { ok: false, text: `${PatchRejection.UNBALANCED}: fix the brackets of the new file.` };
      this.working.set(path, p.newFile);
      this.changes.push({ type: WorkspaceChangeType.FILE, path, code: p.newFile, language: languageOf(path), origin: CodeOrigin.ASSISTANT_BLOCK });
      return { ok: true, text: `staged new file ${path} (v1 when the answer is saved)` };
    }
    const text = this.working.get(path);
    if (text === undefined || current === undefined) return { ok: false, text: `${PatchRejection.UNKNOWN_FILE}: ${path} — call list_files.` };
    if (p.baseVersion !== current) return { ok: false, text: `${PatchRejection.STALE_BASE}: current version of ${path} is v${current}, not v${p.baseVersion} — read_file again.` };
    const patched = applyPatch(text, p.search ?? '', p.replace ?? '');
    if (!patched.ok) return { ok: false, text: `${patched.reason}: ${patched.detail}. read_file ${path} and send a search text that occurs exactly once.` };
    if (!bracketsBalanced(patched.code)) return { ok: false, text: `${PatchRejection.UNBALANCED}: the file would not be balanced after this patch.` };
    this.working.set(path, patched.code);
    this.changes.push({ type: WorkspaceChangeType.PATCH, path, baseVersion: current, search: p.search ?? '', replace: p.replace ?? '' });
    return { ok: true, text: `staged patch on ${path} v${current} (v${current + 1} when the answer is saved). Show the user the change and one concrete check to run.` };
  }

  recordAttempt(a: { bugId?: string; signature: string; hypothesis: string; change: string }): string {
    this.changes.push({ type: WorkspaceChangeType.ATTEMPT, ...(a.bugId ? { bugId: a.bugId } : {}), signature: a.signature, hypothesis: a.hypothesis, change: a.change });
    return 'attempt recorded as pending; the user\'s next report decides it.';
  }

  updatePlan(goal: string | undefined, steps: { id?: string; title: string; status: PlanStepStatus }[]): string {
    this.changes.push({ type: WorkspaceChangeType.PLAN, ...(goal ? { goal } : {}), steps });
    return `plan staged (${steps.length} step(s)).`;
  }

  private resolve(path: string): string | undefined {
    const p = normalizePath(path);
    if (this.working.has(p)) return p;
    return [...this.working.keys()].find((k) => k.endsWith(`/${p}`));
  }

  private stagedMark(path: string): string {
    return this.changes.some((c) => 'path' in c && c.path === path) ? ' + staged changes' : '';
  }
}
