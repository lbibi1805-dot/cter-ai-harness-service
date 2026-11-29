import {
  NumberStyle,
  WarningSeverity,
  formatNumber,
  formatPercent,
  formatPythonCells,
  mdCell,
  type ColumnProfile,
  type DatasetManifest,
  type DatasetProfile,
  type DatasetWarning,
  type PythonCell,
  type TableProfile,
} from '../../domain';
import { INSPECT_MAX_COLUMNS, INSPECT_MAX_WARNINGS, SEVERITY_ICON } from '../constants/inspect.constants';

function stats(column: ColumnProfile): string {
  if (column.numeric) {
    const n = column.numeric;
    return `min ${formatNumber(n.min)} · median ${formatNumber(n.median)} · mean ${formatNumber(n.mean)} · max ${formatNumber(n.max)} · std ${formatNumber(n.std)}`;
  }
  if (column.date) return `${column.date.min} → ${column.date.max}${column.date.missingMonthCount ? ` · thiếu ${column.date.missingMonthCount} tháng` : ''}`;
  if (column.topValues.length) {
    return column.topValues.slice(0, 3).map((v) => `${mdCell(v.value, 24)} (${v.count})`).join(', ');
  }
  return '';
}

function typeLabel(column: ColumnProfile): string {
  const extra = [column.unit, column.numberStyle === NumberStyle.COMMA_DECIMAL ? '1.234,5' : '', column.dateOrder && column.date ? column.dateOrder : ''].filter(Boolean).join(' ');
  const confidence = column.typeConfidence < 1 ? ` ${formatPercent(column.typeConfidence, 0)}` : '';
  return `${column.type}${extra ? ` (${extra})` : ''}${confidence}`;
}

function schemaTable(table: TableProfile): string {
  const rows = table.columns.slice(0, INSPECT_MAX_COLUMNS).map((c) => `| ${mdCell(c.name, 40)} | ${typeLabel(c)} | ${formatPercent(c.nullRatio)} | ${formatNumber(c.distinct)}${c.estimated ? '~' : ''}${c.unique ? ' 🔑' : ''} | ${stats(c)} |`);
  const more = table.columns.length > INSPECT_MAX_COLUMNS ? `\n\n_…và ${table.columns.length - INSPECT_MAX_COLUMNS} cột nữa (dùng /eda để hỏi chi tiết)._` : '';
  return ['| Cột | Kiểu (độ tin cậy) | Thiếu | Khác nhau | Thống kê |', '|---|---|---|---|---|', ...rows].join('\n') + more;
}

function warningLines(warnings: DatasetWarning[]): string {
  const order = [WarningSeverity.HIGH, WarningSeverity.WARNING, WarningSeverity.INFO];
  const sorted = [...warnings].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  const lines = sorted.slice(0, INSPECT_MAX_WARNINGS).map((w) => `- ${SEVERITY_ICON[w.severity]} \`${w.code}\` ${w.message}`);
  if (sorted.length > INSPECT_MAX_WARNINGS) lines.push(`- … ${sorted.length - INSPECT_MAX_WARNINGS} cảnh báo khác trong profile`);
  return lines.join('\n');
}

