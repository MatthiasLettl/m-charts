import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { getRowMaskChange, type RowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { findBin, type BinCounts, type BinGrid, type NumberColumn, type RowColors } from './rowPasses.js';

/** Rows that one change may read to find new first rows. More of them take as long as a new count. */
export const MAX_SEARCHED_ROWS = 1 << 16;

export interface FirstRowSearch {
  readonly bin: number;
  readonly color: number;
  readonly codes: Uint8Array;
  /** The first row that a cell had before. */
  readonly from: number;
  /** Rows that may still be read, for all searches of a change. */
  readonly left: { rows: number };
  readonly mask: RowMask;
}

/** Returns null when nobody can tell in time. */
type FindFirstRow = (search: FirstRowSearch) => number | null;

interface FollowedCounts extends BinCounts {
  readonly colors: RowColors | null;
  dropped: number;
  readonly mask: RowMask | null;
}

/**
 * The counts of the bins, and of each color in them, for a mask that changes
 * step by step. Rows that come or go are added and removed, so the result is
 * the same as that of a new count.
 */
export class CellCounts {
  private readonly block = new Float64Array(1024);
  /** Counts of fewer rows, which only miss the ones from `rowCount` on. */
  private earlier: { readonly known: FollowedCounts; readonly rowCount: number } | null = null;
  private known: FollowedCounts | null = null;

  constructor(private readonly values: NumberColumn, private readonly grid: BinGrid, private readonly findFirstRow: FindFirstRow) {}

  /** Goes on from the counts of the same bins for the first rows of the column. */
  extend({ known, values }: CellCounts): void {
    if (known !== null) this.earlier = { known, rowCount: values.length };
  }

  /** The next call can change the arrays. `count` counts the rows from one on. */
  get(mask: RowMask | null, colors: RowColors | null, count: (from: number) => BinCounts): BinCounts {
    const { earlier, known } = this;
    if (known !== null && known.mask === mask && known.colors === colors) return known;
    this.earlier = this.known = null;
    if (earlier !== null && continues(mask, earlier.known.mask) && continues(colors, earlier.known.colors) && canAdd(earlier.known.colors, colors)) {
      const next: FollowedCounts = { ...addCounts(earlier.known, count(earlier.rowCount), earlier.known.colors, colors), colors, mask };
      this.known = next;
      return next;
    }
    const change = known === null || known.colors !== colors || known.mask === null || mask === null
      ? null : getRowMaskChange(known.mask, mask);
    const isFollowed = change !== null && this.apply(known!, change, mask!);
    const next: FollowedCounts = isFollowed ? { ...known!, mask } : { ...count(0), colors, mask };
    this.known = next;
    return next;
  }

  private apply(known: FollowedCounts, { added, removed }: RowMaskChange, mask: RowMask): boolean {
    const codes = known.colors?.codes ?? null;
    if (codes === null) {
      this.addRows(known, removed, -1);
      this.addRows(known, added, 1);
      return true;
    }
    const { counts, firstRows, firstValues } = known;
    const { grid, values } = this;
    const { max, min } = grid;
    const colorCount = known.colors!.palette.length;
    const lost = new Set<number>();
    for (let index = 0; index < removed.length; index += 1) {
      const row = removed[index]!;
      const value = values[row]!;
      if (!(value >= min && value <= max)) continue;
      const bin = findBin(grid, value);
      if (bin < 0) {
        known.dropped -= 1;
        continue;
      }
      const cell = bin * colorCount + codes[row]!;
      counts[cell]! -= 1;
      if (firstRows[cell] === row) lost.add(cell);
    }
    for (let index = 0; index < added.length; index += 1) {
      const row = added[index]!;
      const value = values[row]!;
      if (!(value >= min && value <= max)) continue;
      const bin = findBin(grid, value);
      if (bin < 0) {
        known.dropped += 1;
        continue;
      }
      const cell = bin * colorCount + codes[row]!;
      counts[cell]! += 1;
      const first = firstValues[cell]!;
      if (counts[cell] === 1 || value < first || (value === first && row < firstRows[cell]!)) {
        firstRows[cell] = row;
        firstValues[cell] = value;
        lost.delete(cell);
      }
    }
    const left = { rows: MAX_SEARCHED_ROWS };
    for (const cell of lost) {
      if (counts[cell] === 0) continue;
      const row = this.findFirstRow({ bin: Math.floor(cell / colorCount), codes, color: cell % colorCount, from: firstRows[cell]!, left, mask });
      if (row === null) return false;
      firstRows[cell] = row;
      firstValues[cell] = values[row]!;
    }
    return true;
  }

  private addRows(known: FollowedCounts, rows: Uint32Array, step: 1 | -1): void {
    const { block, grid, values } = this;
    const { counts } = known;
    const { max, min } = grid;
    // First all reads from all over the column, so that they overlap.
    for (let start = 0; start < rows.length; start += block.length) {
      const count = Math.min(block.length, rows.length - start);
      for (let index = 0; index < count; index += 1) block[index] = values[rows[start + index]!]!;
      for (let index = 0; index < count; index += 1) {
        const value = block[index]!;
        if (!(value >= min && value <= max)) continue;
        const bin = findBin(grid, value);
        if (bin < 0) known.dropped += step;
        else counts[bin]! += step;
      }
    }
  }
}

/** Counts without colors do not know the first rows. */
const canAdd = (before: RowColors | null, colors: RowColors | null): boolean => (before?.codes ?? null) !== null || (colors?.codes ?? null) === null;

/** `added` only has rows after the ones of `before`, and maybe more colors. */
export function addCounts(before: BinCounts, added: BinCounts, beforeColors: RowColors | null, colors: RowColors | null): BinCounts {
  const colorCount = colors?.codes ? colors.palette.length : 1;
  const oldCount = beforeColors?.codes ? beforeColors.palette.length : 1;
  const { counts, firstRows, firstValues } = added;
  for (let old = 0; old < before.counts.length; old += 1) {
    const count = before.counts[old]!;
    if (count === 0) continue;
    const cell = Math.floor(old / oldCount) * colorCount + old % oldCount;
    // Of two equal values, the earlier row comes first.
    if (firstRows.length > 0 && (counts[cell] === 0 || before.firstValues[old]! <= firstValues[cell]!)) {
      firstRows[cell] = before.firstRows[old]!;
      firstValues[cell] = before.firstValues[old]!;
    }
    counts[cell]! += count;
  }
  return { counts, dropped: before.dropped + added.dropped, firstRows, firstValues };
}
