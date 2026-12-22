import { categoryDomain, roundDomain, type TableColumn } from './explorerTable.ts';

export interface ReadLimits {
  readonly rows: number;
  /** Rows times columns. */
  readonly values: number;
}

export interface TableFileData {
  readonly columns: readonly TableColumn[];
  /** Labels of columns that no plot can show, such as free text. */
  readonly leftOut: readonly string[];
  readonly rowCount: number;
  /** Rows of the file, or null when reading stopped at the limit before the end. */
  readonly totalRows: number | null;
  /** Values that do not fit their column, such as "n/a" typed as "tbd" among numbers. */
  readonly unreadable: number;
}

export class TableFileError extends Error {}

const SAMPLE_SIZE = 2000;
const MAX_SAMPLE_SIZE = 200_000;
/** A longer quoted cell is more likely a stray quote. */
const MAX_QUOTED_LENGTH = 1_000_000;
const MAX_CATEGORIES = 24;
const MAX_DISTINCT = 20_000;
const MAX_COLUMNS = 100;
const MISSING = new Set(['', '-', 'n/a', 'na', 'nan', 'none', 'null']);
const EMPTY_LABEL = '(empty)';
const OTHER_LABEL = 'Other';

type Parse = (text: string) => number;

const plainNumber: Parse = (text) => {
  const value = Number(text);
  return Number.isFinite(value) && !/^[+-]?0[box]/iu.test(text) ? value : NaN;
};
/** 1,234.5 */
const commaGroups: Parse = (text) =>
  /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/u.test(text) ? Number(text.replaceAll(',', '')) : plainNumber(text);
/** 1.234,5 and 0,5 */
const decimalComma: Parse = (text) =>
  /^[+-]?(\d+|\d{1,3}(\.\d{3})+)(,\d+)?$/u.test(text) ? Number(text.replaceAll('.', '').replace(',', '.')) : NaN;

const TIME = String.raw`(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?\s*(Z|UTC|[+-]\d{2}(?::?\d{2})?)?$`;
const ISO_DATE = new RegExp(String.raw`^(\d{4})-(\d{1,2})-(\d{1,2})${TIME}`, 'u');
const ISO_SLASHED = new RegExp(String.raw`^(\d{4})/(\d{1,2})/(\d{1,2})${TIME}`, 'u');
const DOTTED_DATE = new RegExp(String.raw`^(\d{1,2})\.(\d{1,2})\.(\d{4})${TIME}`, 'u');
const SLASHED_DATE = new RegExp(String.raw`^(\d{1,2})/(\d{1,2})/(\d{4})${TIME}`, 'u');

/** Reads dates as UTC unless they name another zone, so that every visitor sees the same clock times. */
const dateParser = (pattern: RegExp, [year, month, day]: readonly [number, number, number]): Parse => (text) => {
  const match = pattern.exec(text);
  if (match === null) return NaN;
  const [y, m, d] = [Number(match[year]), Number(match[month]), Number(match[day])];
  const [hours, minutes, seconds] = [match[4], match[5], match[6]].map((part) => Number(part ?? 0)) as [number, number, number];
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return NaN;
  if (hours > 24 || minutes > 59 || seconds > 60) return NaN;
  const zone = /^([+-])(\d{2}):?(\d{2})?$/u.exec(match[8] ?? '');
  const offset = zone === null ? 0 : (Number(zone[2]) * 60 + Number(zone[3] ?? 0)) * (zone[1] === '-' ? -1 : 1);
  return Date.UTC(y, m - 1, d, hours, minutes - offset, seconds) + Number(match[7] ?? 0) * 1000;
};
const DATE_PARSERS = [
  dateParser(ISO_DATE, [1, 2, 3]), dateParser(ISO_SLASHED, [1, 2, 3]), dateParser(DOTTED_DATE, [3, 2, 1]),
  dateParser(SLASHED_DATE, [3, 1, 2]), dateParser(SLASHED_DATE, [3, 2, 1]),
];

