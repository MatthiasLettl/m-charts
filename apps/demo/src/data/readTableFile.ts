import { categoryDomain, roundDomain, type Range, type TableColumn } from './explorerTable.ts';

export interface ReadLimits {
  readonly rows: number;
  /** Rows times columns. */
  readonly values: number;
}

/** What the page has to tell, so that no value is wrong or gone in silence. */
export interface ReadNotes {
  /** Labels of columns whose dates fit both day/month and month/day. Read as month/day. */
  readonly ambiguousDates: readonly string[];
  /** Columns whose numbers fit both decimal points and decimal commas, with an example. */
  readonly ambiguousNumbers: readonly { readonly label: string; readonly text: string; readonly value: number }[];
  /** Labels of columns that no plot can show, such as free text. */
  readonly leftOut: readonly string[];
  /** Rows with more cells than columns, which were left out, as nobody can tell where their values belong. */
  readonly longRows: number;
  /** Rows with fewer cells than columns. The rest of their cells is missing. */
  readonly shortRows: number;
  /** Lines before the table, such as a title. */
  readonly skippedLines: number;
  /** Whether the header has no name for the first column, so that its names count from the second one. */
  readonly unnamedFirst: boolean;
  /** Values that do not fit their column, such as "tbd" among numbers, or that no plot can draw. */
  readonly unreadable: number;
}

export interface TableFileData extends ReadNotes {
  readonly columns: readonly TableColumn[];
  readonly rowCount: number;
  /** Rows of the file, or null when reading stopped at the limit before the end. */
  readonly totalRows: number | null;
}

/** What the page tells about a file that it cannot open. */
export type TableFileProblem =
  | 'Every row of this file has more cells than its header.'
  | 'Save the spreadsheet as CSV first. This page opens CSV and Parquet files.'
  | 'This file has no columns with numbers, dates or a few repeated values.'
  | 'This file has no rows.'
  | 'This file is empty.'
  | 'This file only has nested columns.'
  | 'This is not a CSV or Parquet file.';

export class TableFileError extends Error {
  readonly problem: TableFileProblem;
  constructor(problem: TableFileProblem) {
    super(problem);
    this.problem = problem;
  }
}

const SAMPLE_SIZE = 2000;
const MAX_SAMPLE_SIZE = 200_000;
/** A longer quoted cell is more likely a stray quote. */
const MAX_QUOTED_LENGTH = 1_000_000;
const MAX_CATEGORIES = 24;
const MAX_DISTINCT = 20_000;
const MAX_COLUMNS = 100;
/** Plots draw with single precision, which ends soon after. */
const MAX_NUMBER = 1e37;
const MISSING = new Set(['', '-', 'n/a', 'na', 'nan', 'none', 'null']);

type Parse = (text: string) => number;

const plainNumber: Parse = (text) => {
  const value = Number(text);
  // Ids can have more digits than a number holds. Rounded they would be other ids.
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER && !/e/iu.test(text)) return NaN;
  return /^[+-]?0[box]/iu.test(text) ? NaN : value;
};
/** 1234.5 and 1,234.5 */
const pointNumber: Parse = (text) => (!text.includes(',') ? plainNumber(text)
  : /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/u.test(text) ? plainNumber(text.replaceAll(',', '')) : NaN);
/** 1234,5 and 1.234,5 */
const commaNumber: Parse = (text) => (!text.includes(',') && !text.includes('.') ? plainNumber(text)
  : /^[+-]?(\d+|[1-9]\d{0,2}(\.\d{3})+)(,\d+)?$/u.test(text) ? plainNumber(text.replaceAll('.', '').replace(',', '.')) : NaN);

const TIME = String.raw`(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*([AaPp][Mm])?)?\s*(Z|UTC|[+-]\d{2}(?::?\d{2})?)?$`;
const ISO_DATE = new RegExp(String.raw`^(\d{4})-(\d{1,2})-(\d{1,2})${TIME}`, 'u');
const ISO_SLASHED = new RegExp(String.raw`^(\d{4})/(\d{1,2})/(\d{1,2})${TIME}`, 'u');
const DOTTED_DATE = new RegExp(String.raw`^(\d{1,2})\.(\d{1,2})\.(\d{4})${TIME}`, 'u');
const SLASHED_DATE = new RegExp(String.raw`^(\d{1,2})/(\d{1,2})/(\d{4})${TIME}`, 'u');

