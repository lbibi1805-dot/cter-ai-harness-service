/**
 * Known error messages → bug signature + first hypothesis (07 §5.3). Only a HINT written into the Debug Journal;
 * the model still decides. Ordered: the first match wins.
 */
export const CODE_ERROR_SIGNATURES: readonly { pattern: RegExp; signature: string; hypothesis: string }[] = [
  { pattern: /Invalid hook call/i, signature: 'Invalid hook call', hypothesis: 'Hook gọi ngoài component/hook, hoặc 2 bản React (kiểm npm ls react)' },
  { pattern: /Too many re-renders/i, signature: 'Too many re-renders', hypothesis: 'setState gọi trong lúc render (vd onClick={setX(…)} thay vì () => setX(…))' },
  { pattern: /Maximum update depth exceeded/i, signature: 'Maximum update depth exceeded', hypothesis: 'useEffect cập nhật state mà dependency đổi mỗi lần render' },
  { pattern: /unique "key" prop/i, signature: 'Missing key prop', hypothesis: 'Phần tử trong list thiếu key ổn định' },
  { pattern: /Hydration failed|did not match.*server/i, signature: 'Hydration mismatch', hypothesis: 'Render server và client khác nhau (Date/random/window trong render)' },
  { pattern: /must be used within (?:a |an )?(\w+)/i, signature: 'Hook used outside its provider', hypothesis: 'Component dùng hook context nằm ngoài Provider' },
  { pattern: /Cannot read propert(?:y|ies) of (?:undefined|null)/i, signature: 'Cannot read properties of undefined', hypothesis: 'Dữ liệu chưa có (async/optional) khi render' },
  { pattern: /is not a function/i, signature: 'X is not a function', hypothesis: 'Import sai (default vs named) hoặc giá trị chưa gán' },
  { pattern: /Failed to resolve import|Cannot find module|Module not found/i, signature: 'Cannot resolve import', hypothesis: 'Đường dẫn/alias import sai hoặc thiếu package' },
  { pattern: /\bTS\d{4}\b/, signature: 'TypeScript error', hypothesis: 'Kiểu không khớp — đọc mã TS và dòng báo lỗi' },
  { pattern: /SyntaxError|Unexpected token/i, signature: 'Syntax error', hypothesis: 'Cú pháp hỏng (ngoặc, JSX chưa đóng)' },
  { pattern: /\b(?:Uncaught\s+)?(?:TypeError|ReferenceError|RangeError)\b/, signature: 'Runtime error', hypothesis: 'Lỗi runtime — xem dòng đầu stack trace' },
];

/** A stack trace / console line pointing at a file of the app: `at Cart (src/components/Cart.tsx:42:7)`. */
export const STACK_FILE_PATTERN = /([\w@-]+(?:\/[\w@.-]+)*\.(?:tsx?|jsx?|mjs|vue)):(\d+)/;

/** package.json dependencies → ledger stack facts (key, label). */
export const STACK_PACKAGES: readonly { name: string; key: string; label: string }[] = [
  { name: 'react', key: 'code.framework', label: 'react' },
  { name: 'next', key: 'code.framework', label: 'next' },
  { name: 'vue', key: 'code.framework', label: 'vue' },
  { name: 'vite', key: 'code.tooling', label: 'vite' },
  { name: 'typescript', key: 'code.language', label: 'typescript' },
  { name: 'tailwindcss', key: 'code.styling', label: 'tailwind' },
];
