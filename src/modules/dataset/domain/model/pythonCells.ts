import { ColumnType, DateOrder, LegacyVietnameseEncoding, NumberStyle, PythonCellStage, SourceFormat, WarningCode } from '../enums/dataset.enums';
import type { DatasetManifest } from '../interfaces/dataset.interface';
import type { DatasetProfile, TableProfile } from '../interfaces/profile.interface';
import type { PythonCell } from '../interfaces/pythonCell.interface';
import type { RelationReport } from '../interfaces/relations.interface';
import { DATE_TYPES, NUMERIC_TYPES } from '../stats/profiler';
import { formatPercent, pyString, toSnakeIdentifier } from '../values/textFold';

const MAX_QUALITY_CELLS = 12;
const DF = 'df';

function col(name: string): string {
  return `${DF}[${pyString(name)}]`;
}

function readCall(manifest: DatasetManifest, profile: DatasetProfile, table: TableProfile): string {
  const path = pyString(manifest.sourceName);
  const textColumns = table.columns.filter((c) => c.type === ColumnType.IDENTIFIER).map((c) => `${pyString(c.name)}: str`);
  const dtype = textColumns.length ? `, dtype={${textColumns.join(', ')}}` : '';
  const commaDecimal = table.columns.some((c) => c.numberStyle === NumberStyle.COMMA_DECIMAL);
  switch (manifest.sourceFormat) {
    case SourceFormat.DELIMITED: {
      const encoding = manifest.encoding && !Object.values(LegacyVietnameseEncoding).includes(manifest.encoding as LegacyVietnameseEncoding)
        ? `, encoding=${pyString(manifest.encoding)}` : '';
      const sep = manifest.delimiter && manifest.delimiter !== ',' ? `, sep=${pyString(manifest.delimiter)}` : '';
      const decimal = commaDecimal ? ", decimal=',', thousands='.'" : '';
      return `pd.read_csv(${path}${sep}${encoding}${decimal}${dtype})`;
    }
    case SourceFormat.FIXED_WIDTH: return `pd.read_fwf(${path}${dtype})`;
    case SourceFormat.XLSX:
    case SourceFormat.XLS:
    case SourceFormat.XLSB:
    case SourceFormat.ODS: {
      const engine = manifest.sourceFormat === SourceFormat.XLSB ? ", engine='pyxlsb'" : manifest.sourceFormat === SourceFormat.ODS ? ", engine='odf'" : '';
      const sheet = profile.tableCount > 1 ? `, sheet_name=${pyString(table.name.replace(/#\d+$/, ''))}` : '';
      return `pd.read_excel(${path}${sheet}${engine}${dtype})`;
    }
    case SourceFormat.JSON: return `pd.json_normalize(json.load(open(${path}, encoding='utf-8')))`;
    case SourceFormat.JSONL: return `pd.read_json(${path}, lines=True)`;
    case SourceFormat.PARQUET: return `pd.read_parquet(${path})`;
    case SourceFormat.ARROW: return `pd.read_feather(${path})`;
    case SourceFormat.HTML: return `pd.read_html(${path})[0]`;
    case SourceFormat.SPREADSHEET_XML: return `pd.read_xml(${path})  # SpreadsheetML 2003: mở bằng Excel rồi lưu .xlsx sẽ dễ đọc hơn`;
    default: return `pd.read_csv(${path})  # file gốc là ${manifest.sourceFormat}: giải nén / chuyển sang CSV trước`;
  }
}

