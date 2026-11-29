import { Readable } from 'stream';
import { StringDecoder } from 'string_decoder';
import * as zlib from 'zlib';
import { DatasetRejectedError } from '../../domain';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const STORED = 0;
const DEFLATE = 8;
const SLICE = 1 << 20;

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

/** Central directory of a ZIP (OOXML packages are never ZIP64 at our 25 MB limit). */
export function zipEntries(zip: Buffer): Map<string, ZipEntry> {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new DatasetRejectedError('File Excel hỏng (không có mục lục ZIP)', true, 'Mở bằng Excel và lưu lại (.xlsx).');
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < count && at + 46 <= zip.length; i++) {
    if (zip.readUInt32LE(at) !== CENTRAL) break;
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const name = zip.toString('utf-8', at + 46, at + 46 + nameLength);
    entries.set(name, {
      name, method: zip.readUInt16LE(at + 10), compressedSize: zip.readUInt32LE(at + 20), size: zip.readUInt32LE(at + 24), localOffset: zip.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function dataOf(zip: Buffer, entry: ZipEntry): Buffer {
  const at = entry.localOffset;
  if (zip.readUInt32LE(at) !== LOCAL) throw new DatasetRejectedError(`File Excel hỏng ("${entry.name}")`, true);
  const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  return zip.subarray(start, start + entry.compressedSize);
}

/** Inflates one entry as a stream of buffers, every call from the start; stops past `limit` bytes. */
export async function* entryBytes(zip: Buffer, entry: ZipEntry, limit: number): AsyncIterable<Buffer> {
  const data = dataOf(zip, entry);
  if (entry.method === STORED) {
    for (let i = 0; i < data.length; i += SLICE) yield data.subarray(i, i + SLICE);
    return;
  }
  if (entry.method !== DEFLATE) throw new DatasetRejectedError(`File Excel dùng kiểu nén ${entry.method} chưa hỗ trợ`, true, 'Mở bằng Excel và lưu lại (.xlsx).');
  const stream = Readable.from([data]).pipe(zlib.createInflateRaw());
  let total = 0;
  try {
    for await (const chunk of stream) {
      total += (chunk as Buffer).length;
      if (total > limit) throw new DatasetRejectedError(`"${entry.name}" giải ra hơn ${Math.round(limit / 1048576)} MB (DATASET_MAX_UNZIPPED_BYTES) — không đọc`, true);
      yield chunk as Buffer;
    }
  } finally {
    stream.destroy();
  }
}

/** Entry as UTF-8 text pieces (multi-byte characters never split). */
export async function* entryText(zip: Buffer, entry: ZipEntry, limit: number): AsyncIterable<string> {
  const decoder = new StringDecoder('utf8');
  for await (const chunk of entryBytes(zip, entry, limit)) yield decoder.write(chunk);
  const rest = decoder.end();
  if (rest) yield rest;
}

export async function entryString(zip: Buffer, entry: ZipEntry | undefined, limit: number): Promise<string> {
  if (!entry) return '';
  let text = '';
  for await (const piece of entryText(zip, entry, limit)) text += piece;
  return text;
}

/**
 * Complete `<tag …>…</tag>` / `<tag …/>` elements from a text stream, one at a time (sheet rows, shared strings,
 * merge cells), keeping only the unfinished tail between pieces.
 */
export async function* xmlElements(text: AsyncIterable<string>, tag: string): AsyncIterable<string> {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let buffer = '';
  for await (const piece of text) {
    buffer += piece;
    let pos = 0;
    for (;;) {
      let start = buffer.indexOf(open, pos);
      while (start >= 0) {
        const next = buffer[start + open.length];
        if (next === undefined || next === ' ' || next === '>' || next === '/' || next === '\t' || next === '\n' || next === '\r') break;
        start = buffer.indexOf(open, start + 1);
      }
      if (start < 0) {
        // Keep a possible partial `<tag` at the end.
        pos = Math.max(pos, buffer.length - open.length);
        break;
      }
      const startEnd = buffer.indexOf('>', start);
      if (startEnd < 0 || buffer[start + open.length] === undefined) {
        pos = start;
        break;
      }
      if (buffer[startEnd - 1] === '/') {
        yield buffer.slice(start, startEnd + 1);
        pos = startEnd + 1;
        continue;
      }
      const end = buffer.indexOf(close, startEnd);
      if (end < 0) {
        pos = start;
        break;
      }
      yield buffer.slice(start, end + close.length);
      pos = end + close.length;
    }
    buffer = buffer.slice(pos);
  }
}

const ENTITY = /&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g;

export function decodeXml(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY, (_, name: string) => {
    switch (name) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return '\'';
      default: return String.fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10));
    }
  });
}

export function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? decodeXml(match[1]) : undefined;
}
