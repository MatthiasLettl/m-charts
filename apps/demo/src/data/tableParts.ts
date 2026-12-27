import type { FileMetaData } from 'hyparquet';

import { CsvBytes, type CsvFormat, type NumberSummary, type StoredNumbers } from './csvBytes.ts';
import { decideTexts, isMissing, MAX_NUMBER, MAX_SAMPLE_ROWS, READINGS, SAMPLE_SIZE, type ColumnContent } from './readings.ts';

/** More names than a plot can use. */
export const MAX_NAMES = 20_000;
/** The latest time that a date can hold. */
const MAX_DATE_MS = 8.64e15;
const NO_NUMBERS: NumberSummary = { decimals: 0, isInteger: true, isSingle: true, max: -Infinity, min: Infinity, missing: 0 };

/** What a part of a file says about one column. The values stay with the reader. */
export interface ColumnReport {
  /** The first text that two readings understand differently. */
  readonly example: string | null;
  /** The names in the order in which they appear, null for empty cells. `names` is null for too many. */
  readonly names: { readonly counts: readonly number[]; readonly names: readonly (string | null)[] | null } | null;
  /** What the first reading understands, and the second one if it differs. */
  readonly summaries: readonly NumberSummary[];
  /** Values that each reading does not understand, or that no plot can draw. */
  readonly unreadable: readonly [number, number];
}

export interface CsvPart {
  readonly bytes: Blob | Uint8Array;
  readonly contents: readonly ColumnContent[];
  readonly id: number;
  /** Whether the file ends with these bytes. */
  readonly isLast: boolean;
  readonly maxRows: number;
  /** Where the bytes start in the file. */
  readonly offset: number;
  /** Rows to leave out. */
  readonly skip: number;
  /** Where the first row starts, or null to guess it. Then the bytes start one before the part. */
  readonly start: number | null;
  /** The part has the rows that start before. */
  readonly stop: number;
}

export interface CsvReport {
  readonly columns: readonly (ColumnReport | null)[];
  /** Where the first row after the part starts. */
  readonly end: number;
  /** Whether there are more rows than asked for. */
  readonly isFull: boolean;
  readonly longRows: number;
  readonly rowCount: number;
  readonly shortRows: number;
  /** Rows to leave out in the next part. */
  readonly skip: number;
  readonly start: number;
}

export type ParquetFile = Blob | { readonly byteLength: number; readonly url: string };

export interface ParquetPart {
  /** Null to decide it from the values. Then the part has as many groups as that takes. */
  readonly content: ColumnContent | null;
  /** Rows of each group, one part per group. */
  readonly groups: readonly { readonly end: number; readonly id: number; readonly start: number }[];
  readonly name: string;
}

export interface ParquetReport {
  readonly content: ColumnContent;
  readonly reports: readonly (ColumnReport | null)[];
}

/** How to write the values of a column for the plots. */
export interface ColumnTarget {
  readonly column: number;
  /** The number of each name of the part in the finished column. */
  readonly codes: Uint8Array | null;
  readonly isOther: boolean;
  /** Where the part starts in `values`. */
  readonly offset: number;
  readonly origin: number;
  readonly part: number;
  readonly type: 'byte' | 'double' | 'single';
  /** The whole column, or null to get only the values of this part. */
  readonly values: TargetValues | null;
}
export type TargetValues = Float32Array | Float64Array | Uint8Array;

interface Block { readonly codes: Uint16Array | null; readonly other: StoredNumbers | null; readonly numbers: StoredNumbers | null; readonly rowCount: number }

/** Reads parts of a file and keeps their values until they are written. Runs in this thread or in a worker. */
export interface PartReader {
  countDecimals(part: number, column: number, isOther: boolean, decimals: number): Promise<number>;
  drop(part: number): Promise<void>;
  openCsv(format: CsvFormat, columns: number): Promise<void>;
  openParquet(file: ParquetFile, metadata: FileMetaData): Promise<void>;
  readCsv(part: CsvPart): Promise<CsvReport>;
  readParquet(part: ParquetPart): Promise<ParquetReport>;
  write(targets: readonly ColumnTarget[]): Promise<(TargetValues | null)[]>;
}

