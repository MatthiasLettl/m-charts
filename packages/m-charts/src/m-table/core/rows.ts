import { countBits, countRowMask, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { countMaskBlocks, KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { keepOnWorkers } from '../../plot-engine/core/sortThreads.js';
import { ROWS_PER_STEP, type RowWork } from './work.js';

/** Which row is at which position. */
export interface TableRowOrder {
  readonly count: number;
  /** Whether position and row are the same. */
  readonly isPlain?: boolean;
  /** -1 for a row that is hidden. */
  getPosition(row: number): number;
  getRow(position: number): number;
  /** Marks the rows from one position up to another one, without the last. */
  mark(from: number, to: number, rowCount: number): RowMask;
  /** The same rows as a list, which is only valid until the next call. */
  read(from: number, to: number): Uint32Array;
  /** For pictures of many rows: a row that is close to the one at a position, when that is much faster. */
  getNearRow?(position: number): number;
}

export const hasRow = (mask: RowMask, row: number): boolean => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;

export function createPlainOrder(count: number): TableRowOrder {
  let list = new Uint32Array(0);
  return {
    count, getPosition: (row) => row >= 0 && row < count ? row : -1, getRow: (position) => position, isPlain: true,
    mark(from, to, rowCount) {
      const mask = new Uint32Array(rowMaskLength(rowCount));
      markRange(mask, Math.max(0, from), Math.min(count, to));
      return mask;
    },
    read(from, to) {
      if (list.length < to - from) list = new Uint32Array(to - from);
      for (let row = from; row < to; row += 1) list[row - from] = row;
      return list.subarray(0, to - from);
    },
  };
}

export function markRange(mask: RowMask, from: number, to: number): void {
  for (let row = from; row < to;) {
    if ((row & 31) === 0 && to - row >= 32) {
      const words = (to - row) >>> 5;
      mask.fill(0xffff_ffff, row >>> 5, (row >>> 5) + words);
      row += words * 32;
    } else {
      mask[row >>> 5]! |= 1 << (row & 31);
      row += 1;
    }
  }
}

/** Writing more marks than this takes longer than a look at all rows. */
export const MAX_FLIPS = 1 << 18;

/** Marks rows that are not marked, and the other way round. */
function flipRows(mask: RowMask, rows: Uint32Array, from: number, to: number): void {
  for (let position = from; position < to; position += 1) mask[rows[position]! >>> 5]! ^= 1 << (rows[position]! & 31);
}

/** Sorted rows. `markMany` marks more than `maxFlips` of them faster than one after the other. */
export function createListedOrder(
  rows: Uint32Array, markMany?: (from: number, to: number, rowCount: number) => RowMask | null, maxFlips = MAX_FLIPS,
): TableRowOrder {
  // Someone who drags over many rows only adds or leaves out a few at a time.
  let last: { readonly from: number; readonly mask: RowMask; readonly to: number } | undefined;
  return {
    count: rows.length, getPosition: (row) => rows.indexOf(row), getRow: (position) => rows[position]!,
    mark(from, to, rowCount) {
      const [start, end] = [Math.max(0, from), Math.min(rows.length, to)];
      if (end - start <= maxFlips) {
        const mask = new Uint32Array(rowMaskLength(rowCount));
        flipRows(mask, rows, start, end);
        return mask;
      }
      const size = rowMaskLength(rowCount);
      let mask: RowMask | null | undefined;
      if (last?.mask.length === size && Math.abs(start - last.from) + Math.abs(end - last.to) <= maxFlips) {
        mask = createSharedArray(Uint32Array, size, rowCount);
        mask.set(last.mask);
        flipRows(mask, rows, Math.min(start, last.from), Math.max(start, last.from));
        flipRows(mask, rows, Math.min(end, last.to), Math.max(end, last.to));
      } else mask = markMany?.(start, end, rowCount);
      if (mask == null) {
        mask = new Uint32Array(size);
        flipRows(mask, rows, start, end);
      }
      last = { from: start, mask, to: end };
      return mask;
    },
    read: (from, to) => rows.subarray(from, to),
  };
}

/** Words whose rows are counted together. */
const COUNTED_WORDS = KERNEL_ROWS / 32;

/**
 * The marked rows in ascending order, without a list of them. It counts the
 * rows before every block of words, and finds a row by its place among them (Jacobson,
 * "Space-efficient static trees and graphs", FOCS 1989, https://doi.org/10.1109/SFCS.1989.63533).
 */
export function createMaskedOrder(mask: RowMask): TableRowOrder {
  const starts = new Uint32Array(Math.ceil(mask.length / COUNTED_WORDS) + 1);
  const counts = countMaskBlocks(mask) ?? Uint32Array.from({ length: starts.length - 1 }, (_, group) =>
    countRowMask(mask.subarray(group * COUNTED_WORDS, (group + 1) * COUNTED_WORDS)));
  for (let group = 1; group < starts.length; group += 1) starts[group] = starts[group - 1]! + counts[group - 1]!;
  const count = starts.at(-1)!;
  let list = new Uint32Array(0);
  // Where the last search ended. The next position is often close to it.
  let word = 0;
  let before = 0;
  /** Finds the word with a position, and how many rows are before it. */
  const findWord = (position: number): void => {
    let low = 0;
    let high = starts.length - 2;
    while (low < high) {
      const middle = (low + high + 1) >>> 1;
      if (starts[middle]! <= position) low = middle;
      else high = middle - 1;
    }
    if (position < before || before < starts[low]!) {
      before = starts[low]!;
      word = low * COUNTED_WORDS;
    }
    for (let size = countBits(mask[word]!); before + size <= position; size = countBits(mask[word]!)) {
      before += size;
      word += 1;
    }
  };
  const read = (from: number, to: number): Uint32Array => {
    if (list.length < to - from) list = createSharedArray(Uint32Array, to - from);
    if (to <= from) return list.subarray(0, 0);
    findWord(from);
    let place = before - from;
    for (let at = word; place < to - from; at += 1) {
      for (let bits = mask[at]!; bits !== 0 && place < to - from; place += 1) {
        const bit = bits & -bits;
        if (place >= 0) list[place] = at * 32 + 31 - Math.clz32(bit);
        bits ^= bit;
      }
    }
    return list.subarray(0, to - from);
  };
  return {
    count,
    getPosition(row) {
      if (row < 0 || row >= mask.length * 32 || !hasRow(mask, row)) return -1;
      const last = row >>> 5;
      const group = Math.floor(last / COUNTED_WORDS);
      let position = starts[group]!;
      for (let index = group * COUNTED_WORDS; index < last; index += 1) position += countBits(mask[index]!);
      return position + countBits(mask[last]! & (1 << (row & 31)) - 1);
    },
    getRow: (position) => read(position, position + 1)[0]!,
    mark(from, to, rowCount) {
      const [start, end] = [Math.max(0, from), Math.min(count, to)];
      const rows = new Uint32Array(rowMaskLength(rowCount));
      if (end <= start) return rows;
      const [first, last] = [read(start, start + 1)[0]!, read(end - 1, end)[0]!];
      markRange(rows, first, last + 1);
      for (let index = first >>> 5; index <= last >>> 5; index += 1) rows[index]! &= mask[index]!;
      return rows;
    },
    read,
  };
}

/** Leaves out the rows that are not in the mask. `sorted` is null for rows in their own order. */
export function* filterOrder(sorted: Uint32Array | null, mask: RowMask | null, rowCount: number): RowWork<TableRowOrder> {
  if (mask === null) return sorted === null ? createPlainOrder(rowCount) : createListedOrder(sorted);
  if (sorted === null) {
    // An application can write into its mask later.
    const own = resizeRowMask(mask, rowCount);
    const order = createMaskedOrder(own === mask ? mask.slice() : own);
    return order.count === rowCount ? createPlainOrder(rowCount) : order;
  }
  const kept = yield* keepOnWorkers(sorted, mask);
  if (kept !== undefined) return createListedOrder(kept);
  const rows = new Uint32Array(countRowMask(mask));
  let count = 0;
  for (let start = 0; start < sorted.length; start += ROWS_PER_STEP) {
    count = keepRows(sorted, mask, rows, start, Math.min(sorted.length, start + ROWS_PER_STEP), count);
    yield;
  }
  return createListedOrder(rows);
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

/** Leaves out rows that no longer exist. */
export function clipOrder(order: TableRowOrder, rowCount: number): TableRowOrder {
  return order.isPlain ? createPlainOrder(Math.min(order.count, rowCount)) : createListedOrder(order.read(0, order.count).filter((row) => row < rowCount));
}

/** New rows wait at the end. */
export function appendRows(order: TableRowOrder, from: number, to: number): TableRowOrder {
  if (order.isPlain && order.count === from) return createPlainOrder(to);
  const { added = { from, order } } = order as AppendedOrder;
  // Many batches still are a single step.
  const { from: first, order: before } = added.from + order.count - added.order.count === from ? added : { from, order };
  const { count: start } = before;
  const count = start + to - first;
  return {
    added: { from: first, order: before }, count,
    getPosition: (row) => row >= first && row < to ? start + row - first : before.getPosition(row),
    getRow: (position) => position < start ? before.getRow(position) : first + position - start,
    mark(low, high, rowCount) {
      // The order before keeps its marks for the next call.
      const mask = before.mark(low, Math.min(high, start), rowCount).slice();
      markRange(mask, first + Math.max(0, low - start), first + Math.min(count, high) - start);
      return mask;
    },
    read(low, high) {
      const rows = new Uint32Array(high - low);
      if (low < start) rows.set(before.read(low, Math.min(high, start)));
      for (let position = Math.max(low, start); position < high; position += 1) rows[position - low] = first + position - start;
      return rows;
    },
  } as AppendedOrder;
}

interface AppendedOrder extends TableRowOrder {
  readonly added: { readonly from: number; readonly order: TableRowOrder };
}

export function intersectMasks(left: RowMask | null | undefined, right: RowMask | null | undefined): RowMask | null {
  if (!left || !right) return left ?? right ?? null;
  const mask = left.slice();
  // A stream can add rows after a zoom. They are not part of it.
  for (let index = 0; index < mask.length; index += 1) mask[index]! &= right[index] ?? 0;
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
