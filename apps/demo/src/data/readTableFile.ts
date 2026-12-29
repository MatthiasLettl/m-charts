import type { FileMetaData } from 'hyparquet';

import { CsvBytes } from './csvBytes.ts';
import { roundDomain, type TableColumn } from './explorerTable.ts';
import { ColumnMerge, createValues, writeColumns } from './mergeColumns.ts';
import { decideTexts, isName, MAX_SAMPLE_ROWS, SAMPLE_SIZE, type ColumnContent } from './readings.ts';
import { createPartReader, type ColumnReport, type CsvReport, type ParquetFile, type PartReader } from './tableParts.ts';
import { createBlobSource, createStreamSource, streamSource, transcode, type ByteSource, type TableInput } from './tableSource.ts';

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
  /** Labels of columns without a name in the file. */
  readonly unnamed: readonly string[];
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
  | 'The connection broke off before the end of the file.'
  | 'The server does not hand out this file.'
  | 'There is no file at this address.'
  | 'This file has no columns with numbers, dates or a few repeated values.'
  | 'This file has no rows.'
  | 'This file is empty.'
  | 'This file needs more memory than this browser has.'
  | 'This file only has nested columns.'
  | 'This is not a CSV or Parquet file.'
  | 'This server does not answer, or does not let other websites read its files (CORS).';

export class TableFileError extends Error {
  readonly problem: TableFileProblem;
  constructor(problem: TableFileProblem) {
    super(problem);
    this.problem = problem;
  }
}

const MAX_COLUMNS = 100;

export interface ReadOptions {
  /** Gets the rows from the start of the file that are ready, a few times while the rest is on its way. */
  readonly onRows?: (data: TableFileData) => void;
  readonly partBytes?: typeof PART_BYTES;
  /** Bytes of a stream, if somebody knows them. */
  readonly size?: number;
  /** Threads that read parts of the file. Without them this one reads all of it. */
  readonly workers?: {
    /** Whether they can write into memory of this thread. */
    readonly isShared: boolean;
    readonly open: (size: number | null) => readonly PartReader[];
  };
}

type FileNotes = Pick<ReadNotes, 'longRows' | 'shortRows' | 'skippedLines' | 'unnamed' | 'unnamedFirst'>;
const NO_NOTES: FileNotes = { longRows: 0, shortRows: 0, skippedLines: 0, unnamed: [], unnamedFirst: false };

/** What the readers found so far, and how the caller gets it. */
class TableBuilder {
  rowCount = 0;
  private isEnding = false;
  private shownRows = 0;
  private showing: Promise<void> | null = null;

  constructor(readonly columns: readonly ColumnMerge[], private readonly skipped: readonly string[], private readonly options: ReadOptions) {}

  /** Hands out the first rows, and again when there are several times as many. */
  showRows(getNotes: () => FileNotes): void {
    const { onRows } = this.options;
    if (onRows === undefined || this.showing !== null || this.isEnding || this.rowCount === 0 || this.rowCount < this.shownRows * 4) return;
    this.shownRows = this.rowCount;
    this.showing = this.build(getNotes(), null, false).then(onRows, (error: unknown) => {
      // The rest of the file can still have a column for the plots.
      if (!(error instanceof TableFileError)) throw error;
    }).finally(() => {
      this.showing = null;
      // Many rows may have come meanwhile, and the next ones can take long.
      this.showRows(getNotes);
    });
  }

  async finish(notes: FileNotes, totalRows: number | null): Promise<TableFileData> {
    this.isEnding = true;
    await this.showing;
    return this.build(notes, totalRows, true);
  }