export function createPartReader(): PartReader {
  let csv: CsvBytes | null = null;
  let parquet: { file: ParquetFile; metadata: FileMetaData } | null = null;
  /** The blocks of each column by part. */
  const parts = new Map<number, readonly (readonly Block[])[]>();

  return {
    countDecimals(part, column, isOther, decimals) {
      return Promise.resolve(countDecimals(parts.get(part)![column]!, isOther, decimals));
    },
    drop(part) {
      parts.delete(part);
      return Promise.resolve();
    },
    openCsv(format, columns) {
      csv = new CsvBytes(format, columns);
      return Promise.resolve();
    },
    openParquet(file, metadata) {
      parquet = { file, metadata };
      return Promise.resolve();
    },
    async readCsv(part) {
      const bytes = part.bytes instanceof Blob ? new Uint8Array(await part.bytes.arrayBuffer()) : part.bytes;
      const { blocks, report } = readCsvPart(csv!, part, bytes);
      parts.set(part.id, blocks);
      return report;
    },
    async readParquet(part) {
      const groups = await readParquetColumn(parquet!, part);
      const content = part.content ?? decideValues(groups);
      const reports = groups.map(({ chunks }, index) => {
        const { blocks, report } = storeValues(content, chunks);
        parts.set(part.groups[index]!.id, [blocks]);
        return report;
      });
      return { content, reports };
    },
    write(targets) {
      return Promise.resolve(targets.map((target) => {
        const blocks = parts.get(target.part)![target.column]!;
        const count = blocks.reduce((sum, { rowCount }) => sum + rowCount, 0);
        const values = target.values ?? new { byte: Uint8Array, double: Float64Array, single: Float32Array }[target.type](count);
        let at = target.values === null ? 0 : target.offset;
        for (const block of blocks) {
          writeBlock(block, target, values, at);
          at += block.rowCount;
        }
        return target.values === null ? values : null;
      }));
    },
  };
}

/** Digits after the point that these values get by with after the ones before, or 8 for more than 7. */
function countDecimals(blocks: readonly Block[], isOther: boolean, before: number): number {
  let decimals = before;
  for (const block of blocks) {
    const { scale, values } = (isOther ? block.other : null) ?? block.numbers!;
    for (const stored of values) {
      const value = scale === null ? stored : Math.round(stored * scale) / scale;
      while (decimals <= 7 && !Number.isNaN(value) && Math.round(value * 10 ** decimals) / 10 ** decimals !== value) decimals += 1;
    }
  }
  return decimals;
}

function writeBlock({ codes, numbers, other }: Block, target: ColumnTarget, values: TargetValues, at: number): void {
  if (codes !== null) {
    const order = target.codes!;
    for (let row = 0; row < codes.length; row += 1) values[at + row] = order[codes[row]!]!;
    return;
  }
  const { scale, values: source } = (target.isOther ? other : null) ?? numbers!;
  if (target.type === 'single') values.set(source, at);
  else if (scale === null) for (let row = 0; row < source.length; row += 1) values[at + row] = source[row]! - target.origin;
  else for (let row = 0; row < source.length; row += 1) values[at + row] = Math.round(source[row]! * scale) / scale - target.origin;
}

export const summarize = (summaries: readonly NumberSummary[]): NumberSummary => summaries.reduce((a, b) => ({
  decimals: Math.max(a.decimals, b.decimals), isInteger: a.isInteger && b.isInteger, isSingle: a.isSingle && b.isSingle,
  max: b.max > a.max ? b.max : a.max, min: b.min < a.min ? b.min : a.min, missing: a.missing + b.missing,
}), NO_NUMBERS);

/** Collects the values of one column in one part. */
class ColumnBuilder {
  readonly blocks: Block[] = [];
  private readonly unreadable: [number, number] = [0, 0];
  private readonly summaries: [NumberSummary, NumberSummary] = [NO_NUMBERS, NO_NUMBERS];
  private example: string | null = null;

  finish(names: ColumnReport['names']): ColumnReport {
    const { example, summaries, unreadable } = this;
    return { example, names, summaries: example === null ? summaries.slice(0, 1) : summaries, unreadable };
  }

