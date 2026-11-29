import { EXAMPLE_VALUES, ID_NAME_PATTERN } from '../constants/dataset.constants';
import { Cardinality, ColumnType, TableRole } from '../enums/dataset.enums';
import type { TableProfile } from '../interfaces/profile.interface';
import type {
  ForeignKeyCandidate,
  FunctionalDependency,
  PrimaryKeyCandidate,
  RelationOptions,
  RelationReport,
  RelationTable,
  TableRoleGuess,
} from '../interfaces/relations.interface';
import { NUMERIC_TYPES } from '../stats/profiler';
import { sampleIndices } from '../stats/statistics';
import { asHandle, chunkValue } from '../ir/columnChunk';
import type { TableHandle } from '../interfaces/dataset.interface';
import { foldText } from '../values/textFold';
import { buildDdl, buildErdPlantUml } from './schemaExport';

const KEY_TYPES: ReadonlySet<ColumnType> = new Set([ColumnType.INTEGER, ColumnType.IDENTIFIER, ColumnType.TEXT, ColumnType.CATEGORICAL]);
const MEASURE_TYPES = NUMERIC_TYPES;
const FD_MAX_COLUMNS = 30;
const MAX_FDS = 20;
const NAME_MATCH = 0.3;
const NAME_HINT = 0.2;

function fold(name: string): string {
  return foldText(name).replace(/\s+/g, '');
}