  private async build(notes: FileNotes, totalRows: number | null, isFinal: boolean): Promise<TableFileData> {
    const { rowCount } = this;
    if (rowCount === 0) {
      throw new TableFileError(notes.longRows > 0 ? 'Every row of this file has more cells than its header.' : 'This file has no rows.');
    }
    const { workers } = this.options;
    const isShared = workers?.isShared ?? false;
    const styles = new Set(this.columns.map(({ style }) => style));
    // More parts can arrive while the readers write.
    const merges = this.columns.map((column) => column.copy());
    const finished = await Promise.all(merges.map((merge, index) => merge.finish(`c${index}`, styles)));
    if (finished.every((column) => column === null)) throw new TableFileError('This file has no columns with numbers, dates or a few repeated values.');
    const values = await writeColumns(merges, finished, rowCount, { canWrite: isShared || workers === undefined, isFinal, isShared });
    const columns: TableColumn[] = [];
    const leftOut = [...this.skipped];
    const ambiguousDates: string[] = [];
    const ambiguousNumbers: { label: string; text: string; value: number }[] = [];
    let unreadable = 0;
    finished.forEach((result, index) => {
      const merge = merges[index]!;
      if (result === null) {
        leftOut.push(merge.label);
        return;
      }
      const { column, isAmbiguous, isOther } = result;
      columns.push({ ...column, values: values[index]! });
      unreadable += merge.getUnreadable(isOther);
      if (!isAmbiguous) return;
      if (column.kind === 'time') ambiguousDates.push(merge.label);
      else ambiguousNumbers.push({ label: merge.label, text: merge.example!, value: merge.getExampleValue(isOther) });
    });
    // Lets the visitor see the order of the rows, and gives a file with one column a second axis.
    const rows = createValues(rowCount <= 2 ** 24 ? 'single' : 'double', rowCount, isShared);
    for (let row = 0; row < rowCount; row += 1) rows[row] = row + 1;
    const extent = { max: rowCount, min: 1 };
    columns.push({ domain: roundDomain(extent), extent, integer: true, key: 'row', kind: 'number', label: 'Row number', missing: 0, values: rows });
    return { ...notes, ambiguousDates, ambiguousNumbers, columns, leftOut, rowCount, totalRows, unreadable };
  }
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

/** Splits CSV text that arrives in pieces into rows, with quoted cells as in RFC 4180. `csv-wasm` reads the whole file. */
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
    // Kept for the next cells, as looking for a mark that never comes takes long.
    let next = -1;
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
          if (!isLast && (close === -1 || close === text.length - 1)) return text.slice(rowStart);
          if (close !== -1) {
            quoted = text.slice(at + 1, close).replaceAll('""', '"');
            at = close + 1;
            if (lineEnd !== -1 && lineEnd < at) lineEnd = text.indexOf('\n', at);
          }
        }
        if (lineEnd === -1 && !isLast) return text.slice(rowStart);
        const end = lineEnd === -1 ? text.length : lineEnd;
        if (next < at) next = text.indexOf(delimiter, at);
        if (next === -1) next = Infinity;
        const isInner = next < end;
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
/** Names of columns can also be years, or count from 0 next to an empty cell. */
const isHeader = (cells: readonly string[]) =>
  cells.every((cell) => cell.trim() === '' || /^(19|20)\d\d$/u.test(cell.trim()) || isName(cell)) ||
  (cells.length > 1 && cells[0] === '' && cells.slice(1).every((cell, index) => cell === String(index)));

const HEAD_BYTES = 200_000;
/** The first parts are small, so that their rows show early. The overlap has the end of the last row. */
const PART_BYTES = { first: 262_144, max: 4_194_304, overlap: 65_536 };

interface RunningPart {
  readonly from: number;
  readonly id: number;
  readonly to: number;
  reader: PartReader | null;
  report: CsvReport | null;
  /** What a guess did not know. */
  known: { readonly maxRows: number; readonly skip: number; readonly start: number } | null;
}

const openReaders = ({ workers }: ReadOptions, size: number | null) => workers?.open(size) ?? [createPartReader()];

async function readCsv(source: ByteSource, limits: ReadLimits, onProgress: (share: number) => void, options: ReadOptions): Promise<TableFileData> {
  const first = await source.slice(0, HEAD_BYTES);
  const head = await toBytes(first.bytes);
  const encoding = findEncoding(head, first.isLast);
  const sample = new TextDecoder(encoding).decode(head);
  if (sample.includes('\0')) throw new TableFileError('This is not a CSV or Parquet file.');
  const layout = findLayout(sample, first.isLast);
  if (encoding !== 'utf-8' && encoding !== 'windows-1252') {
    return readRows(createStreamSource(transcode(streamSource(source), encoding), null), 'utf-8', layout, limits, onProgress, options);
  }
  return readRows(source, encoding, layout, limits, onProgress, options);
}

