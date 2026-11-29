import { LegacyVietnameseEncoding } from '../enums/dataset.enums';

/**
 * Vietnamese font encodings (02 §5): TCVN3 (ABC, TCVN 5712:1993 "VN3") and VNI Windows are not charsets —
 * Excel files typed with .VnTime / VNI-Times fonts store these bytes as if they were Windows-1252.
 * Decoding = map the bytes, then NFC.
 */

/** Windows-1252 0x80–0x9F (the rest of the byte range is Latin-1). Undefined bytes stay as U+FFFD. */
const CP1252_HIGH: readonly string[] = [
  '€', '\uFFFD', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\uFFFD', 'Ž', '\uFFFD',
  '\uFFFD', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\uFFFD', 'ž', 'Ÿ',
];

export function decodeCp1252(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte >= 0x80 && byte <= 0x9f ? CP1252_HIGH[byte - 0x80] : String.fromCharCode(byte);
  return out;
}

/** TCVN3 byte → Unicode (lower-case table; the ABC set has no precomposed upper-case toned vowels). */
const TCVN3_BYTES: ReadonlyMap<number, string> = new Map<number, string>([
  [0xa1, 'Ă'], [0xa2, 'Â'], [0xa3, 'Ê'], [0xa4, 'Ô'], [0xa5, 'Ơ'], [0xa6, 'Ư'], [0xa7, 'Đ'],
  [0xa8, 'ă'], [0xa9, 'â'], [0xaa, 'ê'], [0xab, 'ô'], [0xac, 'ơ'], [0xad, 'ư'], [0xae, 'đ'],
  [0xb5, 'à'], [0xb6, 'ả'], [0xb7, 'ã'], [0xb8, 'á'], [0xb9, 'ạ'],
  [0xbb, 'ằ'], [0xbc, 'ẳ'], [0xbd, 'ẵ'], [0xbe, 'ắ'], [0xc6, 'ặ'],
  [0xc7, 'ầ'], [0xc8, 'ẩ'], [0xc9, 'ẫ'], [0xca, 'ấ'], [0xcb, 'ậ'],
  [0xcc, 'è'], [0xce, 'ẻ'], [0xcf, 'ẽ'], [0xd0, 'é'], [0xd1, 'ẹ'],
  [0xd2, 'ề'], [0xd3, 'ể'], [0xd4, 'ễ'], [0xd5, 'ế'], [0xd6, 'ệ'],
  [0xd7, 'ì'], [0xd8, 'ỉ'], [0xdc, 'ĩ'], [0xdd, 'í'], [0xde, 'ị'],
  [0xdf, 'ò'], [0xe1, 'ỏ'], [0xe2, 'õ'], [0xe3, 'ó'], [0xe4, 'ọ'],
  [0xe5, 'ồ'], [0xe6, 'ổ'], [0xe7, 'ỗ'], [0xe8, 'ố'], [0xe9, 'ộ'],
  [0xea, 'ờ'], [0xeb, 'ở'], [0xec, 'ỡ'], [0xed, 'ớ'], [0xee, 'ợ'],
  [0xef, 'ù'], [0xf1, 'ủ'], [0xf2, 'ũ'], [0xf3, 'ú'], [0xf4, 'ụ'],
  [0xf5, 'ừ'], [0xf6, 'ử'], [0xf7, 'ữ'], [0xf8, 'ứ'], [0xf9, 'ự'],
  [0xfa, 'ỳ'], [0xfb, 'ỷ'], [0xfc, 'ỹ'], [0xfd, 'ý'], [0xfe, 'ỵ'],
]);

export function decodeTcvn3(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    const mapped = TCVN3_BYTES.get(byte);
    out += mapped ?? (byte >= 0x80 && byte <= 0x9f ? CP1252_HIGH[byte - 0x80] : String.fromCharCode(byte));
  }
  return out.normalize('NFC');
}

const ACUTE = '\u0301';
const GRAVE = '\u0300';
const HOOK = '\u0309';
const TILDE = '\u0303';
const DOT = '\u0323';
const CIRCUMFLEX = '\u0302';
const BREVE = '\u0306';