/** Reads dates as UTC unless they name another zone, so that every visitor sees the same clock times. */
const dateParser = (pattern: RegExp, [year, month, day]: readonly [number, number, number]): Parse => (text) => {
  const match = pattern.exec(text);
  if (match === null) return NaN;
  const [y, m, d] = [Number(match[year]), Number(match[month]), Number(match[day])];
  const [clock, minutes, seconds] = [match[4], match[5], match[6]].map((part) => Number(part ?? 0)) as [number, number, number];
  // Some programs write the year 1 for no date.
  if (y < 100 || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return NaN;
  const half = match[8]?.toLowerCase();
  if (minutes > 59 || seconds > 59 || (half === undefined ? clock > 23 : clock < 1 || clock > 12)) return NaN;
  const hours = half === undefined ? clock : clock % 12 + (half === 'pm' ? 12 : 0);
  const zone = /^([+-])(\d{2}):?(\d{2})?$/u.exec(match[9] ?? '');
  const [zoneHours, zoneMinutes] = [Number(zone?.[2] ?? 0), Number(zone?.[3] ?? 0)];
  if (zoneHours > 14 || zoneMinutes > 59) return NaN;
  const offset = (zoneHours * 60 + zoneMinutes) * (zone?.[1] === '-' ? -1 : 1);
  return Date.UTC(y, m - 1, d, hours, minutes - offset, seconds) + Number(match[7] ?? 0) * 1000;
};
/** How a file writes what can be read in two ways. */
type Style = 'comma' | 'day' | 'month' | 'point';
interface Format { readonly parse: Parse; readonly style: Style | null }
const DATE_FORMATS: readonly Format[] = [
  { parse: dateParser(ISO_DATE, [1, 2, 3]), style: null },
  { parse: dateParser(ISO_SLASHED, [1, 2, 3]), style: null },
  { parse: dateParser(DOTTED_DATE, [3, 2, 1]), style: null },
  { parse: dateParser(SLASHED_DATE, [3, 1, 2]), style: 'month' },
  { parse: dateParser(SLASHED_DATE, [3, 2, 1]), style: 'day' },
];
const NUMBER_FORMATS: readonly Format[] = [{ parse: pointNumber, style: 'point' }, { parse: commaNumber, style: 'comma' }];

/** One way to understand the values of a column. */
interface Reading {
  readonly parse: (value: unknown) => number;
  readonly style: Style | null;
  unreadable: number;
}

/** Collects one column. The first values decide what it holds. */
class ColumnBuilder {
  length = 0;
  isAmbiguous = false;
  /** The first value that two readings understand differently. */
  example = '';
  private kind: 'category' | 'number' | 'text' | 'time' | null = null;
  private first: Reading | null = null;
  /** Dates such as 1/2/2024 and numbers such as 1.234 keep two readings until the end. */
  private second: Reading | null = null;
  private values: Float64Array = new Float64Array(1024);
  /** What the second reading understands, from the first difference on. */
  private otherValues: Float64Array | null = null;
  private readonly sample: unknown[] = [];
  private known = 0;
  /** Null stands for an empty cell. */
  private readonly codes = new Map<string | null, number>();

  constructor(readonly label: string, private readonly usesSemicolons: boolean) {}

  get unreadable(): number {
    return this.kind === 'text' ? 0 : this.first?.unreadable ?? 0;
  }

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

  /** What the values say about the style of the file, or null when they fit both. */
  get style(): Style | null {
    if (this.kind === null) this.decide();
    const { first, second } = this;
    if (first === null || second === null) return first?.style ?? null;
    return first.unreadable === second.unreadable ? null : first.unreadable < second.unreadable ? first.style : second.style;
  }

  private read(kind: 'number' | 'time', [first, second]: readonly Omit<Reading, 'unreadable'>[]): void {
    this.kind = kind;
    this.first = { ...first!, unreadable: 0 };
    this.second = second === undefined ? null : { ...second, unreadable: 0 };
  }

  private decide(): void {
    const known = this.sample.filter((value) => !isMissing(value));
    const first = known[0];
    if (typeof first === 'number' || typeof first === 'bigint') {
      this.read('number', [{
        parse: (value) => (typeof value === 'bigint' && !Number.isSafeInteger(Number(value)) ? NaN : Number(value)), style: null,
      }]);
    } else if (first instanceof Date) this.read('time', [{ parse: (value) => (value instanceof Date ? value.getTime() : NaN), style: null }]);
    else if (first === undefined || typeof first === 'object') this.kind = 'text';
    else this.decideText(known.map((value) => String(value).trim()));
    for (const value of this.sample) this.store(value);
    this.sample.length = 0;
  }

  private decideText(known: readonly string[]): void {
    // The ways to read the column that fit almost every value.
    const find = (formats: readonly Format[]) => {
      const hits = formats.map(({ parse }) => known.reduce((sum, text) => sum + (Number.isNaN(parse(text)) ? 0 : 1), 0));
      return {
        fitting: formats.filter((_, index) => hits[index]! >= known.length * 0.95)
          .map(({ parse, style }) => ({ parse: (value: unknown) => parse(String(value).trim()), style })),
        most: Math.max(...hits),
      };
    };
    const [dates, numbers] = [find(DATE_FORMATS), find(NUMBER_FORMATS)];
    if (dates.fitting.length > 0 && dates.most > numbers.most) this.read('time', dates.fitting);
    else if (numbers.fitting.length > 0) this.read('number', numbers.fitting);
    else this.kind = 'category';
  }

  private store(value: unknown): void {
    const row = this.length;
    this.length += 1;
    if (this.kind === 'text') return;
    if (row === this.values.length) {
      this.values = grow(this.values);
      if (this.otherValues !== null) this.otherValues = grow(this.otherValues);
    }
    if (this.kind === 'category') this.storeCategory(row, value);
    else this.storeNumber(row, value);
  }

  private storeNumber(row: number, value: unknown): void {
    const { first, second, values } = this;
    if (isMissing(value)) {
      values[row] = NaN;
      if (this.otherValues !== null) this.otherValues[row] = NaN;
      return;
    }
    const number = parseDrawable(first!, value);
    values[row] = number;
    if (second === null) return;
    const other = parseDrawable(second, value);
    if (this.otherValues === null) {
      if (Object.is(number, other)) return;
      this.example = String(value).trim();
      this.otherValues = values.slice();
    }
    this.otherValues[row] = other;
  }

  private storeCategory(row: number, value: unknown): void {
    // Among names "NA" or "None" can be an answer, so only empty cells are empty.
    const text = String(value ?? '').trim() || null;
    let code = this.codes.get(text);
    if (code === undefined) {
      code = this.codes.size;
      this.codes.set(text, code);
      if (code >= MAX_DISTINCT) {
        this.kind = 'text';
        this.codes.clear();
        return;
      }
    }
    this.values[row] = code;
  }

  /** The column, or null when it holds nothing that a plot can show. `styles` are those that other columns prove. */
  finish(key: string, styles: ReadonlySet<Style | null>): TableColumn | null {
    if (this.kind === null) this.decide();
    if (this.kind === 'text' || this.length === 0) return null;
    if (this.kind === 'category') return this.finishCategories(key, this.values.subarray(0, this.length));
    if (this.otherValues !== null && this.prefersSecond(styles)) {
      this.first = this.second;
      this.values = this.otherValues;
    }
    this.otherValues = null;
    return this.finishNumbers(key, this.values.subarray(0, this.length), this.kind!);
  }

  private prefersSecond(styles: ReadonlySet<Style | null>): boolean {
    const [first, second] = [this.first!, this.second!];
    if (first.unreadable !== second.unreadable) return second.unreadable < first.unreadable;
    if (styles.has(first.style) !== styles.has(second.style)) return styles.has(second.style);
    this.isAmbiguous = true;
    if (second.style !== 'comma') return false;
    // Files with 1,5 for one and a half separate their cells with semicolons. In others a point is a point.
    const hasComma = this.example.includes(',');
    this.isAmbiguous = hasComma || this.usesSemicolons;
    return hasComma && this.usesSemicolons;
  }

  /** The example as the column shows it. */
  get exampleValue(): number {
    return this.first!.parse(this.example);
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
    names.sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en', { numeric: true })));
    const order = new Uint8Array(this.codes.size).fill(names.length);
    names.forEach((name, index) => { order[this.codes.get(name)!] = index; });
    const rest = this.codes.size - names.length;
    const categories: string[] = names.filter((name) => name !== null);
    // The file can use the same words.
    const addLabel = (label: string) => categories.push(this.codes.has(label) ? `${label} *` : label);
    if (names.includes(null)) addLabel('(empty)');
    if (rest > 0) addLabel(`(${rest} others)`);
    return {
      categories, domain: categoryDomain(categories.length), key, kind: 'category', label: this.label,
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
        ...base, domain: max > min ? coverSingle({ max: max - min, min: 0 }, 0, max - min) : { max: 1000, min: -1000 }, kind, origin: min,
        values: Float64Array.from(source, (value) => value - min),
      };
    }
    const size = Math.max(Math.abs(min), Math.abs(max));
    const decimals = integer ? 0 : countDecimals(source);
    // Half the memory, as long as every digit of the file survives.
    const isSingle = integer ? size <= 2 ** 24 : decimals === null
      ? source.every((value) => Number.isNaN(value) || Math.fround(value) === value) : size * 10 ** decimals <= 2 ** 23;
    const domain = roundDomain({ max, min });
    const column = { ...base, ...(decimals === null ? {} : { decimals }), integer, kind };
    if (isSingle) return { ...column, domain: coverSingle(domain, min, max), values: Float32Array.from(source) };
    // Large values that are close together, such as times in seconds, count from the start of the axis.
    const origin = min < 0 && max > 0 ? 0 : integer ? Math.floor(domain.min) : domain.min;
    return {
      ...column, domain: coverSingle({ max: domain.max - origin, min: domain.min - origin }, min - origin, max - origin), origin,
      values: Float64Array.from(source, (value) => value - origin),
    };
  }
}

