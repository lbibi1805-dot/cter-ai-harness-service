import type { CodeSettings } from '../interfaces/codeWorkspace.interface';

/** CODE_* defaults (06 §3). */
export const DEFAULT_CODE_SETTINGS: CodeSettings = {
  enabled: true,
  // 40 paths ≈ a small React app; the index line of each costs ~20 tokens even when nothing is shown verbatim.
  maxFiles: 40,
  // 60k chars ≈ 1 500 lines: larger files are refused with a reason (paste the component, not the bundle).
  fileMaxChars: 60_000,
  // ~8k tokens of code verbatim (code ≈ 3 chars/token, 05 §3.1).
  focusMaxChars: 24_000,
  // Wait for this conversation's background job (ledger) before assembling a coding turn (07 I4).
  stateWaitMs: 1_500,
  debugRenderAttempts: 10,
  // After 3 failed fixes of one bug the assistant asks for more information instead of guessing (07 §5.2).
  debugMaxFailed: 3,
};

export const WORKSPACE_VERSION = 1;
export const BUG_ID_PREFIX = 'B';
export const STEP_ID_PREFIX = 'S';
/** Last error kept per bug (verbatim) and per attempt evidence. */
export const CODE_ERROR_MAX_CHARS = 2_000;
export const CODE_EVIDENCE_MAX_CHARS = 300;
export const PLAN_TITLE_MAX_CHARS = 120;
/** Outline lines per file and the share of the focus budget the outlines may use. */
export const OUTLINE_MAX_LINES = 12;
export const OUTLINE_BUDGET_SHARE = 0.25;
/** Files changed in the last N turns are focus candidates (07 §4). */
export const FOCUS_RECENT_TURNS = 2;
export const HASH_CHARS = 16;