/** `customers` ↔ `customer`, `KhachHang` ↔ `khach_hang`: the entity word of a table name. */
function stem(name: string): string {
  const base = fold(name.replace(/#\d+$/, '').split('/').pop() ?? name);
  return base.endsWith('s') && base.length > 3 ? base.slice(0, -1) : base;
}

function nameAffinity(childColumn: string, parentTable: string, parentColumn: string): number {
  const c = fold(childColumn);
  const p = fold(parentColumn);
  const entity = stem(parentTable);
  let score = 0;
  if (c === p && ID_NAME_PATTERN.test(childColumn)) score += NAME_MATCH;
  else if (c === p) score += NAME_HINT;
  if (entity && c.includes(entity)) score += NAME_HINT;
  return score;
}

function primaryKeys(tables: RelationTable[], profiles: TableProfile[]): PrimaryKeyCandidate[] {
  const result: PrimaryKeyCandidate[] = [];
  tables.forEach((t, ti) => {
    for (const columns of profiles[ti].keyCandidates) {
      const metas = columns.map((name) => t.table.columns.find((c) => c.name === name)!);
      let score = 0.5;
      const reasons = ['unique + không null trên toàn bảng'];
      if (metas.every((m) => m.type === ColumnType.IDENTIFIER || m.type === ColumnType.INTEGER)) {
        score += 0.25;
        reasons.push(`kiểu ${metas.map((m) => m.type).join('+')}`);
      }
      if (columns.some((name) => ID_NAME_PATTERN.test(name) || fold(name).includes(stem(t.name)))) {
        score += 0.2;
        reasons.push('tên giống khoá');
      }
      if (columns.length === 1 && t.table.columns[0]?.name === columns[0]) score += 0.05;
      if (columns.length > 1) score -= 0.15;
      result.push({ table: t.name, columns, score: Number(Math.min(1, score).toFixed(2)), reason: reasons.join(', ') });
    }
  });
  return result.sort((a, b) => b.score - a.score);
}

async function distinctValues(t: TableHandle, index: number, max: number): Promise<Set<string> | null> {
  const set = new Set<string>();
  let overflow = false;
  for await (const chunk of t.chunks()) {
    for (let r = 0; r < chunk.length; r++) {
      const value = chunkValue(chunk, index, r);
      if (value === null) continue;
      set.add(String(value));
      if (set.size > max) {
        overflow = true;
        break;
      }
    }
    if (overflow) return null;
  }
  return set;
}

async function foreignKeys(tables: RelationTable[], handles: TableHandle[], profiles: TableProfile[], pks: PrimaryKeyCandidate[], options: RelationOptions): Promise<ForeignKeyCandidate[]> {
  const bestPk = new Map<string, PrimaryKeyCandidate>();
  for (const pk of pks) if (pk.columns.length === 1 && !bestPk.has(pk.table)) bestPk.set(pk.table, pk);
  const cache = new Map<string, Set<string> | null>();
  const values = async (ti: number, ci: number) => {
    const key = `${ti}:${ci}`;
    if (!cache.has(key)) cache.set(key, await distinctValues(handles[ti], ci, options.maxDistinct));
    return cache.get(key)!;
  };
  const result: ForeignKeyCandidate[] = [];
  for (const [ci, child] of tables.entries()) {
    for (const [colIndex, column] of child.table.columns.entries()) {
      if (!KEY_TYPES.has(column.type)) continue;
      const childProfile = profiles[ci].columns[colIndex];
      if (childProfile.distinct < 2) continue;
      for (const [pi, parent] of tables.entries()) {
        if (pi === ci) continue;
        const pk = bestPk.get(parent.name);
        if (!pk) continue;
        const parentIndex = parent.table.columns.findIndex((c) => c.name === pk.columns[0]);
        const parentType = parent.table.columns[parentIndex].type;
        const affinity = nameAffinity(column.name, parent.name, pk.columns[0]);
        // Small integer columns (quantity 1–5) fall inside any integer id range: demand a name hint for integers.
        if (affinity === 0 && (parentType === ColumnType.INTEGER || column.type === ColumnType.INTEGER)) continue;
        if (affinity === 0 && childProfile.distinct < 10) continue;
        const childValues = await values(ci, colIndex);
        const parentValues = await values(pi, parentIndex);
        if (!childValues || !parentValues) continue;
        let hits = 0;
        for (const value of childValues) if (parentValues.has(value)) hits++;
        const coverage = hits / childValues.size;
        if (coverage < options.minCoverage) continue;
        let orphanRows = 0;
        const orphanExamples: string[] = [];
        for await (const chunk of handles[ci].chunks()) {
          for (let r = 0; r < chunk.length; r++) {
            const value = chunkValue(chunk, colIndex, r);
            if (value === null || parentValues.has(String(value))) continue;
            orphanRows++;
            if (orphanExamples.length < EXAMPLE_VALUES && !orphanExamples.includes(String(value))) orphanExamples.push(String(value));
          }
        }
        const cardinality = childProfile.unique ? Cardinality.ONE_TO_ONE : Cardinality.ONE_TO_MANY;
        const score = Number(Math.min(1, coverage * 0.6 + affinity + (parentType === column.type ? 0.1 : 0)).toFixed(2));
        result.push({
          fromTable: child.name, fromColumn: column.name, toTable: parent.name, toColumn: pk.columns[0], coverage: Number(coverage.toFixed(4)),
          orphanRows, orphanExamples, cardinality, score,
          reason: `${(coverage * 100).toFixed(1)}% giá trị khác nhau của ${child.name}.${column.name} có trong khoá ${parent.name}.${pk.columns[0]}${affinity > 0 ? ', tên cột khớp' : ''}`,
        });
      }
    }
  }
  // One parent per child column: keep the best.
  const best = new Map<string, ForeignKeyCandidate>();
  for (const fk of result.sort((a, b) => b.score - a.score)) {
    const key = `${fk.fromTable}.${fk.fromColumn}`;
    if (!best.has(key)) best.set(key, fk);
  }
  return [...best.values()];
}

async function functionalDependencies(tables: RelationTable[], handles: TableHandle[], profiles: TableProfile[], options: RelationOptions): Promise<FunctionalDependency[]> {
  const result: FunctionalDependency[] = [];
  for (const [ti, t] of tables.entries()) {
    const n = handles[ti].rowCount;
    if (n < 4) continue;
    const sample = sampleIndices(n, options.fdSampleRows, 1);
    const columns = profiles[ti].columns.slice(0, FD_MAX_COLUMNS);
    // The sampled rows (≤ fdSampleRows × FD_MAX_COLUMNS values), read in one pass.
    const rows: (string | null)[][] = [];
    let k = 0;
    let index = 0;
    for await (const chunk of handles[ti].chunks()) {
      for (let r = 0; r < chunk.length && k < sample.length; r++, index++) {
        if (sample[k] !== index) continue;
        k++;
        rows.push(columns.map((_, c) => {
          const value = chunkValue(chunk, c, r);
          return value === null ? null : String(value);
        }));
      }
      if (k >= sample.length) break;
    }
    columns.forEach((determinant, a) => {
      if (determinant.unique || determinant.distinct < 2 || determinant.distinct > n * 0.5) return;
      if (!KEY_TYPES.has(determinant.type)) return;
      columns.forEach((dependent, b) => {
        if (a === b || dependent.distinct < 2 || dependent.unique) return;
        if (![ColumnType.TEXT, ColumnType.CATEGORICAL, ColumnType.IDENTIFIER].includes(dependent.type)) return;
        if (dependent.distinct > determinant.distinct) return;
        const map = new Map<string, string>();
        let holds = true;
        for (const row of rows) {
          const x = row[a];
          const y = row[b];
          if (x === null || y === null) continue;
          const seen = map.get(x);
          if (seen === undefined) map.set(x, y);
          else if (seen !== y) {
            holds = false;
            break;
          }
        }
        if (holds && map.size >= 2 && map.size < sample.length) result.push({ table: t.name, determinant: determinant.name, dependent: dependent.name, support: map.size });
      });
    });
  }
  return result.sort((a, b) => b.support - a.support).slice(0, MAX_FDS);
}

function roles(tables: RelationTable[], profiles: TableProfile[], fks: ForeignKeyCandidate[]): TableRoleGuess[] {
  return tables.map((t, ti) => {
    const outgoing = fks.filter((fk) => fk.fromTable === t.name);
    const incoming = fks.filter((fk) => fk.toTable === t.name);
    const measures = profiles[ti].columns.filter((c) => MEASURE_TYPES.has(c.type) && !c.unique).length;
    if (outgoing.length >= 2 && t.table.columns.length <= outgoing.length + 2 && measures === 0) {
      return { table: t.name, role: TableRole.BRIDGE, reason: `${outgoing.length} khoá ngoại, gần như không có cột khác → bảng nối N:M` };
    }
    if (outgoing.length >= 1 && measures >= 1) {
      return { table: t.name, role: TableRole.FACT, reason: `${outgoing.length} khoá ngoại + ${measures} cột số đo` };
    }
    if (incoming.length >= 1) return { table: t.name, role: TableRole.DIMENSION, reason: `được ${incoming.length} bảng tham chiếu` };
    return { table: t.name, role: TableRole.OTHER, reason: 'không có quan hệ rõ' };
  });
}

/**
 * The algorithmic part of data modelling (03 §3.1): PK candidates, FK by inclusion dependency (coverage ≥
 * `minCoverage`), cardinality, functional dependencies on a sample, fact/dimension/bridge roles, then
 * deterministic ERD + DDL drafts for the agent to refine.
 */
export async function discoverRelations(tables: RelationTable[], profiles: TableProfile[], options: RelationOptions): Promise<RelationReport> {
  const handles = tables.map((t) => asHandle(t.table));
  const pks = primaryKeys(tables, profiles);
  const fks = await foreignKeys(tables, handles, profiles, pks, options);
  for (const fk of fks) {
    const parent = tables.find((t) => t.name === fk.toTable);
    const child = tables.find((t) => t.name === fk.fromTable);
    if (parent && child && fk.cardinality === Cardinality.ONE_TO_MANY) {
      const childPk = pks.find((pk) => pk.table === child.name && pk.columns.length === 1 && pk.columns[0] === fk.fromColumn);
      if (childPk) fk.cardinality = Cardinality.ONE_TO_ONE;
    }
  }
  const fds = await functionalDependencies(tables, handles, profiles, options);
  const guessed = roles(tables, profiles, fks);
  const primary = new Map<string, string[]>();
  for (const pk of pks) if (!primary.has(pk.table)) primary.set(pk.table, pk.columns);
  return {
    primaryKeys: pks, foreignKeys: fks, functionalDependencies: fds, roles: guessed,
    erdPlantUml: buildErdPlantUml(tables, profiles, primary, fks),
    ddl: buildDdl(tables, profiles, primary, fks),
  };
}
