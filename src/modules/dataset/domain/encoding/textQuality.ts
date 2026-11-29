import { isVietnameseOnlyLetter } from './vietnameseLegacy';

export interface TextQuality {
  /** Higher is better; comparable between decodings of the same bytes. */
  score: number;
  replacementChars: number;
  controlChars: number;
  letterRatio: number;
  /** Share of words (letter runs) that look like real words of one script. */
  plausibleWords: number;
}

const REPLACEMENT = 0xfffd;
const SCRIPTS: readonly RegExp[] = [
  /\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /\p{Script=Han}/u, /\p{Script=Hiragana}/u,
  /\p{Script=Katakana}/u, /\p{Script=Hangul}/u, /\p{Script=Arabic}/u, /\p{Script=Hebrew}/u, /\p{Script=Thai}/u,
];
/** Japanese text mixes Han + kana in one word; that is normal, not a decoding error. */
const JAPANESE_MIX = new Set([3, 4, 5]);
const LATIN = 0;
const MAX_ACCENTED_SHARE = 0.75;
/**
 * Latin letters that are rare in every language but appear when Western text is read with a Central / Baltic
 * code page (`à` → `ŕ`, `è` → `ĕ`…): a small penalty breaks those near ties.
 */
const RARE_LATIN = new Set([...'ŕŔĺĹľĽťŤďĎőŐűŰĕĔĭĬŏŎŭŬŗŖļĻņŅķĶģĢđĐ']);

function isControl(code: number): boolean {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || (code >= 0x7f && code <= 0x9f);
}

function isHalfwidthKana(code: number): boolean {
  return code >= 0xff61 && code <= 0xff9f;
}

function scriptOf(char: string): number {
  return SCRIPTS.findIndex((pattern) => pattern.test(char));
}

/**
 * A word decoded with the wrong code page usually mixes scripts (`Cr鑝e`), or is a long Latin word made almost
 * only of accented letters (`Ěîńęâŕ` = Russian read as 1250, `ịởỡ` = Big5 read as TCVN3). Real Vietnamese has at
 * most a couple of accented letters per syllable; one- or two-letter words are always accepted.
 */
function plausibleWord(word: string): boolean {
  const chars = [...word];
  if (chars.length <= 2) return true;
  const scripts = new Set(chars.map(scriptOf));
  if (scripts.size > 1 && ![...scripts].every((s) => JAPANESE_MIX.has(s))) return false;
  // Case must read like a word: lower, UPPER or Capitalised (KOI8-R read as 1251 gives `нПУЛЧБ`).
  if (/\p{Ll}\p{Lu}/u.test(word)) return false;
  if (scripts.has(LATIN)) {
    // Polish / Czech carry many diacritics (`Łódź` 3/4); garbage is almost all accented (`ịởỡ`, `Ěîńęâŕ`).
    const accented = chars.filter((c) => c.charCodeAt(0) > 0x7f).length;
    return accented / chars.length <= MAX_ACCENTED_SHARE;
  }
  return !chars.some((c) => isHalfwidthKana(c.charCodeAt(0)));
}

/**
 * Scores a candidate decoding (02 §5 "chấm điểm") after NFC: U+FFFD and control characters are heavy
 * penalties; letters count only inside plausible words; Vietnamese-only letters get a small bonus; stray
 * Latin-1 symbols and half-width katakana are penalised.
 */
export function scoreText(raw: string): TextQuality {
  const text = raw.normalize('NFC');
  let replacementChars = 0;
  let controlChars = 0;
  let symbols = 0;
  let rare = 0;
  let total = 0;
  for (const char of text) {
    total++;
    const code = char.codePointAt(0) ?? 0;
    if (code === REPLACEMENT) replacementChars++;
    else if (isControl(code)) controlChars++;
    else if ((code >= 0xa1 && code <= 0xbf) || code === 0xd7 || code === 0xf7 || isHalfwidthKana(code)) symbols++;
    else if (RARE_LATIN.has(char)) rare++;
  }
  if (total === 0) return { score: 0, replacementChars, controlChars, letterRatio: 0, plausibleWords: 1 };
  let goodLetters = 0;
  let badLetters = 0;
  let viet = 0;
  let words = 0;
  let good = 0;
  for (const word of text.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []) {
    const length = [...word].length;
    words++;
    if (plausibleWord(word)) {
      good++;
      goodLetters += length;
      for (const char of word) if (isVietnameseOnlyLetter(char)) viet++;
    } else badLetters += length;
  }
  const score = (goodLetters - badLetters + 0.3 * viet - 2 * symbols - rare - 20 * replacementChars - 10 * controlChars) / total;
  return { score, replacementChars, controlChars, letterRatio: (goodLetters + badLetters) / total, plausibleWords: words ? good / words : 1 };
}

/** Drops NUL, normalises line breaks (`\r\n` / `\r` → `\n`) and composes Unicode (NFC) so `Hà Nội` always compares equal. */
export function normalizeDecodedText(text: string): string {
  return text.replace(/\u0000/g, '').replace(/\r\n?/g, '\n').normalize('NFC');
}