// ── Code block grammar (single-shot answers + pastes) ─────────────────────
/** Fenced block: ```lang info…\n code \n``` (also ~~~). */
export const FENCE_PATTERN = /(^|\n)(```|~~~)([^\n]*)\n([\s\S]*?)\n\2(?=\n|$)/g;
export const INFO_PATH_PATTERN = /(?:^|\s)(?:path|file|title)=("?)([^\s"]+)\1/i;
export const INFO_BASE_PATTERN = /(?:^|\s)base=v?(\d+)/i;
/** A bare path in the info string: has a slash or a known source extension. */
export const BARE_PATH_PATTERN = /^[\w@./-]+\.(?:tsx?|jsx?|mjs|cjs|json|css|scss|html|vue|py|java|cs|go|rs|kt|swift|md|ya?ml)$/i;
/** First line of a block naming its file: `// src/App.tsx`, `// file: src/App.tsx`, `# path: app.py`. */
export const FIRST_LINE_PATH_PATTERN = /^\s*(?:\/\/|#|<!--|\/\*)\s*(?:file|path)?:?\s*([\w@./-]+\.[A-Za-z]{1,6})\s*(?:-->|\*\/)?\s*$/i;
/** A file name in the question ("đây là App.tsx của tôi"). */
export const QUESTION_FILE_PATTERN = /(?<![\w./-])([\w@-]+(?:\/[\w@.-]+)*\.(?:tsx?|jsx?|json|css|scss|vue|py|java|cs|go))(?![\w-])/g;
export const SEARCH_MARK = '<<<<<<< SEARCH';
export const DIVIDER_MARK = '=======';
export const REPLACE_MARK = '>>>>>>> REPLACE';
export const PATCH_BLOCK_PATTERN = /<<<<<<< SEARCH\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;

/** Language of a path (fallback when the fence has none). */
export const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js', json: 'json', css: 'css', scss: 'scss', html: 'html',
  vue: 'vue', py: 'python', java: 'java', cs: 'csharp', go: 'go', rs: 'rust', md: 'markdown', yml: 'yaml', yaml: 'yaml',
};

/** Outline: declarations worth one line (exports, components, hooks, functions, types). */
export const OUTLINE_PATTERN = /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?\s+[\w$]+\s*\([^)]*\)|(?:const|let)\s+[\w$]+\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=]+)?=>|class\s+[\w$]+|interface\s+[\w$]+|type\s+[\w$]+\s*=|enum\s+[\w$]+|def\s+\w+\s*\(|public\s+[\w<>[\]]+\s+\w+\s*\()/;

// ── The user reports the fix worked (attempt → fixed, 07 §5.2) ───────────
export const FIXED_CUES: readonly string[] = [
  'chạy được rồi', 'chạy được', 'được rồi', 'ok rồi', 'hết lỗi', 'fix được rồi', 'xong rồi', 'ngon rồi', 'it works', 'works now', 'fixed', 'that worked',
];

// ── Coding intent (rules; no model call) ──────────────────────────────────
export const CODE_INTENT_WORDS: readonly string[] = [
  'code', 'bug', 'lỗi', 'debug', 'compile', 'build', 'react', 'component', 'hook', 'useState', 'useEffect', 'props', 'jsx', 'tsx', 'typescript',
  'javascript', 'vite', 'npm', 'import', 'export', 'function', 'hàm', 'biến', 'refactor', 'patch', 'stack trace', 'console', 'error',
];

/** Code-looking text (with a workspace open): a JSX tag, an assignment / call, backticks, a camelCase or PascalCase identifier. */
export const CODE_LIKE_PATTERN = /`|<\/?[A-Za-z][\w.]*[\s/>]|\w\s*=\s*["'{\w]|\w\(\)|\b[a-z]+[A-Z]\w*\b|\b[A-Z][a-z]+[A-Z]\w*\b/;
/** A follow-up of an active coding session (workspace changed in the last FOCUS_RECENT_TURNS turns) at most this long. */
export const FOLLOW_UP_MAX_CHARS = 300;
/** …and asks to act on the code ("thêm nút xoá", "làm tiếp") — not just any short question in the same chat. */
export const FOLLOW_UP_WORDS: readonly string[] = [
  'thêm', 'sửa', 'xoá', 'xóa', 'đổi', 'tạo', 'viết', 'tách', 'gộp', 'chạy', 'fix', 'tiếp', 'làm tiếp', 'nút', 'trang', 'form', 'style', 'màu',
  'add', 'remove', 'rename', 'change', 'move', 'next', 'continue',
];
/** A declared name in a workspace file outline (`export function Cart(` → Cart). */
export const DECLARED_NAME_PATTERN = /(?:function\*?|const|let|class|interface|type|enum|def)\s+([A-Za-z_$][\w$]{2,})/g;

// ── Rendering (layer ⑤'' WORKSPACE, 07 §4) ───────────────────────────────
export const WORKSPACE_HEADER = (rev: number, turn: number) => `## WORKSPACE (rev ${rev}, cập nhật T${turn}) — nguồn chuẩn của code, mới nhất thắng`;
export const PLAN_HEADER = '### Mục tiêu & kế hoạch';
export const FILES_HEADER = (count: number) => `### Files (${count}) — focus nguyên văn, còn lại outline`;
export const JOURNAL_HEADER = '### Debug Journal';
export const OMITTED_LINE = (paths: string[]) => `⚠ Đã rút gọn: ${paths.join(', ')} (index only) — dùng read_file để xem`;
export const STALE_STATE_LINE = (uptoTurn: number, currentTurn: number) => `(state đến T${uptoTurn}, T${uptoTurn + 1}–T${currentTurn - 1} chưa xử lý xong — xem history)`;
export const PATCH_FORMAT_NOTE = 'Sửa file: một khối ```<lang> path=<path> base=v<N> chứa <<<<<<< SEARCH / ======= / >>>>>>> REPLACE (search khớp đúng 1 chỗ của bản vN), hoặc cả file mới cùng path= và base=v<N>.';
export const ASK_MORE_INFO_LINE = (bugId: string, failed: number) => `→ [${bugId}] đã ❌ ${failed} lần: đừng đoán thêm — hỏi đúng file/log/bước tái hiện còn thiếu.`;
export const CODE_REF = (path: string, version: number) => `⟦file ${path} v${version}⟧`;