const MAX_DECIMALS = 7;

/** Single precision can move the smallest and largest value a bit out of a range that they end. */
const coverSingle = (domain: Range, min: number, max: number): Range =>
  ({ max: Math.max(domain.max, Math.fround(max)), min: Math.min(domain.min, Math.fround(min)) });

/** Digits after the point that all values get by with, or null for more than a few. */
function countDecimals(values: Float64Array): number | null {
  let [decimals, scale] = [0, 1];
  for (const value of values) {
    while (!Number.isNaN(value) && Math.round(value * scale) / scale !== value) {
      decimals += 1;
      scale *= 10;
      if (decimals > MAX_DECIMALS) return null;
    }
  }
  return decimals;
}

function grow(values: Float64Array): Float64Array {
  const grown = new Float64Array(values.length * 2);
  grown.set(values);
  return grown;
}

/** Counts what cannot be read or drawn. */
function parseDrawable(reading: Reading, value: unknown): number {
  const number = reading.parse(value);
  if (Math.abs(number) <= MAX_NUMBER) return number;
  reading.unreadable += 1;
  return NaN;
}

function isMissing(value: unknown): boolean {
  if (typeof value !== 'string') return value === null || value === undefined || Number.isNaN(value);
  const first = value.charCodeAt(0);
  // Most cells start with a digit.
  return !(first >= 48 && first <= 57) && MISSING.has(value.trim().toLowerCase());
}