async function readRows(
  source: ByteSource, encoding: string, layout: CsvLayout, limits: ReadLimits, onProgress: (share: number) => void, options: ReadOptions,
): Promise<TableFileData> {
  const { first: firstBytes, max: maxBytes, overlap } = options.partBytes ?? PART_BYTES;
  const { delimiter, header, skippedLines, start: headerRows, unnamedFirst, width } = layout;
  const labels = nameColumns(header ?? Array.from({ length: width }, () => ''));
  const unnamed = labels.filter((_, index) => (header?.[index] ?? '').trim() === '');
  const columnCount = Math.min(labels.length, MAX_COLUMNS);
  const maxRows = Math.min(limits.rows, Math.floor(limits.values / columnCount));
  const format = { delimiter, encoding, width };
  const mark = await toBytes((await source.slice(0, 3)).bytes);
  const firstRow = encoding === 'utf-8' && mark[0] === 0xef && mark[1] === 0xbb && mark[2] === 0xbf ? 3 : 0;
  const contents = await decideColumns(source, new CsvBytes(format, columnCount), columnCount, firstRow, headerRows, maxRows);
  const table = new TableBuilder(contents.map((content, index) => new ColumnMerge(labels[index]!, content, delimiter === ';')), labels.slice(MAX_COLUMNS), options);
  const readers = openReaders(options, source.expectedSize);
  const idle: PartReader[] = [];
  const parts: RunningPart[] = [];
  const running = new Set<Promise<void>>();
  const track = (job: Promise<void>) => {
    const ends = job.finally(() => running.delete(ends));
    running.add(ends);
    // The race below hears only of the first error.
    ends.catch(() => undefined);
  };
  for (const reader of readers) track(reader.openCsv(format, columnCount).then(() => { idle.push(reader); }));
  const again: RunningPart[] = [];
  let [checked, next, start, skip, longRows, shortRows, isFull] = [0, 0, firstRow, headerRows, 0, 0, false];
  const getNotes = () => ({ longRows, shortRows, skippedLines, unnamed, unnamedFirst });
  const readPart = async (part: RunningPart, reader: PartReader) => {
    const { from, id, known, to } = part;
    const offset = known?.start ?? from - 1;
    const { bytes, isLast } = await source.slice(offset, to + overlap);
    part.reader = reader;
    part.report = await reader.readCsv({
      bytes, contents: contents.map((content, index) => (table.columns[index]!.isText ? { kind: 'text' } : content)),
      id, isLast, maxRows: known?.maxRows ?? Infinity, offset, skip: known?.skip ?? 0, start: known?.start ?? null, stop: to,
    });
    idle.push(reader);
  };
  while (!isFull) {
    // A part is right when it starts where the one before ends.
    for (let part = parts[checked]; !isFull && part?.report; part = parts[checked]) {
      const { report } = part;
      const room = maxRows - table.rowCount;
      if (report.start !== start || part.known?.skip !== skip && skip > 0 || report.rowCount > room) {
        void part.reader!.drop(part.id);
        part.report = null;
        part.known = { maxRows: room, skip, start };
        again.push(part);
        break;
      }
      ({ end: start, isFull, skip } = report);
      longRows += report.longRows;
      shortRows += report.shortRows;
      table.columns.forEach((column, index) => {
        column.add({ column: index, id: part!.id, reader: part!.reader!, rowCount: report.rowCount }, report.columns[index]!);
      });
      table.rowCount += report.rowCount;
      part.report = null;
      checked += 1;
      source.release(Math.min(start, part.to - 1));
      if (source.expectedSize !== null) onProgress(Math.min(1, start / source.expectedSize));
      // The last rows show with the result.
      if (!isFull && (source.size === null || start < source.size)) table.showRows(getNotes);
    }
    if (isFull) break;
    const isDone = source.size !== null && next >= source.size;
    if (isDone && checked === parts.length) break;
    let part = again.pop();
    if (part === undefined && !isDone && idle.length > 0) {
      const to = next + Math.min(maxBytes, firstBytes * 2 ** parts.length);
      part = { from: next, id: parts.length, known: next > 0 ? null : { maxRows, skip, start }, reader: null, report: null, to };
      parts.push(part);
      next = to;
    }
    const reader = part && idle.pop();
    if (part !== undefined && reader === undefined) again.push(part);
    if (part !== undefined && reader !== undefined) {
      track(readPart(part, reader));
    } else await Promise.race(running);
  }
  return table.finish(getNotes(), isFull ? null : table.rowCount);
}