function loadCell(manifest: DatasetManifest, profile: DatasetProfile, table: TableProfile): PythonCell {
  const legacy = Object.values(LegacyVietnameseEncoding).includes(manifest.encoding as LegacyVietnameseEncoding);
  const imports = ['import pandas as pd', 'import numpy as np', ...(manifest.sourceFormat === SourceFormat.JSON ? ['import json'] : [])];
  const dates = table.columns.filter((c) => DATE_TYPES.has(c.type));
  const parseDates = dates.map((c) => `${col(c.name)} = pd.to_datetime(${col(c.name)}, dayfirst=${c.dateOrder === DateOrder.MDY ? 'False' : 'True'}, errors='coerce')`);
  return {
    title: 'Đọc dữ liệu',
    stage: PythonCellStage.LOAD,
    problem: `File ${manifest.sourceName} (${manifest.sourceFormat}${manifest.encoding ? `, ${manifest.encoding}` : ''}) — bảng "${table.name}" ${table.rowCount} dòng × ${table.columnCount} cột.`,
    solution: legacy
      ? `File dùng bảng mã tiếng Việt cũ ${manifest.encoding?.toUpperCase()} (không có codec Python): chuyển sang Unicode bằng Unikey Toolkit (hoặc tải bản UTF-8 harness đã đọc) rồi mới đọc bằng pandas.`
      : 'Đọc đúng dấu phân cách / encoding / dấu thập phân như harness đã phát hiện; cột mã đọc dạng chuỗi để giữ số 0 đầu.',
    code: [...imports, '', `${DF} = ${readCall(manifest, profile, table)}`, ...parseDates, `${DF}.shape`].join('\n'),
  };
}

function overviewCell(table: TableProfile): PythonCell {
  return {
    title: 'Tổng quan',
    stage: PythonCellStage.OVERVIEW,
    problem: `${table.columnCount} cột, ${formatPercent(table.nullCellRatio)} ô trống, ${table.duplicateRows} dòng trùng.`,
    solution: 'Xem kiểu dữ liệu, thống kê mô tả và tỉ lệ thiếu của từng cột trước khi phân tích.',
    code: [`${DF}.info()`, `${DF}.describe(include='all').T`, `${DF}.isna().mean().sort_values(ascending=False).head(15)`].join('\n'),
  };
}