  addCodes(codes: Uint16Array): void {
    this.blocks.push({ codes, numbers: null, other: null, rowCount: codes.length });
  }

  /** `others` is null where both readings agree. */
  addNumbers(store: CsvBytes, values: Float64Array, others: Float64Array | null, unreadable: readonly [number, number], getExample: () => string): void {
    this.unreadable[0] += unreadable[0];
    this.unreadable[1] += unreadable[1];
    if (others !== null) this.example ??= getExample();
    const numbers = store.storeNumbers(values);
    const other = others === null ? null : store.storeNumbers(others);
    this.summaries[0] = summarize([this.summaries[0], numbers.summary]);
    this.summaries[1] = summarize([this.summaries[1], (other ?? numbers).summary]);
    this.blocks.push({ codes: null, numbers: numbers.stored, other: other?.stored ?? null, rowCount: values.length });
  }
}

/** Reads texts that the parser leaves to the page, and returns the first row that two readings understand differently. */
function readTexts(
  rows: Iterable<number>, getText: (row: number) => string, readings: readonly number[],
  targets: readonly [Float64Array, Float64Array], unreadable: [number, number],
): number {
  let firstDifference = Infinity;
  for (const row of rows) {
    const text = getText(row);
    readings.forEach((reading, index) => {
      const number = parseDrawable(text, reading);
      targets[index as 0 | 1][row] = number;
      if (Number.isNaN(number)) unreadable[index as 0 | 1] += 1;
    });
    if (readings.length > 1 && !Object.is(targets[0][row], targets[1][row])) firstDifference = Math.min(firstDifference, row);
  }
  return firstDifference;
}

/** NaN for what cannot be read or drawn. */
export function parseDrawable(text: string, reading: number): number {
  const number = READINGS[reading]!.parse(text);
  return Math.abs(number) <= MAX_NUMBER ? number : NaN;
}

function readCsvPart(csv: CsvBytes, part: CsvPart, bytes: Uint8Array) {
  csv.load(bytes);
  const { contents, isLast, maxRows, offset } = part;
  const stop = Math.min(part.stop - offset, bytes.length);
  const first = part.start === null ? guessRowStart(csv, stop) : part.start - offset;
  csv.skip(part.skip);
  const builders = contents.map(() => new ColumnBuilder());
  /** Whether a column has names, and not too many. */
  const hasNames = contents.map(({ kind }) => kind === 'category');
  contents.forEach((_, column) => { if (hasNames[column]) csv.clearNames(column); });
  let [end, longRows, rowCount, shortRows, skip, isFull] = [first, 0, 0, 0, part.skip, false];
  while (end < stop && !isFull) {
    const room = maxRows - rowCount;
    // One more row tells whether the limit leaves out any.
    const found = csv.findRows(end, stop, isLast, Math.max(1, room));
    ({ end, skip } = found);
    longRows += found.longRows;
    if (room === 0) isFull = found.rowCount > 0;
    else if (found.rowCount > 0) {
      shortRows += found.shortRows;
      rowCount += found.rowCount;
      builders.forEach((builder, column) => {
        const content = contents[column]!;
        if (hasNames[column]) {
          const codes = csv.readNames(column, column);
          if (codes === null) hasNames[column] = false;
          else builder.addCodes(codes);
        } else if (content.kind === 'number' || content.kind === 'time') readCells(csv, builder, column, content.readings);
      });
    }
    if (found.isCut) break;
  }
  const columns = builders.map((builder, column) => {
    const { kind } = contents[column]!;
    if (kind === 'text') return null;
    if (kind !== 'category') return builder.finish(null);
    if (!hasNames[column] || csv.countNames(column) > MAX_NAMES) return builder.finish({ counts: [], names: null });
    const { counts, names } = csv.getNames(column);
    return builder.finish({ counts, names: names.map((name) => name.trim() || null) });
  });
  const report: CsvReport = { columns, end: offset + end, isFull, longRows, rowCount, shortRows, skip, start: offset + first };
  return { blocks: builders.map(({ blocks }) => blocks), report };
}

