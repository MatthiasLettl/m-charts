import { countRowMask, rowMaskLength, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { ROWS_PER_STEP, type RowWork } from './work.js';

/** Which row is at which position. `order` is null when position and row are the same. */
export interface TableRowOrder {
  readonly count: number;
  readonly order: Uint32Array | null;
}

export const hasRow = (mask: RowMask, row: number): boolean => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;

/** Leaves out the rows that are not in the mask. */
export function* filterOrder(sorted: Uint32Array | null, mask: RowMask | null, rowCount: number): RowWork<TableRowOrder> {
  if (mask === null) return { count: rowCount, order: sorted };
  if (sorted === null) {
    const order = rowMaskToIndices(mask);
    return order.length === rowCount ? { count: rowCount, order: null } : { count: order.length, order };
  }
  const order = new Uint32Array(countRowMask(mask));
  let count = 0;
  for (let start = 0; start < sorted.length; start += ROWS_PER_STEP) {
    count = keepRows(sorted, mask, order, start, Math.min(sorted.length, start + ROWS_PER_STEP), count);
    yield;
  }
  return { count, order };
}

// Browsers compile a loop much better outside of a generator.
function keepRows(sorted: Uint32Array, mask: RowMask, order: Uint32Array, from: number, to: number, end: number): number {
  let place = end;
  for (let index = from; index < to; index += 1) {
    const row = sorted[index]!;
    if (hasRow(mask, row)) order[place++] = row;
  }
  return place;
}

export function intersectMasks(left: RowMask | null | undefined, right: RowMask | null | undefined): RowMask | null {
  if (!left || !right) return left ?? right ?? null;
  const mask = left.slice();
  // A stream can add rows after a zoom. They are not part of it.
  for (let index = 0; index < mask.length; index += 1) mask[index]! &= right[index] ?? 0;
  return mask;
}

/** Marks the rows from one position up to another one, without the last. */
export function createPositionMask({ count, order }: TableRowOrder, from: number, to: number, rowCount: number): RowMask {
  const mask = new Uint32Array(rowMaskLength(rowCount));
  const start = Math.max(0, Math.min(from, to));
  const end = Math.min(count, Math.max(from, to));
  if (order !== null) {
    for (let position = start; position < end; position += 1) mask[order[position]! >>> 5]! |= 1 << (order[position]! & 31);
    return mask;
  }
  for (let row = start; row < end;) {
    if ((row & 31) === 0 && end - row >= 32) {
      const words = (end - row) >>> 5;
      mask.fill(0xffff_ffff, row >>> 5, (row >>> 5) + words);
      row += words * 32;
    } else {
      mask[row >>> 5]! |= 1 << (row & 31);
      row += 1;
    }
  }
  return mask;
}

/** Fits a mask to another number of rows. New rows are not marked. */
export function resizeRowMask(mask: RowMask, rowCount: number): RowMask {
  const length = rowMaskLength(rowCount);
  // The last word can also have rows that no longer exist.
  const last = (rowCount & 31) === 0 ? 0xffff_ffff : 2 ** (rowCount & 31) - 1;
  if (mask.length === length && (length === 0 || (mask[length - 1]! & ~last) === 0)) return mask;
  const next = new Uint32Array(length);
  next.set(mask.subarray(0, length));
  if (length > 0) next[length - 1]! &= last;
  return next;
}

export function findPosition({ count, order }: TableRowOrder, row: number): number {
  if (order === null) return row >= 0 && row < count ? row : -1;
  return order.indexOf(row);
}