/** Collects one column. The first values decide what it holds. */
class ColumnBuilder {
  length = 0;
  unreadable = 0;
  private kind: 'category' | 'number' | 'text' | 'time' | null = null;
  private parse: (value: unknown) => number = () => NaN;
  private readonly sample: unknown[] = [];
  private known = 0;
  private values = new Float64Array(1024);
  private readonly codes = new Map<string, number>();

  constructor(readonly label: string, private readonly usesSemicolons: boolean) {}

  add(value: unknown): void {
    if (this.kind !== null) {
      this.store(value);
      return;
    }
    this.sample.push(value);
    if (!isMissing(value)) this.known += 1;
    // Columns can start with many empty rows.
    if (this.known >= SAMPLE_SIZE || this.sample.length >= MAX_SAMPLE_SIZE) this.decide();
  }

  private decide(): void {
    const known = this.sample.filter((value) => !isMissing(value));
    const first = known[0];
    if (first === undefined) this.kind = 'text';
    else if (typeof first === 'number' || typeof first === 'bigint') {
      this.kind = 'number';
      this.parse = Number;
    } else if (first instanceof Date) {
      this.kind = 'time';
      this.parse = (value) => (value instanceof Date ? value.getTime() : NaN);
    } else if (typeof first === 'object') this.kind = 'text';
    else this.decideText(known.map((value) => String(value).trim()));
    for (const value of this.sample) this.store(value);
    this.sample.length = 0;
  }

  private decideText(known: readonly string[]): void {
    // The best way to read the column, if it fits almost every value.
    const best = (parsers: readonly Parse[]) => parsers
      .map((parse) => ({ hits: known.reduce((sum, text) => sum + (Number.isNaN(parse(text)) ? 0 : 1), 0), parse }))
      .reduce((winner, candidate) => (candidate.hits > winner.hits ? candidate : winner));
    // Files with 1,5 for one and a half separate their cells with semicolons.
    const numbers = best(this.usesSemicolons && known.some((text) => text.includes(','))
      ? [decimalComma, plainNumber, commaGroups] : [plainNumber, commaGroups, decimalComma]);
    const dates = best(DATE_PARSERS);
    const winner = dates.hits > numbers.hits ? dates : numbers;
    if (winner.hits < known.length * 0.95) {
      this.kind = 'category';
      return;
    }
    this.kind = winner === dates ? 'time' : 'number';
    this.parse = (value) => winner.parse(String(value).trim());
  }

  private store(value: unknown): void {
    const row = this.length;
    this.length += 1;
    if (this.kind === 'text') return;
    if (row >= this.values.length) {
      const grown = new Float64Array(this.values.length * 2);
      grown.set(this.values);
      this.values = grown;
    }
    if (this.kind !== 'category') {
      const missing = isMissing(value);
      const number = missing ? NaN : this.parse(value);
      this.values[row] = Number.isFinite(number) ? number : NaN;
      if (!missing && !Number.isFinite(number)) this.unreadable += 1;
      return;
    }
    const text = isMissing(value) ? EMPTY_LABEL : String(value).trim();
    let code = this.codes.get(text);
    if (code === undefined) {
      code = this.codes.size;
      this.codes.set(text, code);
      if (code >= MAX_DISTINCT) {
        this.kind = 'text';
        this.values = new Float64Array(0);
        this.codes.clear();
        return;
      }
    }
    this.values[row] = code;
  }

  /** The column, or null when it holds nothing that a plot can show. */
  finish(key: string): TableColumn | null {
    if (this.kind === null) this.decide();
    const values = this.values.subarray(0, this.length);
    if (this.kind === 'text' || this.length === 0) return null;
    return this.kind === 'category' ? this.finishCategories(key, values) : this.finishNumbers(key, values, this.kind!);
  }