/** VNI tone marks (lower / upper case byte as Windows-1252 text). */
const VNI_TONES: ReadonlyArray<[string, string, string]> = [
  ['ù', 'Ù', ACUTE], ['ø', 'Ø', GRAVE], ['û', 'Û', HOOK], ['õ', 'Õ', TILDE], ['ï', 'Ï', DOT],
];
/** VNI circumflex (â) + its toned forms, after a / e / o. */
const VNI_CIRCUMFLEX: ReadonlyArray<[string, string, string]> = [
  ['â', 'Â', CIRCUMFLEX], ['á', 'Á', CIRCUMFLEX + ACUTE], ['à', 'À', CIRCUMFLEX + GRAVE],
  ['å', 'Å', CIRCUMFLEX + HOOK], ['ã', 'Ã', CIRCUMFLEX + TILDE], ['ä', 'Ä', CIRCUMFLEX + DOT],
];
/** VNI breve (ê) + its toned forms, after a only. */
const VNI_BREVE: ReadonlyArray<[string, string, string]> = [
  ['ê', 'Ê', BREVE], ['é', 'É', BREVE + ACUTE], ['è', 'È', BREVE + GRAVE],
  ['ú', 'Ú', BREVE + HOOK], ['ü', 'Ü', BREVE + TILDE], ['ë', 'Ë', BREVE + DOT],
];
/** Single VNI bytes that are whole letters. */
const VNI_SINGLES: ReadonlyArray<[string, string]> = [
  ['ô', 'ơ'], ['Ô', 'Ơ'], ['ö', 'ư'], ['Ö', 'Ư'], ['ñ', 'đ'], ['Ñ', 'Đ'],
  ['æ', 'ỉ'], ['Æ', 'Ỉ'], ['ó', 'ĩ'], ['Ó', 'Ĩ'], ['ò', 'ị'], ['Ò', 'Ị'], ['î', 'ỵ'], ['Î', 'Ỵ'],
];

function buildVniPairs(): Map<string, string> {
  const pairs = new Map<string, string>();
  const add = (base: string, mark: string, combining: string, baseUnicode = base) => {
    pairs.set(base + mark, (baseUnicode + combining).normalize('NFC'));
  };
  const toneBases: ReadonlyArray<[string, string]> = [
    ['a', 'a'], ['e', 'e'], ['o', 'o'], ['u', 'u'], ['y', 'y'], ['ô', 'ơ'], ['ö', 'ư'],
    ['A', 'A'], ['E', 'E'], ['O', 'O'], ['U', 'U'], ['Y', 'Y'], ['Ô', 'Ơ'], ['Ö', 'Ư'],
  ];
  for (const [base, unicode] of toneBases) {
    const upper = base === base.toUpperCase();
    for (const [lower, capital, combining] of VNI_TONES) add(base, upper ? capital : lower, combining, unicode);
  }
  for (const base of ['a', 'e', 'o', 'A', 'E', 'O']) {
    const upper = base === base.toUpperCase();
    for (const [lower, capital, combining] of VNI_CIRCUMFLEX) add(base, upper ? capital : lower, combining);
  }
  for (const base of ['a', 'A']) {
    const upper = base === 'A';
    for (const [lower, capital, combining] of VNI_BREVE) add(base, upper ? capital : lower, combining);
  }
  return pairs;
}

const VNI_PAIRS = buildVniPairs();
const VNI_PAIR_PATTERN = new RegExp(`[aeouyôöAEOUYÔÖ][${[...new Set([...VNI_PAIRS.keys()].map((key) => key[1]))].join('')}]`, 'gu');
const VNI_SINGLE_MAP = new Map(VNI_SINGLES);
/**
 * One pass, pairs before singles: a second pass over already-decoded text would turn the `ó` of `où` into `ĩ`
 * (VNI byte ó = ĩ). Each source character is consumed exactly once.
 */
const VNI_PATTERN = new RegExp(`${VNI_PAIR_PATTERN.source}|[${VNI_SINGLES.map(([from]) => from).join('')}]`, 'gu');

