import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  AttemptResult,
  BugStatus,
  CodeOrigin,
  DEFAULT_CODE_SETTINGS,
  HintLevel,
  PatchRejection,
  PlanStepStatus,
  WorkspaceChangeType,
  applyPatch,
  bracketsBalanced,
  commitWorkspace,
  emptyWorkspace,
  hintLevelOf,
  outlineOf,
  parseWorkspace,
  renderWorkspace,
  selectFocus,
  type CodeWorkspace,
  type WorkspaceChange,
  type WorkspaceFileContent,
} from '../../../../src/modules/context';

const S = DEFAULT_CODE_SETTINGS;
const CART_V1 = `import { useCart } from '../hooks/useCart';

export function Cart({ items }: { items: string[] }) {
  const { remove } = useCart();
  return <ul>{items.map((i) => <li key={i} onClick={() => remove(i)}>{i}</li>)}</ul>;
}
`;

let ids = 0;
const newId = () => `id-${++ids}`;
const paste = (path: string, code: string): WorkspaceChange => ({ type: WorkspaceChangeType.FILE, path, code, language: 'tsx', origin: CodeOrigin.USER_PASTE });

/** Commits and keeps the contents in sync, like the turn service does with the artifact rows. */
function step(state: { ws: CodeWorkspace; contents: WorkspaceFileContent[] }, turn: number, ...changes: WorkspaceChange[]) {
  const commit = commitWorkspace(state.ws, state.contents, changes, turn, S, newId);
  const contents = commit.workspace.files.map((file) => ({ file, code: commit.files.find((f) => f.artifactId === file.artifactId)?.code ?? state.contents.find((c) => c.file.path === file.path)!.code }));
  return { commit, state: { ws: commit.workspace, contents } };
}

