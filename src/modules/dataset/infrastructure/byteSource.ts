import { Readable } from 'stream';
import * as zlib from 'zlib';
import { Unzip, UnzipInflate } from 'fflate';
import { DatasetRejectedError, type ByteSource } from '../domain';

const SLICE_BYTES = 1 << 20;
const ZIP_INPUT_SLICE = 256 * 1024;

function tooLarge(limit: number, what: string): DatasetRejectedError {
  return new DatasetRejectedError(`${what} giải ra hơn ${Math.round(limit / 1048576)} MB (DATASET_MAX_UNZIPPED_BYTES) — nghi bomb nén, không đọc`, true);
}

async function collect(source: AsyncIterable<Buffer>, limit: number, what: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > limit) throw tooLarge(limit, what);
    parts.push(chunk);
  }
  return Buffer.concat(parts, total);
}

async function headOf(source: AsyncIterable<Buffer>, bytes: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of source) {
    parts.push(chunk);
    total += chunk.length;
    if (total >= bytes) break;
  }
  return Buffer.concat(parts, total).subarray(0, bytes);
}

/** A file already in memory (the upload itself, a bzip2 result). */
export class BufferByteSource implements ByteSource {
  readonly inMemory = true;
  readonly size: number;

  constructor(private readonly bytes: Buffer) {
    this.size = bytes.length;
  }

  async buffer(): Promise<Buffer> {
    return this.bytes;
  }

  async head(bytes: number): Promise<Buffer> {
    return this.bytes.subarray(0, bytes);
  }

  async *chunks(): AsyncIterable<Buffer> {
    for (let i = 0; i < this.bytes.length; i += SLICE_BYTES) yield this.bytes.subarray(i, i + SLICE_BYTES);
  }
}

/** `.gz`: inflated again on every pass, never kept; DATASET_MAX_UNZIPPED_BYTES enforced while inflating. */
export class GunzipByteSource implements ByteSource {
  readonly inMemory = false;

  constructor(private readonly compressed: Buffer, private readonly limit: number) {}

  buffer(): Promise<Buffer> {
    return collect(this.chunks(), this.limit, 'File gzip');
  }

  head(bytes: number): Promise<Buffer> {
    return headOf(this.chunks(), bytes);
  }

  async *chunks(): AsyncIterable<Buffer> {
    const gunzip = zlib.createGunzip();
    const stream = Readable.from([this.compressed]).pipe(gunzip);
    let total = 0;
    try {
      for await (const chunk of stream) {
        total += (chunk as Buffer).length;
        if (total > this.limit) throw tooLarge(this.limit, 'File gzip');
        yield chunk as Buffer;
      }
    } catch (err) {
      if (err instanceof DatasetRejectedError) throw err;
      throw new DatasetRejectedError(`File gzip hỏng: ${(err as Error).message}`, true);
    } finally {
      stream.destroy();
    }
  }
}

/** One entry of a `.zip`, inflated again on every pass (fflate streaming unzip, input fed in slices). */
export class ZipEntryByteSource implements ByteSource {
  readonly inMemory = false;

  constructor(private readonly zip: Buffer, private readonly entry: string, readonly size: number, private readonly limit: number) {}

  buffer(): Promise<Buffer> {
    return collect(this.chunks(), this.limit, `"${this.entry}"`);
  }

  head(bytes: number): Promise<Buffer> {
    return headOf(this.chunks(), bytes);
  }

  async *chunks(): AsyncIterable<Buffer> {
    const queue: Buffer[] = [];
    let done = false;
    let failure: Error | null = null;
    let total = 0;
    const unzip = new Unzip((file) => {
      if (file.name !== this.entry) return;
      file.ondata = (err, data, final) => {
        if (err) {
          failure = err;
          return;
        }
        total += data.length;
        if (total > this.limit) failure = tooLarge(this.limit, `"${this.entry}"`);
        else if (data.length) queue.push(Buffer.from(data));
        if (final) done = true;
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    for (let i = 0; i < this.zip.length && !done; i += ZIP_INPUT_SLICE) {
      unzip.push(this.zip.subarray(i, i + ZIP_INPUT_SLICE), i + ZIP_INPUT_SLICE >= this.zip.length);
      if (failure) throw failure;
      while (queue.length) yield queue.shift()!;
    }
    while (queue.length) yield queue.shift()!;
  }
}
