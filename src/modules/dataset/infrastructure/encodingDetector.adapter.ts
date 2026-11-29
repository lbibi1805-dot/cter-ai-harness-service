import * as chardet from 'chardet';
import * as iconv from 'iconv-lite';
import { ValidationError } from '../../../shared/errors';
import {
  decodeLegacyVietnamese,
  detectLegacyVietnamese,
  isLegacyVietnameseEncoding,
  normalizeDecodedText,
  scoreText,
  type DecodedText,
  type EncodingDetector,
  vietnameseScore,
} from '../domain';
import {
  ALWAYS_TRIED_ENCODINGS,
  BROKEN_UTF8_RATIO,
  ENCODING_SAMPLE_BYTES,
  MAX_BROKEN_UTF8,
  MAX_CHARDET_CANDIDATES,
  LEGACY_MIN_PLAUSIBLE,
  LEGACY_VIETNAMESE_MARGIN,
  QUALITY_TIE,
  SCORE_EPSILON,
  STATISTICAL_WEIGHT,
  WIDE_MIN_SCORE,
  WIDE_NUL_RATIO,
} from './constants/encoding.constants';

interface Bom {
  bytes: number[];
  encoding: string;
}

/** UTF-32 before UTF-16: FF FE 00 00 also starts with FF FE. */
const BOMS: readonly Bom[] = [
  { bytes: [0xef, 0xbb, 0xbf], encoding: 'utf-8' },
  { bytes: [0xff, 0xfe, 0x00, 0x00], encoding: 'utf-32le' },
  { bytes: [0x00, 0x00, 0xfe, 0xff], encoding: 'utf-32be' },
  { bytes: [0xff, 0xfe], encoding: 'utf-16le' },
  { bytes: [0xfe, 0xff], encoding: 'utf-16be' },
];

function bomOf(bytes: Buffer): Bom | null {
  return BOMS.find((bom) => bom.bytes.every((b, i) => bytes[i] === b)) ?? null;
}

function isValidUtf8(bytes: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** UTF-16/32 without BOM: many NUL bytes (any script that is not all-CJK still has ASCII digits, commas, newlines). */
function wideCandidates(bytes: Buffer): string[] {
  const n = Math.min(bytes.length, ENCODING_SAMPLE_BYTES);
  let zeros = 0;
  for (let i = 0; i < n; i++) if (bytes[i] === 0) zeros++;
  return n >= 8 && zeros / n > WIDE_NUL_RATIO ? ['utf-16le', 'utf-16be', 'utf32le', 'utf32be'] : [];
}

/** Mostly-valid UTF-8 with a few broken bytes: still UTF-8 (the broken bytes become U+FFFD + a warning). */
function nearlyUtf8(bytes: Buffer): boolean {
  const text = bytes.toString('utf-8');
  let bad = 0;
  let multibyte = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0xfffd) bad++;
    else if (code > 0x7f) multibyte++;
  }
  return multibyte > 0 && bad <= Math.max(MAX_BROKEN_UTF8, text.length * BROKEN_UTF8_RATIO);
}

function count(text: string, test: (code: number) => boolean): number {
  let n = 0;
  for (const char of text) if (test(char.codePointAt(0) ?? 0)) n++;
  return n;
}

function finish(raw: string, encoding: string, confidence: number, legacy = false): DecodedText {
  const text = normalizeDecodedText(raw);
  return {
    text, encoding, confidence: Number(confidence.toFixed(3)), legacy,
    replacementChars: count(text, (c) => c === 0xfffd),
    controlChars: count(text, (c) => (c < 0x20 && c !== 0x09 && c !== 0x0a) || (c >= 0x7f && c <= 0x9f)),
  };
}

/**
 * Multi-stage text decoding (02 §5): BOM → whole-file UTF-8 → BOM-less UTF-16/32 → chardet top candidates +
 * Windows-1252/1258 decoded and scored → TCVN3 / VNI tables → NFC. Never throws on bad bytes: the result's
 * replacement / control counts and confidence become warnings upstream.
 */
export class IconvEncodingDetector implements EncodingDetector {
  isSupported(encoding: string): boolean {
    return isLegacyVietnameseEncoding(encoding) || iconv.encodingExists(encoding);
  }