describe('code workspace — patches on the current version only (07 I2)', () => {
  it('SEARCH/REPLACE applies when the search occurs exactly once', () => {
    expect(applyPatch('a\nb\nc', 'b', 'B')).toEqual({ ok: true, code: 'a\nB\nc' });
    expect(applyPatch('a b a', 'a', 'x')).toMatchObject({ ok: false, reason: PatchRejection.MANY_MATCHES });
    expect(applyPatch('abc', 'zz', 'x')).toMatchObject({ ok: false, reason: PatchRejection.NO_MATCH });
    expect(applyPatch('a\r\nb', 'a\nb', 'c')).toEqual({ ok: true, code: 'c' });
  });

  it('property: a patch applies ⇔ the search occurs once, and then only that span changes', () => {
    fc.assert(fc.property(fc.string({ maxLength: 40 }), fc.string({ minLength: 1, maxLength: 4 }), fc.string({ maxLength: 6 }), (code, search, replace) => {
      const count = code.split(search).length - 1;
      const result = applyPatch(code, search, replace);
      expect(result.ok).toBe(count === 1);
      if (result.ok) expect(result.code).toBe(code.replace(search, replace));
    }));
  });

  it('E1: T2 paste v1 → T5 patch on v1 = v2 → T6 a patch on v1 (stale) is refused, on v2 it applies → v3', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 2, paste('src/Cart.tsx', CART_V1)));
    expect(s.ws.files[0]).toMatchObject({ path: 'src/Cart.tsx', version: 1, origin: CodeOrigin.USER_PASTE });
    let r = step(s, 5, { type: WorkspaceChangeType.PATCH, path: 'src/Cart.tsx', baseVersion: 1, search: '<ul>', replace: '<ul className="cart">' });
    s = r.state;
    expect(r.commit.files).toMatchObject([{ path: 'src/Cart.tsx', version: 2, baseVersion: 1, origin: CodeOrigin.ASSISTANT_PATCH }]);
    r = step(s, 6, { type: WorkspaceChangeType.PATCH, path: 'src/Cart.tsx', baseVersion: 1, search: '</ul>', replace: '</ul><button/>' });
    expect(r.commit.rejected).toEqual(['src/Cart.tsx: stale-base (base v1 ≠ current v2)']);
    expect(r.commit.files).toEqual([]);
    r = step(s, 6, { type: WorkspaceChangeType.PATCH, path: 'src/Cart.tsx', baseVersion: 2, search: '</ul>', replace: '</ul><button/>' });
    expect(r.commit.files[0]).toMatchObject({ version: 3, baseVersion: 2 });
    expect(r.commit.files[0].code).toContain('<ul className="cart">');
  });

  it('E9: a patch whose search matches twice, or that breaks the brackets, never creates a version', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 1, paste('src/Cart.tsx', CART_V1)));
    const twice = step(s, 2, { type: WorkspaceChangeType.PATCH, path: 'src/Cart.tsx', baseVersion: 1, search: 'i', replace: 'x' });
    expect(twice.commit.rejected[0]).toContain(PatchRejection.MANY_MATCHES);
    const broken = step(s, 2, { type: WorkspaceChangeType.PATCH, path: 'src/Cart.tsx', baseVersion: 1, search: '  return <ul>', replace: '  return (<ul>' });
    expect(broken.commit.rejected[0]).toContain(PatchRejection.UNBALANCED);
    expect([twice.commit.files, broken.commit.files]).toEqual([[], []]);
  });

  it('two patches on one path in a turn = ONE new version; the same paste again = no version; size and file limits', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 1, paste('a.ts', 'const a = 1;\nconst b = 2;\n')));
    const r = step(s, 2,
      { type: WorkspaceChangeType.PATCH, path: 'a.ts', baseVersion: 1, search: 'a = 1', replace: 'a = 10' },
      { type: WorkspaceChangeType.PATCH, path: 'a.ts', baseVersion: 1, search: 'b = 2', replace: 'b = 20' });
    expect(r.commit.files.map((f) => [f.version, f.code])).toEqual([[2, 'const a = 10;\nconst b = 20;\n']]);
    expect(step(r.state, 3, paste('a.ts', 'const a = 10;\nconst b = 20;\n')).commit.files).toEqual([]);
    const tiny = { ...S, maxFiles: 1, fileMaxChars: 10 };
    const limited = commitWorkspace(r.state.ws, r.state.contents, [paste('b.ts', 'x'), paste('a.ts', 'x'.repeat(11))], 4, tiny, newId);
    expect(limited.rejected).toEqual(['b.ts: file-limit (1 files) — /forget one first', 'a.ts: too-large (11 > 10 chars — paste only the relevant component)']);
  });

  it('an assistant full file must name the current base; a user paste always wins', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 1, paste('a.ts', 'let a = 1;\n')));
    const noBase = step(s, 2, { type: WorkspaceChangeType.FILE, path: 'a.ts', code: 'let a = 2;\n', language: 'ts', origin: CodeOrigin.ASSISTANT_BLOCK });
    expect(noBase.commit.rejected).toEqual(['a.ts: stale-base (base v? ≠ current v1)']);
    const ok = step(s, 2, { type: WorkspaceChangeType.FILE, path: 'a.ts', code: 'let a = 2;\n', language: 'ts', origin: CodeOrigin.ASSISTANT_BLOCK, baseVersion: 1 });
    expect(ok.commit.files[0]).toMatchObject({ version: 2, origin: CodeOrigin.ASSISTANT_BLOCK });
    expect(step(ok.state, 3, paste('a.ts', 'let a = 3;\n')).commit.files[0]).toMatchObject({ version: 3, origin: CodeOrigin.USER_PASTE });
  });
});