function readCells(csv: CsvBytes, builder: ColumnBuilder, column: number, readings: readonly number[]): void {
  const { firstDifference, unreadable, unusual } = csv.readNumbers(column, readings);
  const targets = csv.getTargets();
  const difference = Math.min(firstDifference, readTexts(unusual, (row) => csv.text(row, column), readings, targets, unreadable));
  builder.addNumbers(csv, targets[0], difference < Infinity ? targets[1] : null, unreadable, () => csv.text(difference, column));
}

/** How far a guess looks for quotes, and how many rows it compares. */
const GUESS_BYTES = 65_536;
const GUESS_ROWS = 50;

/**
 * Where the first row after the first byte starts. Nobody can be sure without the bytes before, as quoted cells can have
 * line ends, so the caller compares it with the end of the part before. This speculation is from Ge and others,
 * "Speculative Distributed CSV Data Parsing for Big Data Analytics", SIGMOD 2019. The start that leads to rows of the right
 * length wins.
 */
function guessRowStart(csv: CsvBytes, stop: number): number {
  const bytes = csv.bytes(0, csv.length);
  const findLine = (from: number) => {
    const end = bytes.indexOf(10, from);
    return end === -1 ? bytes.length : end + 1;
  };
  const plain = findLine(0);
  const quote = bytes.subarray(0, GUESS_BYTES).indexOf(34);
  if (quote === -1) return plain;
  let close = quote;
  while (bytes[close + 1] === 34) {
    close = bytes.indexOf(34, close + 2);
    if (close === -1) return plain;
  }
  const quoted = findLine(close);
  const rate = (start: number) => {
    csv.skip(0);
    const { longRows, rowCount, shortRows } = csv.findRows(start, stop, false, GUESS_ROWS);
    return (rowCount - shortRows) / Math.max(1, rowCount + longRows);
  };
  return quoted !== plain && rate(quoted) > rate(plain) ? quoted : plain;
}

/** The values of one column in a group of rows. */
interface ParquetRows { readonly chunks: readonly ArrayLike<unknown>[]; readonly hasTimes: boolean }

/** Reads groups of a column, or only as many as it takes to decide what the column holds. */
async function readParquetColumn(
  { file, metadata }: { file: ParquetFile; metadata: FileMetaData }, { content, groups, name }: ParquetPart,
): Promise<readonly ParquetRows[]> {
  const [{ asyncBufferFromBlob, asyncBufferFromUrl, parquetRead }, { compressors }] =
    await Promise.all([import('hyparquet'), import('hyparquet-compressors')]);
  const buffer = file instanceof Blob ? asyncBufferFromBlob(file) : await asyncBufferFromUrl(file);
  const results: ParquetRows[] = [];
  let [known, rows] = [0, 0];
  for (const { end, start } of groups) {
    const chunks: ArrayLike<unknown>[] = [];
    let next = start;
    let hasTimes = false;
    // An object for every date would take most of the time.
    const readTime = (milliseconds: number) => {
      hasTimes = true;
      return Math.abs(milliseconds) <= MAX_DATE_MS ? milliseconds : Infinity;
    };
    const divide = (value: bigint, divisor: bigint) => readTime(Number((value - ((value % divisor) + divisor) % divisor) / divisor));
    await parquetRead({
      columns: [name], compressors, file: buffer, metadata,
      onChunk({ columnData, rowStart }) {
        const [from, to] = [Math.max(0, next - rowStart), Math.min(columnData.length, end - rowStart)];
        if (rowStart > next || to <= from) return;
        chunks.push(from === 0 && to === columnData.length ? columnData : columnData.slice(from, to));
        next = rowStart + to;
      },
      parsers: {
        dateFromDays: (days) => readTime(days * 86_400_000),
        timestampFromMicroseconds: (value) => divide(value, 1000n),
        timestampFromMilliseconds: (value) => readTime(Number(value)),
        timestampFromNanoseconds: (value) => divide(value, 1_000_000n),
      },
      rowEnd: end, rowStart: start,
    });
    // Missing values are null. Other gaps would look like zeros or missing values that the file never had.
    if (next !== end || chunks.some((chunk) => Array.isArray(chunk) && chunk.includes(undefined))) throw new Error(`The column ${name} is damaged between the rows ${start} and ${end}.`);
    results.push({ chunks, hasTimes });
    if (content !== null) continue;
    for (const chunk of chunks) for (let row = 0; row < chunk.length && known < SAMPLE_SIZE; row += 1) if (!isMissing(chunk[row])) known += 1;
    rows += end - start;
    if (known >= SAMPLE_SIZE || rows >= MAX_SAMPLE_ROWS) break;
  }
  return results;
}