function qualityCells(table: TableProfile): PythonCell[] {
  const cells: PythonCell[] = [];
  const column = (name?: string) => table.columns.find((c) => c.name === name);
  const done = new Set<string>();
  for (const warning of table.warnings) {
    const key = `${warning.code}:${warning.column ?? ''}`;
    if (done.has(key)) continue;
    done.add(key);
    const c = column(warning.column);
    const name = warning.column ?? '';
    switch (warning.code) {
      case WarningCode.DUPLICATE_ROWS:
        cells.push({ title: 'Dòng trùng lặp', stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Kiểm tra vài dòng trùng; nếu là nhập trùng thì bỏ, nếu là giao dịch thật lặp lại thì giữ và thêm khoá.', code: `dup = ${DF}[${DF}.duplicated(keep=False)]\nprint(len(dup))\ndup.head(10)\n# ${DF} = ${DF}.drop_duplicates()` });
        break;
      case WarningCode.HIGH_NULL:
        if (!c) break;
        cells.push({
          title: `Thiếu dữ liệu — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message,
          solution: c.nullRatio >= 0.6 ? 'Thiếu quá nhiều: cân nhắc bỏ cột, hoặc giữ một cờ "có/không có giá trị".' : NUMERIC_TYPES.has(c.type) ? 'Điền trung vị (bền với ngoại lệ) + thêm cột cờ đánh dấu đã điền.' : 'Điền giá trị phổ biến nhất hoặc nhãn "Không rõ".',
          code: c.nullRatio >= 0.6
            ? `${DF}[${pyString(`${name}_missing`)}] = ${col(name)}.isna()\n# ${DF} = ${DF}.drop(columns=[${pyString(name)}])`
            : NUMERIC_TYPES.has(c.type)
              ? `${DF}[${pyString(`${name}_missing`)}] = ${col(name)}.isna()\n${col(name)} = ${col(name)}.fillna(${col(name)}.median())`
              : `${col(name)} = ${col(name)}.fillna('Không rõ')`,
        });
        break;
      case WarningCode.CONSTANT_COLUMN:
        cells.push({ title: `Cột hằng — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Cột không mang thông tin: bỏ khỏi phân tích.', code: `${DF} = ${DF}.drop(columns=[${pyString(name)}])` });
        break;
      case WarningCode.MIXED_TYPES:
        if (!c) break;
        cells.push({
          title: `Kiểu lẫn lộn — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message,
          solution: 'Ép về kiểu chính, xem các giá trị không chuyển được rồi sửa tay hoặc để trống.',
          code: DATE_TYPES.has(c.type)
            ? `parsed = pd.to_datetime(${col(name)}, dayfirst=True, errors='coerce')\n${DF}.loc[parsed.isna() & ${col(name)}.notna(), ${pyString(name)}].unique()[:20]`
            : `parsed = pd.to_numeric(${col(name)}.astype(str).str.replace(r'[^0-9,.-]', '', regex=True), errors='coerce')\n${DF}.loc[parsed.isna() & ${col(name)}.notna(), ${pyString(name)}].unique()[:20]`,
        });
        break;
      case WarningCode.OUTLIERS:
        if (!c?.numeric) break;
        cells.push({
          title: `Ngoại lệ — ${name}`, stage: PythonCellStage.QUALITY, problem: `${warning.message}; Q1 = ${c.numeric.p25}, Q3 = ${c.numeric.p75}.`,
          solution: 'Xem các dòng ngoại lệ: lỗi nhập thì sửa/bỏ; giá trị thật thì giữ, dùng trung vị hoặc cắt (winsorize) khi tính trung bình.',
          code: `q1, q3 = ${col(name)}.quantile([0.25, 0.75])\niqr = q3 - q1\nout = ${DF}[(${col(name)} < q1 - 1.5 * iqr) | (${col(name)} > q3 + 1.5 * iqr)]\nprint(len(out))\nout.sort_values(${pyString(name)}).tail(10)\n# ${col(name)} = ${col(name)}.clip(q1 - 1.5 * iqr, q3 + 1.5 * iqr)`,
        });
        break;
      case WarningCode.SKEWED:
        if (!c?.numeric) break;
        cells.push({ title: `Phân bố lệch — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Dùng trung vị thay trung bình; với mô hình tuyến tính thì biến đổi log.', code: `${DF}[${pyString(`log_${toSnakeIdentifier(name)}`)}] = np.log1p(${col(name)}.clip(lower=0))\n${col(name)}.plot.hist(bins=30)` });
        break;
      case WarningCode.AMBIGUOUS_DATE_ORDER:
        cells.push({ title: `Ngày mơ hồ — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Xác nhận định dạng với người tạo file; mặc định đọc dd/mm/yyyy.', code: `${col(name)} = pd.to_datetime(${col(name)}, format='%d/%m/%Y', errors='coerce')` });
        break;
      case WarningCode.AMBIGUOUS_NUMBER_FORMAT:
        cells.push({ title: `Số mơ hồ — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Chọn đúng dấu thập phân rồi chuyển sang số (ví dụ dưới: kiểu Việt Nam 1.234,5).', code: `${col(name)} = pd.to_numeric(${col(name)}.astype(str).str.replace('.', '', regex=False).str.replace(',', '.', regex=False), errors='coerce')` });
        break;
      case WarningCode.INCONSISTENT_CATEGORIES: {
        const groups = c?.categorical?.variantGroups ?? [];
        const mapping = groups.flatMap((group) => group.slice(1).map((variant) => `    ${pyString(variant)}: ${pyString(group[0])},`));
        cells.push({ title: `Giá trị viết khác nhau — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Chuẩn hoá về một cách viết (bảng ánh xạ dưới lấy từ dữ liệu, kiểm lại trước khi chạy).', code: `${col(name)} = ${col(name)}.str.strip().replace({\n${mapping.join('\n')}\n})\n${col(name)}.value_counts()` });
        break;
      }
      case WarningCode.FUTURE_DATES:
        cells.push({ title: `Ngày tương lai — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Thường là lỗi nhập năm hoặc đảo ngày/tháng: xem và sửa.', code: `${DF}[${col(name)} > pd.Timestamp.today()]` });
        break;
      case WarningCode.LEADING_ZERO_IDS:
        cells.push({ title: `Mã có số 0 đầu — ${name}`, stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Đọc cột dạng chuỗi (dtype=str) để không mất số 0 đầu.', code: `${col(name)} = ${col(name)}.astype(str).str.zfill(${c?.text?.maxLength ?? 6})` });
        break;
      case WarningCode.HIGH_CORRELATION:
        cells.push({ title: 'Tương quan rất mạnh', stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Hai cột gần như trùng thông tin: giữ một khi đưa vào mô hình (tránh đa cộng tuyến).', code: `${DF}.select_dtypes('number').corr().round(2)` });
        break;
      case WarningCode.SUMMARY_ROW:
        cells.push({ title: 'Dòng tổng cộng', stage: PythonCellStage.QUALITY, problem: warning.message, solution: 'Khi đọc bằng pandas, bỏ dòng tổng cuối bảng để không cộng hai lần.', code: `${DF} = ${DF}[~${DF}.iloc[:, 0].astype(str).str.match(r'(?i)^(tổng|total|cộng)')]` });
        break;
      default:
        break;
    }
    if (cells.length >= MAX_QUALITY_CELLS) break;
  }
  return cells;
}

function edaCells(table: TableProfile): PythonCell[] {
  const cells: PythonCell[] = [];
  const numeric = table.columns.filter((c) => c.numeric && !c.unique);
  const categorical = table.columns.filter((c) => c.type === ColumnType.CATEGORICAL);
  const date = table.columns.find((c) => c.date);
  if (numeric.length) {
    cells.push({ title: 'Phân bố cột số', stage: PythonCellStage.EDA, problem: `${numeric.length} cột số: ${numeric.slice(0, 5).map((c) => c.name).join(', ')}.`, solution: 'Xem histogram + boxplot để thấy độ lệch và ngoại lệ.', code: `num_cols = [${numeric.slice(0, 8).map((c) => pyString(c.name)).join(', ')}]\n${DF}[num_cols].hist(bins=30, figsize=(12, 8))\n${DF}[num_cols].plot.box(subplots=True, layout=(-1, 4), figsize=(12, 6))` });
  }
  if (categorical.length) {
    const c = categorical[0];
    cells.push({ title: `Tần suất — ${c.name}`, stage: PythonCellStage.EDA, problem: `${c.name}: ${c.distinct} nhóm, nhóm lớn nhất "${c.topValues[0]?.value}" (${c.topValues[0]?.count} dòng).`, solution: 'Xem tỉ trọng từng nhóm; nhóm hiếm có thể gộp thành "Khác".', code: `${col(c.name)}.value_counts(normalize=True).head(15).plot.barh()` });
  }
  if (date && numeric.length) {
    const measure = numeric[0];
    cells.push({ title: 'Xu hướng theo thời gian', stage: PythonCellStage.EDA, problem: `${date.name} từ ${date.date?.min} đến ${date.date?.max}${date.date?.missingMonthCount ? `, thiếu ${date.date.missingMonthCount} tháng` : ''}.`, solution: `Tổng ${measure.name} theo tháng để thấy xu hướng, mùa vụ và tháng thiếu dữ liệu.`, code: `monthly = ${DF}.groupby(${col(date.name)}.dt.to_period('M'))[${pyString(measure.name)}].sum()\nmonthly.plot(marker='o')\nmonthly.pct_change().round(3).tail(12)` });
  }
  if (numeric.length >= 2) {
    cells.push({ title: 'Ma trận tương quan', stage: PythonCellStage.EDA, problem: table.correlations[0] ? `Mạnh nhất: ${table.correlations[0].a} ~ ${table.correlations[0].b} (r = ${table.correlations[0].pearson ?? table.correlations[0].spearman}).` : 'Chưa có cặp tương quan mạnh (|r| ≥ 0,5).', solution: 'Tương quan không phải nhân quả: dùng để chọn biến và đặt câu hỏi tiếp.', code: `${DF}.select_dtypes('number').corr(method='spearman').round(2).style.background_gradient(cmap='RdBu', vmin=-1, vmax=1)` });
  }
  if (categorical.length && numeric.length) {
    cells.push({ title: `So sánh nhóm — ${numeric[0].name} theo ${categorical[0].name}`, stage: PythonCellStage.EDA, problem: 'Khác biệt giữa các nhóm.', solution: 'Trung vị + số dòng từng nhóm (nhóm ít dòng thì kết luận yếu).', code: `${DF}.groupby(${pyString(categorical[0].name)})[${pyString(numeric[0].name)}].agg(['count', 'median', 'mean']).sort_values('median', ascending=False)` });
  }
  return cells;
}

/** Problem → solution → pandas cell for every quality issue + the standard EDA cells (user request 29/11). */
export function buildPythonCells(manifest: DatasetManifest, profile: DatasetProfile, tableName?: string): PythonCell[] {
  const table = profile.tables.find((t) => t.name === tableName) ?? profile.tables[0];
  if (!table) return [];
  return [loadCell(manifest, profile, table), overviewCell(table), ...qualityCells(table), ...edaCells(table)];
}

/** Modelling cells: key checks + orphan FK rows with pandas (03 §3.2 "vấn đề dữ liệu chặn việc áp mô hình"). */
export function buildModellingCells(report: RelationReport): PythonCell[] {
  const cells: PythonCell[] = [];
  for (const pk of report.primaryKeys.slice(0, 5)) {
    const var_ = toSnakeIdentifier(pk.table, 'tbl');
    cells.push({ title: `Kiểm khoá chính — ${pk.table}`, stage: PythonCellStage.MODELLING, problem: `${pk.columns.join(' + ')} là ứng viên khoá chính (${pk.reason}).`, solution: 'Xác nhận khoá duy nhất và không trống trước khi tạo bảng.', code: `${var_}[[${pk.columns.map(pyString).join(', ')}]].duplicated().sum(), ${var_}[[${pk.columns.map(pyString).join(', ')}]].isna().sum().sum()` });
  }
  for (const fk of report.foreignKeys.slice(0, 8)) {
    const child = toSnakeIdentifier(fk.fromTable, 'child');
    const parent = toSnakeIdentifier(fk.toTable, 'parent');
    cells.push({
      title: `Khoá ngoại — ${fk.fromTable}.${fk.fromColumn} → ${fk.toTable}.${fk.toColumn}`, stage: PythonCellStage.MODELLING,
      problem: `Độ phủ ${formatPercent(fk.coverage)}, ${fk.orphanRows} dòng mồ côi${fk.orphanExamples.length ? ` (vd ${fk.orphanExamples.join(', ')})` : ''}, quan hệ ${fk.cardinality}.`,
      solution: fk.orphanRows ? 'Sửa hoặc bỏ các dòng mồ côi (hoặc thêm bản ghi cha "Không rõ") trước khi đặt FOREIGN KEY.' : 'Quan hệ sạch, có thể đặt FOREIGN KEY.',
      code: `m = ${child}.merge(${parent}[[${pyString(fk.toColumn)}]], left_on=${pyString(fk.fromColumn)}, right_on=${pyString(fk.toColumn)}, how='left', indicator=True)\nm['_merge'].value_counts()\nm.loc[m['_merge'] == 'left_only', ${pyString(fk.fromColumn)}].unique()[:20]`,
    });
  }
  return cells;
}

/** Notebook-style markdown: one block per cell (problem, solution, ```python```). */
export function formatPythonCells(cells: PythonCell[]): string {
  return cells.map((cell, i) => [
    `**${i + 1}. ${cell.title}**`,
    `- Vấn đề: ${cell.problem}`,
    `- Giải pháp: ${cell.solution}`,
    '',
    '```python',
    cell.code,
    '```',
  ].join('\n')).join('\n\n');
}
