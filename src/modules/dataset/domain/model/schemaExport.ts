import { Cardinality, ColumnType } from '../enums/dataset.enums';
import type { ColumnProfile, TableProfile } from '../interfaces/profile.interface';
import type { ForeignKeyCandidate, RelationTable } from '../interfaces/relations.interface';
import { toSnakeIdentifier } from '../values/textFold';

const INT32_MAX = 2_147_483_647;
const CHECK_MAX_VALUES = 10;
/** A CHECK list only for real enums: few values compared to the rows (names / cities are not enums). */
const CHECK_MAX_DISTINCT_RATIO = 0.2;
const MIN_VARCHAR = 16;

function uniqueIdentifiers(names: string[], fallback: string): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const base = toSnakeIdentifier(name, fallback);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}_${count}`;
  });
}

/** Table / column identifiers used in the ERD and DDL (snake_case ASCII, unique). */
export function schemaNames(tables: RelationTable[]): { tables: string[]; columns: string[][] } {
  return {
    tables: uniqueIdentifiers(tables.map((t) => t.name.replace(/#/g, '_')), 'table'),
    columns: tables.map((t) => uniqueIdentifiers(t.table.columns.map((c) => c.name), 'col')),
  };
}

function varcharLength(profile: ColumnProfile): number {
  const max = profile.text?.maxLength ?? 0;
  return Math.max(MIN_VARCHAR, Math.ceil((max * 1.5) / 8) * 8);
}

/** ColumnType → Postgres type (03 §3.2 DDL). */
export function postgresType(profile: ColumnProfile): string {
  switch (profile.type) {
    case ColumnType.INTEGER: {
      const n = profile.numeric;
      return n && Math.max(Math.abs(n.min), Math.abs(n.max)) > INT32_MAX ? 'BIGINT' : 'INTEGER';
    }
    case ColumnType.DECIMAL: return 'NUMERIC';
    case ColumnType.PERCENT: return 'NUMERIC(9,6)';
    case ColumnType.CURRENCY: return 'NUMERIC(18,2)';
    case ColumnType.BOOLEAN: return 'BOOLEAN';
    case ColumnType.DATE: return 'DATE';
    case ColumnType.DATETIME: return 'TIMESTAMP';
    case ColumnType.TIME: return 'TIME';
    case ColumnType.IDENTIFIER:
    case ColumnType.CATEGORICAL: return `VARCHAR(${varcharLength(profile)})`;
    default: return 'TEXT';
  }
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function quote(identifier: string): string {
  return `"${identifier}"`;
}

/** `CREATE TABLE` per table + `ALTER TABLE … FOREIGN KEY` (tested on PGlite, AC6). FK columns take the parent key type. */
export function buildDdl(tables: RelationTable[], profiles: TableProfile[], primary: Map<string, string[]>, fks: ForeignKeyCandidate[]): string {
  const names = schemaNames(tables);
  const indexOf = (table: string) => tables.findIndex((t) => t.name === table);
  const columnName = (table: string, column: string) => {
    const ti = indexOf(table);
    return names.columns[ti][tables[ti].table.columns.findIndex((c) => c.name === column)];
  };
  const typeOf = (ti: number, ci: number): string => {
    const fk = fks.find((f) => f.fromTable === tables[ti].name && f.fromColumn === tables[ti].table.columns[ci].name);
    if (fk) {
      const pi = indexOf(fk.toTable);
      return postgresType(profiles[pi].columns[tables[pi].table.columns.findIndex((c) => c.name === fk.toColumn)]);
    }
    return postgresType(profiles[ti].columns[ci]);
  };
  const statements: string[] = [];
  tables.forEach((t, ti) => {
    const pk = primary.get(t.name) ?? [];
    const lines = t.table.columns.map((column, ci) => {
      const profile = profiles[ti].columns[ci];
      const notNull = profile.nullCount === 0 && profile.count > 0 ? ' NOT NULL' : '';
      const values = profile.topValues.map((v) => v.value);
      const check = profile.type === ColumnType.CATEGORICAL && profile.distinct <= CHECK_MAX_VALUES && profile.distinct <= profile.count * CHECK_MAX_DISTINCT_RATIO
        && profile.distinct === values.length && !profile.estimated
        ? ` CHECK (${quote(names.columns[ti][ci])} IN (${values.map(sqlString).join(', ')}))`
        : '';
      return `  ${quote(names.columns[ti][ci])} ${typeOf(ti, ci)}${notNull}${check}`;
    });
    if (pk.length) lines.push(`  PRIMARY KEY (${pk.map((c) => quote(columnName(t.name, c))).join(', ')})`);
    statements.push(`-- ${t.name}: ${profiles[ti].rowCount} dòng\nCREATE TABLE ${quote(names.tables[ti])} (\n${lines.join(',\n')}\n);`);
  });
  for (const fk of fks) {
    const ci = indexOf(fk.fromTable);
    const pi = indexOf(fk.toTable);
    const note = fk.orphanRows > 0 ? `-- ⚠ ${fk.orphanRows} dòng mồ côi (vd ${fk.orphanExamples.join(', ')}): làm sạch trước khi nạp dữ liệu\n` : '';
    statements.push(`${note}ALTER TABLE ${quote(names.tables[ci])} ADD FOREIGN KEY (${quote(columnName(fk.fromTable, fk.fromColumn))}) REFERENCES ${quote(names.tables[pi])} (${quote(columnName(fk.toTable, fk.toColumn))});`);
  }
  return statements.join('\n\n');
}

/** PlantUML IE-notation ERD (entities + crow's-foot relations), checked by `validate_diagram`. */
export function buildErdPlantUml(tables: RelationTable[], profiles: TableProfile[], primary: Map<string, string[]>, fks: ForeignKeyCandidate[]): string {
  const names = schemaNames(tables);
  const lines = ['@startuml', 'hide circle', 'skinparam linetype ortho'];
  tables.forEach((t, ti) => {
    const pk = new Set(primary.get(t.name) ?? []);
    const fkColumns = new Set(fks.filter((fk) => fk.fromTable === t.name).map((fk) => fk.fromColumn));
    lines.push(`entity "${t.name.replace(/"/g, "'")}" as ${names.tables[ti]} {`);
    const keyLines: string[] = [];
    const otherLines: string[] = [];
    t.table.columns.forEach((column, ci) => {
      const type = postgresType(profiles[ti].columns[ci]);
      const tags = [pk.has(column.name) ? '<<PK>>' : '', fkColumns.has(column.name) ? '<<FK>>' : ''].filter(Boolean).join(' ');
      const line = `  ${pk.has(column.name) || profiles[ti].columns[ci].nullCount === 0 ? '* ' : ''}${names.columns[ti][ci]} : ${type}${tags ? ` ${tags}` : ''}`;
      (pk.has(column.name) ? keyLines : otherLines).push(line);
    });
    lines.push(...keyLines, '  --', ...otherLines, '}');
  });
  for (const fk of fks) {
    const parent = names.tables[tables.findIndex((t) => t.name === fk.toTable)];
    const child = names.tables[tables.findIndex((t) => t.name === fk.fromTable)];
    const arrow = fk.cardinality === Cardinality.ONE_TO_ONE ? '||--o|' : '||--o{';
    lines.push(`${parent} ${arrow} ${child} : "${fk.fromColumn.replace(/"/g, "'")}"`);
  }
  lines.push('@enduml');
  return lines.join('\n');
}
