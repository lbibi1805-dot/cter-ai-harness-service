/** Prompt files added to the tail of a coding turn (never the static prefix): ids in `prompts/`. */
export const CODE_PROMPT_IDS = {
  guide: 'skill.code.guide',
  debug: 'skill.code.debug',
  review: 'skill.code.review',
  react: 'domain.react',
} as const;

/** A review request (adds skill.code.review). */
export const REVIEW_WORDS: readonly string[] = ['review', 'nhận xét code', 'đánh giá code', 'code review', 'soát code'];

/** Ledger facts written from a pasted package.json (deterministic, with evidence — 07 §5.3). */
export const STACK_FACT_KIND = 'fact';

export const WORKSPACE_ANSWER = {
  empty: 'Workspace trống: chưa có file nào. Dán file kèm đường dẫn (```tsx path=src/App.tsx) để bắt đầu.',
  noConversation: 'Chưa có hội thoại phía server nên chưa có workspace.',
  fileUsage: 'Cách dùng: /file <đường dẫn> — ví dụ /file src/App.tsx',
  forgetUsage: 'Cách dùng: /forget <đường dẫn> — bỏ file khỏi workspace (các version cũ vẫn được lưu)',
  bugUsage: 'Cách dùng: /bug close <id> — ví dụ /bug close B2',
  unknownFile: (path: string) => `Không có file "${path}" trong workspace. Gõ /state để xem danh sách.`,
  forgotten: (path: string) => `Đã bỏ ${path} khỏi workspace (các version cũ vẫn được lưu trong hội thoại).`,
  bugClosed: (id: string) => `Đã đóng ${id} (wontfix) — Debug Journal vẫn giữ mọi lần thử.`,
  refused: (reason: string) => `Không thực hiện được: ${reason}`,
} as const;

/** Model / mode recorded for a workspace command answered without a model. */
export const WORKSPACE_COMMAND_MODEL = 'workspace';
