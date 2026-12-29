import { getRowMaskCount, rowMaskLength, setRowMaskCount, type RowMask } from '../../client-data-view/core/rowMask.js';
import { getVisibleLinkedRows } from '../../client-data-view/core/linkAdapter.js';
import { listRows, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { createRowRunner, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import type { ParallelBrushIntervals } from './buffers.js';

/** Fewer marked rows are read one by one from a list. */
export const LISTED_ROWS = 2 ** 17;

/** Rows that a plot marks. They are only listed once something reads the list, which takes four bytes per row. */
export class MarkedRows {
  private end: number | undefined;
  private list: Uint32Array | undefined;

  constructor(
    readonly count: number,
    private readonly read: () => Uint32Array,
    /** Has the same rows, all of them visible in `activeMask`. */
    private ownMask?: RowMask | (() => RowMask),
    readonly activeMask?: RowMask,
    /** Has the same visible rows. A graphics card finds them by itself, so that nothing needs the mask. */
    readonly brushes?: ParallelBrushIntervals,
  ) {}

  static list(rows: Uint32Array): MarkedRows {
    return new MarkedRows(rows.length, () => rows);
  }

  /** The rows of an option, which can also be hidden ones. */
  static given(rows: Rows, rowCount: number): MarkedRows {
    return rows instanceof RowList && rows.rowCount === rowCount ? new MarkedRows(rows.count, rows.read, rows.mask) : MarkedRows.list(listRows(rows));
  }

  /** The rows of a linked selection that the plot shows at the moment. */
  static linked(selection: RowMask, activeMask: RowMask, rowCount: number): MarkedRows {
    const { count, mask } = intersectRows(selection, activeMask, rowCount);
    return new MarkedRows(count, () => getVisibleLinkedRows(selection, activeMask), mask, activeMask);
  }

  get mask(): RowMask | undefined {
    if (typeof this.ownMask === 'function') this.ownMask = this.ownMask();
    return this.ownMask;
  }

  get rows(): Uint32Array {
    return this.list ??= this.read();
  }

  /** The row after the highest one that somebody has listed. A stream can bring it later. */
  get listEnd(): number {
    return this.end ??= this.ownMask !== undefined ? 0 : this.rows.reduce((end, row) => Math.max(end, row + 1), 0);
  }

  /** The lowest row, which needs no list. */
  get first(): number {
    if (this.list !== undefined || this.mask === undefined) return this.rows[0]!;
    const word = this.mask.findIndex((bits) => bits !== 0);
    return word * 32 + 31 - Math.clz32(this.mask[word]! & -this.mask[word]!);
  }
}

/** Large groups of hovered rows only count as the same if they are one object, as comparing them takes as long as drawing them. */
export function hasSameHover(left: MarkedRows, right: MarkedRows): boolean {
  return left === right || left.count === right.count && left.count < 4096 && right.rows.every((row, index) => row === left.rows[index]);
}

/** Whether the same brushes find the rows of both among the same visible ones. */
export function hasSameBrushes(left: MarkedRows, right: MarkedRows): boolean {
  return left.activeMask === right.activeMask && JSON.stringify(left.brushes) === JSON.stringify(right.brushes);
}

/** Whether the picture stays the same without a look at all rows. An app can have filled its list again. */
export function hasSameRows(left: MarkedRows | null | undefined, right: MarkedRows): boolean {
  if (left == null || left.count !== right.count) return false;
  if (left === right || left.count === 0) return true;
  if (left.brushes !== undefined || right.brushes !== undefined) return hasSameBrushes(left, right);
  return left.mask !== undefined && left.mask === right.mask;
}

/** Rows of both masks. Without the second one, the first one stays as it is. */
export function intersectRows(mask: RowMask, activeMask: RowMask | undefined, rowCount: number): { count: number; mask: RowMask } {
  const both = createSharedArray(Uint32Array, rowMaskLength(rowCount), rowCount);
  const runner = rowCount < MIN_KERNEL_ROWS ? null : createRowRunner({ args: (activeMask ? [mask, activeMask] : [mask]).map((rows) => ({ mask: rows, op: 'mask' })), op: 'and' });
  if (runner !== null) {
    const count = runner.run(0, rowCount, both).markedCount;
    return { count, mask: setRowMaskCount(both, count) };
  }
  for (let word = 0; word < both.length; word++) both[word] = mask[word]! & (activeMask === undefined ? -1 : activeMask[word]!);
  if (rowCount % 32 !== 0) both[both.length - 1]! &= 0xffff_ffff >>> (32 - rowCount % 32);
  return { count: getRowMaskCount(both), mask: both };
}
