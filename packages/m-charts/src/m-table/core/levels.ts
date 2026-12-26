import { countBits, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { TableColumnSource } from './columns.js';
import { hasRow, type TableRowOrder } from './rows.js';
import { ROWS_PER_STEP, type RowWork } from './work.js';

export const BLOCK_ROWS = 128;
/** Blocks that share a coarse block. */
const COARSE_BLOCKS = 32;
const COARSE_BLOCKS_PER_STEP = ROWS_PER_STEP / BLOCK_ROWS / COARSE_BLOCKS;
/** More different values share the last color. */
export const MAX_CATEGORIES = 8;

/** Range, average and number of the values in every block of rows. Single precision would lose the differences of large numbers. */
export interface NumberLevel {
  readonly count: Uint16Array;
  readonly max: Float64Array;
  readonly mean: Float64Array;
  readonly min: Float64Array;
  readonly rows: number;
}

/** How often each of the frequent values is in every block of rows, `MAX_CATEGORIES + 1` numbers per block. */
export interface CategoryLevel {
  readonly counts: Uint8Array | Uint16Array;
  readonly rows: number;
}

/** What a line of the overview shows when it stands for many rows. */
export type TableColumnLevels =
  | { readonly kind: 'categories'; readonly levels: readonly CategoryLevel[] }
  | { readonly kind: 'numbers'; readonly levels: readonly NumberLevel[] };

const createNumberLevel = (length: number, rows: number): NumberLevel => ({
  count: new Uint16Array(length), max: new Float64Array(length), mean: new Float64Array(length), min: new Float64Array(length), rows,
});

/** Levels of the first `count` positions, whose rows are still the same. */
export interface KnownLevels {
  readonly count: number;
  readonly levels: TableColumnLevels | null;
}

/** The first coarse block that `known` does not have in full. */
const getFirstBlock = (known: KnownLevels | undefined) => Math.floor((known?.levels == null ? 0 : known.count) / BLOCK_ROWS / COARSE_BLOCKS);

export function* createNumberLevels(order: TableRowOrder, read: (row: number) => number, known?: KnownLevels): RowWork<TableColumnLevels> {
  const { count: rowCount } = order;
  const fine = createNumberLevel(Math.ceil(rowCount / BLOCK_ROWS), BLOCK_ROWS);
  const coarse = createNumberLevel(Math.ceil(fine.count.length / COARSE_BLOCKS), BLOCK_ROWS * COARSE_BLOCKS);
  const first = getFirstBlock(known);
  if (first > 0) {
    [fine, coarse].forEach((level, index) => {
      const before = known!.levels!.levels[index] as NumberLevel;
      for (const key of ['count', 'max', 'mean', 'min'] as const) level[key].set(before[key].subarray(0, first * (index === 0 ? COARSE_BLOCKS : 1)));
    });
  }
  for (let target = first; target < coarse.count.length; target += COARSE_BLOCKS_PER_STEP) {
    const start = target * COARSE_BLOCKS * BLOCK_ROWS;
    const rows = order.read(start, Math.min(rowCount, start + ROWS_PER_STEP));
    for (let block = target; block < Math.min(coarse.count.length, target + COARSE_BLOCKS_PER_STEP); block += 1) {
      fillNumberBlocks(fine, coarse, block, rows, start, read);
    }
    yield;
  }
  return { kind: 'numbers', levels: [fine, coarse] };
}

// Browsers compile a loop much better outside of a generator.
function fillNumberBlocks(
  fine: NumberLevel, coarse: NumberLevel, target: number, rows: Uint32Array, start: number, read: (row: number) => number,
): void {
  let totalCount = 0;
  let totalMax = -Infinity;
  let totalMin = Infinity;
  let totalSum = 0;
  for (let block = target * COARSE_BLOCKS, last = Math.min(fine.count.length, block + COARSE_BLOCKS); block < last; block += 1) {
    let count = 0;
    let max = -Infinity;
    let min = Infinity;
    let sum = 0;
    for (let index = block * BLOCK_ROWS - start, end = Math.min(rows.length, index + BLOCK_ROWS); index < end; index += 1) {
      const value = read(rows[index]!);
      if (Number.isNaN(value)) continue;
      count += 1;
      sum += value;
      if (value > max) max = value;
      if (value < min) min = value;
    }
    fine.count[block] = count;
    fine.max[block] = max;
    fine.mean[block] = count === 0 ? 0 : sum / count;
    fine.min[block] = min;
    totalCount += count;
    totalMax = Math.max(totalMax, max);
    totalMin = Math.min(totalMin, min);
    totalSum += sum;
  }
  coarse.count[target] = totalCount;
  coarse.max[target] = totalMax;
  coarse.mean[target] = totalCount === 0 ? 0 : totalSum / totalCount;
  coarse.min[target] = totalMin;
}

/** `getCode` is below `MAX_CATEGORIES`, `MAX_CATEGORIES` for other values and -1 for missing ones. */
export function* createCategoryLevels(order: TableRowOrder, getCode: (row: number) => number, known?: KnownLevels): RowWork<TableColumnLevels> {
  const { count: rowCount } = order;
  const size = MAX_CATEGORIES + 1;
  const blockCount = Math.ceil(rowCount / BLOCK_ROWS);
  const fine = new Uint8Array(blockCount * size);
  const first = getFirstBlock(known);
  if (first > 0) fine.set((known!.levels!.levels[0] as CategoryLevel).counts.subarray(0, first * COARSE_BLOCKS * size));
  for (let start = first * COARSE_BLOCKS * BLOCK_ROWS; start < rowCount; start += ROWS_PER_STEP) {
    countCategories(fine, order.read(start, Math.min(rowCount, start + ROWS_PER_STEP)), getCode, start);
    yield;
  }
  const coarse = new Uint16Array(Math.ceil(blockCount / COARSE_BLOCKS) * size);
  for (let block = 0; block < blockCount; block += 1) {
    const target = Math.floor(block / COARSE_BLOCKS) * size;
    for (let code = 0; code < size; code += 1) coarse[target + code]! += fine[block * size + code]!;
  }
  return { kind: 'categories', levels: [{ counts: fine, rows: BLOCK_ROWS }, { counts: coarse, rows: BLOCK_ROWS * COARSE_BLOCKS }] };
}

function countCategories(counts: Uint8Array, rows: Uint32Array, getCode: (row: number) => number, start: number): void {
  for (let index = 0; index < rows.length; index += 1) {
    const code = getCode(rows[index]!);
    if (code >= 0) counts[Math.floor((start + index) / BLOCK_ROWS) * (MAX_CATEGORIES + 1) + code]! += 1;
  }
}

/** Selected rows in every block of rows. */
export function* countSelectedRows(order: TableRowOrder, mask: RowMask): RowWork<Uint8Array> {
  const { count: rowCount } = order;
  const counts = new Uint8Array(Math.ceil(rowCount / BLOCK_ROWS));
  if (order.isPlain) {
    countBlockBits(counts, mask);
    return counts;
  }
  for (let start = 0; start < rowCount; start += ROWS_PER_STEP) {
    countMarked(counts, order.read(start, Math.min(rowCount, start + ROWS_PER_STEP)), mask, start);
    yield;
  }
  return counts;
}

function countBlockBits(counts: Uint8Array, mask: RowMask): void {
  const wordCount = BLOCK_ROWS / 32;
  for (let block = 0; block < counts.length; block += 1) {
    let count = 0;
    for (let word = block * wordCount, end = Math.min(mask.length, word + wordCount); word < end; word += 1) count += countBits(mask[word]!);
    counts[block] = count;
  }
}

function countMarked(counts: Uint8Array, rows: Uint32Array, mask: RowMask, start: number): void {
  for (let index = 0; index < rows.length; index += 1) {
    if (hasRow(mask, rows[index]!)) counts[Math.floor((start + index) / BLOCK_ROWS)]! += 1;
  }
}

/** How much of each pixel of a scrollbar is selected, from 0 to 1. */
export function createSelectionMarks(order: TableRowOrder, mask: RowMask, counts: Uint8Array, length: number): Float32Array {
  const { count: rowCount } = order;
  const shares = new Float32Array(length);
  const rowsPerMark = rowCount / length;
  // Blocks that span several pixels are too coarse, and few rows are quick to read.
  const isFine = rowsPerMark < BLOCK_ROWS;
  const [step, itemCount] = isFine ? [1, rowCount] : [BLOCK_ROWS, counts.length];
  const perMark = Math.max(step, rowsPerMark);
  for (let index = 0; index < itemCount; index += 1) {
    const count = !isFine ? counts[index]! : hasRow(mask, order.getRow(index)) ? 1 : 0;
    if (count === 0) continue;
    const from = Math.min(length - 1, Math.floor(index * step / rowsPerMark));
    const to = isFine ? Math.max(from + 1, Math.min(length, Math.round((index + 1) / rowsPerMark))) : from + 1;
    for (let mark = from; mark < to; mark += 1) shares[mark]! += count / perMark;
  }
  return shares.map((share) => Math.min(1, share));
}

/** The frequent values of a column, most frequent first. */
export function findCategories(source: TableColumnSource, rows: readonly number[]): readonly unknown[] | null {
  const counts = new Map<unknown, number>();
  let count = 0;
  for (const row of rows) {
    const value = source.values[row];
    if (value == null || Number.isNaN(value)) continue;
    count += 1;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  // Names and other free text have no color of their own.
  if (counts.size > MAX_CATEGORIES && counts.size > count / 3) return null;
  return [...counts].sort((left, right) => right[1] - left[1]).slice(0, MAX_CATEGORIES).map(([value]) => value);
}
