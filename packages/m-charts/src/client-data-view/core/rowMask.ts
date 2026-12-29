import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createRowRunner } from '../../plot-engine/core/rowKernels.js';

/** One bit per source row, least significant bit first. Bits past the row count stay zero. */
export type RowMask = Uint32Array;

/** With fewer rows, a kernel is no faster than a loop. */
const MIN_KERNEL_ROWS = 2 ** 18;

const counts = new WeakMap<RowMask, number>();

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

/**
 * @internal The same rows with room for others up to `nextCount`. The caller writes the words from `from` on. Both share their
 * memory, unless the mask ends within a word: whoever has it must not find new rows there.
 */
export function extendRowMask(mask: RowMask, rowCount: number, nextCount: number, from = rowCount >>> 5): RowMask {
  const length = rowMaskLength(nextCount);
  if (rowCount % 32 === 0) return extendColumn(mask, length, from);
  const longer = new Uint32Array(length);
  longer.set(mask);
  markAppended(longer, mask);
  return longer;
}

/** `known` is the one of the first `knownCount` rows. */
export function createFullRowMask(rowCount: number, known?: RowMask, knownCount = 0): RowMask {
  const from = known === undefined ? 0 : knownCount >>> 5;
  const mask = (known === undefined ? new Uint32Array(rowMaskLength(rowCount)) : extendRowMask(known, knownCount, rowCount)).fill(0xffff_ffff, from);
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

/** The same rows for a longer or shorter plot. A mask that fits already stays the same. */
export function resizeRowMask(mask: RowMask, rowCount: number): RowMask {
  const length = rowMaskLength(rowCount);
  const last = lastWordBits(rowCount);
  if (mask.length === length && (length === 0 || (mask[length - 1]! & ~last) === 0)) return mask;
  const resized = new Uint32Array(length);
  resized.set(mask.subarray(0, length));
  if (length > 0) resized[length - 1]! &= last;
  return resized;
}

export function countBits(word: number): number {
  word -= (word >>> 1) & 0x5555_5555;
  word = (word & 0x3333_3333) + ((word >>> 2) & 0x3333_3333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f_0f0f, 0x0101_0101) >>> 24;
}

export function countRowMask(mask: RowMask): number {
  const rowCount = mask.length * 32;
  const runner = rowCount < MIN_KERNEL_ROWS ? null : createRowRunner({ mask, op: 'mask' });
  if (runner !== null) return runner.run(0, rowCount).markedCount;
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

/** @internal For masks that no longer change. They can have bits past the last row. */
export function showsAllRows(mask: RowMask, rowCount: number): boolean {
  const rest = (mask[mask.length - 1] ?? 0) & ~lastWordBits(rowCount);
  return mask.length === rowMaskLength(rowCount) && getRowMaskCount(mask) - countBits(rest) === rowCount;
}

/** The same as `countRowMask`, for masks that no longer change. */
export function getRowMaskCount(mask: RowMask): number {
  let count = counts.get(mask);
  if (count === undefined) counts.set(mask, count = countRowMask(mask));
  return count;
}

/** Whether this mask is known to mark all rows. Does not look at other masks. One that was made for other rows can have as many marks and still lack a row. */
export function isKnownFullRowMask(mask: RowMask, rowCount: number): boolean {
  return counts.get(mask) === rowCount && mask.length === rowMaskLength(rowCount) && (rowCount === 0 || mask[mask.length - 1] === lastWordBits(rowCount));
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
  return listMaskedRows(mask, 0);
}

/** @internal The same for a part of a mask that begins with the word `firstWord`. */
export function listMaskedRows(mask: RowMask, firstWord: number): Uint32Array {
  const rows = new Uint32Array(countRowMask(mask));
  let count = 0;
  for (let index = 0; index < mask.length; index += 1) {
    let word = mask[index]!;
    const first = (firstWord + index) * 32;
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
  const rowCount = left.length * 32;
  if (rowCount >= MIN_KERNEL_ROWS && right.length >= left.length) {
    const [first, second] = [{ mask: left, op: 'mask' }, { mask: right, op: 'mask' }] as const;
    const runner = createRowRunner({
      args: [first, operation === 'subtract' ? { arg: second, op: 'not' } : second], op: operation === 'union' ? 'or' : 'and',
    });
    if (runner !== null) {
      const mask = runner.createMask(rowCount);
      runner.run(0, rowCount, mask);
      return mask;
    }
  }
  const mask = left.slice();
  if (operation === 'union') for (let i = 0; i < mask.length; i += 1) mask[i]! |= right[i]!;
  else if (operation === 'subtract') for (let i = 0; i < mask.length; i += 1) mask[i]! &= ~right[i]!;
  else for (let i = 0; i < mask.length; i += 1) mask[i]! &= right[i]!;
  return mask;
}

/** Marks the rows of `added` in a mask that nobody else has yet. */
export function uniteInto(mask: RowMask, added: RowMask): void {
  for (let word = 0; word < mask.length; word += 1) mask[word]! |= added[word]!;
}

/**
 * @internal Combines the masks of a stream. When all of them go on from the ones of the last call,
 * only words with new rows cost something, and the result goes on from the last one.
 */
export class GrowingRowMask {
  private last: { readonly mask: RowMask; readonly parts: readonly RowMask[]; readonly rowCount: number } | null = null;

  constructor(private readonly operation: 'intersect' | 'union') {}

  combine(parts: readonly RowMask[], rowCount: number): RowMask {
    const { last } = this;
    if (last?.rowCount === rowCount && parts.length === last.parts.length && parts.every((part, index) => part === last.parts[index])) return last.mask;
    const isLonger = last !== null && last.rowCount <= rowCount && parts.length === last.parts.length &&
      parts.every((part, index) => continues(part, last.parts[index]!));
    const first = isLonger ? last.rowCount >>> 5 : 0;
    const length = rowMaskLength(rowCount);
    const [left, ...others] = parts.map((part) => part.subarray(first, length));
    let added = resizeRowMask(left!, rowCount - first * 32);
    for (const other of others) added = combineRowMasks(added, other, this.operation);
    if (length > first) added[length - first - 1]! &= lastWordBits(rowCount);
    let mask = added;
    if (isLonger) {
      const count = getRowMaskCount(last.mask) - countRowMask(last.mask.subarray(first)) + countRowMask(added);
      mask = extendRowMask(last.mask, last.rowCount, rowCount);
      mask.set(added, first);
      setRowMaskCount(mask, count);
    }
    this.last = { mask, parts, rowCount };
    return mask;
  }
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