function tableSection(table: TableProfile, multi: boolean): string {
  const head = `${multi ? `### 📄 ${mdCell(table.name, 80)}\n\n` : ''}**${formatNumber(table.rowCount)} dòng × ${table.columnCount} cột**${table.truncated ? ` ⚠ bị cắt (gốc ${table.sourceRowCount ? `${formatNumber(table.sourceRowCount)}+` : 'lớn hơn'})` : ''} · ô trống ${formatPercent(table.nullCellRatio)} · dòng trùng ${formatNumber(table.duplicateRows)}${table.emptyRows ? ` · dòng trắng bỏ qua ${table.emptyRows}` : ''}`;
  const keys = table.keyCandidates.length ? `\n\n🔑 Ứng viên khoá chính: ${table.keyCandidates.slice(0, 3).map((k) => `\`${k.join(' + ')}\``).join(', ')}` : '';
  const sample = table.sampleSize < table.rowCount ? `\n\n_Distinct / top-k / phân vị ước lượng từ ${formatNumber(table.sampleSize)} dòng mẫu (~)._` : '';
  const corr = table.correlations.length
    ? `\n\n**Tương quan (|r| ≥ 0,5):** ${table.correlations.slice(0, 5).map((p) => `${mdCell(p.a, 24)} ~ ${mdCell(p.b, 24)} (r ${p.pearson ?? '-'}, ρ ${p.spearman ?? '-'})`).join('; ')}`
    : '';
  const warnings = table.warnings.length ? `\n\n**Chất lượng dữ liệu**\n\n${warningLines(table.warnings)}` : '\n\n✅ Không có cảnh báo chất lượng.';
  return `${head}${keys}\n\n${schemaTable(table)}${sample}${corr}${warnings}`;
}

/**
 * `inspect.md` (02 §3): schema, types + confidence, nulls, distinct, stats, keys, correlations, quality
 * warnings and the suggested pandas cells — all from the profile, no LLM (Q5, AC4).
 */
export function formatInspect(manifest: DatasetManifest, profile: DatasetProfile, cells: PythonCell[]): string {
  const source = [
    `\`${manifest.sourceFormat}\` (${manifest.reader})`,
    manifest.encoding ? `encoding \`${manifest.encoding}\`${manifest.encodingConfidence !== undefined && manifest.encodingConfidence < 1 ? ` (${formatPercent(manifest.encodingConfidence, 0)})` : ''}` : '',
    manifest.delimiter ? `phân cách \`${manifest.delimiter === '\t' ? 'tab' : manifest.delimiter}\`` : '',
    `${formatNumber(Math.round(manifest.sizeBytes / 1024))} KB`,
  ].filter(Boolean).join(' · ');
  const multi = profile.tables.length > 1;
  const parts = [
    `## 📊 Inspect — ${mdCell(manifest.sourceName, 80)}`,
    `${source} · **${profile.tableCount} bảng**, ${formatNumber(profile.totalRows)} dòng, ${profile.totalColumns} cột · id \`${manifest.id}\``,
  ];
  if (profile.warnings.length) parts.push(`**Khi đọc file**\n\n${warningLines(profile.warnings)}`);
  for (const table of profile.tables) parts.push(tableSection(table, multi));
  if (cells.length) parts.push(`### 🐍 Gợi ý cell Python (vấn đề → giải pháp → code)\n\n${formatPythonCells(cells)}`);
  parts.push('_Số liệu tính bằng code từ toàn bộ dữ liệu đã đọc. Gõ `/eda <câu hỏi>` để phân tích sâu, `/model` để dựng mô hình dữ liệu._');
  return parts.join('\n\n');
}

/** Compact profile for the model's context (no raw rows): what the dataset is, columns + types, top warnings. */
export function formatProfileSummary(manifest: DatasetManifest, profile: DatasetProfile, maxColumns: number): string {
  const lines = [`Dataset \`${manifest.id}\` — ${manifest.sourceName} (${manifest.sourceFormat}${manifest.encoding ? `, ${manifest.encoding}` : ''}), ${profile.tableCount} bảng:`];
  for (const table of profile.tables) {
    lines.push(`- Bảng "${table.name}": ${table.rowCount} dòng × ${table.columnCount} cột${table.truncated ? ' (bị cắt)' : ''}, dòng trùng ${table.duplicateRows}${table.keyCandidates[0] ? `, khoá ứng viên ${table.keyCandidates[0].join('+')}` : ''}`);
    const columns = table.columns.slice(0, maxColumns).map((c) => `${c.name}:${c.type}${c.nullRatio > 0 ? ` null ${formatPercent(c.nullRatio, 0)}` : ''}`);
    lines.push(`  cột: ${columns.join('; ')}${table.columns.length > maxColumns ? `; …(+${table.columns.length - maxColumns})` : ''}`);
    const important = table.warnings.filter((w) => w.severity !== WarningSeverity.INFO).slice(0, 5);
    if (important.length) lines.push(`  cảnh báo: ${important.map((w) => w.message).join(' | ')}`);
  }
  return lines.join('\n');
}
