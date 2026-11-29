import type { ByteSource, ReadResult } from '../../domain';

/** Reads a file found inside an archive by detecting its format again (one level deeper). */
export type NestedRead = (source: ByteSource, fileName: string, depth: number, encoding?: string) => Promise<ReadResult>;