const toBytes = async (bytes: Blob | Uint8Array) => (bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : bytes);

/** The first values decide what a column holds. */
async function decideColumns(
  source: ByteSource, csv: CsvBytes, columnCount: number, firstRow: number, headerRows: number, maxRows: number,
): Promise<readonly ColumnContent[]> {
  const known: string[][] = Array.from({ length: columnCount }, () => []);
  const isOpen = () => known.some((texts) => texts.length < SAMPLE_SIZE);
  const rows = Math.min(maxRows, MAX_SAMPLE_ROWS);
  let [start, skip, rowCount, size] = [firstRow, headerRows, 0, HEAD_BYTES];
  for (let isDone = false; !isDone && isOpen() && rowCount < rows;) {
    const { bytes, isLast } = await source.slice(start, start + size);
    csv.load(await toBytes(bytes));
    let at = 0;
    while (at < csv.length && isOpen() && rowCount < rows) {
      csv.skip(skip);
      const found = csv.findRows(at, csv.length, isLast, rows - rowCount);
      ({ end: at, skip } = found);
      rowCount += found.rowCount;
      known.forEach((texts, column) => { if (texts.length < SAMPLE_SIZE) texts.push(...csv.findKnown(column, SAMPLE_SIZE - texts.length)); });
      if (found.isCut) break;
    }
    isDone = isLast;
    // A row that is longer than the bytes needs more of them.
    size = at === 0 ? size * 2 : PART_BYTES.max;
    start += at;
  }
  return known.map(decideTexts);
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

/** Runs one job after the other in every reader. */
async function runJobs<Job>(readers: readonly PartReader[], jobs: readonly Job[], run: (job: Job, reader: PartReader) => Promise<void>): Promise<void> {
  const queue = jobs.values();
  await Promise.all(readers.map(async (reader) => { for (const job of queue) await run(job, reader); }));
}

async function readParquet(
  file: ParquetFile, limits: ReadLimits, onProgress: (share: number) => void, options: ReadOptions,
): Promise<TableFileData> {
  const { asyncBufferFromBlob, asyncBufferFromUrl, parquetMetadataAsync, parquetSchema } = await import('hyparquet');
  const metadata: FileMetaData = await parquetMetadataAsync(file instanceof Blob ? asyncBufferFromBlob(file) : await asyncBufferFromUrl(file));
  const fields = parquetSchema(metadata).children;
  const flat = fields.filter(({ children }) => children.length === 0).map(({ element }) => element.name);
  const names = flat.slice(0, MAX_COLUMNS);
  if (names.length === 0) throw new TableFileError('This file only has nested columns.');
  const totalRows = Number(metadata.num_rows);
  const maxRows = Math.min(totalRows, limits.rows, Math.floor(limits.values / names.length));
  const groups: { readonly end: number; readonly start: number }[] = [];
  let groupStart = 0;
  for (const { num_rows: count } of metadata.row_groups) {
    const end = Math.min(maxRows, groupStart + Number(count));
    if (end <= groupStart) break;
    groups.push({ end, start: groupStart });
    groupStart = end;
  }
  const skipped = [...fields.map(({ element }) => element.name).filter((name) => !flat.includes(name)), ...flat.slice(MAX_COLUMNS)];
  if (groups.length === 0) throw new TableFileError('This file has no rows.');
  const readers = openReaders(options, file instanceof Blob ? file.size : file.byteLength);
  await Promise.all(readers.map((reader) => reader.openParquet(file, metadata)));

  // By column and group.
  const found: { readonly reader: PartReader; readonly report: ColumnReport | null }[][] = names.map(() => []);
  const contents: ColumnContent[] = [];
  let table: TableBuilder | null = null;
  let [doneGroups, doneParts] = [0, 0];
  const read = async (column: number, first: number, count: number, reader: PartReader) => {
    const { content, reports } = await reader.readParquet({
      content: contents[column] ?? null,
      groups: groups.slice(first, first + count).map((group, index) => ({ ...group, id: (first + index) * names.length + column })), name: names[column]!,
    });
    contents[column] = content;
    reports.forEach((report, index) => { found[column]![first + index] = { reader, report }; });
    doneParts += reports.length;
    onProgress(doneParts / (names.length * groups.length));
  };
  const merge = () => {
    if (table === null) return;
    for (; doneGroups < groups.length && found.every((column) => column[doneGroups] !== undefined); doneGroups += 1) {
      const { end, start } = groups[doneGroups]!;
      table.columns.forEach((column, index) => {
        const { reader, report } = found[index]![doneGroups]!;
        column.add({ column: 0, id: doneGroups * names.length + index, reader, rowCount: end - start }, report);
      });
      table.rowCount = end;
      // The last rows show with the result.
      if (doneGroups + 1 < groups.length) table.showRows(() => NO_NOTES);
    }
  };
  await runJobs(readers, [...names.keys()], (column, reader) => read(column, 0, groups.length, reader));
  table = new TableBuilder(names.map((name, index) => new ColumnMerge(name, contents[index]!, false)), skipped, options);
  merge();
  const rest = groups.flatMap((_, group) => [...names.keys()].filter((column) => found[column]![group] === undefined).map((column) => ({ column, group })));
  await runJobs(readers, rest, async ({ column, group }, reader) => {
    await read(column, group, 1, reader);
    merge();
  });
  return table.finish(NO_NOTES, totalRows);
}

async function openUrl(url: URL): Promise<{ readonly size: number | null; readonly stream: ReadableStream<Uint8Array> }> {
  const response = await fetch(url).catch(() => {
    // The browser keeps the reason to itself.
    throw new TableFileError('This server does not answer, or does not let other websites read its files (CORS).');
  });
  if (!response.ok || response.body === null) {
    void response.body?.cancel();
    throw new TableFileError(response.status === 404 || response.status === 410 ? 'There is no file at this address.' : 'The server does not hand out this file.');
  }
  // The page around a file, or one that says that there is none.
  if (/^text\/html\b/iu.test(response.headers.get('content-type') ?? '')) {
    void response.body.cancel();
    throw new TableFileError('This is not a CSV or Parquet file.');
  }
  const length = Number(response.headers.get('content-length') ?? NaN);
  // A compressed answer has more bytes than its header says.
  return { size: length > 0 && !response.headers.has('content-encoding') ? length : null, stream: response.body };
}

/** The size of a file whose parts the server sends one by one, or null if it does not. */
async function findRanges(url: URL, size: number | null): Promise<number | null> {
  // Some servers refuse this question to other websites. The answer with the whole file is already on its way.
  const response = await fetch(url, { headers: { range: 'bytes=0-3' } }).catch(() => null);
  if (response === null) return null;
  await response.body?.cancel();
  return response.status !== 206 ? null : Number(/\/(\d+)$/u.exec(response.headers.get('content-range') ?? '')?.[1] ?? size ?? 0) || null;
}

/**
 * Reads a CSV or Parquet file into columns. Nothing of a file leaves the browser. A running response is read while it arrives,
 * and the address of a Parquet file with one request for each part.
 */
export async function readTableFile(
  input: TableInput, limits: ReadLimits, onProgress: (share: number) => void = () => undefined, options: ReadOptions = {},
): Promise<TableFileData> {
  const opened = input instanceof URL ? await openUrl(input) : { size: options.size ?? null, stream: input };
  const source = opened.stream instanceof Blob ? createBlobSource(opened.stream) : createStreamSource(opened.stream, opened.size);
  try {
    return await readSource(source, input, limits, onProgress, options);
  } finally {
    source.close();
  }
}

async function readSource(
  source: ByteSource, input: TableInput, limits: ReadLimits, onProgress: (share: number) => void, options: ReadOptions,
): Promise<TableFileData> {
  const magic = String.fromCharCode(...await toBytes((await source.slice(0, 4)).bytes));
  if (magic === '') throw new TableFileError('This file is empty.');
  if (magic === 'PK\u0003\u0004') throw new TableFileError('Save the spreadsheet as CSV first. This page opens CSV and Parquet files.');
  if (magic !== 'PAR1') return readCsv(source, limits, onProgress, options);
  const byteLength = input instanceof URL ? await findRanges(input, source.expectedSize) : null;
  if (byteLength === null) return readParquet(await source.toBlob(), limits, onProgress, options);
  source.close();
  return readParquet({ byteLength, url: (input as URL).href }, limits, onProgress, options);
}
