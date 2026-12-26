import { getCombinedRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { getNext } from '../../plot-engine/core/numberSteps.js';
import { createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import {
  addRows, assignBins, countBins, followCounts, followMarks, hasRow, type BinCounts, type CountedRows, type NumberColumn, type RowPart,
} from './binCounts.js';
import { classifyValue, createBinCells, type BinGrid } from './binGrid.js';
import type { RowColors } from './colorClasses.js';
import { SelectedRows } from './selectedRows.js';
import type { HistogramColorStackSegment } from './types.js';

/** Rows of one step, a multiple of those of a kernel. */
const ROWS_PER_MARK = 1 << 20;
/** A sample takes about a millisecond. Many parts find values that are only in some places. */
const SAMPLE_PARTS = 64;
const ROWS_PER_SAMPLE_PART = 1 << 14;

/** Colors by row number, for charts with too many colors to count them. */
export type ReadColor = (row: number) => number;

/** Which rows of the bins to count, see `CountedRows`. */
export interface BinRequest {
  readonly colors: ReadColor | RowColors | null;
  readonly marks: RowMask | SelectedRows | null;
  readonly mask: RowMask | null;
}

/** How to count. All bins of a chart share it, and it can change later. */
export interface CountMeans {
  /** WebAssembly gives the same counts. Without it, plain loops count. */
  readonly usesKernels: boolean;
  readonly elsewhere?: CountElsewhere;
  /** Finishes with the last count that somebody waits for. */
  last?: Promise<unknown>;
  isDisposed?: boolean;
}

/** With so many rows, counting them takes a good part of a frame. */
export const MIN_ROWS_TO_WAIT = 1 << 22;

/** Counts on the graphics card. */
export interface CountElsewhere {
  /** The columns that a chart shows from now on. */
  prepare(columns: readonly NumberColumn[]): void;
  /** Null when it cannot, or not yet. */
  count(values: NumberColumn, grid: BinGrid, rows: CountedRows): Promise<BinCounts | null>;
}

export interface CountedBins {
  readonly counts: Uint32Array;
  /** Visible rows without a bin. */
  readonly dropped: number;
  /** Null without marks. */
  readonly marked: Uint32Array | null;
  /** Null without colors. */
  readonly stacks: readonly (readonly HistogramColorStackSegment[])[] | null;
}

export interface ReadOptions {
  /** By value, and by row for the same value. Otherwise by row. */
  readonly isOrdered: boolean;
  readonly limit: number;
}

/** Counts that can still be missing. Who needs them at once reads them, a chart can let them arrive. */
export class BinCounting {
  private counted: CountedBins | null = null;
  private finishedAt = 0;
  private startedAt = 0;
  private hasTurn = false;

  constructor(
    private readonly work: RowWork<CountedBins>, private readonly means: CountMeans,
    private readonly countElsewhere: () => Promise<CountedBins | null>,
  ) {}

  get isDone(): boolean {
    return this.counted !== null;
  }

  /** Whether the counts are there or on their way. */
  get isStarted(): boolean {
    return this.isDone || this.hasTurn;
  }

  /** Time from the first need of the counts until they were there. */
  get durationMs(): number {
    return this.finishedAt - this.startedAt;
  }

  read(): CountedBins {
    return runNow(this.count());
  }

  /**
   * One count after the other, without those that nobody needs any more by
   * then. One that has started is finished in any case: during a long gesture,
   * the next estimates come from it. False when `isCurrent` is false in the end.
   */
  async wait(isCurrent: () => boolean): Promise<boolean> {
    this.startedAt ||= performance.now();
    const turn = (async () => {
      await this.means.last;
      if (this.isDone || !isCurrent()) return;
      this.hasTurn = true;
      const counted = await this.countElsewhere().catch(() => null);
      if (counted) this.finish(counted);
      else await runInSlices(this.count(), () => !this.means.isDisposed);
    })();
    this.means.last = turn.catch(() => undefined);
    await turn;
    return this.isDone && isCurrent();
  }

  private *count(): RowWork<CountedBins> {
    this.startedAt ||= performance.now();
    while (this.counted === null) {
      const step = this.work.next();
      if (step.done) this.finish(step.value);
      else yield;
    }
    return this.counted;
  }

  private finish(counted: CountedBins): void {
    if (this.counted !== null) return;
    this.counted = counted;
    this.finishedAt = performance.now();
  }
}

interface KnownCounts {
  readonly counted: BinCounts;
  /** Those of the request. */
  readonly marks: BinRequest['marks'];
  readonly rowCount: number;
  readonly rows: CountedRows;
}

/** The rows in the bins of one subplot, whichever rows are hidden or marked. */
export class BinRows {
  /** The same bins with only the first rows, until these are counted. */
  private earlier: BinRows | null = null;
  private known: KnownCounts | null = null;

  /** A chart that shows the counts also needs what `measure` finds out. */
  constructor(
    readonly values: NumberColumn, readonly grid: BinGrid, private readonly means: CountMeans,
    private readonly measure: () => RowWork<unknown> = function* () {},
  ) {}

  /** Goes on from the counts of the same bins with the first rows of the same column. */
  extend(earlier: BinRows): void {
    this.earlier = earlier;
  }

  /** Rows that a count has to look at. */
  countOpenRows(request: BinRequest): number {
    return this.values.length - (this.findEarlier(request)?.rowCount ?? 0);
  }

  count(request: BinRequest): BinCounting {
    const counting = new BinCounting(this.findCounts(request), this.means, async () => {
      const { elsewhere } = this.means;
      if (elsewhere === undefined || typeof request.colors === 'function' || this.countOpenRows(request) < MIN_ROWS_TO_WAIT) return null;
      const rows = (await runInSlices(this.prepare(request), () => true))!;
      const counted = await elsewhere.count(this.values, this.grid, rows);
      return counted && this.finish(request, rows, counted);
    });
    // Then there is nothing to count.
    if (this.hasCounts(request) && (request.marks === null || request.marks === this.known!.rows.marks || this.isWhole(request))) counting.read();
    return counting;
  }

  private *prepare(request: BinRequest): RowWork<CountedRows> {
    yield* this.measure();
    return yield* findRows(request);
  }

  /** The first rows, if they are counted for the same request. */
  private findEarlier({ colors, marks, mask }: BinRequest): KnownCounts | null {
    let { earlier } = this;
    // The rows of a stream can arrive faster than those before them are counted.
    while (earlier !== null && earlier.known === null) earlier = earlier.earlier;
    const known = earlier?.known;
    const isSame = known && this.known === null && typeof colors !== 'function' && continues(mask, known.rows.mask) &&
      continues(marks, known.marks) && continues(colors?.classes ?? null, known.rows.colors?.classes ?? null);
    return isSame ? known : null;
  }

  private hasCounts({ colors, mask }: BinRequest): boolean {
    return this.known !== null && this.known.rows.mask === mask &&
      (this.known.rows.colors?.classes ?? null) === (typeof colors === 'function' ? null : colors?.classes ?? null);
  }

  /** Whether the marks are all visible rows of some bins. */
  private isWhole({ marks, mask }: BinRequest): boolean {
    return marks instanceof SelectedRows && marks.source?.owner === this && marks.source.mask === mask;
  }

  /** Counts only what has changed since the last time. */
  private *findCounts(request: BinRequest): RowWork<CountedBins> {
    const { grid, means: { usesKernels }, values } = this;
    if (this.hasCounts(request) && this.isWhole(request)) {
      const { counted, rows } = this.known!;
      const { bins } = (request.marks as SelectedRows).source!;
      const marked = sumClasses(counted, rows.colors, grid.binCount).map((count, bin) => bins.has(bin) ? count : 0);
      return this.finish(request, { ...rows, marks: null }, { ...counted, marked });
    }
    const rows = yield* this.prepare(request);
    const earlier = this.findEarlier(request);
    if (earlier !== null) {
      return this.finish(request, rows, yield* addRows(values, grid, earlier.counted, earlier.rowCount, rows, usesKernels));
    }
    const { known } = this;
    const isSame = this.hasCounts(request);
    const counted = known === null ? null : isSame ? known.counted : yield* followCounts(values, grid, known.counted, known.rows, rows);
    if (counted === null) return this.finish(request, rows, yield* countBins(values, grid, rows, usesKernels));
    if (rows.marks === null) return this.finish(request, rows, { ...counted, marked: null });
    if (isSame && known!.rows.marks === rows.marks) return this.finish(request, rows, counted);
    const marked = known!.rows.marks && (yield* followMarks(values, grid, known!.counted.marked!, known!.rows.marks, rows.marks));
    return this.finish(request, rows, {
      ...counted, marked: marked ?? (yield* countBins(values, grid, { colors: null, marks: null, mask: rows.marks }, usesKernels)).counts,
    });
  }

  private finish(request: BinRequest, rows: CountedRows, counted: BinCounts): CountedBins {
    this.known = { counted, marks: request.marks, rowCount: this.values.length, rows };
    this.earlier = null;
    return this.sumRows(request, rows, counted);
  }

  /** Counts a few rows from all over a long column. Each of them stands for `rowsPerSample` rows. */
  sample({ colors, marks, mask }: BinRequest): { readonly counted: CountedBins; readonly rowsPerSample: number } {
    const { grid, means: { usesKernels }, values } = this;
    const step = Math.floor(values.length / SAMPLE_PARTS / 32) * 32;
    const parts = Array.from({ length: SAMPLE_PARTS }, (_, part): RowPart => [part * step, part * step + ROWS_PER_SAMPLE_PART]);
    const rows = { colors: typeof colors === 'function' ? null : colors, marks: marks instanceof SelectedRows ? null : marks, mask };
    return {
      counted: this.sumRows(rows, rows, runNow(countBins(values, grid, rows, usesKernels, parts))),
      rowsPerSample: values.length / (SAMPLE_PARTS * ROWS_PER_SAMPLE_PART),
    };
  }

  private sumRows({ colors, mask }: BinRequest, rows: CountedRows, counted: BinCounts): CountedBins {
    return {
      counts: sumClasses(counted, rows.colors, this.grid.binCount),
      dropped: counted.dropped,
      marked: counted.marked,
      stacks: typeof colors === 'function' ? this.stackRows(mask, colors) : colors && stackColors(counted, colors, this.grid.binCount),
    };
  }

  /** The bin of a row, or -1. */
  findBin(row: number): number {
    return Math.max(-1, classifyValue(this.grid, this.values[row]!));
  }

  /** All rows of some bins that the mask shows. They are only looked up when something needs them. */
  select(bins: ReadonlySet<number>, mask: RowMask | null, count: number): SelectedRows {
    return SelectedRows.fromBins(count, this.mark(bins, mask), { bins, mask, owner: this });
  }

  private *mark(bins: ReadonlySet<number>, mask: RowMask | null): RowWork<RowMask> {
    const { values } = this;
    const rows = new Uint32Array(Math.ceil(values.length / 32));
    const cells = createBinCells(this.grid, values);
    if (cells === null) return rows;
    const ranges: RowKernel[] = [];
    for (let cell = 1; cell < cells.bins.length; cell += 1) {
      if (!bins.has(cells.bins[cell]!)) continue;
      const min = cells.starts[cell - 1]!;
      while (bins.has(cells.bins[cell + 1] ?? -1)) cell += 1;
      ranges.push({ max: getPrevious(cells.starts[cell]!), min, op: 'range', values });
    }
    const all: RowKernel = { args: [...(mask === null ? [] : [{ mask, op: 'mask' } as const]), { args: ranges, op: 'or' }], op: 'and' };
    const isWhole = mask === null || mask.length >= rows.length;
    const runner = this.means.usesKernels && isWhole ? createRowRunner(all) : null;
    for (let start = 0; start < values.length; start += ROWS_PER_MARK) {
      const end = Math.min(values.length, start + ROWS_PER_MARK);
      if (runner !== null) runner.run(start, end, rows);
      else for (let row = start; row < end; row += 1) if (hasRow(mask, row) && bins.has(this.findBin(row))) rows[row >>> 5]! |= 1 << (row & 31);
      yield;
    }
    return rows;
  }

  /** Rows of a bin that the mask shows. */
  read(bin: number, mask: RowMask | null, { isOrdered, limit }: ReadOptions): Uint32Array {
    const rows = rowMaskToIndices(runNow(this.mark(new Set([bin]), mask)));
    if (!isOrdered) return rows.length > limit ? rows.slice(0, limit) : rows;
    return limit * 32 < rows.length ? findFirstRows(rows, this.values, limit) : sortRows(rows, this.values).slice(0, limit);
  }

  /** Rows of all bins, one bin after the other. */
  readAll(mask: RowMask | null, counts: ArrayLike<number>): Uint32Array {
    const next = new Uint32Array(counts.length + 1);
    for (let bin = 0; bin < counts.length; bin += 1) next[bin + 1] = next[bin]! + counts[bin]!;
    const starts = next.slice();
    const result = new Uint32Array(starts[counts.length]!);
    assignBins(this.values, this.grid, this.means.usesKernels, (bins, firstRow) => {
      for (let index = 0; index < bins.length; index += 1) {
        const bin = bins[index]!;
        if (bin >= 0 && hasRow(mask, firstRow + index)) result[next[bin]!++] = firstRow + index;
      }
    });
    for (let bin = 0; bin < counts.length; bin += 1) sortRows(result.subarray(starts[bin], starts[bin + 1]), this.values);
    return result;
  }

  /** Visible rows with this value. */
  countValue(value: number, mask: RowMask | null): number {
    const grid = { ...this.grid, binCount: 1, last: value, max: value, min: value };
    return runNow(countBins(this.values, grid, { colors: null, marks: null, mask }, this.means.usesKernels)).counts[0]!;
  }

  private stackRows(mask: RowMask | null, readColor: ReadColor): readonly HistogramColorStackSegment[][] {
    const { values } = this;
    const stacks = Array.from({ length: this.grid.binCount }, () => new Map<number, ColorCount>());
    assignBins(values, this.grid, this.means.usesKernels, (bins, firstRow) => {
      for (let index = 0; index < bins.length; index += 1) {
        const row = firstRow + index;
        if (bins[index]! < 0 || !hasRow(mask, row)) continue;
        const color = readColor(row);
        const stack = stacks[bins[index]!]!;
        const known = stack.get(color);
        if (known === undefined) stack.set(color, { count: 1, row, value: values[row]! });
        else {
          known.count += 1;
          // Rows ascend, so only a smaller value comes first.
          if (values[row]! < known.value) Object.assign(known, { row, value: values[row]! });
        }
      }
    });
    return stacks.map(stackCounts);
  }
}

/** The rows of a request as masks. */
function* findRows({ colors, marks, mask }: BinRequest): RowWork<CountedRows> {
  let marked = marks as RowMask | null;
  if (marks instanceof SelectedRows) {
    marked = yield* marks.findMask();
    if (marked !== null && mask !== null) marked = getCombinedRowMask(marked, mask, 'intersect');
  }
  return { colors: typeof colors === 'function' ? null : colors, marks: marked, mask };
}

/** The rows of each bin, whatever their color. */
function sumClasses({ counts }: BinCounts, colors: RowColors | null, binCount: number): Uint32Array {
  if (!colors?.classes) return counts;
  const size = colors.palette.length;
  return Uint32Array.from({ length: binCount }, (_, bin) => {
    let count = 0;
    for (let place = bin * size; place < (bin + 1) * size; place += 1) count += counts[place]!;
    return count;
  });
}

/** A column with the numbers of categories. Numbers from `binCount` on belong to none. */
export function createCategoryGrid(binCount: number): BinGrid {
  return { binCount, firstBin: 0, last: Number.NaN, max: binCount - 0.5, min: -0.5, origin: 0, size: 1 };
}

/** The largest number below this one. */
function getPrevious(value: number): number {
  return -getNext(-value);
}

/** The first `limit` rows by value. */
function findFirstRows(rows: Uint32Array, values: NumberColumn, limit: number): Uint32Array {
  const first: number[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const value = values[row]!;
    if (first.length === limit && !(value < values[first[limit - 1]!]!)) continue;
    let at = first.length === limit ? limit - 1 : first.length;
    for (; at > 0 && values[first[at - 1]!]! > value; at -= 1) first[at] = first[at - 1]!;
    first[at] = row;
  }
  return Uint32Array.from(first);
}

interface ColorCount {
  count: number;
  /** The first row with the smallest value. */
  row: number;
  value: number;
}

function stackColors(
  { counts, firstRows, firstValues }: BinCounts, { classes, palette }: RowColors, binCount: number,
): readonly HistogramColorStackSegment[][] {
  const size = palette.length;
  return Array.from({ length: binCount }, (_, bin) => {
    if (classes === null) return stackCounts(new Map(counts[bin] === 0 ? [] : [[palette[0]!, { count: counts[bin]!, row: 0, value: 0 }]]));
    const colors = new Map<number, ColorCount>();
    for (let index = 0; index < size; index += 1) {
      const place = bin * size + index;
      const count = counts[place]!;
      if (count === 0) continue;
      const [row, value] = [firstRows[place]!, firstValues[place]!];
      const known = colors.get(palette[index]!);
      if (known === undefined) {
        colors.set(palette[index]!, { count, row, value });
        continue;
      }
      known.count += count;
      if (value < known.value || (value === known.value && row < known.row)) Object.assign(known, { row, value });
    }
    return stackCounts(colors);
  });
}

/** Colors stack in the order of their first value. */
function stackCounts(colors: ReadonlyMap<number, ColorCount>): HistogramColorStackSegment[] {
  let startCount = 0;
  return [...colors].sort(([, left], [, right]) => left.value - right.value || left.row - right.row).map(([color, { count }]) => {
    const segment = { color, count, endCount: startCount + count, startCount };
    startCount += count;
    return segment;
  });
}