/** VNI letters (pairs + singles) in text already read as Windows-1252, in one pass. */
export function vniPairs(cp1252Text: string): string {
  return cp1252Text.replace(VNI_PATTERN, (match) => VNI_PAIRS.get(match) ?? VNI_SINGLE_MAP.get(match) ?? match);
}

export function decodeVni(bytes: Uint8Array): string {
  return vniPairs(decodeCp1252(bytes)).normalize('NFC');
}

/** Vietnamese letters outside Latin-1 (ă â ê ô ơ ư đ + every toned vowel): proof that a decoding produced Vietnamese. */
const VIETNAMESE_ONLY = new Set<string>();
for (const base of ['a', 'ă', 'â', 'e', 'ê', 'i', 'o', 'ô', 'ơ', 'u', 'ư', 'y']) {
  for (const tone of ['', ACUTE, GRAVE, HOOK, TILDE, DOT]) {
    for (const letter of [base, base.toUpperCase()]) {
      const composed = (letter + tone).normalize('NFC');
      if (composed.length === 1 && composed.charCodeAt(0) > 0xff) VIETNAMESE_ONLY.add(composed);
    }
  }
}
VIETNAMESE_ONLY.add('đ').add('Đ');

export function isVietnameseOnlyLetter(char: string): boolean {
  return VIETNAMESE_ONLY.has(char);
}

/** Latin-1 symbols that almost never appear in real text but are everywhere in TCVN3 read as 1252 (µ ¸ ¶ · ¹ ª « ¬ ®…). */
function isLatin1Symbol(code: number): boolean {
  return (code >= 0xa1 && code <= 0xbf) || code === 0xd7 || code === 0xf7;
}

export interface LegacyDecoding {
  encoding: LegacyVietnameseEncoding;
  text: string;
}

/**
 * Decides whether 8-bit bytes are TCVN3 or VNI (02 §5, "dấu hiệu TCVN3/VNI"). Gates keep real Windows-1252 text
 * (French, German…) out: TCVN3 needs many Latin-1 symbols, VNI needs many base+mark pairs. Null = neither.
 */
export function detectLegacyVietnamese(bytes: Uint8Array): LegacyDecoding | null {
  const latin = decodeCp1252(bytes);
  let high = 0;
  let symbols = 0;
  for (const char of latin) {
    const code = char.charCodeAt(0);
    if (code < 0x80) continue;
    high++;
    if (isLatin1Symbol(code)) symbols++;
  }
  if (high < 3) return null;
  const vniPairs = latin.match(VNI_PAIR_PATTERN)?.length ?? 0;
  const candidates: LegacyDecoding[] = [];
  if (symbols / high >= 0.2) candidates.push({ encoding: LegacyVietnameseEncoding.TCVN3, text: decodeTcvn3(bytes) });
  if (vniPairs >= 3 && (vniPairs * 2) / high >= 0.5) candidates.push({ encoding: LegacyVietnameseEncoding.VNI, text: decodeVni(bytes) });
  let best: LegacyDecoding | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const score = vietnameseScore(candidate.text);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/** Vietnamese-only letters minus leftover Latin-1 symbols, per 100 characters. */
export function vietnameseScore(text: string): number {
  if (!text) return 0;
  let viet = 0;
  let symbols = 0;
  for (const char of text) {
    if (VIETNAMESE_ONLY.has(char)) viet++;
    else if (isLatin1Symbol(char.charCodeAt(0))) symbols++;
  }
  return ((viet - 2 * symbols) * 100) / text.length;
}

export function isLegacyVietnameseEncoding(encoding: string): encoding is LegacyVietnameseEncoding {
  return (Object.values(LegacyVietnameseEncoding) as string[]).includes(encoding.toLowerCase());
}

export function decodeLegacyVietnamese(bytes: Uint8Array, encoding: LegacyVietnameseEncoding): string {
  return encoding === LegacyVietnameseEncoding.TCVN3 ? decodeTcvn3(bytes) : decodeVni(bytes);
}
