import { extendColumn } from '../../plot-engine/core/growingColumn.js';

/** One bit per source row, least significant bit first. Bits past the row count stay zero. */
export type RowMask = Uint32Array;

export const isRowMarked = (mask: RowMask, row: number): boolean => (mask[row >>> 5]! >>> (row & 31) & 1) !== 0;

export function assertRowCount(rowCount: number): void {
  if (!Number.isSafeInteger(rowCount) || rowCount < 0 || rowCount > 0xffff_ffff) {
    throw new TypeError('rowCount must be an unsigned 32-bit integer.');
  }
}

export function rowMaskLength(rowCount: number): number {
  return Math.ceil(rowCount / 32);
}

/** Bits of the last word that belong to rows. */
function lastWordBits(rowCount: number): number {
  return rowCount % 32 === 0 ? 0xffff_ffff : 0xffff_ffff >>> (32 - rowCount % 32);
}

/** `known` is the one of fewer rows. */
export function createFullRowMask(rowCount: number, known?: RowMask): RowMask {
  const length = rowMaskLength(rowCount);
  const from = known === undefined ? 0 : Math.max(0, known.length - 1);
  const mask = (known === undefined ? new Uint32Array(length) : extendColumn(known, length, from)).fill(0xffff_ffff, from);
  if (mask.length > 0) mask[mask.length - 1] = lastWordBits(rowCount);
  return setRowMaskCount(mask, rowCount);
}

export function createRowMask(rows: Uint32Array | readonly number[], rowCount: number): RowMask {
  assertRowCount(rowCount);
  const mask = new Uint32Array(rowMaskLength(rowCount));
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (!Number.isInteger(row) || row < 0 || row >= rowCount) {
      throw new TypeError(`Row ${row} is outside the ${rowCount} rows.`);
    }
    mask[row >>> 5]! |= 1 << (row & 31);
  }
  return mask;
}

export function assertRowMask(mask: RowMask, rowCount: number): void {
  if (!(mask instanceof Uint32Array) || mask.length !== rowMaskLength(rowCount)) {
    throw new TypeError(`Expected a row mask of ${rowMaskLength(rowCount)} words for ${rowCount} rows.`);
  }
  if (mask.length > 0 && (mask[mask.length - 1]! & ~lastWordBits(rowCount)) !== 0) {
    throw new TypeError(`The row mask marks rows past the last of ${rowCount} rows.`);
  }
}

export function countBits(word: number): number {
  word -= (word >>> 1) & 0x5555_5555;
  word = (word & 0x3333_3333) + ((word >>> 2) & 0x3333_3333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f_0f0f, 0x0101_0101) >>> 24;
}

export function countRowMask(mask: RowMask): number {
  let count = 0;
  for (let index = 0; index < mask.length; index += 1) count += countBits(mask[index]!);
  return count;
}

/** @internal Leaves out bits past the last row, which the masks of an application can have. */
export function countMaskedRows(mask: RowMask, rowCount: number): number {
  const words = rowCount >>> 5;
  const rest = rowCount % 32 === 0 ? 0 : (mask[words] ?? 0) & lastWordBits(rowCount);
  return countRowMask(mask.subarray(0, words)) + countBits(rest);
}

const counts = new WeakMap<RowMask, number>();

/** The same as `countRowMask`, for masks that no longer change. */
export function getRowMaskCount(mask: RowMask): number {
  let count = counts.get(mask);
  if (count === undefined) counts.set(mask, count = countRowMask(mask));
  return count;
}

/** Whether this mask is known to mark all rows. Does not look at other masks. */
export function isKnownFullRowMask(mask: RowMask, rowCount: number): boolean {
  return counts.get(mask) === rowCount;
}

/** Remembers the count of a mask that no longer changes, for whoever knows it already. */
export function setRowMaskCount(mask: RowMask, count: number): RowMask {
  counts.set(mask, count);
  return mask;
}

export function isRowMaskEmpty(mask: RowMask): boolean {
  for (let index = 0; index < mask.length; index += 1) if (mask[index] !== 0) return false;
  return true;
}

export function equalRowMasks(left: RowMask, right: RowMask): boolean {
  if (left === right) return true;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return left.length === right.length;
}

/** Marked rows in ascending order. */
export function rowMaskToIndices(mask: RowMask): Uint32Array {
  const rows = new Uint32Array(countRowMask(mask));
  let count = 0;
  for (let index = 0; index < mask.length; index += 1) {
    let word = mask[index]!;
    const first = index * 32;
    if (word === 0xffff_ffff) {
      for (let row = first; row < first + 32; row += 1) rows[count++] = row;
      continue;
    }
    while (word !== 0) {
      const bit = word & -word;
      rows[count++] = first + 31 - Math.clz32(bit);
      word ^= bit;
    }
  }
  return rows;
}

/** The masks of linked charts, and whether their gesture still runs. */
const linkedMasks = new WeakMap<RowMask, boolean>();

/** Whether a link made this mask, so that it no longer changes. An app can write other rows into its own ones. */
export function isLinkedRowMask(mask: RowMask): boolean {
  return linkedMasks.has(mask);
}

/** Whether these rows belong to a gesture that still runs, so that a chart may show them step by step. */
export function isPreviewRowMask(mask: RowMask | undefined): boolean {
  return mask !== undefined && linkedMasks.get(mask) === true;
}

export function markLinkedRowMask(mask: RowMask, isPreview: boolean): void {
  linkedMasks.set(mask, isPreview);
}

const indicesByMask = new WeakMap<RowMask, Uint32Array>();

/** The same list on every call, for masks that no longer change. */
export function getRowMaskIndices(mask: RowMask): Uint32Array {
  let rows = indicesByMask.get(mask);
  if (rows === undefined) indicesByMask.set(mask, rows = rowMaskToIndices(mask));
  return rows;
}

export type RowMaskOperation = 'intersect' | 'subtract' | 'union';

/** Always returns a new mask. */
export function combineRowMasks(left: RowMask, right: RowMask, operation: RowMaskOperation): RowMask {
  const mask = left.slice();
  if (operation === 'union') for (let i = 0; i < mask.length; i += 1) mask[i]! |= right[i]!;
  else if (operation === 'subtract') for (let i = 0; i < mask.length; i += 1) mask[i]! &= ~right[i]!;
  else for (let i = 0; i < mask.length; i += 1) mask[i]! &= right[i]!;
  return mask;
}

type Combinations = WeakMap<RowMask, WeakMap<RowMask, RowMask>>;
const combinations: Record<'intersect' | 'union', Combinations> = { intersect: new WeakMap(), union: new WeakMap() };

/** The same mask on every call, for masks that no longer change. Charts that share it also share what they derive from it. */
export function getCombinedRowMask(left: RowMask, right: RowMask, operation: 'intersect' | 'union'): RowMask {
  const all = combinations[operation];
  let known = all.get(left);
  if (known === undefined) all.set(left, known = new WeakMap());
  let mask = known.get(right);
  if (mask === undefined) known.set(right, mask = combineRowMasks(left, right, operation));
  return mask;
}
