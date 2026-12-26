import { rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import {
  assignBins, countBins, followCounts, followMarks, hasRow, type BinCounts, type CountedRows, type NumberColumn,
} from './binCounts.js';
import { classifyValue, createBinCells, getNext, type BinGrid } from './binGrid.js';
import type { RowColors } from './colorClasses.js';
import type { HistogramColorStackSegment } from './types.js';

/** Colors by row number, for charts with too many colors to count them. */
export type ReadColor = (row: number) => number;

/** Which rows of the bins to count, see `CountedRows`. */
export interface BinRequest {
  readonly colors: ReadColor | RowColors | null;
  readonly marks: RowMask | null;
  readonly mask: RowMask | null;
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

/** The rows in the bins of one subplot, whichever rows are hidden or marked. */
export class BinRows {
  private known: { readonly counted: BinCounts; readonly rows: CountedRows } | null = null;

  constructor(readonly values: NumberColumn, readonly grid: BinGrid, private readonly usesKernels: boolean) {}

  count({ colors, marks, mask }: BinRequest): CountedBins {
    const readColor = typeof colors === 'function' ? colors : null;
    const rows: CountedRows = { colors: typeof colors === 'function' ? null : colors, marks, mask };
    const counted = this.getCounts(rows);
    this.known = { counted, rows };
    const size = rows.colors?.classes ? rows.colors.palette.length : 1;
    return {
      counts: size === 1 ? counted.counts : Uint32Array.from({ length: this.grid.binCount }, (_, bin) => {
        let count = 0;
        for (let place = bin * size; place < (bin + 1) * size; place += 1) count += counted.counts[place]!;
        return count;
      }),
      dropped: counted.dropped,
      marked: counted.marked,
      stacks: readColor !== null ? this.stackRows(mask, readColor) : rows.colors && stackColors(counted, rows.colors, this.grid.binCount),
    };
  }

  /** Counts only what has changed since the last time. */
  private getCounts(rows: CountedRows): BinCounts {
    const { grid, known, values } = this;
    if (known === null) return runNow(countBins(values, grid, rows, this.usesKernels));
    const isSame = known.rows.mask === rows.mask && (known.rows.colors?.classes ?? null) === (rows.colors?.classes ?? null);
    const counted = isSame ? known.counted : followCounts(values, grid, known.counted, known.rows, rows);
    if (counted === null) return runNow(countBins(values, grid, rows, this.usesKernels));
    if (rows.marks === null) return { ...counted, marked: null };
    if (isSame && known.rows.marks === rows.marks) return counted;
    const marked = known.rows.marks && followMarks(values, grid, known.counted.marked!, known.rows.marks, rows.marks);
    return {
      ...counted, marked: marked ??
        runNow(countBins(values, grid, { colors: null, marks: null, mask: rows.marks }, this.usesKernels)).counts,
    };
  }

  /** The bin of a row, or -1. */
  findBin(row: number): number {
    return Math.max(-1, classifyValue(this.grid, this.values[row]!));
  }

  /** The rows of some bins that the mask shows. */
  mark(bins: ReadonlySet<number>, mask: RowMask | null): RowMask {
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
    const runner = this.usesKernels && isWhole ? createRowRunner(all) : null;
    if (runner !== null) runner.run(0, values.length, rows);
    else for (let row = 0; row < values.length; row += 1) if (hasRow(mask, row) && bins.has(this.findBin(row))) rows[row >>> 5]! |= 1 << (row & 31);
    return rows;
  }

  /** Rows of a bin that the mask shows. */
  read(bin: number, mask: RowMask | null, { isOrdered, limit }: ReadOptions): Uint32Array {
    const rows = rowMaskToIndices(this.mark(new Set([bin]), mask));
    if (!isOrdered) return rows.length > limit ? rows.slice(0, limit) : rows;
    return limit * 32 < rows.length ? findFirstRows(rows, this.values, limit) : sortRows(rows, this.values).slice(0, limit);
  }

  /** Rows of all bins, one bin after the other. */
  readAll(mask: RowMask | null, counts: ArrayLike<number>): Uint32Array {
    const next = new Uint32Array(counts.length + 1);
    for (let bin = 0; bin < counts.length; bin += 1) next[bin + 1] = next[bin]! + counts[bin]!;
    const starts = next.slice();
    const result = new Uint32Array(starts[counts.length]!);
    assignBins(this.values, this.grid, this.usesKernels, (bins, firstRow) => {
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
    return runNow(countBins(this.values, grid, { colors: null, marks: null, mask }, this.usesKernels)).counts[0]!;
  }

  private stackRows(mask: RowMask | null, readColor: ReadColor): readonly HistogramColorStackSegment[][] {
    const { values } = this;
    const stacks = Array.from({ length: this.grid.binCount }, () => new Map<number, ColorCount>());
    assignBins(values, this.grid, this.usesKernels, (bins, firstRow) => {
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