function finishTable(
  builders: readonly ColumnBuilder[], rowCount: number, totalRows: number | null, skipped: readonly string[],
  notes: Pick<ReadNotes, 'longRows' | 'shortRows' | 'skippedLines' | 'unnamedFirst'> =
  { longRows: 0, shortRows: 0, skippedLines: 0, unnamedFirst: false },
): TableFileData {
  const columns: TableColumn[] = [];
  const leftOut = [...skipped];
  const ambiguousDates: string[] = [];
  const ambiguousNumbers: { label: string; text: string; value: number }[] = [];
  const styles = new Set(builders.map(({ style }) => style));
  let unreadable = 0;
  for (const [index, builder] of builders.entries()) {
    const column = builder.finish(`c${index}`, styles);
    if (column === null) {
      leftOut.push(builder.label);
      continue;
    }
    columns.push(column);
    unreadable += builder.unreadable;
    if (!builder.isAmbiguous) continue;
    if (column.kind === 'time') ambiguousDates.push(builder.label);
    else ambiguousNumbers.push({ label: builder.label, text: builder.example, value: builder.exampleValue });
  }
  if (rowCount === 0) {
    throw new TableFileError(notes.longRows > 0 ? 'Every row of this file has more cells than its header.' : 'This file has no rows.');
  };
  if (columns.length === 0) throw new TableFileError('This file has no columns with numbers, dates or a few repeated values.');
  // Lets the visitor see the order of the rows, and gives a file with one column a second axis.
  columns.push({
    domain: roundDomain({ max: rowCount, min: 1 }), integer: true, key: 'row', kind: 'number', label: 'Row number',
    values: Float32Array.from({ length: rowCount }, (_, row) => row + 1),
  });
  return { ...notes, ambiguousDates, ambiguousNumbers, columns, leftOut, rowCount, totalRows, unreadable };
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

const DELIMITERS = [';', '\t', '|', ','] as const;
const LAYOUT_ROWS = 100;

export interface CsvLayout {
  readonly delimiter: string;
  /** Names of the columns, or null when the file starts with values. */
  readonly header: readonly string[] | null;
  /** Rows before the first one with values. */
  readonly start: number;
  readonly skippedLines: number;
  readonly unnamedFirst: boolean;
  readonly width: number;
}

/** Finds the table in the first part of a CSV file. */
export function findLayout(text: string, isWhole: boolean): CsvLayout {
  // Excel writes and reads this first line.
  const named = /^sep=(.)\r?\n/iu.exec(text)?.[1];
  const layouts = (named === undefined ? DELIMITERS : [named]).map((delimiter) => {
    const rows: string[][] = [];
    const reader = new CsvRows(delimiter, (cells) => { if (rows.length < LAYOUT_ROWS) rows.push(cells); });
    reader.push(text);
    if (isWhole || rows.length === 0) reader.end();
    const table = named === undefined ? rows : rows.slice(1);
    const uses = new Map<number, number>();
    for (const { length } of table) uses.set(length, (uses.get(length) ?? 0) + 1);
    // Most rows have one cell per column. A title above them has fewer.
    const [width, count] = [...uses].reduce((best, next) =>
      (next[1] > best[1] || (next[1] === best[1] && next[0] > best[0]) ? next : best), [1, 0]);
    // A wrong delimiter often splits the rows, but not the names above them.
    const oddRows = table.slice(0, 5).filter(({ length }) => length !== width).length;
    const splits = width > 1 && count >= table.length / 2;
    return { delimiter, evenness: count / table.length, rank: splits ? oddRows : Infinity, table, width };
  });
  // With 1,5 for one and a half a comma can split the rows as well as the delimiter does, so it comes last.
  const best = layouts.reduce((best, next) => (next.rank < best.rank || (next.rank === best.rank &&
    next.delimiter !== ',' && (next.evenness > best.evenness || (next.evenness === best.evenness && next.width > best.width))) ? next : best));
  // Names without a comma tell most, as titles and short rows are odd, too.
  const { delimiter, table, width } = (best.delimiter === ',' ? layouts.find(({ delimiter: other, rank, table: rows }) => {
    const names = other === ',' || rank === Infinity ? undefined : rows.find((cells) => cells.filter(isFilled).length > 1);
    return names !== undefined && isHeader(names) && !names.some((name) => name.includes(','));
  }) : undefined) ?? best;
  const above = named === undefined ? 0 : 1;
  // Spreadsheets fill up the line of a title with empty cells.
  const first = Math.max(0, table.findIndex((cells) => cells.length >= width &&
    (width === 1 || cells.filter(isFilled).length > 1 || (width === 2 && !isFilled(cells[0]!)))));
  const layout = { delimiter, unnamedFirst: false };
  const top = table[first];
  if (top !== undefined && isHeader(top)) {
    return { ...layout, header: top, skippedLines: first, start: above + first + 1, width: Math.max(width, top.length) };
  }
  const short = table[first - 1];
  if (short?.length === width - 1 && short.length > 0 && isHeader(short)) {
    // Some programs give no name to the first column when it names the rows. Otherwise the longer rows are wrong.
    const rows = table.slice(first);
    const hasRowNames = rows.length > 2 && rows.every((cells) => cells.length === width) && rows.some((cells) => isFilled(cells.at(-1)!)) &&
      (rows.every(([cell]) => isName(cell!)) || rows.every(([cell], index) => cell === String(index + 1)));
    return {
      delimiter, header: hasRowNames ? ['', ...short] : short, skippedLines: first - 1, start: above + first,
      unnamedFirst: hasRowNames, width: hasRowNames ? width : short.length,
    };
  }
  return { ...layout, header: null, skippedLines: first, start: above + first, width };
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
        const cellStart = at;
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
        // Text after the closing quote means that the quotes belong to the value.
        cells.push(quoted !== null && text.slice(at, cellEnd).trim() === '' ? quoted : text.slice(cellStart, cellEnd));
        if (isInner) {
          at = next + 1;
          continue;
        }
        rowStart = end + 1;
        break;
      }
      // Spreadsheets write empty rows, too.
      if (cells.some((cell) => cell !== '')) this.onRow(cells);
    }
    return '';
  }
}