  private finishCategories(key: string, codes: Float64Array): TableColumn | null {
    const counts = new Uint32Array(this.codes.size);
    for (const code of codes) counts[code]! += 1;
    let names = [...this.codes.keys()];
    if (names.length > MAX_CATEGORIES) {
      // A few common values are still useful next to the rest. Free text has none.
      names = names.sort((a, b) => counts[this.codes.get(b)!]! - counts[this.codes.get(a)!]!).slice(0, MAX_CATEGORIES - 1);
      const covered = names.reduce((sum, name) => sum + counts[this.codes.get(name)!]!, 0);
      if (covered < codes.length / 2) return null;
    }
    const rank = (name: string) => (name === EMPTY_LABEL ? 1 : 0);
    names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'en', { numeric: true }));
    if (names.length < this.codes.size) names.push(OTHER_LABEL);
    const order = new Uint8Array(this.codes.size).fill(names.length - 1);
    names.forEach((name, index) => {
      const code = this.codes.get(name);
      if (code !== undefined) order[code] = index;
    });
    return {
      categories: names, domain: categoryDomain(names.length), key, kind: 'category', label: this.label,
      values: Uint8Array.from(codes, (code) => order[code]!),
    };
  }

  private finishNumbers(key: string, source: Float64Array, kind: 'number' | 'time'): TableColumn | null {
    let [min, max, integer] = [Infinity, -Infinity, true];
    for (const value of source) {
      if (value < min) min = value;
      if (value > max) max = value;
      if (integer && !Number.isInteger(value) && !Number.isNaN(value)) integer = false;
    }
    if (min > max) return null;
    const base = { key, label: this.label };
    if (kind === 'time') {
      return {
        ...base, domain: max > min ? { max: max - min, min: 0 } : { max: 1000, min: -1000 }, kind, origin: min,
        values: Float64Array.from(source, (value) => value - min),
      };
    }
    // Half the memory, unless that would merge values that differ.
    const size = Math.max(Math.abs(min), Math.abs(max));
    const compact = size < 1e37 && (integer ? size <= 2 ** 24 : max - min >= size / 1000);
    return {
      ...base, domain: roundDomain({ max, min }), integer, kind,
      values: compact ? Float32Array.from(source) : source.slice(),
    };
  }
}

function isMissing(value: unknown): boolean {
  if (typeof value !== 'string') return value === null || value === undefined || Number.isNaN(value);
  const first = value.charCodeAt(0);
  // Most cells start with a digit.
  return !(first >= 48 && first <= 57) && MISSING.has(value.trim().toLowerCase());
}

function finishTable(builders: readonly ColumnBuilder[], rowCount: number, totalRows: number | null, skipped: readonly string[]): TableFileData {
  const columns: TableColumn[] = [];
  const leftOut = [...skipped];
  for (const [index, builder] of builders.entries()) {
    const column = builder.finish(`c${index}`);
    if (column === null) leftOut.push(builder.label);
    else columns.push(column);
  }
  if (rowCount === 0) throw new TableFileError('This file has no rows.');
  if (columns.length === 0) throw new TableFileError('This file has no columns with numbers, dates or a few repeated values.');
  // Lets the visitor see the order of the rows, and gives a file with one column a second axis.
  columns.push({
    domain: roundDomain({ max: rowCount, min: 1 }), integer: true, key: 'row', kind: 'number', label: 'Row number',
    values: Float32Array.from({ length: rowCount }, (_, row) => row + 1),
  });
  return { columns, leftOut, rowCount, totalRows, unreadable: builders.reduce((sum, { unreadable }) => sum + unreadable, 0) };
}

function nameColumns(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name, index) => {
    const label = name.trim() === '' ? `Column ${index + 1}` : name.trim();
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return count === 1 ? label : `${label} (${count})`;
  });
}

const DELIMITERS = [',', ';', '\t', '|'] as const;

