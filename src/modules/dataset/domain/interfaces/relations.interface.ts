import type { Cardinality, TableRole } from '../enums/dataset.enums';
import type { DatasetTable, TableHandle } from './dataset.interface';

/** A table taking part in relation discovery, named `<dataset>/<table>` when several datasets are involved. */
export interface RelationTable {
  /** Qualified name used in the output. */
  name: string;
  table: TableHandle | DatasetTable;
}

export interface PrimaryKeyCandidate {
  table: string;
  columns: string[];
  /** 0–1: unique + non-null always; boosted by identifier type and id-like names. */
  score: number;
  reason: string;
}

export interface ForeignKeyCandidate {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  /** Share of distinct child values found in the parent key (inclusion dependency). */
  coverage: number;
  /** Child rows whose value is not in the parent key. */
  orphanRows: number;
  orphanExamples: string[];
  cardinality: Cardinality;
  score: number;
  reason: string;
}

export interface FunctionalDependency {
  table: string;
  determinant: string;
  dependent: string;
  /** Distinct determinant values checked. */
  support: number;
}

export interface TableRoleGuess {
  table: string;
  role: TableRole;
  reason: string;
}

/** `dataset_relations` output (03 §3.1). */
export interface RelationReport {
  primaryKeys: PrimaryKeyCandidate[];
  foreignKeys: ForeignKeyCandidate[];
  functionalDependencies: FunctionalDependency[];
  roles: TableRoleGuess[];
  /** Deterministic drafts the agent may refine; both validated in tests (PlantUML via the renderer, DDL on PGlite). */
  erdPlantUml: string;
  ddl: string;
}

export interface RelationOptions {
  minCoverage: number;
  /** Columns with more distinct values are not tried as keys (memory bound). */
  maxDistinct: number;
  /** Sample rows for functional dependencies. */
  fdSampleRows: number;
}