const isFilled = (cell: string) => cell.trim() !== '';
/** Neither a number nor a date. */
const isName = (cell: string) => {
  const text = cell.trim();
  return !/^\d+$/u.test(text) && [...NUMBER_FORMATS, ...DATE_FORMATS].every(({ parse }) => Number.isNaN(parse(text)));
};
/** Names of columns can also be years, or count from 0 next to an empty cell. */
const isHeader = (cells: readonly string[]) =>
  cells.every((cell) => cell.trim() === '' || /^(19|20)\d\d$/u.test(cell.trim()) || isName(cell)) ||
  (cells.length > 1 && cells[0] === '' && cells.slice(1).every((cell, index) => cell === String(index)));

async function readCsv(file: Blob, limits: ReadLimits, onProgress: (share: number) => void): Promise<TableFileData> {
  const head = new Uint8Array(await file.slice(0, 200_000).arrayBuffer());
  const encoding = findEncoding(head, head.length === file.size);
  const sample = new TextDecoder(encoding).decode(head);
  if (sample.includes('\0')) throw new TableFileError('This is not a CSV or Parquet file.');
  const { delimiter, header, skippedLines, start, unnamedFirst, width } = findLayout(sample, head.length === file.size);
  const labels = nameColumns(header ?? Array.from({ length: width }, () => ''));
  const builders = labels.slice(0, MAX_COLUMNS).map((label) => new ColumnBuilder(label, delimiter === ';'));
  const maxRows = Math.min(limits.rows, Math.floor(limits.values / builders.length));
  let [line, rowCount, longRows, shortRows, isFull] = [0, 0, 0, 0, false];
  const rows = new CsvRows(delimiter, (cells) => {
    line += 1;
    if (line <= start || isFull) return;
    if (cells.length > width && cells.slice(width).some((cell) => cell.trim() !== '')) {
      longRows += 1;
      return;
    }
    if (rowCount >= maxRows) {
      isFull = true;
      return;
    }
    if (cells.length < width) shortRows += 1;
    for (let index = 0; index < builders.length; index += 1) builders[index]!.add(cells[index]);
    rowCount += 1;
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
  return finishTable(builders, rowCount, isFull ? null : rowCount, labels.slice(MAX_COLUMNS), { longRows, shortRows, skippedLines, unnamedFirst });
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
  if (magic === 'PK\u0003\u0004') throw new TableFileError('Save the spreadsheet as CSV first. This page opens CSV and Parquet files.');
  return readCsv(file, limits, onProgress);
}
