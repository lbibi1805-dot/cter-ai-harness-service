import { describe, it, expect } from 'vitest';
import {
  ChatIntent,
  CodeOrigin,
  DEFAULT_CODE_SETTINGS,
  WorkspaceChangeType,
  WorkspaceCommand,
  answerChanges,
  chatIntentOf,
  commitWorkspace,
  emptyWorkspace,
  intakeChanges,
  intakeQuestion,
  parseCodeBlocks,
  parseWorkspaceCommand,
  withCodeRefs,
} from '../../../../src/modules/context';

const fence = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``;
const workspaceWith = (path: string, code: string) => {
  const commit = commitWorkspace(emptyWorkspace(), [], [{ type: WorkspaceChangeType.FILE, path, code, language: 'tsx', origin: CodeOrigin.USER_PASTE }], 1, DEFAULT_CODE_SETTINGS, () => 'art-1');
  return commit.workspace;
};

describe('code intake (07 §5.1): what a message says about the workspace, by rules only', () => {
  it('fenced blocks: path from the info string (path=, bare path) or the first line, base=vN', () => {
    const text = [
      fence('tsx path=src/Cart.tsx base=v3', 'export const Cart = () => null;'),
      fence('src/App.tsx', 'export default function App() {}'),
      fence('ts', '// file: src/hooks/useCart.ts\nexport function useCart() {}'),
      fence('', 'npm run dev'),
    ].join('\n\n');
    expect(parseCodeBlocks(text)).toEqual([
      { language: 'tsx', code: 'export const Cart = () => null;', path: 'src/Cart.tsx', baseVersion: 3 },
      { language: 'tsx', code: 'export default function App() {}', path: 'src/App.tsx' },
      { language: 'ts', code: '// file: src/hooks/useCart.ts\nexport function useCart() {}', path: 'src/hooks/useCart.ts' },
      { language: '', code: 'npm run dev' },
    ]);
  });

  it('a paste becomes a file only with a path, or when the question names exactly one file', () => {
    const named = intakeQuestion(`Đây là Cart.tsx của tôi:\n${fence('tsx', 'export const Cart = 1;')}`, emptyWorkspace());
    expect(named.files).toMatchObject([{ path: 'Cart.tsx', origin: CodeOrigin.USER_PASTE }]);
    const known = intakeQuestion(`sửa Cart.tsx:\n${fence('tsx', 'export const Cart = 2;')}`, workspaceWith('src/components/Cart.tsx', 'x'));
    expect(known.files[0].path).toBe('src/components/Cart.tsx');
    expect(intakeQuestion(`xem giúp\n${fence('tsx', 'const a = 1;')}`, emptyWorkspace()).files).toEqual([]);
  });

  it('errors: known signatures with the app file of the stack; "chạy được rồi" = fixed; stack facts of package.json', () => {
    const ws = workspaceWith('src/components/Cart.tsx', 'x');
    const intake = intakeQuestion('Lỗi:\n```\nUncaught Error: useCart must be used within CartProvider\n    at Cart (src/components/Cart.tsx:42:7)\n```', ws);
    expect(intake.errors).toMatchObject([{ signature: 'Hook used outside its provider', file: 'src/components/Cart.tsx:42' }]);
    expect(intake.files).toEqual([]);
    expect(intakeChanges(intake)[0]).toMatchObject({ type: WorkspaceChangeType.ERROR_REPORT, signature: 'Hook used outside its provider' });
    expect(intakeQuestion('ok chạy được rồi, cảm ơn', ws).fixed).toBe(true);
    expect(intakeQuestion('chạy được rồi nhưng Too many re-renders', ws).fixed).toBe(false);
    const pkg = intakeQuestion(fence('json', '{"dependencies":{"react":"^18.3.1"},"devDependencies":{"vite":"^5.2.0","typescript":"~5.4.0"}}'), ws);
    expect(pkg.stackFacts).toEqual([
      { key: 'code.framework', statement: 'react@18.3.1', evidence: '"react": "^18.3.1"' },
      { key: 'code.tooling', statement: 'vite@5.2.0', evidence: '"vite": "^5.2.0"' },
      { key: 'code.language', statement: 'typescript@5.4.0', evidence: '"typescript": "~5.4.0"' },
    ]);
  });

  it('answer: a full file (base=vN) or SEARCH/REPLACE patches on base=vN; blocks without a path are not files', () => {
    const answer = [
      'Sửa như sau:',
      fence('tsx path=src/Cart.tsx base=v2', '<<<<<<< SEARCH\n<ul>\n=======\n<ul className="x">\n>>>>>>> REPLACE'),
      fence('tsx path=src/New.tsx', 'export const N = 1;'),
      fence('bash', 'npm i'),
    ].join('\n');
    expect(answerChanges(answer)).toEqual([
      { type: WorkspaceChangeType.PATCH, path: 'src/Cart.tsx', baseVersion: 2, search: '<ul>', replace: '<ul className="x">' },
      { type: WorkspaceChangeType.FILE, path: 'src/New.tsx', code: 'export const N = 1;', language: 'tsx', origin: CodeOrigin.ASSISTANT_BLOCK },
    ]);
  });

  it('coding intent by rules; workspace commands; compaction keeps refs, not code (I1)', () => {
    const ws = workspaceWith('src/Cart.tsx', 'export const Cart = 1;');
    expect(chatIntentOf('useEffect chạy 2 lần là sao?', emptyWorkspace(), true)).toBe(ChatIntent.CODE_GUIDE);
    expect(chatIntentOf('thêm nút xoá vào Cart.tsx', ws, true)).toBe(ChatIntent.CODE_GUIDE);
    expect(chatIntentOf('Thủ đô của Pháp là gì?', ws, true)).toBe(ChatIntent.QA);
    expect(chatIntentOf('useEffect là gì', emptyWorkspace(), false)).toBe(ChatIntent.QA);
    expect(parseWorkspaceCommand('/file src/Cart.tsx')).toEqual({ command: WorkspaceCommand.FILE, argument: 'src/Cart.tsx' });
    expect(parseWorkspaceCommand('/bug close B2')).toEqual({ command: WorkspaceCommand.BUG, argument: 'close B2' });
    expect(parseWorkspaceCommand('/c4 vẽ')).toBeNull();
    const told = `Đây:\n${fence('tsx path=src/Cart.tsx', 'export const Cart = 1;')}\nvà\n${fence('tsx', 'export const Cart = 1;')}\n${fence('ts', 'other()')}`;
    expect(withCodeRefs(told, ws)).toBe(`Đây:\n⟦file src/Cart.tsx v1⟧\nvà\n⟦file src/Cart.tsx v1⟧\n${fence('ts', 'other()')}`);
  });
});