describe('code workspace — debug journal (07 I6, §5.2)', () => {
  it('E3: attempt ❌, attempt ❌, then fixed — attempts are never deleted, the user report decides each one', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 1, paste('src/App.tsx', 'export function App() {\n  return null;\n}\n')));
    ({ state: s } = step(s, 2, { type: WorkspaceChangeType.ERROR_REPORT, signature: 'Invalid hook call', error: 'Error: Invalid hook call at App.tsx:2' }));
    expect(s.ws.bugs).toMatchObject([{ id: 'B1', status: BugStatus.OPEN, openedAtTurn: 2, attempts: [] }]);
    ({ state: s } = step(s, 2, { type: WorkspaceChangeType.ATTEMPT, bugId: 'B1', signature: '', hypothesis: 'hook trong if', change: 'đưa useState lên đầu' }));
    ({ state: s } = step(s, 3, { type: WorkspaceChangeType.ERROR_REPORT, signature: 'Invalid hook call', error: 'Invalid hook call (vẫn)' }));
    // An assistant patch with an open bug and no recorded attempt becomes a pending attempt by itself (single-shot path).
    ({ state: s } = step(s, 3, { type: WorkspaceChangeType.PATCH, path: 'src/App.tsx', baseVersion: 1, search: 'return null;', replace: 'return <div/>;' }));
    ({ state: s } = step(s, 4, { type: WorkspaceChangeType.FIXED_REPORT, evidence: 'chạy được rồi' }));
    const bug = s.ws.bugs[0];
    expect(bug.attempts.map((a) => [a.turn, a.result])).toEqual([[2, AttemptResult.FAILED], [3, AttemptResult.FIXED]]);
    expect(bug.attempts[1].change).toBe('patch src/App.tsx v1→v2');
    expect(bug).toMatchObject({ status: BugStatus.FIXED, closedAtTurn: 4 });
  });

  it('another error after a fix = partial + a new bug; /bug close; the render lists every failed attempt and asks for info after N ❌', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 1, { type: WorkspaceChangeType.ERROR_REPORT, signature: 'Too many re-renders', error: 'Too many re-renders' }));
    for (let t = 2; t <= 4; t++) {
      ({ state: s } = step(s, t, { type: WorkspaceChangeType.ATTEMPT, bugId: 'B1', signature: '', hypothesis: `h${t}`, change: `fix ${t}` }));
      ({ state: s } = step(s, t + 1, { type: WorkspaceChangeType.ERROR_REPORT, signature: 'Too many re-renders', error: 'still' }));
    }
    const text = renderWorkspace(s.ws, 7, s.contents, [], S).text;
    expect(text).toContain('### Debug Journal');
    for (const t of [2, 3, 4]) expect(text).toContain(`T${t} ❌ fix ${t} — vì: h${t} → still`);
    expect(text).toContain('[B1] đã ❌ 3 lần: đừng đoán thêm');
    ({ state: s } = step(s, 6, { type: WorkspaceChangeType.ATTEMPT, bugId: 'B1', signature: '', hypothesis: '', change: 'fix 6' }));
    ({ state: s } = step(s, 7, { type: WorkspaceChangeType.ERROR_REPORT, signature: 'Missing key prop', error: 'Each child in a list should have a unique "key" prop' }));
    expect(s.ws.bugs.map((b) => [b.id, b.status])).toEqual([['B1', BugStatus.OPEN], ['B2', BugStatus.OPEN]]);
    expect(s.ws.bugs[0].attempts.at(-1)!.result).toBe(AttemptResult.PARTIAL);
    ({ state: s } = step(s, 8, { type: WorkspaceChangeType.BUG_CLOSE, bugId: 'b1' }));
    expect(s.ws.bugs[0]).toMatchObject({ status: BugStatus.WONTFIX, closedAtTurn: 8 });
  });
});

