import { countBits, countRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { extendColumn, type NumberColumn } from '../../plot-engine/core/growingColumn.js';
import { countKinds, gatherMarks, summarizeRows, SUMMARY_ROWS, type NumberKernel } from '../../plot-engine/core/rowKernels.js';
import type { TableColumnSource } from './columns.js';
import { createListedOrder, hasRow, type TableRowOrder } from './rows.js';
import { findFirst, type SearchedOrder } from './search.js';
import { QuickSteps, ROWS_PER_STEP, type RowWork } from './work.js';

export const BLOCK_ROWS = SUMMARY_ROWS;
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

/** `known` has the first `kept` blocks already. */
function createNumberLevel(length: number, rows: number, known: NumberLevel | undefined, kept: number): NumberLevel {
  const extend = <T extends NumberColumn>(values: T) => extendColumn(values, length, kept);
  if (known !== undefined) return { count: extend(known.count), max: extend(known.max), mean: extend(known.mean), min: extend(known.min), rows };
  return { count: new Uint16Array(length), max: new Float64Array(length), mean: new Float64Array(length), min: new Float64Array(length), rows };
}

/** Levels of the first `count` positions, whose rows are still the same. */
export interface KnownLevels {
  readonly count: number;
  readonly levels: TableColumnLevels | null;
}

/** The first coarse block that `known` does not have in full. */
const getFirstBlock = (known: KnownLevels | undefined) => Math.floor((known?.levels == null ? 0 : known.count) / BLOCK_ROWS / COARSE_BLOCKS);

/** `summary` calculates the same as `read`, when there is a kernel for it. */
export function* createNumberLevels(
  order: TableRowOrder, read: (row: number) => number, known?: KnownLevels, summary: NumberKernel | null = null,
): RowWork<TableColumnLevels> {
  const { count: rowCount } = order;
  const first = getFirstBlock(known);
  const [knownFine, knownCoarse] = first === 0 ? [] : known!.levels!.levels as readonly NumberLevel[];
  const fine = createNumberLevel(Math.ceil(rowCount / BLOCK_ROWS), BLOCK_ROWS, knownFine, first * COARSE_BLOCKS);
  const coarse = createNumberLevel(Math.ceil(fine.count.length / COARSE_BLOCKS), BLOCK_ROWS * COARSE_BLOCKS, knownCoarse, first);
  const steps = new QuickSteps();
  for (let start = first * COARSE_BLOCKS * BLOCK_ROWS, end = start; summary !== null && start < rowCount; start = end) {
    end = Math.min(rowCount, start + steps.rows);
    const numbers = steps.run(() => (order.isPlain ? summarizeRows(summary, start, end) : summarizeRows(summary, 0, end - start, order.read(start, end))));
    if (numbers === null) break;
    for (let block = start / BLOCK_ROWS; block < Math.ceil(end / BLOCK_ROWS); block += 1) {
      const at = (block - start / BLOCK_ROWS) * 4;
      const count = numbers[at]!;
      fine.count[block] = count;
      fine.max[block] = numbers[at + 1]!;
      fine.mean[block] = count === 0 ? 0 : numbers[at + 2]! / count;
      fine.min[block] = numbers[at + 3]!;
    }
    joinNumberBlocks(fine, coarse, start / BLOCK_ROWS / COARSE_BLOCKS, Math.ceil(end / BLOCK_ROWS / COARSE_BLOCKS), numbers);
    if (end === rowCount) return { kind: 'numbers', levels: [fine, coarse] };
    yield;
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

/** `numbers` has the sums from the block `from` on, as a mean does not give back the exact one. Browsers compile a loop much better outside of a generator. */
function joinNumberBlocks(fine: NumberLevel, coarse: NumberLevel, from: number, to: number, numbers: Float64Array): void {
  for (let target = from; target < to; target += 1) {
    let count = 0;
    let max = -Infinity;
    let min = Infinity;
    let sum = 0;
    for (let block = target * COARSE_BLOCKS, end = Math.min(fine.count.length, block + COARSE_BLOCKS); block < end; block += 1) {
      count += fine.count[block]!;
      max = Math.max(max, fine.max[block]!);
      min = Math.min(min, fine.min[block]!);
      sum += numbers[(block - from * COARSE_BLOCKS) * 4 + 2]!;
    }
    coarse.count[target] = count;
    coarse.max[target] = max;
    coarse.mean[target] = count === 0 ? 0 : sum / count;
    coarse.min[target] = min;
  }
}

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

/** `getCode` is below `MAX_CATEGORIES`, `MAX_CATEGORIES` for other values and -1 for missing ones. `codes` can have the same for the codes of a column. */
export function* createCategoryLevels(
  order: TableRowOrder, getCode: (row: number) => number, known?: KnownLevels, codes: ColumnKinds | null = null,
): RowWork<TableColumnLevels> {
  const { count: rowCount } = order;
  const size = MAX_CATEGORIES + 1;
  const blockCount = Math.ceil(rowCount / BLOCK_ROWS);
  const first = getFirstBlock(known);
  const [knownFine, knownCoarse] = first === 0 ? [] : known!.levels!.levels as readonly CategoryLevel[];
  const extend = <T extends Uint8Array | Uint16Array>(values: T, length: number, kept: number) => extendColumn(values, length * size, kept * size).fill(0, kept * size) as T;
  const fine = knownFine === undefined ? new Uint8Array(blockCount * size) : extend(knownFine.counts as Uint8Array, blockCount, first * COARSE_BLOCKS);
  let from = first * COARSE_BLOCKS * BLOCK_ROWS;
  const steps = new QuickSteps();
  while (codes !== null && from < rowCount) {
    const [start, end] = [from, Math.min(rowCount, from + steps.rows)];
    const counting = { ...codes, kindCount: size };
    const counts = steps.run(() => (order.isPlain ? countKinds(counting, start, end) : countKinds(counting, 0, end - start, order.read(start, end))));
    if (counts === null) break;
    fine.set(counts.subarray(0, Math.ceil((end - start) / BLOCK_ROWS) * size), start / BLOCK_ROWS * size);
    from = end;
    yield;
  }
  for (let start = from; start < rowCount; start += ROWS_PER_STEP) {
    countCategories(fine, order.read(start, Math.min(rowCount, start + ROWS_PER_STEP)), getCode, start);
    yield;
  }
  const coarseCount = Math.ceil(blockCount / COARSE_BLOCKS);
  const coarse = knownCoarse === undefined ? new Uint16Array(coarseCount * size) : extend(knownCoarse.counts as Uint16Array, coarseCount, first);
  for (let block = first * COARSE_BLOCKS; block < blockCount; block += 1) {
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

/** The kind of each code of a column. */
export interface ColumnKinds {
  readonly codes: Uint8Array | Uint16Array;
  readonly kinds: Uint8Array;
}

/** Selected rows in every block of rows. */
export function* countSelectedRows(order: TableRowOrder, mask: RowMask): RowWork<Uint8Array> {
  const { count: rowCount } = order;
  const counts = new Uint8Array(Math.ceil(rowCount / BLOCK_ROWS));
  if (order.isPlain) {
    countBlockBits(counts, mask);
    return counts;
  }
  const steps = new QuickSteps();
  let from = 0;
  while (from < rowCount) {
    const [start, end] = [from, Math.min(rowCount, from + steps.rows)];
    const marks = steps.run(() => gatherMarks(mask, order.read(start, end)));
    if (marks === null) break;
    countBlockBits(counts.subarray(start / BLOCK_ROWS, Math.ceil(end / BLOCK_ROWS)), marks);
    from = end;
    yield;
  }
  for (let start = from; start < rowCount; start += ROWS_PER_STEP) {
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

/** The pixel of a scrollbar with a row, or with the first one of a block. */
const toMark = (row: number, rowsPerMark: number, length: number): number => Math.min(length - 1, Math.floor(row / rowsPerMark));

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
    const from = toMark(index * step, rowsPerMark, length);
    const to = isFine ? Math.max(from + 1, Math.min(length, Math.round((index + 1) / rowsPerMark))) : from + 1;
    for (let mark = from; mark < to; mark += 1) shares[mark]! += count / perMark;
  }
  return shares.map((share) => Math.min(1, share));
}

/** The same without a list of the rows, and how many of them are selected. Null when only the list can tell, unless there can be none. */
export function* searchSelectionMarks(
  order: SearchedOrder, mask: RowMask, length: number, canList = true,
): RowWork<{ readonly shares: Float32Array; readonly total: number } | null> {
  const { count: rowCount } = order;
  const rowsPerMark = rowCount / length;
  if (rowsPerMark < BLOCK_ROWS) {
    const rows = order.read(0, rowCount);
    return { shares: createSelectionMarks(createListedOrder(rows), mask, new Uint8Array(0), length), total: countRowMask(gatherMarks(mask, rows)!) };
  }
  const blockCount = Math.ceil(rowCount / BLOCK_ROWS);
  const starts = Array.from({ length: length + 1 }, (_, mark) =>
    Math.min(rowCount, BLOCK_ROWS * findFirst(0, blockCount, (block) => mark < length && toMark(block * BLOCK_ROWS, rowsPerMark, length) >= mark)));
  const counts = yield* order.countMarked(starts, mask, canList);
  return counts && { shares: Float32Array.from({ length }, (_, mark) => Math.min(1, (counts[mark + 1]! - counts[mark]!) / rowsPerMark)), total: counts[length]! };
}

/** The frequent values of a column, most frequent first. */
export function findCategories(source: TableColumnSource, rows: readonly number[], known?: ReadonlyMap<unknown, number> | null): readonly unknown[] | null {
  const counts = new Map<unknown, number>();
  let count = 0;
  for (const row of rows) {
    const value = source.values[row];
    if (value == null || Number.isNaN(value) || value === source.missingCode) continue;
    count += 1;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  // Names and other free text have no color of their own.
  if (counts.size > MAX_CATEGORIES && counts.size > count / 3) return null;
  const frequent = [...counts].sort((left, right) => right[1] - left[1]).slice(0, MAX_CATEGORIES).map(([value]) => value);
  // While rows arrive or another filter hides some, a color stays with its value.
  const countRows = (values: Iterable<unknown>) => [...values].reduce<number>((sum, value) => sum + (counts.get(value) ?? 0), 0);
  return known && countRows(known.keys()) >= countRows(frequent) * 0.9 ? [...known.keys()] : frequent;
}
