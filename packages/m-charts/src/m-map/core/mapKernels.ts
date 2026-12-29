import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { KERNEL_ROWS, TYPES, typeOf, type KernelNumbers } from '../../plot-engine/core/rowKernelProgram.js';
import { hasRowKernels, openKernelMemory, type KernelMemory } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS } from './buffers.js';
import { getCurves, latToRowUnits } from './mercator.js';

/** Rows that are sorted at once, so that they stay in the caches of the processor. */
export const SORT_ROWS = 2 ** 18;
export const DIGIT_BITS = 11;
export const DIGIT = 2 ** DIGIT_BITS;
/** X, Y and the row. */
export const RECORD_WORDS = 3;
/** Room that the kernels need behind an array. */
const SPARE = 3;
export const MAX_STEPS = 30;
/** See `getCurves`. */
const CURVE_WORDS = 4096 * 4;

/** Where the rows of an order come from: columns in degrees, or positions that are there already. */
export interface PositionSource {
  readonly count: number;
  /** Only these rows, one bit each. */
  readonly mask?: Uint32Array | null;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
  readonly isEncoded: boolean;
}

/** Memory of the kernels, one array after the other. */
interface Arena {
  readonly blocks: number;
  readonly counts: number;
  readonly curves: number;
  readonly entries: number;
  readonly grid: number;
  readonly places: number;
  readonly records: number;
  readonly rows: number;
  readonly samples: number;
  readonly starts: number;
  readonly end: number;
}

interface MapKernels {
  find_ends(kinds: number, length: number, rows: number): number;
  pack(rows: number, first: number, out: number): number;
  project(kindX: number, kindY: number, curves: number, rows: number): number;
  sort(
    from: number, count: number, grid: number, bits: number, entries: number, counts: number, first: number, samples: number,
    rows: number, places: number, blocks: number,
  ): void;
  split(from: number, count: number, grid: number, shift: number, squares: number, out: number, starts: number): void;
}

export const arena = ((): Arena => {
  let end = 0;
  const take = (bytes: number) => {
    const at = end;
    end += Math.ceil(bytes / 16) * 16;
    return at;
  };
  const room = SORT_ROWS + SPARE;
  return {
    curves: take(CURVE_WORDS * 8),
    grid: take(16),
    starts: take((DIGIT + 1) * 4),
    counts: take(DIGIT * 3 * 4),
    samples: take((MAX_STEPS + 1) * 12 + 4),
    records: take(room * RECORD_WORDS * 4),
    entries: take(room * 2 * 8),
    rows: take(SORT_ROWS * 4),
    places: take(SORT_ROWS * 8),
    blocks: take((SORT_ROWS / BLOCK_ROWS + 2 * (MAX_STEPS + 1)) * 16),
    end,
  };
})();
/** The squares of `split` and the records behind them take the memory of the entries. */
export const movedAt = arena.entries + Math.ceil((SORT_ROWS + SPARE) / 4) * 16;

/** Memory and functions for one uninterrupted piece of work. */
export function openMapKernels(): KernelMemory & { readonly kernels: MapKernels } | null {
  const memory = openKernelMemory(arena.end);
  if (memory === null) return null;
  return { ...memory, kernels: memory.exports as unknown as MapKernels };
}

export const isTyped: (values: ArrayLike<number>) => values is KernelNumbers = isNumberArray;

/** Whether kernels can read the rows. */
export const canUseKernels = ({ x, y }: Pick<PositionSource, 'x' | 'y'>): boolean => isTyped(x) && isTyped(y) && hasRowKernels();

/** Puts the values of a block into the memory of a kernel. */
function load({ buffer, columns }: KernelMemory, slot: number, values: ArrayLike<number>, from: number, to: number): number {
  const type = typeOf(values as KernelNumbers);
  const target = new TYPES[type]!(buffer, columns + slot * KERNEL_ROWS * 8, KERNEL_ROWS) as Float64Array;
  target.set((values as Float64Array).subarray(from, to));
  return type;
}

/** X, Y and the mask of up to `KERNEL_ROWS` rows from longitudes and latitudes, in the memory of the kernels. */
export function projectBlock(
  memory: KernelMemory & { readonly kernels: MapKernels }, longitudes: ArrayLike<number>, latitudes: ArrayLike<number>, from: number, to: number,
): void {
  const { base, buffer, kernels, numbers, painted } = memory;
  const count = kernels.project(load(memory, 0, longitudes, from, to), load(memory, 1, latitudes, from, to), base + arena.curves, to - from);
  const inexact = new Uint32Array(buffer, painted, count);
  const y = new Uint32Array(buffer, numbers + KERNEL_ROWS * 8, KERNEL_ROWS);
  for (const row of inexact) y[row] = latToRowUnits(latitudes[from + row]!);
}

/** Rays from some rows. A length that is missing in the column is the one of all. */
export interface RayColumns {
  readonly angle: ArrayLike<number>;
  readonly length: number;
  readonly lengths?: ArrayLike<number>;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

/**
 * Writes where the rays end, in degrees, and NaN for the ones without an end. Rows close to a pole are left to `findEnd`,
 * as rounding errors decide there on which side of the world they end. False when the kernels cannot do it.
 */
export function findEndsWithKernels(
  { angle, length, lengths, x, y }: RayColumns, out: { readonly x: Float64Array; readonly y: Float64Array }, findEnd: (row: number) => void,
): boolean {
  const columns = lengths === undefined ? [x, y, angle] : [x, y, angle, lengths];
  const memory = columns.every(isTyped) ? openMapKernels() : null;
  if (memory === null) return false;
  const { base, buffer, columns: slots, kernels, painted } = memory;
  for (let from = 0; from < x.length; from += KERNEL_ROWS) {
    const to = Math.min(x.length, from + KERNEL_ROWS);
    // -1 is no column.
    new Int32Array(buffer, base, 4).fill(-1).set(columns.map((values, slot) => load(memory, slot, values, from, to)));
    const count = kernels.find_ends(base, length, to - from);
    out.x.set(new Float64Array(buffer, slots, to - from), from);
    out.y.set(new Float64Array(buffer, slots + KERNEL_ROWS * 8, to - from), from);
    for (const row of new Uint32Array(buffer, painted, count)) findEnd(from + row);
  }
  return true;
}

export function writeCurves({ base, buffer }: KernelMemory): void {
  new Float64Array(buffer, base + arena.curves, CURVE_WORDS).set(getCurves());
}

/** The same as `encodePositions` for some rows. False when the kernels cannot do it. */
export function encodeWithKernels(
  longitudes: ArrayLike<number>, latitudes: ArrayLike<number>, from: number, to: number, out: { readonly x: Uint32Array; readonly y: Uint32Array },
  outFrom: number, onMask: (from: number, mask: Uint32Array) => void,
): boolean {
  const memory = canUseKernels({ x: longitudes, y: latitudes }) ? openMapKernels() : null;
  if (memory === null) return false;
  writeCurves(memory);
  const { buffer, mask, numbers } = memory;
  for (let start = from; start < to; start += KERNEL_ROWS) {
    const end = Math.min(to, start + KERNEL_ROWS);
    projectBlock(memory, longitudes, latitudes, start, end);
    out.x.set(new Uint32Array(buffer, numbers, end - start), outFrom + start - from);
    out.y.set(new Uint32Array(buffer, numbers + KERNEL_ROWS * 8, end - start), outFrom + start - from);
    onMask(outFrom + start - from, new Uint32Array(buffer, mask, Math.ceil((end - start) / 32)));
  }
  return true;
}

