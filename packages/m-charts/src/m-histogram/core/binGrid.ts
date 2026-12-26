import type { KernelCells, KernelNumbers } from '../../plot-engine/core/rowKernels.js';

/** Which values belong to which bin. Only values from `min` to `max` count. */
export interface BinGrid {
  readonly binCount: number;
  readonly firstBin: number;
  /** This value always belongs to the last bin. */
  readonly last: number;
  readonly max: number;
  readonly min: number;
  readonly origin: number;
  readonly size: number;
}

/** Rounding can leave a value next to the edge of the view without a bin. That is -1. */
export function findBin(grid: BinGrid, value: number): number {
  if (value === grid.last) return grid.binCount - 1;
  // Every backend counts from the origin of the domain. Counting from the first
  // visible bin can round a decimal value into the bin next to it.
  const bin = Math.floor((value - grid.origin) / grid.size) - grid.firstBin;
  return bin >= 0 && bin < grid.binCount ? bin : -1;
}

/** The bin of values outside of the view. */
export const OUTSIDE = -2;

/** The bin, -1 for a value of the view without one, or `OUTSIDE`. */
export function classifyValue(grid: BinGrid, value: number): number {
  return value >= grid.min && value <= grid.max ? findBin(grid, value) : OUTSIDE;
}

/** The same bins as cells between numbers, for loops that only compare. */
export interface BinCells extends KernelCells {
  /** The bin of each cell. A bin can have several cells. */
  readonly bins: Int32Array;
}

/** Null when no value of the column can be in view. */
export function createBinCells(grid: BinGrid, values: KernelNumbers): BinCells | null {
  if (!(grid.min <= grid.max)) return null;
  if (isNumberGrid(values, grid)) {
    const starts = Float64Array.from({ length: grid.binCount + 1 }, (_, bin) => grid.min + bin);
    return { bins: Int32Array.from(starts, (_, cell) => cell === 0 ? OUTSIDE : cell - 1), starts, values };
  }
  const edges = [grid.min, getNext(grid.max)];
  if (grid.last === grid.last) edges.push(grid.last, getNext(grid.last));
  for (let bin = 0; bin <= grid.binCount; bin += 1) edges.push(findBinStart(grid, bin));
  const starts: number[] = [];
  const bins: number[] = [OUTSIDE];
  for (const start of Float64Array.from(edges, (edge) => roundUp(values, edge)).sort()) {
    const bin = start === Infinity ? OUTSIDE : classifyValue(grid, start);
    if (bin === bins.at(-1) || start === starts.at(-1)) continue;
    starts.push(start);
    bins.push(bin);
  }
  if (starts.length === 0) return null;
  // The cell after the last start is cell zero again.
  return { bins: Int32Array.from(bins.slice(0, -1)), starts: Float64Array.from(starts), values };
}

/** The smallest number that belongs to this bin or to a later one. Rounding decides that, so it is searched for. */
function findBinStart({ firstBin, origin, size }: BinGrid, bin: number): number {
  return findStart(
    origin + (firstBin + bin) * size, Math.max(Math.abs(origin), size),
    (value) => Math.floor((value - origin) / size) - firstBin < bin,
  );
}

/** The first number that `isBefore` is false for, close to a guess. Its error comes from numbers up to `scale`. */
export function findStart(guess: number, scale: number, isBefore: (value: number) => boolean): number {
  const from = Number.isFinite(guess) ? guess : 0;
  const precision = Math.max(Math.abs(from), scale, Number.MIN_VALUE / 2 ** -50) * 2 ** -50;
  let low = from;
  let high = from;
  for (let step = precision; !isBefore(low); step *= 2) {
    if (low === -Number.MAX_VALUE) return low;
    low = Math.max(-Number.MAX_VALUE, low - step);
  }
  for (let step = precision; isBefore(high); step *= 2) {
    if (high === Number.MAX_VALUE) return Infinity;
    high = Math.min(Number.MAX_VALUE, high + step);
  }
  for (;;) {
    const middle = low / 2 + high / 2;
    if (middle <= low || middle >= high) return high;
    if (isBefore(middle)) low = middle;
    else high = middle;
  }
}

const float = new Float64Array(1);
const bits = new BigInt64Array(float.buffer);

/** The number after this one. */
export function getNext(value: number): number {
  if (value === Infinity) return value;
  // Adding zero turns -0 into 0.
  float[0] = value + 0;
  bits[0]! += value >= 0 ? 1n : -1n;
  return float[0];
}

const float32 = new Float32Array(1);
const bits32 = new Int32Array(float32.buffer);

/** A bin for each number of a column of 8 or 16 bits. The bins of any other grid are sums of these. Null for other columns. */
export function createNumberGrid(values: KernelNumbers): BinGrid | null {
  if (!isCompact(values)) return null;
  const binCount = 256 ** values.BYTES_PER_ELEMENT;
  const min = values instanceof Int8Array || values instanceof Int16Array ? -binCount / 2 : 0;
  return { binCount, firstBin: 0, last: Number.NaN, max: min + binCount - 1, min, origin: min, size: 1 };
}

export function isNumberGrid(values: KernelNumbers, { binCount, max, min, origin, size }: BinGrid): boolean {
  const grid = createNumberGrid(values);
  return grid !== null && size === 1 && binCount === grid.binCount && origin === grid.min && min === grid.min && max === grid.max;
}

export type CompactNumbers = Int8Array | Int16Array | Uint8Array | Uint16Array;

export function isCompact(values: KernelNumbers): values is CompactNumbers {
  return values instanceof Uint8Array || values instanceof Uint16Array || values instanceof Int8Array || values instanceof Int16Array;
}

/** The smallest number from `value` on that the column can hold, as far as it matters for a comparison. */
export function roundUp(values: KernelNumbers, value: number): number {
  // Adding zero turns -0 into 0.
  if (!(values instanceof Float32Array)) return values instanceof Float64Array ? value : Math.ceil(value) + 0;
  float32[0] = value + 0;
  if (float32[0] < value) bits32[0]! += value >= 0 ? 1 : -1;
  return float32[0];
}
