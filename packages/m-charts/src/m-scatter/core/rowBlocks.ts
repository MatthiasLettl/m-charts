import { createXValueReader } from './xOrder.js';
import type { FastScatterPointColumns } from './types.js';

/** Rows that are read at once. The values of one block fit in the fast caches of a CPU core. */
export const BLOCK_ROWS = 16_384;

type RowColumns = Pick<FastScatterPointColumns, 'activeMask' | 'x'>;

/** X and Y of up to {@link BLOCK_ROWS} rows. */
export interface RowBlock {
  readonly x: Float64Array;
  /** NaN for hidden rows. */
  readonly y: Float64Array;
  read(start: number, end: number): void;
}

/**
 * Reads columns of any type through the same two arrays, so that loops over
 * them stay fast however many types of columns a page uses.
 */
export function createRowBlock({ activeMask, x }: RowColumns, yValues: ArrayLike<number>): RowBlock {
  const block = { x: new Float64Array(BLOCK_ROWS), y: new Float64Array(BLOCK_ROWS) };
  return {
    ...block,
    read(start, end) {
      copyValues(x, block.x, start, end);
      copyValues(yValues, block.y, start, end);
      if (activeMask !== undefined) hideRows(block.y, activeMask, start, end);
    },
  };
}

function copyValues(values: ArrayLike<number>, target: Float64Array, start: number, end: number): void {
  if (ArrayBuffer.isView(values)) {
    target.set((values as Float64Array).subarray(start, end));
    return;
  }
  const read = createXValueReader(values);
  for (let row = start; row < end; row += 1) target[row - start] = read(row);
}

function hideRows(values: Float64Array, activeMask: Uint32Array, start: number, end: number): void {
  for (let row = start; row < end;) {
    const word = activeMask[row >>> 5] ?? 0;
    const next = Math.min(end, row - row % 32 + 32);
    if (word === 0xffff_ffff) row = next;
    for (; row < next; row += 1) if ((word & (1 << (row & 31))) === 0) values[row - start] = Number.NaN;
  }
}

/** Whether the source indices ascend with the rows, so that the first rows have the lowest ones. */
export function isAscending(sourceIndex: Uint32Array | undefined): boolean {
  if (sourceIndex === undefined) return true;
  let index = 1;
  while (index < sourceIndex.length && sourceIndex[index - 1]! <= sourceIndex[index]!) index += 1;
  return index >= sourceIndex.length;
}