/** The delimiter that gives the first lines the same number of cells, and as many as possible. */
export function findDelimiter(text: string): string {
  let best = { cells: 1, delimiter: ',' as string };
  for (const delimiter of DELIMITERS) {
    const rows: string[][] = [];
    const reader = new CsvRows(delimiter, (cells) => { if (rows.length < 20) rows.push(cells); });
    reader.push(text);
    reader.end();
    // The text can end within a row.
    if (rows.length > 2) rows.pop();
    const cells = rows[0]?.length ?? 1;
    if (cells > best.cells && rows.every((row) => row.length === cells)) best = { cells, delimiter };
  }
  if (best.cells > 1) return best.delimiter;
  // Uneven rows: take what the first line uses most.
  const [line = ''] = text.split('\n', 1);
  return DELIMITERS.map((delimiter) => ({ delimiter, uses: line.split(delimiter).length }))
    .reduce((winner, candidate) => (candidate.uses > winner.uses ? candidate : winner)).delimiter;
}

/** Splits CSV text that arrives in pieces into rows, with quoted cells as in RFC 4180. */
export class CsvRows {
  private rest = '';

  constructor(private readonly delimiter: string, private readonly onRow: (cells: string[]) => void) {}

  push(text: string): void {
    this.rest = this.read(this.rest + text, false);
  }

  end(): void {
    this.read(this.rest, true);
    this.rest = '';
  }

  private read(text: string, isLast: boolean): string {
    const { delimiter } = this;
    let rowStart = 0;
    while (rowStart < text.length) {
      const cells: string[] = [];
      let at = rowStart;
      let lineEnd = text.indexOf('\n', at);
      for (;;) {
        let quoted: string | null = null;
        if (text[at] === '"') {
          let close = text.indexOf('"', at + 1);
          while (close !== -1 && text[close + 1] === '"') close = text.indexOf('"', close + 2);
          // A quote at the very end could be the first half of an escaped one.
          if (!isLast && (close === -1 ? text.length - at < MAX_QUOTED_LENGTH : close === text.length - 1)) {
            return text.slice(rowStart);
          }
          if (close !== -1) {
            quoted = text.slice(at + 1, close).replaceAll('""', '"');
            at = close + 1;
            if (lineEnd !== -1 && lineEnd < at) lineEnd = text.indexOf('\n', at);
          }
        }
        if (lineEnd === -1 && !isLast) return text.slice(rowStart);
        const end = lineEnd === -1 ? text.length : lineEnd;
        const next = text.indexOf(delimiter, at);
        const isInner = next !== -1 && next < end;
        const cellEnd = isInner ? next : text[end - 1] === '\r' && end > at ? end - 1 : end;
        cells.push(quoted ?? text.slice(at, cellEnd));
        if (isInner) {
          at = next + 1;
          continue;
        }
        rowStart = end + 1;
        break;
      }
      if (cells.length > 1 || cells[0] !== '') this.onRow(cells);
    }
    return '';
  }
}

/** Names are neither numbers nor dates, except for years. */
const isHeader = (cells: readonly string[]) => cells.every((cell) => {
  const text = cell.trim();
  return text === '' || /^(19|20)\d\d$/u.test(text) || (Number.isNaN(plainNumber(text)) && Number.isNaN(decimalComma(text)) &&
    DATE_PARSERS.every((parse) => Number.isNaN(parse(text))));
});