  decode(bytes: Buffer, forced?: string): DecodedText {
    if (forced) {
      if (!this.isSupported(forced)) throw new ValidationError(`unknown encoding "${forced}"`);
      if (isLegacyVietnameseEncoding(forced)) return finish(decodeLegacyVietnamese(bytes, forced), forced.toLowerCase(), 1, true);
      const bom = bomOf(bytes);
      return finish(iconv.decode(bom ? bytes.subarray(bom.bytes.length) : bytes, forced), forced.toLowerCase(), 1);
    }
    const bom = bomOf(bytes);
    if (bom) return finish(iconv.decode(bytes.subarray(bom.bytes.length), bom.encoding), `${bom.encoding} (BOM)`, 1);
    const wide = wideCandidates(bytes);
    if (wide.length) {
      const sample = bytes.subarray(0, ENCODING_SAMPLE_BYTES);
      const best = wide.map((name) => ({ name, quality: scoreText(iconv.decode(sample, name)) })).sort((a, b) => b.quality.score - a.quality.score)[0];
      if (best.quality.score > WIDE_MIN_SCORE) return finish(iconv.decode(bytes, best.name), best.name, 0.9);
    }
    if (isValidUtf8(bytes)) {
      const ascii = bytes.every((b) => b < 0x80);
      return finish(bytes.toString('utf-8'), ascii ? 'ascii' : 'utf-8', 1);
    }
    if (nearlyUtf8(bytes)) return finish(bytes.toString('utf-8'), 'utf-8', 0.7);
    return this.bestGuess(bytes);
  }

  private bestGuess(bytes: Buffer): DecodedText {
    const sample = bytes.subarray(0, ENCODING_SAMPLE_BYTES);
    const legacy = detectLegacyVietnamese(sample);
    const analysed = chardet.analyse(sample).filter((match) => iconv.encodingExists(match.name)).slice(0, MAX_CHARDET_CANDIDATES);
    const names = [...new Set([...analysed.map((m) => m.name.toLowerCase()), ...ALWAYS_TRIED_ENCODINGS])];
    const scored = names.map((name) => {
      const quality = scoreText(iconv.decode(sample, name));
      const statistical = analysed.find((m) => m.name.toLowerCase() === name)?.confidence ?? 0;
      return { name, quality: quality.score, score: quality.score + statistical / STATISTICAL_WEIGHT, statistical, viet: vietnameseScore(iconv.decode(sample, name).normalize('NFC')) };
    });
    // Combined score first (text quality + chardet); exact ties go to the preference order (Western defaults first).
    const preference = (name: string) => {
      const index = ALWAYS_TRIED_ENCODINGS.indexOf(name);
      return index < 0 ? ALWAYS_TRIED_ENCODINGS.length : index;
    };
    const ranked = [...scored].sort((x, y) => (Math.abs(y.score - x.score) > SCORE_EPSILON ? y.score - x.score : preference(x.name) - preference(y.name)));
    let best = ranked[0];
    const runnerUp = ranked[1];
    let confidence = Math.max(0.2, Math.min(0.99, 0.5 + (runnerUp ? best.score - runnerUp.score : 0.5) * 2 + best.statistical / 400));
    if (legacy) {
      // TCVN3 / VNI passed their byte gates: take them when they read as clearly more Vietnamese and as well formed.
      const quality = scoreText(legacy.text);
      if (vietnameseScore(legacy.text) >= best.viet + LEGACY_VIETNAMESE_MARGIN && quality.plausibleWords >= LEGACY_MIN_PLAUSIBLE && quality.score >= best.quality - QUALITY_TIE * 5) {
        best = { name: legacy.encoding, quality: quality.score, score: quality.score, statistical: 0, viet: vietnameseScore(legacy.text) };
        confidence = Math.min(0.95, 0.6 + quality.plausibleWords * 0.3);
      }
    }
    if (isLegacyVietnameseEncoding(best.name)) return finish(decodeLegacyVietnamese(bytes, best.name), best.name, confidence, true);
    return finish(iconv.decode(bytes, best.name), best.name, confidence);
  }
}