describe('code workspace — plan, forget, render tiers (07 §4, I5)', () => {
  it('plan steps keep their ids; a status change is stamped with its turn', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 1, { type: WorkspaceChangeType.PLAN, goal: 'Giỏ hàng Context + useReducer', steps: [{ title: 'Tạo CartContext', status: PlanStepStatus.DOING }, { title: 'Checkout', status: PlanStepStatus.TODO }] }));
    ({ state: s } = step(s, 3, { type: WorkspaceChangeType.PLAN, steps: [{ id: 'S1', title: 'Tạo CartContext', status: PlanStepStatus.DONE }, { title: 'Checkout', status: PlanStepStatus.DOING }] }));
    expect(s.ws.plan).toEqual({ goal: 'Giỏ hàng Context + useReducer', steps: [
      { id: 'S1', title: 'Tạo CartContext', status: PlanStepStatus.DONE, changedAtTurn: 3 },
      { id: 'S2', title: 'Checkout', status: PlanStepStatus.DOING, changedAtTurn: 3 },
    ] });
    expect(renderWorkspace(s.ws, 2, [], [], S).text).toContain('- [S2] doing   Checkout   ← bước hiện tại');
  });

  it('E6: 8 files, small budget — every path is listed; focus verbatim, others outline, the rest named in the ⚠ line', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    const files = Array.from({ length: 8 }, (_, i) => paste(`src/F${i}.tsx`, `export function F${i}() {\n  return ${'x'.repeat(400)};\n}\n`));
    ({ state: s } = step(s, 1, ...files));
    const budget = { ...S, focusMaxChars: 900 };
    const order = selectFocus(s.ws, { question: 'sửa F5.tsx giúp', currentTurn: 9 });
    expect(order[0]).toBe('src/F5.tsx');
    const r = renderWorkspace(s.ws, 1, s.contents, order, budget);
    for (let i = 0; i < 8; i++) expect(r.text).toContain(`src/F${i}.tsx v1`);
    expect(r.focus).toEqual(['src/F5.tsx@v1', 'src/F0.tsx@v1']);
    expect(r.outline.length).toBeGreaterThan(0);
    expect(r.focus.length + r.outline.length + r.omitted.length).toBe(8);
    if (r.omitted.length) expect(r.text).toContain(`⚠ Đã rút gọn: ${r.omitted.join(', ')}`);
    expect(r.text).toContain('```tsx\nexport function F5()');
  });

  it('/forget removes a path; versions keep counting from what is stored', () => {
    let s = { ws: emptyWorkspace(), contents: [] as WorkspaceFileContent[] };
    ({ state: s } = step(s, 1, paste('a.ts', 'let a;\n'), paste('b.ts', 'let b;\n')));
    ({ state: s } = step(s, 2, { type: WorkspaceChangeType.FORGET, path: './a.ts' }));
    expect(s.ws.files.map((f) => f.path)).toEqual(['b.ts']);
    expect(step(s, 3, { type: WorkspaceChangeType.FORGET, path: 'zz.ts' }).commit.rejected).toEqual(['/forget zz.ts: unknown-file']);
  });

  it('parseWorkspace round-trips and tolerates the store default / junk; helpers', () => {
    const { commit } = step({ ws: emptyWorkspace(), contents: [] }, 1, paste('a.ts', 'export const a = 1;\n'));
    expect(parseWorkspace(JSON.parse(JSON.stringify(commit.workspace)))).toEqual(commit.workspace);
    expect(parseWorkspace({ v: 1 })).toEqual(emptyWorkspace());
    expect(parseWorkspace('junk')).toEqual(emptyWorkspace());
    expect(outlineOf(CART_V1)).toEqual(['export function Cart({ items }: { items: string[] })']);
    expect(bracketsBalanced('const s = "{"; // }\nf({ a: [1] });')).toBe(true);
    expect(bracketsBalanced('f({ a: [1 });')).toBe(false);
    const ledger = { v: 1 as const, nextId: 2, archived: [], facts: [{ id: 'F1', key: 'code.hint_level', statement: 'Chỉ gợi ý (L1)', kind: 'preference', source: 'user', turn: 1, seq: 1, status: 'active' }] };
    expect(hintLevelOf(ledger as never)).toBe(HintLevel.HINT);
    expect(hintLevelOf({ ...ledger, facts: [] })).toBe(HintLevel.FULL);
  });
});