/** The texts of a Parquet file can hold numbers and dates like those of a CSV file. */
function decideValues(groups: readonly ParquetRows[]): ColumnContent {
  const known: unknown[] = [];
  let rows = 0;
  for (const chunk of groups.flatMap(({ chunks }) => chunks)) {
    for (let row = 0; row < chunk.length && known.length < SAMPLE_SIZE && rows < MAX_SAMPLE_ROWS; row += 1, rows += 1) {
      if (!isMissing(chunk[row])) known.push(chunk[row]);
    }
  }
  const type = typeof known[0];
  if (type === 'number' || type === 'bigint') return { kind: groups.some(({ hasTimes }) => hasTimes) ? 'time' : 'number', readings: [] };
  return type === 'object' ? { kind: 'text' } : decideTexts(known.map(String));
}

let store: CsvBytes | null = null;

/** Keeps the values of a column like those of a CSV file. */
function storeValues(content: ColumnContent, chunks: readonly ArrayLike<unknown>[]): { blocks: readonly Block[]; report: ColumnReport | null } {
  const builder = new ColumnBuilder();
  if (content.kind === 'text') return { blocks: [], report: null };
  store ??= new CsvBytes({ delimiter: ',', encoding: 'utf-8', width: 1 }, 1);
  const codes = new Map<string | null, number>();
  const counts: number[] = [];
  for (const chunk of chunks) {
    for (let start = 0; start < chunk.length; start += store.blockRows) {
      const count = Math.min(chunk.length - start, store.blockRows);
      if (content.kind === 'category') {
        if (codes.size <= MAX_NAMES) builder.addCodes(readNames(chunk, start, count, codes, counts));
        continue;
      }
      const targets = store.getTargets(count);
      const unreadable: [number, number] = [0, 0];
      if (content.readings.length === 0) {
        unreadable[0] = readGiven(chunk, start, targets[0]);
        builder.addNumbers(store, targets[0], null, unreadable, String);
        continue;
      }
      const known: number[] = [];
      for (let row = 0; row < count; row += 1) {
        if (isMissing(chunk[start + row])) targets[0][row] = targets[1][row] = NaN;
        else known.push(row);
      }
      const getText = (row: number) => String(chunk[start + row]).trim();
      const difference = readTexts(known, getText, content.readings, targets, unreadable);
      builder.addNumbers(store, targets[0], difference < Infinity ? targets[1] : null, unreadable, () => getText(difference));
    }
  }
  const names = content.kind !== 'category' ? null : { counts, names: codes.size > MAX_NAMES ? null : [...codes.keys()] };
  return { blocks: builder.blocks, report: builder.finish(names) };
}

function readNames(chunk: ArrayLike<unknown>, start: number, count: number, codes: Map<string | null, number>, counts: number[]): Uint16Array {
  const result = new Uint16Array(count);
  for (let row = 0; row < count; row += 1) {
    // Among names "NA" or "None" can be an answer, so only empty cells are empty.
    const text = String(chunk[start + row] ?? '').trim() || null;
    let code = codes.get(text);
    if (code === undefined) {
      code = codes.size;
      codes.set(text, code);
      counts.push(0);
    }
    counts[code]! += 1;
    result[row] = code;
  }
  return result;
}

/** Copies numbers, and returns how many of them no plot can draw. */
function readGiven(chunk: ArrayLike<unknown>, start: number, target: Float64Array): number {
  let unreadable = 0;
  for (let row = 0; row < target.length; row += 1) {
    const value = chunk[start + row];
    const number = typeof value === 'number' ? value : Number(value ?? NaN);
    // Ids can have more digits than a number holds.
    const isReadable = Math.abs(number) <= MAX_NUMBER && (typeof value !== 'bigint' || Number.isSafeInteger(number));
    target[row] = isReadable ? number : NaN;
    if (!isReadable && !isMissing(value)) unreadable += 1;
  }
  return unreadable;
}
