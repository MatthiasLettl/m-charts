import { countBits, getRowMaskCount, type RowMask } from '../../client-data-view/core/rowMask.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { ROWS_PER_STEP, runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRowsInSteps } from '../../plot-engine/core/sortRows.js';
import { collectCells, hasRow, type BinCounts, type CountedRows, type NumberColumn } from './binCounts.js';
import { classifyValue, createBinCells, type BinCells, type BinGrid } from './binGrid.js';
import type { CountMeans } from './binRows.js';

/** Fewer rows are counted at once. */
const MIN_ROWS = 1 << 17;
/** Four bytes for each of more rows would be too much memory. */
const MAX_ROWS = 1 << 25;
/** With more of its rows, a selection is counted together with all rows. */
const MAX_MARKED_SHARE = 1 / 16;

/** The places of the visible rows in the order. */
interface VisiblePlaces {
  readonly bits: Uint32Array;
  readonly mask: RowMask;
  /** Visible rows before each word. */
  readonly ranks: Uint32Array;
}

/**
 * The rows of a column by value, and by row for the same value. They tell the counts of any bins with a few searches. Sorting them takes longer
 * than a count, so that only happens when more counts follow, and in the pauses between frames.
 */
export class ValueOrder {
  /** The visible rows of the last count that looked at each row. */
  private expected: RowMask | null | undefined;
  private isReplaced = false;
  private isSorting = false;
  private rows: Uint32Array | null = null;
  private visible: VisiblePlaces | null = null;

  constructor(private readonly values: NumberColumn, private readonly means: CountMeans) {}

  /** The column has more rows from now on. */
  stop(): void {
    this.isReplaced = true;
  }

  /** Whether `list` has nothing to sort. */
  get isKnown(): boolean {
    return this.rows !== null;
  }

  /** Something had to look at each row. When that happens again for the same rows, the next times will not have to. */
  expect(mask: RowMask | null): void {
    const { means, values } = this;
    if (this.isSorting || this.knows(mask) || values.length < MIN_ROWS || values.length > MAX_ROWS || hasThreads([values])) return;
    if (this.expected !== mask) {
      this.expected = mask;
      return;
    }
    this.isSorting = true;
    const isNeeded = () => !this.isReplaced && !means.isDisposed;
    // Without enough memory, there is no second try.
    runInSlices(this.prepare(mask), isNeeded, true).then(() => { this.isSorting = false; }, () => undefined);
  }

  /** Whether the counts of these rows need no look at each of them. */
  canCount({ colors, marks, mask }: CountedRows): boolean {
    return !colors?.classes && this.knows(mask) && (marks === null || getRowMaskCount(marks) <= this.values.length * MAX_MARKED_SHARE);
  }

  /** Null when it needs a look at each row. */
  count(grid: BinGrid, rows: CountedRows): BinCounts | null {
    if (!this.canCount(rows)) return null;
    const { marks, mask } = rows;
    const { values } = this;
    const cells = createBinCells(grid, values);
    if (cells === null) return null;
    const places = this.findCells(cells).map((place) => this.countVisible(place, mask));
    const counts = Uint32Array.from(cells.bins, (_, cell) => cell === 0 ? 0 : places[cell]! - places[cell - 1]!);
    const counted = collectCells({ counts, firstRows: new Uint32Array(0), firstValues: new Float64Array(0), marked: new Uint32Array(0) }, cells, grid, 0);
    if (marks === null) return counted;
    const marked = new Uint32Array(grid.binCount);
    for (let word = 0; word < marks.length; word += 1) {
      for (let bits = marks[word]! & (mask === null ? -1 : mask[word]!); bits !== 0; bits &= bits - 1) {
        const bin = classifyValue(grid, values[word * 32 + 31 - Math.clz32(bits & -bits)]!);
        if (bin >= 0) marked[bin]! += 1;
      }
    }
    return { ...counted, marked };
  }

  /** The visible rows of some bins, one bin after the other. */
  list(grid: BinGrid, mask: RowMask | null, bins: ReadonlySet<number> | null = null, limit = Infinity): Uint32Array {
    const rows = this.rows ?? runNow(this.sort());
    const cells = createBinCells(grid, this.values);
    if (cells === null) return new Uint32Array(0);
    const places = this.findCells(cells);
    const parts = places.slice(1).map((end, index) => rows.subarray(places[index], cells.bins[index + 1]! >= 0 && bins?.has(cells.bins[index + 1]!) !== false ? end : places[index]));
    const result = new Uint32Array(Math.min(limit, parts.reduce((sum, { length }) => sum + length, 0)));
    let count = 0;
    for (const part of parts) {
      if (mask === null) {
        const added = part.subarray(0, result.length - count);
        result.set(added, count);
        count += added.length;
        continue;
      }
      for (let index = 0; index < part.length && count < result.length; index += 1) {
        const row = part[index]!;
        // Without a branch, which would be wrong for half of the rows.
        result[count] = row;
        count += mask[row >>> 5]! >>> (row & 31) & 1;
      }
    }
    return count === result.length ? result : result.slice(0, count);
  }

  private knows(mask: RowMask | null): boolean {
    return this.rows !== null && (mask === null || this.visible?.mask === mask);
  }

  /** The place of the first row of each cell. */
  private findCells({ starts }: BinCells): number[] {
    const { values } = this;
    const rows = this.rows!;
    return Array.from(starts, (start) => {
      let low = 0;
      let high = rows.length;
      while (low < high) {
        // The sum of both can have more than 32 bits.
        const middle = low + ((high - low) >>> 1);
        if (values[rows[middle]!]! < start) low = middle + 1;
        else high = middle;
      }
      return low;
    });
  }

  /** Visible rows before a place. */
  private countVisible(place: number, mask: RowMask | null): number {
    if (mask === null) return place;
    const { bits, ranks } = this.visible!;
    return ranks[place >>> 5]! + countBits(bits[place >>> 5]! & ((1 << (place & 31)) - 1));
  }

  private *prepare(mask: RowMask | null): RowWork<void> {
    const rows = yield* this.sort();
    if (mask === null) return;
    const bits = new Uint32Array((rows.length >>> 5) + 1);
    const ranks = new Uint32Array(bits.length);
    for (let word = 0; word < bits.length; word += 1) {
      const end = Math.min(rows.length, word * 32 + 32);
      let shown = 0;
      for (let place = word * 32; place < end; place += 1) shown |= Number(hasRow(mask, rows[place]!)) << (place & 31);
      bits[word] = shown;
      if (word + 1 < bits.length) ranks[word + 1] = ranks[word]! + countBits(shown);
      if (word % (ROWS_PER_STEP / 32) === 0) yield;
    }
    this.visible = { bits, mask, ranks };
  }

  private *sort(): RowWork<Uint32Array> {
    const { values } = this;
    if (this.rows !== null) return this.rows;
    let rows = new Uint32Array(values.length);
    let count = 0;
    for (let start = 0; start < values.length; start += ROWS_PER_STEP) {
      count = keepNumbers(values, rows, start, Math.min(values.length, start + ROWS_PER_STEP), count);
      yield;
    }
    if (count < rows.length) rows = rows.slice(0, count);
    yield* sortRowsInSteps(rows, values);
    return this.rows ??= rows;
  }
}

function keepNumbers(values: NumberColumn, rows: Uint32Array, start: number, end: number, count: number): number {
  for (let row = start; row < end; row += 1) {
    rows[count] = row;
    if (Number.isFinite(values[row]!)) count += 1;
  }
  return count;
}
