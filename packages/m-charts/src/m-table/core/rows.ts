import { countBits, countMaskedRows, countRowMask, isKnownFullRowMask, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { countMaskBlocks, createRowRunner, KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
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

/** Rows of a list that are compared with one at once. */
const SEARCHED_ROWS = 1 << 22;

/** The position of a row in a list, or -1. Kernels look at many of them at once. */
function findRow(rows: Uint32Array, row: number): number {
  const runner = rows.length < KERNEL_ROWS ? null : createRowRunner({ max: row, min: row, op: 'range', values: rows });
  if (runner === null) return rows.indexOf(row);
  for (let from = 0; from < rows.length; from += SEARCHED_ROWS) {
    const to = Math.min(rows.length, from + SEARCHED_ROWS);
    if (runner.run(from, to).markedCount > 0) return from + rows.subarray(from, to).indexOf(row);
  }
  return -1;
}

/** Sorted rows. `markMany` marks more than `maxFlips` of them faster than one after the other. */
export function createListedOrder(
  rows: Uint32Array, markMany?: (from: number, to: number, rowCount: number) => RowMask | null, maxFlips = MAX_FLIPS,
): TableRowOrder {
  // Someone who drags over many rows only adds or leaves out a few at a time.
  let last: { readonly from: number; readonly mask: RowMask; readonly to: number } | undefined;
  return {
    count: rows.length, getPosition: (row) => findRow(rows, row), getRow: (position) => rows[position]!,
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

interface MaskedOrder extends TableRowOrder {
  readonly masked: { readonly mask: RowMask; readonly starts: Uint32Array };
}

/**
 * The marked rows in ascending order, without a list of them. It counts the
 * rows before every block of words, and finds a row by its place among them (Jacobson,
 * "Space-efficient static trees and graphs", FOCS 1989, https://doi.org/10.1109/SFCS.1989.63533).
 * `known` can have the first rows already.
 */
export function createMaskedOrder(mask: RowMask, known?: TableRowOrder): TableRowOrder {
  const starts = new Uint32Array(Math.ceil(mask.length / COUNTED_WORDS) + 1);
  const { masked } = (known ?? {}) as Partial<MaskedOrder>;
  // The last group can have got more rows.
  const first = masked !== undefined && continues(mask, masked.mask) ? Math.max(0, masked.starts.length - 2) : 0;
  if (first > 0) starts.set(masked!.starts.subarray(0, first + 1));
  const added = mask.subarray(first * COUNTED_WORDS);
  const counts = countMaskBlocks(added) ?? Uint32Array.from({ length: starts.length - 1 - first }, (_, group) =>
    countRowMask(added.subarray(group * COUNTED_WORDS, (group + 1) * COUNTED_WORDS)));
  for (let group = first + 1; group < starts.length; group += 1) starts[group] = starts[group - 1]! + counts[group - 1 - first]!;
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
  const order: MaskedOrder = {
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
    masked: { mask, starts },
    read,
  };
  return order;
}

/** Rows in their own order. Nobody may change the mask later. `known` can have the first rows already. */
export function createOwnOrder(mask: RowMask | null, rowCount: number, known?: TableRowOrder): TableRowOrder {
  if (mask === null || isKnownFullRowMask(mask, rowCount)) return createPlainOrder(rowCount);
  const order = createMaskedOrder(mask, known);
  return order.count === rowCount ? createPlainOrder(rowCount) : order;
}

/** Whether all rows of `order` are at the same positions in `next`, for rows in their own order. */
export function keepsPlaces(next: TableRowOrder, order: TableRowOrder): boolean {
  const [{ masked }, { masked: before }] = [next, order] as Partial<MaskedOrder>[] as [Partial<MaskedOrder>, Partial<MaskedOrder>];
  if (masked !== undefined && before !== undefined) return continues(masked.mask, before.mask);
  return Boolean(order.isPlain) && (next.isPlain || masked !== undefined) && next.count >= order.count
    && (order.count === 0 || next.getPosition(order.count - 1) === order.count - 1);
}

/** Leaves out the rows that are not in the mask. `sorted` is null for rows in their own order. */
export function* filterOrder(sorted: Uint32Array | null, mask: RowMask | null, rowCount: number): RowWork<TableRowOrder> {
  if (mask === null) return sorted === null ? createPlainOrder(rowCount) : createListedOrder(sorted);
  if (sorted === null) {
    // An application can write into its mask later.
    const own = resizeRowMask(mask, rowCount);
    return createOwnOrder(own === mask ? mask.slice() : own, rowCount);
  }
  const kept = yield* keepOnWorkers(sorted, mask);
  if (kept !== undefined) return createListedOrder(kept);
  const rows = new Uint32Array(countMaskedRows(mask, rowCount));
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

/** New rows wait at the end. `all` has them behind the same rows as `order`, all in their own order. */
export function appendRows(order: TableRowOrder, all: TableRowOrder): TableRowOrder {
  if (keepsPlaces(all, order)) return all;
  // Many batches still are a single step.
  const { before = order } = order as Partial<AppendedOrder>;
  const { count: start } = before;
  const appended: AppendedOrder = {
    before, count: all.count,
    getPosition(row) {
      const position = all.getPosition(row);
      return position < 0 || position >= start ? position : before.getPosition(row);
    },
    getRow: (position) => position < start ? before.getRow(position) : all.getRow(position),
    mark(from, to, rowCount) {
      if (from >= start) return all.mark(from, to, rowCount);
      // The order before keeps its marks for the next call.
      const mask = before.mark(from, Math.min(to, start), rowCount).slice();
      if (to > start) all.mark(start, to, rowCount).forEach((word, index) => { mask[index]! |= word; });
      return mask;
    },
    read(from, to) {
      if (from >= start) return all.read(from, to);
      const rows = new Uint32Array(to - from);
      rows.set(before.read(from, Math.min(to, start)));
      if (to > start) rows.set(all.read(start, to), start - from);
      return rows;
    },
  };
  return appended;
}

interface AppendedOrder extends TableRowOrder {
  readonly before: TableRowOrder;
}

export function intersectMasks(left: RowMask | null | undefined, right: RowMask | null | undefined): RowMask | null {
  if (!left || !right) return left ?? right ?? null;
  const mask = left.slice();
  // A stream can add rows after a zoom. They are not part of it.
  for (let index = 0; index < mask.length; index += 1) mask[index]! &= right[index] ?? 0;
  return mask;
}

/** Adds rows behind those of a mask that nobody changes. They are not marked. */
export const growRowMask = (mask: RowMask, rowCount: number): RowMask =>
  mask.length === rowMaskLength(rowCount) ? mask : extendColumn(mask, rowMaskLength(rowCount));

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
