import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { getRowMaskChange, type RowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import {
  createNumberCounter, createRowCounter, createRowPainter, createRowRunner, MIN_KERNEL_ROWS,
  type KernelNumbers, type KernelResult, type RowCounter, type RowCounts, type RowKernel,
} from '../../plot-engine/core/rowKernels.js';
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
  const all = usesKernels && values.length >= MIN_KERNEL_ROWS ? yield* measureRows(values, { op: 'all' }) : null;
  if (all !== null) return toExtent(values, all, isWithin(all, min, max) ? all : (yield* measureRows(values, { max, min, op: 'range', values }))!);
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

/** The same as `measureNumbers` on other cores. Null when the page has to do it. */
export async function measureNumbersLater(values: NumberColumn, min: number, max: number): Promise<ColumnExtent | null> {
  const measure = async (rows: RowKernel) => (await createRowRunner({ arg: rows, op: 'measure', values })?.runLater(0, values.length))?.ranges[0] ?? null;
  const all = await measure({ op: 'all' });
  const inside = all === null || isWithin(all, min, max) ? all : await measure({ max, min, op: 'range', values });
  return all && inside && toExtent(values, all, inside);
}

type MeasuredRows = KernelResult['ranges'][number];

const isWithin = (all: MeasuredRows, min: number, max: number) => !(all.min < min || all.max > max);

const toExtent = ({ length }: NumberColumn, all: MeasuredRows, inside: MeasuredRows): ColumnExtent => ({
  invalidCount: length - all.finiteCount, max: inside.max, min: inside.min, outsideCount: all.finiteCount - inside.finiteCount,
});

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

function* measureRows(values: NumberColumn, rows: RowKernel): RowWork<MeasuredRows | null> {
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

/** Kernels need a multiple of 32 as the first row. The last one does not belong to it. */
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
  // For a few rows, nobody has to compile them.
  usesKernels &&= values.length >= MIN_KERNEL_ROWS;
  const numbers = usesKernels ? createNumberCounters(values, grid, rows) : null;
  if (numbers !== null) {
    const steps = splitRows(parts, numbers.all.usesThreads(ROWS_PER_JOB) ? ROWS_PER_JOB : ROWS_PER_NUMBER_COUNT);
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
  // Each step also adds all counts, so more of them need larger steps.
  const size = counter.usesThreads(ROWS_PER_JOB) ? ROWS_PER_JOB : Math.max(ROWS_PER_COUNT, cells.starts.length * (classCount || 1));
  let sums: RowCounts | null = null;
  for (const [first, end] of splitRows(parts, Math.ceil(size / 32) * 32)) {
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
    classes: colors?.classes ? { ...colors.classes.painting, codes: colors.classes.codes, count: classCount } : undefined,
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

/** The counts of all rows, from those of the first `rowCount` ones. */
export function* addRows(
  values: NumberColumn, grid: BinGrid, known: BinCounts, rowCount: number, rows: CountedRows, usesKernels: boolean,
): RowWork<BinCounts> {
  const classCount = rows.colors?.classes ? rows.colors.palette.length : 0;
  const middle = Math.min(values.length, Math.ceil(rowCount / 32) * 32);
  const added = [
    yield* countBins(values, grid, rows, false, [[rowCount, middle]]),
    yield* countBins(values, grid, rows, usesKernels && values.length - middle >= MIN_KERNEL_ROWS, [[middle, values.length]]),
  ];
  const sums = createCounts(grid, classCount, rows.marks !== null);
  for (const { counts, dropped, firstRows, firstValues, marked } of [known, ...added]) {
    // The new rows can have more colors.
    const size = counts.length / grid.binCount;
    for (let place = 0; place < counts.length; place += 1) {
      const to = Math.floor(place / size) * (classCount || 1) + place % size;
      sums.counts[to]! += counts[place]!;
      if (classCount > 0) setFirst(sums, to, firstValues[place]!, firstRows[place]!);
    }
    sums.dropped += dropped;
    marked?.forEach((count, bin) => { sums.marked![bin]! += count; });
  }
  return sums;
}

export function toKernel(mask: RowMask | null, rowCount: number): RowKernel {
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
  const steps = splitRows(parts, ROWS_PER_LOOP);
  const size = steps.reduce((most, [start, end]) => Math.max(most, end - start), 0);
  const block = new Float64Array(size);
  const places = new Int32Array(size);
  const classes = new Uint32Array(classCount > 0 ? size + 32 : 0);
  const [counts, marked] = [new Uint32Array(grid.binCount - OUTSIDE), new Uint32Array(grid.binCount - OUTSIDE)];
  for (const [start, end] of steps) {
    // The same loops for numbers of all kinds stay fast.
    block.set(values.subarray(start, end));
    findPlaces(block, grid, end - start, places);
    countPlaces(places, mask, null, start, end, counts);
    if (marks !== null) countPlaces(places, marks, mask, start, end, marked);
    if (classCount > 0) {
      const firstClass = start - start % 32;
      colors!.classes!.read(firstClass, classes.subarray(0, end - firstClass));
      for (let row = start; row < end; row += 1) {
        const bin = places[row - start]! + OUTSIDE;
        if (bin < 0 || !hasRow(mask, row)) continue;
        const place = bin * classCount + classes[row - firstClass]!;
        result.counts[place]! += 1;
        setFirst(result, place, block[row - start]!, row);
      }
    }
    yield;
  }
  if (classCount === 0) result.counts.set(counts.subarray(-OUTSIDE));
  result.marked?.set(marked.subarray(-OUTSIDE));
  result.dropped = counts[-1 - OUTSIDE]!;
  return result;
}

/** How far the result of `classifyValue` is from `OUTSIDE`, for the first values. */
function findPlaces(values: Float64Array, { binCount, firstBin, last, max, min, origin, size }: BinGrid, count: number, places: Int32Array): void {
  for (let index = 0; index < count; index += 1) {
    const value = values[index]!;
    const bin = value === last ? binCount - 1 : Math.floor((value - origin) / size) - firstBin;
    places[index] = !(value >= min && value <= max) ? 0 : bin >= 0 && bin < binCount ? bin - OUTSIDE : -1 - OUTSIDE;
  }
}

/** Marks the visible rows of some bins from `start` on, a multiple of 32, whose marks are zero and begin at the word `at`. */
export function markInLoops(
  values: NumberColumn, grid: BinGrid, bins: ReadonlySet<number>, mask: RowMask | null, start: number, end: number, marks: Uint32Array, at: number,
): void {
  const block = new Float64Array(Math.min(ROWS_PER_LOOP, end - start));
  const places = new Int32Array(block.length);
  const isMarked = Uint8Array.from({ length: grid.binCount - OUTSIDE }, (_, place) => Number(bins.has(place + OUTSIDE)));
  for (const [first, last] of splitRows([[start, end]], ROWS_PER_LOOP)) {
    block.set(values.subarray(first, last));
    findPlaces(block, grid, last - first, places);
    for (let row = first, word = at + (first - start) / 32; row < last; word += 1) {
      const next = Math.min(last, row + 32);
      let bits = 0;
      for (let bit = 0; row < next; row += 1, bit += 1) bits |= isMarked[places[row - first]!]! << bit;
      marks[word] = mask === null ? bits : bits & (mask[(row - 1) >>> 5] ?? 0);
    }
  }
}

/** Counts the rows that both masks have. Without branches, which would often be wrong. */
function countPlaces(places: Int32Array, mask: RowMask | null, other: RowMask | null, start: number, end: number, counts: Uint32Array): void {
  for (let row = start; row < end;) {
    const next = Math.min(end, row - row % 32 + 32);
    let bits = (mask === null ? -1 : mask[row >>> 5] ?? 0) & (other === null ? -1 : other[row >>> 5] ?? 0);
    bits >>>= row % 32;
    for (; row < next; row += 1, bits >>>= 1) counts[places[row - start]!]! += bits & 1;
  }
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
  yield;
  const counts = known.counts.slice();
  return { ...known, counts, dropped: known.dropped + (yield* addChange(values, grid, counts, change)), marked: null };
}

/** The same for the marked rows. */
export function* followMarks(
  values: NumberColumn, grid: BinGrid, known: Uint32Array, before: RowMask, marks: RowMask,
): RowWork<Uint32Array | null> {
  const change = getRowMaskChange(before, marks);
  if (change === null) return null;
  yield;
  const counts = known.slice();
  yield* addChange(values, grid, counts, change);
  return counts;
}

/** Returns how many rows more have no bin. */
function* addChange(values: NumberColumn, grid: BinGrid, counts: Uint32Array, change: RowMaskChange): RowWork<number> {
  const block = new Float64Array(1024);
  let dropped = 0;
  for (const [side, step] of [['added', 1], ['removed', -1]] as const) {
    const rows = change[side];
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
  from = 0, to = values.length,
): void {
  const block = new Int32Array(Math.min(to - from, ROWS_PER_LOOP));
  const found = new Uint32Array(block.buffer);
  const cells = createBinCells(grid, values);
  if (cells === null) block.fill(-1);
  const painter = usesKernels && cells && values.length >= MIN_KERNEL_ROWS ? createRowPainter({ base: 0, paints: [{ cells, first: 0, op: 'cells', rows: { op: 'all' } }] }) : null;
  const bins = cells?.bins.map((bin) => Math.max(-1, bin));
  for (let start = from; start < to; start += block.length) {
    const count = Math.min(block.length, to - start);
    if (painter !== null) {
      painter.paint(start, start + count, found, 0);
      for (let index = 0; index < count; index += 1) block[index] = bins![block[index]!]!;
    } else if (cells !== null) {
      for (let index = 0; index < count; index += 1) block[index] = Math.max(-1, classifyValue(grid, values[start + index]!));
    }
    onBins(count === block.length ? block : block.subarray(0, count), start);
  }
}
