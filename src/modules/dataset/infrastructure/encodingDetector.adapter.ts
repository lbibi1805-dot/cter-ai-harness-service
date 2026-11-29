import * as chardet from 'chardet';
import * as iconv from 'iconv-lite';
import { ValidationError } from '../../../shared/errors';
import {
  LegacyVietnameseEncoding,
  decodeCp1252,
  decodeLegacyVietnamese,
  decodeTcvn3,
  vniPairs,
  type EncodingChoice,
  type StreamingTextDecoder,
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

/** One charCodeAt loop (both marks are BMP code units, so surrogate pairs never match). */
function counts(text: string): { replacementChars: number; controlChars: number } {
  let replacementChars = 0;
  let controlChars = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x20 && c < 0x7f) continue;
    if (c === 0xfffd) replacementChars++;
    else if ((c < 0x20 && c !== 0x09 && c !== 0x0a) || (c >= 0x7f && c <= 0x9f)) controlChars++;
  }
  return { replacementChars, controlChars };
}

function choice(label: string, codec: string, confidence: number, legacy = false, skip = 0): EncodingChoice {
  return { label, codec, confidence: Number(confidence.toFixed(3)), legacy, skip };
}

/** Raw text of a whole buffer with a chosen codec (BOM skipped), before normalisation. */
function decodeWith(bytes: Buffer, c: EncodingChoice): string {
  const body = c.skip ? bytes.subarray(c.skip) : bytes;
  if (isLegacyVietnameseEncoding(c.codec)) return decodeLegacyVietnamese(body, c.codec);
  return iconv.decode(body, c.codec);
}

/** Longest pending text without a newline before it is emitted anyway (very long lines). */
const MAX_PENDING_CHARS = 1 << 20;

/**
 * Streaming decoder (06 §2.2): multi-byte sequences split across chunks are handled by iconv; text is emitted up to
 * the last newline so `\r\n`, VNI letter pairs and NFC compositions are never cut in the middle.
 */
class ChunkedTextDecoder implements StreamingTextDecoder {
  replacementChars = 0;
  controlChars = 0;
  private pending = '';
  private skip: number;
  private readonly iconvDecoder: ReturnType<typeof iconv.getDecoder> | null;

  constructor(private readonly c: EncodingChoice) {
    this.skip = c.skip;
    this.iconvDecoder = isLegacyVietnameseEncoding(c.codec) ? null : iconv.getDecoder(c.codec);
  }

  write(chunk: Buffer): string {
    let bytes = chunk;
    if (this.skip > 0) {
      const cut = Math.min(this.skip, bytes.length);
      bytes = bytes.subarray(cut);
      this.skip -= cut;
    }
    this.pending += this.raw(bytes);
    let cut = this.pending.lastIndexOf('\n') + 1;
    if (cut === 0 && this.pending.length > MAX_PENDING_CHARS) cut = this.pending.length - 2;
    if (cut <= 0) return '';
    const ready = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    return this.finish(ready);
  }

  end(): string {
    const rest = this.pending + (this.iconvDecoder ? this.iconvDecoder.end() ?? '' : '');
    this.pending = '';
    return this.finish(rest);
  }

  private raw(bytes: Buffer): string {
    if (this.iconvDecoder) return this.iconvDecoder.write(bytes);
    // TCVN3 is one byte per character; VNI pairs are resolved on whole lines in finish().
    return this.c.codec === LegacyVietnameseEncoding.TCVN3 ? decodeTcvn3(bytes) : decodeCp1252(bytes);
  }

  private finish(text: string): string {
    const decoded = this.c.codec === LegacyVietnameseEncoding.VNI ? vniPairs(text) : text;
    const normalized = normalizeDecodedText(decoded);
    const n = counts(normalized);
    this.replacementChars += n.replacementChars;
    this.controlChars += n.controlChars;
    return normalized;
  }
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
    const c = this.choose(bytes, forced);
    const text = normalizeDecodedText(decodeWith(bytes, c));
    return { text, encoding: c.label, confidence: c.confidence, legacy: c.legacy, ...counts(text) };
  }

  decoder(c: EncodingChoice): StreamingTextDecoder {
    return new ChunkedTextDecoder(c);
  }

  /**
   * Picks the encoding from `bytes` (the whole file when it is in memory, else its first megabytes): the same
   * stages as decode(), without decoding the whole text.
   */
  choose(bytes: Buffer, forced?: string): EncodingChoice {
    if (forced) {
      if (!this.isSupported(forced)) throw new ValidationError(`unknown encoding "${forced}"`);
      if (isLegacyVietnameseEncoding(forced)) return choice(forced.toLowerCase(), forced.toLowerCase(), 1, true);
      const bom = bomOf(bytes);
      return choice(forced.toLowerCase(), forced, 1, false, bom ? bom.bytes.length : 0);
    }
    const bom = bomOf(bytes);
    if (bom) return choice(`${bom.encoding} (BOM)`, bom.encoding, 1, false, bom.bytes.length);
    const wide = wideCandidates(bytes);
    if (wide.length) {
      const sample = bytes.subarray(0, ENCODING_SAMPLE_BYTES);
      const best = wide.map((name) => ({ name, quality: scoreText(iconv.decode(sample, name)) })).sort((a, b) => b.quality.score - a.quality.score)[0];
      if (best.quality.score > WIDE_MIN_SCORE) return choice(best.name, best.name, 0.9);
    }
    if (isValidUtf8(bytes)) {
      const ascii = bytes.every((b) => b < 0x80);
      return choice(ascii ? 'ascii' : 'utf-8', 'utf-8', 1);
    }
    if (nearlyUtf8(bytes)) return choice('utf-8', 'utf-8', 0.7);
    return this.bestGuess(bytes);
  }

  private bestGuess(bytes: Buffer): EncodingChoice {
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
    if (isLegacyVietnameseEncoding(best.name)) return choice(best.name, best.name, confidence, true);
    return choice(best.name, best.name, confidence);
  }
}
