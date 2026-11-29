import type { VectorKind } from '../enums/dataset.enums';

/**
 * One column of an IR chunk (06 §2.1): numbers in a Float64Array (NaN = empty), booleans in an Int8Array
 * (-1 = empty), everything else dictionary-encoded per chunk (-1 = empty). `originals` keeps only the cells whose
 * original text differs from the canonical text of the value (`1.234,5`, `01/02/2026`, unreadable cells).
 */
export interface ChunkColumn {
  kind: VectorKind;
  numbers?: Float64Array;
  bools?: Int8Array;
  codes?: Int32Array;
  dict?: string[];
  originals: Map<number, string> | null;
}

/** Rows `start … start + length - 1` of one table, column by column. */
export interface DatasetChunk {
  start: number;
  length: number;
  columns: ChunkColumn[];
}

/** JSON form stored in R2 (`ir/<table>/<n>.json.gz`, irVersion 2). */
export interface SerializedChunk {
  s: number;
  n: number;
  c: SerializedColumn[];
}

export interface SerializedColumn {
  k: VectorKind;
  /** Numbers or booleans (1/0), null = empty. */
  v?: (number | null)[];
  /** Dictionary + codes (-1 = empty). */
  d?: string[];
  x?: number[];
  /** Row index (in the chunk) → original text. */
  o?: Record<string, string>;
}

/** Re-iterable stream of the chunks of one table (each call starts from the first chunk). */
export type ChunkSource = () => AsyncIterable<DatasetChunk>;