async function readCsv(file: Blob, limits: ReadLimits, onProgress: (share: number) => void): Promise<TableFileData> {
  const head = new Uint8Array(await file.slice(0, 200_000).arrayBuffer());
  const encoding = findEncoding(head, head.length === file.size);
  const sample = new TextDecoder(encoding).decode(head);
  if (sample.includes('\0')) throw new TableFileError('This is not a CSV or Parquet file.');
  const delimiter = findDelimiter(sample);

  let builders: ColumnBuilder[] = [];
  let skipped: string[] = [];
  let maxRows = limits.rows;
  let [rowCount, isFull] = [0, false];
  const addRow = (cells: readonly string[]) => {
    if (rowCount >= maxRows) {
      isFull = true;
      return;
    }
    for (let index = 0; index < builders.length; index += 1) builders[index]!.add(cells[index]);
    rowCount += 1;
  };
  const rows = new CsvRows(delimiter, (cells) => {
    if (builders.length > 0) {
      addRow(cells);
      return;
    }
    const hasHeader = isHeader(cells);
    const labels = nameColumns(hasHeader ? cells : cells.map(() => ''));
    skipped = labels.slice(MAX_COLUMNS);
    builders = labels.slice(0, MAX_COLUMNS).map((label) => new ColumnBuilder(label, delimiter === ';'));
    maxRows = Math.min(limits.rows, Math.floor(limits.values / builders.length));
    if (!hasHeader) addRow(cells);
  });
  const decoder = new TextDecoder(encoding);
  const reader = (file.stream() as ReadableStream<Uint8Array>).getReader();
  let bytes = 0;
  while (!isFull) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    rows.push(decoder.decode(value, { stream: true }));
    onProgress(bytes / file.size);
  }
  if (isFull) await reader.cancel();
  else {
    rows.push(decoder.decode());
    rows.end();
  }
  return finishTable(builders, rowCount, isFull ? null : rowCount, skipped);
}

function findEncoding(head: Uint8Array, isWhole: boolean): string {
  if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le';
  if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: !isWhole });
    return 'utf-8';
  } catch {
    // Spreadsheets on Windows still save this one.
    return 'windows-1252';
  }
}

async function readParquet(file: Blob, limits: ReadLimits, onProgress: (share: number) => void): Promise<TableFileData> {
  const [{ asyncBufferFromBlob, parquetMetadataAsync, parquetRead, parquetSchema }, { compressors }] =
    await Promise.all([import('hyparquet'), import('hyparquet-compressors')]);
  const buffer = asyncBufferFromBlob(file);
  const metadata = await parquetMetadataAsync(buffer);
  const fields = parquetSchema(metadata).children;
  const flat = fields.filter(({ children }) => children.length === 0).map(({ element }) => element.name);
  const names = flat.slice(0, MAX_COLUMNS);
  if (names.length === 0) throw new TableFileError('This file only has nested columns.');
  const totalRows = Number(metadata.num_rows);
  const rowCount = Math.min(totalRows, limits.rows, Math.floor(limits.values / names.length));
  const builders = new Map(names.map((name) => [name, new ColumnBuilder(name, false)]));
  let start = 0;
  // One group of rows at a time keeps the values in order and the memory low.
  for (const group of metadata.row_groups) {
    const end = Math.min(rowCount, start + Number(group.num_rows));
    if (end <= start) break;
    await parquetRead({
      columns: names, compressors, file: buffer, metadata,
      onChunk({ columnData, columnName, rowStart }) {
        const builder = builders.get(columnName)!;
        const from = Math.max(0, start - rowStart);
        const to = Math.min(columnData.length, end - rowStart);
        for (let index = from; index < to; index += 1) builder.add(columnData[index]);
      },
      rowEnd: end, rowStart: start,
    });
    start = end;
    onProgress(start / rowCount);
  }
  const skipped = [...fields.map(({ element }) => element.name).filter((name) => !flat.includes(name)), ...flat.slice(MAX_COLUMNS)];
  return finishTable([...builders.values()], start, totalRows, skipped);
}

/** Reads a CSV or Parquet file into columns. Nothing leaves the browser. */
export async function readTableFile(
  file: Blob, limits: ReadLimits, onProgress: (share: number) => void = () => undefined,
): Promise<TableFileData> {
  if (file.size === 0) throw new TableFileError('This file is empty.');
  const magic = String.fromCharCode(...new Uint8Array(await file.slice(0, 4).arrayBuffer()));
  if (magic === 'PAR1') return readParquet(file, limits, onProgress);
  if (magic.startsWith('PK')) throw new TableFileError('Save the spreadsheet as CSV first. This page opens CSV and Parquet files.');
  return readCsv(file, limits, onProgress);
}
