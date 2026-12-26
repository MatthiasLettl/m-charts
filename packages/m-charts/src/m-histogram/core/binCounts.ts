import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { getRowMaskChange, type RowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import {
  createNumberCounter, createRowCounter, createRowPainter, createRowRunner, type KernelNumbers, type KernelResult, type RowCounter, type RowCounts, type RowKernel,
} from '../../plot-engine/core/rowKernels.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { classifyValue, createBinCells, isCompact, isNumberGrid, OUTSIDE, type BinCells, type BinGrid } from './binGrid.js';
import type { RowColors } from './colorClasses.js';

export type NumberColumn = KernelNumbers;

/** Rows of one step, a multiple of those of a kernel. They take about a millisecond. */
const ROWS_PER_COUNT = 1 << 20;
/** The same for all cores together. */
const ROWS_PER_JOB = 1 << 24;
/** The same for each number on its own, as every step also adds all of these counts. */
const ROWS_PER_NUMBER_COUNT = 1 << 23;
/** The same for the loops without a kernel. */
const ROWS_PER_LOOP = 1 << 16;

/** Which rows to count. */
export interface CountedRows {
  readonly colors: RowColors | null;
  /** Rows to count once more. The others that `mask` hides do not count here either. */
  readonly marks: RowMask | null;
  readonly mask: RowMask | null;
}

export interface BinCounts {
  /** All classes of colors of a bin, one bin after the other. One number for each bin without colors. */
  readonly counts: Uint32Array;
  /** Visible rows without a bin. */
  readonly dropped: number;
  /** First row with the smallest value of each class in each bin. Empty without colors. */
  readonly firstRows: Uint32Array;
  readonly firstValues: Float64Array;
  /** Null without marks. */
  readonly marked: Uint32Array | null;
}

export interface ColumnExtent {
  /** Rows without a finite number. */
  readonly invalidCount: number;
  readonly max: number;
  readonly min: number;
  readonly outsideCount: number;
}

export function hasRow(mask: RowMask | null, row: number): boolean {
  return mask === null || (mask[row >>> 5]! & (1 << (row & 31))) !== 0;
}

/** Covers the values from `min` to `max`. */
export function* measureNumbers(values: NumberColumn, min: number, max: number, usesKernels: boolean): RowWork<ColumnExtent> {
  const all = usesKernels ? yield* measureRows(values, { op: 'all' }) : null;
  if (all !== null) {
    const isInside = !(all.min < min || all.max > max);
    const inside = isInside ? all : (yield* measureRows(values, { max, min, op: 'range', values }))!;
    return {
      invalidCount: values.length - all.finiteCount, max: inside.max, min: inside.min, outsideCount: all.finiteCount - inside.finiteCount,
    };
  }
  let [invalidCount, high, low, outsideCount] = [0, -Infinity, Infinity, 0];
  for (let row = 0; row < values.length; row += 1) {
    const value = values[row]!;
    if (value >= min && value <= max) {
      if (value < low) low = value;
      if (value > high) high = value;
    } else if (Number.isFinite(value)) outsideCount += 1;
    else invalidCount += 1;
    if ((row + 1) % ROWS_PER_COUNT === 0) yield;
  }
  return { invalidCount, max: high, min: low, outsideCount };
}

/** Measures all rows on other cores. Null when the page has to do it. */
export async function measureNumbersLater(values: NumberColumn): Promise<ColumnExtent | null> {
  const extent = (await createRowRunner({ arg: { op: 'all' }, op: 'measure', values })?.runLater(0, values.length))?.ranges[0];
  return extent ? { invalidCount: values.length - extent.finiteCount, max: extent.max, min: extent.min, outsideCount: 0 } : null;
}

/** The same as `measureNumbers`, from the counts of `createNumberGrid`. */
export function measureCounts(counts: Uint32Array, { min: first }: BinGrid, min: number, max: number): ColumnExtent {
  let [high, low, outsideCount] = [-Infinity, Infinity, 0];
  counts.forEach((count, index) => {
    const value = first + index;
    if (count === 0) return;
    if (value < min || value > max) {
      outsideCount += count;
      return;
    }
    low = Math.min(low, value);
    high = value;
  });
  return { invalidCount: 0, max: high, min: low, outsideCount };
}

function* measureRows(values: NumberColumn, rows: RowKernel): RowWork<KernelResult['ranges'][number] | null> {
  const runner = createRowRunner({ arg: rows, op: 'measure', values });
  if (runner === null) return null;
  const result = { finiteCount: 0, max: -Infinity, min: Infinity };
  for (const [first, end] of splitRows([[0, values.length]], ROWS_PER_COUNT)) {
    const { finiteCount, max, min } = runner.run(first, end).ranges[0]!;
    result.finiteCount += finiteCount;
    result.max = Math.max(result.max, max);
    result.min = Math.min(result.min, min);
    yield;
  }
  return result;
}

/** The rows from a multiple of 32 on. The last one does not belong to it. */
export type RowPart = readonly [first: number, end: number];

function splitRows(parts: readonly RowPart[], size: number): RowPart[] {
  return parts.flatMap(([first, end]) => Array.from(
    { length: Math.ceil((end - first) / size) }, (_, index): RowPart => [first + index * size, Math.min(end, first + (index + 1) * size)],
  ));
}

/** Counts the rows of all bins, or only those in some parts of the column. */
export function* countBins(
  values: NumberColumn, grid: BinGrid, rows: CountedRows, usesKernels: boolean, parts: readonly RowPart[] = [[0, values.length]],
): RowWork<BinCounts> {
  const classCount = rows.colors?.classes ? rows.colors.palette.length : 0;
  const numbers = usesKernels ? createNumberCounters(values, grid, rows) : null;
  const steps = splitRows(parts, hasThreads([values]) ? ROWS_PER_JOB : numbers === null ? ROWS_PER_COUNT : ROWS_PER_NUMBER_COUNT);
  if (numbers !== null) {
    const [counts, marked] = [createCounts(grid, 0, false).counts, rows.marks && createCounts(grid, 0, false).counts];
    for (const [first, end] of steps) {
      numbers.all.count(first, end).forEach((count, bin) => { counts[bin]! += count; });
      numbers.marked?.count(first, end).forEach((count, bin) => { marked![bin]! += count; });
      yield;
    }
    return { ...createCounts(grid, 0, false), counts, marked };
  }
  const cells = createBinCells(grid, values);
  if (cells === null) return createCounts(grid, classCount, rows.marks !== null);
  const counter = usesKernels ? createCellCounter(values, cells, rows, classCount) : null;
  if (counter === null) return yield* countInLoops(values, grid, rows, classCount, parts);
  let sums: RowCounts | null = null;
  for (const [first, end] of steps) {
    const part = counter.count(first, end);
    if (sums === null) sums = part;
    else addCounts(sums, part);
    yield;
  }
  return sums === null ? createCounts(grid, classCount, rows.marks !== null) : collectCells(sums, cells, grid, classCount);
}

/** Counts all rows on other cores, while the page does something else. Null when it has none, or none for this. */
export async function countBinsLater(values: NumberColumn, grid: BinGrid, rows: CountedRows): Promise<BinCounts | null> {
  const classCount = rows.colors?.classes ? rows.colors.palette.length : 0;
  const numbers = createNumberCounters(values, grid, rows);
  if (numbers !== null) {
    const counts = await numbers.all.countLater(0, values.length);
    const marked = counts && numbers.marked && await numbers.marked.countLater(0, values.length);
    if (!counts || (numbers.marked && !marked)) return null;
    return { ...createCounts(grid, 0, false), counts: new Uint32Array(counts.buffer), marked: marked && new Uint32Array(marked.buffer) };
  }
  const cells = createBinCells(grid, values);
  if (cells === null) return createCounts(grid, classCount, rows.marks !== null);
  const counts = await createCellCounter(values, cells, rows, classCount)?.countLater(0, values.length);
  return counts ? collectCells(counts, cells, grid, classCount) : null;
}

function createCellCounter(values: NumberColumn, cells: BinCells, { colors, marks, mask }: CountedRows, classCount: number): RowCounter | null {
  return createRowCounter({
    cells,
    classes: colors?.classes ? { ...colors.classes.painting, count: classCount } : undefined,
    marked: marks === null ? undefined : toKernel(marks, values.length),
    rows: toKernel(mask, values.length),
  });
}

/** Null unless every number has a bin of its own. */
function createNumberCounters(values: NumberColumn, grid: BinGrid, { colors, marks, mask }: CountedRows) {
  if (!isCompact(values) || !isNumberGrid(values, grid) || colors?.classes) return null;
  const shown = toKernel(mask, values.length);
  const all = createNumberCounter({ counted: values, rows: shown });
  const marked = marks && createNumberCounter({ counted: values, rows: { args: [shown, toKernel(marks, values.length)], op: 'and' } });
  return all && (marks === null || marked !== null) ? { all, marked } : null;
}

/** The counts of a grid from those of `createNumberGrid`. */
export function sumNumbers(numbers: BinCounts, { min }: BinGrid, grid: BinGrid, classCount: number): BinCounts {
  const { firstRows, firstValues } = numbers;
  const bins = Int32Array.from({ length: numbers.counts.length / (classCount || 1) }, (_, index) => classifyValue(grid, min + index));
  return collectBins({ counts: numbers.counts, firstRows, firstValues, marked: numbers.marked }, bins, 0, grid, classCount);
}

function toKernel(mask: RowMask | null, rowCount: number): RowKernel {
  return mask === null ? { op: 'all' } : { mask: fillMask(mask, rowCount), op: 'mask' };
}

/** Rows past a short mask are hidden. */
export function fillMask(mask: RowMask, rowCount: number): RowMask {
  const length = Math.ceil(rowCount / 32);
  if (mask.length >= length) return mask;
  const whole = new Uint32Array(length);
  whole.set(mask);
  return whole;
}

function addCounts(sums: RowCounts, part: RowCounts): void {
  for (let cell = 0; cell < sums.marked.length; cell += 1) sums.marked[cell]! += part.marked[cell]!;
  for (let place = 0; place < sums.counts.length; place += 1) sums.counts[place]! += part.counts[place]!;
  for (let place = 0; place < sums.firstRows.length; place += 1) {
    // Later rows only win with a smaller value.
    if (part.firstValues[place]! < sums.firstValues[place]!) {
      sums.firstValues[place] = part.firstValues[place]!;
      sums.firstRows[place] = part.firstRows[place]!;
    }
  }
}

type WritableCounts = { -readonly [Key in keyof BinCounts]: BinCounts[Key] };

export function createCounts({ binCount }: BinGrid, classCount: number, hasMarks: boolean): WritableCounts {
  return {
    counts: new Uint32Array(binCount * (classCount || 1)), dropped: 0,
    firstRows: new Uint32Array(binCount * classCount), firstValues: new Float64Array(binCount * classCount).fill(Infinity),
    marked: hasMarks ? new Uint32Array(binCount) : null,
  };
}

/** The counts of the bins from those of the cells. */
export function collectCells(counts: RowCounts, { bins }: BinCells, grid: BinGrid, classCount: number): BinCounts {
  // Cell zero has the rows outside of all cells.
  return collectBins({ ...counts, marked: counts.marked.length > 0 ? counts.marked : null }, bins, 1, grid, classCount);
}

function collectBins(
  { counts, firstRows, firstValues, marked }: Pick<BinCounts, 'counts' | 'firstRows' | 'firstValues' | 'marked'>, bins: Int32Array, firstCell: number,
  grid: BinGrid, classCount: number,
): BinCounts {
  const result = createCounts(grid, classCount, marked !== null);
  const size = classCount || 1;
  for (let cell = firstCell; cell < bins.length; cell += 1) {
    const bin = bins[cell]!;
    if (result.marked !== null && bin >= 0) result.marked[bin]! += marked![cell]!;
    for (let index = 0; index < size; index += 1) {
      const from = cell * size + index;
      const count = counts[from]!;
      if (count === 0 || bin === OUTSIDE) continue;
      if (bin < 0) {
        result.dropped += count;
        continue;
      }
      const to = bin * size + index;
      result.counts[to]! += count;
      if (classCount > 0) setFirst(result, to, firstValues[from]!, firstRows[from]!);
    }
  }
  return result;
}

/** Colors stack in the order of their first value. */
function setFirst({ firstRows, firstValues }: BinCounts, place: number, value: number, row: number): void {
  const first = firstValues[place]!;
  if (value < first || (value === first && row < firstRows[place]!)) {
    firstValues[place] = value;
    firstRows[place] = row;
  }
}

function* countInLoops(
  values: NumberColumn, grid: BinGrid, { colors, marks, mask }: CountedRows, classCount: number, parts: readonly RowPart[],
): RowWork<BinCounts> {
  const result = createCounts(grid, classCount, marks !== null);
  const classes = new Uint32Array(classCount > 0 ? ROWS_PER_LOOP : 0);
  for (const [start, end] of splitRows(parts, ROWS_PER_LOOP)) {
    if (classCount > 0) colors!.classes!.read(start, classes.subarray(0, end - start));
    for (let row = start; row < end; row += 1) {
      if (!hasRow(mask, row)) continue;
      const value = values[row]!;
      const bin = classifyValue(grid, value);
      if (bin < 0) {
        if (bin !== OUTSIDE) result.dropped += 1;
        continue;
      }
      if (marks !== null && hasRow(marks, row)) result.marked![bin]! += 1;
      if (classCount === 0) {
        result.counts[bin]! += 1;
        continue;
      }
      const place = bin * classCount + classes[row - start]!;
      result.counts[place]! += 1;
      setFirst(result, place, value, row);
    }
    yield;
  }
  return result;
}

/** Counts of the rows up to `rowCount`. */
export interface KnownCounts {
  readonly counted: BinCounts;
  readonly rowCount: number;
  readonly rows: CountedRows;
}

/** Whether counts of earlier rows count for these, which only have more of them. */
export function continuesCounts({ rows }: KnownCounts, { colors, mask }: Pick<CountedRows, 'colors' | 'mask'>): boolean {
  // Without classes, nobody knows the first row of a color.
  return continues(mask, rows.mask) && continues(colors, rows.colors) && (!colors?.classes || !!rows.colors?.classes);
}

/** Counts only the rows after the known ones, or returns null when those before have changed. Without marks if these do not continue. */
export function* addRows(
  values: NumberColumn, grid: BinGrid, known: KnownCounts, rows: CountedRows, usesKernels: boolean,
): RowWork<BinCounts | null> {
  if (!continuesCounts(known, rows)) return null;
  const { colors, marks, mask } = rows;
  const added: CountedRows = { colors, marks: known.rows.marks !== null && continues(marks, known.rows.marks) ? marks : null, mask };
  const classCount = colors?.classes ? colors.palette.length : 0;
  // Kernels start at a whole word of a mask.
  const start = Math.min(values.length, Math.ceil(known.rowCount / 32) * 32);
  const first = yield* countInLoops(values, grid, added, classCount, [[known.rowCount, start]]);
  const rest = yield* countBins(values, grid, added, usesKernels, [[start, values.length]]);
  const knownCount = known.rows.colors?.classes ? known.rows.colors.palette.length : 0;
  return addToCounts(addToCounts(rest, first, classCount, classCount), known.counted, knownCount, classCount);
}

/** Later rows can have more classes. */
function addToCounts(sums: BinCounts, part: BinCounts, partClassCount: number, classCount: number): BinCounts {
  const [partSize, size] = [partClassCount || 1, classCount || 1];
  part.counts.forEach((count, from) => {
    if (count === 0) return;
    const to = Math.floor(from / partSize) * size + from % partSize;
    sums.counts[to]! += count;
    if (classCount > 0) setFirst(sums, to, part.firstValues[from]!, part.firstRows[from]!);
  });
  sums.marked?.forEach((count, bin) => { sums.marked![bin] = count + part.marked![bin]!; });
  return { ...sums, dropped: sums.dropped + part.dropped };
}

/**
 * The counts after a change of the visible rows, from the last ones. Null when
 * a new count is as fast, or when nobody knows the next row of a color without it.
 */
export function* followCounts(
  values: NumberColumn, grid: BinGrid, known: BinCounts, before: CountedRows, { colors, mask }: CountedRows,
): RowWork<BinCounts | null> {
  // Finding the class of single rows takes more than a count of all of them.
  if (before.colors?.classes || colors?.classes || before.mask === null || mask === null) return null;
  const change = getRowMaskChange(before.mask, mask);
  if (change === null) return null;
  const counts = known.counts.slice();
  return { ...known, counts, dropped: known.dropped + (yield* addChange(values, grid, counts, change)), marked: null };
}

/** The same for the marked rows. */
export function* followMarks(
  values: NumberColumn, grid: BinGrid, known: Uint32Array, before: RowMask, marks: RowMask,
): RowWork<Uint32Array | null> {
  const change = getRowMaskChange(before, marks);
  if (change === null) return null;
  const counts = known.slice();
  yield* addChange(values, grid, counts, change);
  return counts;
}

/** Returns how many rows more have no bin. */
function* addChange(values: NumberColumn, grid: BinGrid, counts: Uint32Array, { added, removed }: RowMaskChange): RowWork<number> {
  const block = new Float64Array(1024);
  let dropped = 0;
  for (const [rows, step] of [[added, 1], [removed, -1]] as const) {
    // First all reads from all over the column, so that they overlap.
    for (let start = 0; start < rows.length; start += block.length) {
      const count = Math.min(block.length, rows.length - start);
      for (let index = 0; index < count; index += 1) block[index] = values[rows[start + index]!]!;
      for (let index = 0; index < count; index += 1) {
        const bin = classifyValue(grid, block[index]!);
        if (bin >= 0) counts[bin]! += step;
        else if (bin !== OUTSIDE) dropped += step;
      }
      if (start % ROWS_PER_LOOP === 0) yield;
    }
  }
  return dropped;
}

/** Reports the bins of one block of rows after the other, or -1 for a row without one. The array is reused. */
export function assignBins(
  values: NumberColumn, grid: BinGrid, usesKernels: boolean, onBins: (bins: Int32Array, firstRow: number) => void,
): void {
  const block = new Int32Array(Math.min(values.length, ROWS_PER_LOOP));
  const found = new Uint32Array(block.buffer);
  const cells = createBinCells(grid, values);
  if (cells === null) block.fill(-1);
  const painter = usesKernels && cells ? createRowPainter({ base: 0, paints: [{ cells, first: 0, op: 'cells', rows: { op: 'all' } }] }) : null;
  const bins = cells?.bins.map((bin) => Math.max(-1, bin));
  for (let start = 0; start < values.length; start += block.length) {
    const count = Math.min(block.length, values.length - start);
    if (painter !== null) {
      painter.paint(start, start + count, found, 0);
      for (let index = 0; index < count; index += 1) block[index] = bins![block[index]!]!;
    } else if (cells !== null) {
      for (let index = 0; index < count; index += 1) block[index] = Math.max(-1, classifyValue(grid, values[start + index]!));
    }
    onBins(count === block.length ? block : block.subarray(0, count), start);
  }
}
