import { KERNEL_ROWS } from '../../plot-engine/core/rowKernelProgram.js';
import { openKernelMemory } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS } from './buffers.js';
import { isPolar, POLAR_STRETCH } from './mercator.js';

/** Marks the first row of a stroke in a list of rows. */
export const STROKE_START = 0x8000_0000;

/** What is known about the last row that stays. */
export const HAS_ROW = 1;
/** The next row starts a stroke. */
export const IS_START = 2;
/** The last row is all that its stroke has so far. */
export const IS_DOT = 4;

/** Room for the row after the last one, and for whole groups of four. */
const ROOM = KERNEL_ROWS + 8;
const WORDS = KERNEL_ROWS / 32 + 4;
/** In the order of the memory, see `path.rs`. */
const SIZES = [
  ['x', ROOM], ['y', ROOM], ['z', ROOM], ['active', WORDS], ['starts', WORDS], ['last', 4], ['rows', ROOM], ['outX', ROOM], ['outY', ROOM],
  ['bounds', KERNEL_ROWS / BLOCK_ROWS * 4],
] as const;
const BYTES = SIZES.reduce((sum, [, size]) => sum + size * 4, 0);

/** Up to `KERNEL_ROWS` rows, one path after the other, and what a function finds out about them. */
export type PathBlock = Readonly<Record<typeof SIZES[number][0], Uint32Array>> & {
  /**
   * Leaves out rows in the same square of 2^shift steps as the row of their path before them. `first` is the number of
   * the first row. Returns how many rows stay. X, Y and the flags in `last` go from one block to the next.
   */
  trace(count: number, first: number, shift: number, connectsGaps: boolean): number;
  /** Bounds of every `BLOCK_ROWS` rows with the way to the next one, for `count` rows and up to one that follows. */
  bound(count: number, total: number): void;
};

interface PathKernels {
  bound(paths: number, count: number, total: number): void;
  trace(paths: number, count: number, first: number, shift: number, connectsGaps: number): number;
}

let plainBlock: PathBlock | undefined;

/** Memory for one uninterrupted piece of work. */
export function openPathBlock(hasKernels = true): PathBlock {
  const memory = hasKernels ? openKernelMemory(BYTES) : null;
  if (memory === null) return plainBlock ??= createPlainBlock();
  const { base, buffer } = memory;
  const kernels = memory.exports as unknown as PathKernels;
  return {
    ...createViews(buffer, base),
    bound: (count, total) => { kernels.bound(base, count, total); },
    trace: (count, first, shift, connectsGaps) => kernels.trace(base, count, first, shift, Number(connectsGaps)),
  };
}

function createViews(buffer: ArrayBuffer, base: number): Record<typeof SIZES[number][0], Uint32Array> {
  let at = base;
  return Object.fromEntries(SIZES.map(([name, size]) => {
    const view = new Uint32Array(buffer, at, size);
    at += size * 4;
    return [name, view];
  })) as Record<typeof SIZES[number][0], Uint32Array>;
}

/** The same without WebAssembly. */
function createPlainBlock(): PathBlock {
  const views = createViews(new ArrayBuffer(BYTES), 0);
  return {
    ...views, bound: (count, total) => { bound(views, count, total); },
    trace: (count, first, shift, connectsGaps) => trace(views, count, first, shift, connectsGaps),
  };
}

const hasBit = (words: Uint32Array, index: number): boolean => (words[index >>> 5]! >>> (index & 31) & 1) === 1;

/**
 * Whether a row is in the same square of 2^shift steps as another one, and as
 * high. Steps near a pole are longer, so their squares have fewer of them.
 * All squares are part of the ones with a larger shift.
 */
export const isSameSquare = (
  x: number, y: number, z: number, otherX: number, otherY: number, otherZ: number, shift: number,
): boolean =>
  ((x ^ otherX) | (y ^ otherY) | (z ^ otherZ)) >>> shift === 0 &&
  (!isPolar(y) || Math.floor(y * POLAR_STRETCH / 2 ** shift) === Math.floor(otherY * POLAR_STRETCH / 2 ** shift));

type Views = ReturnType<typeof createViews>;

function trace(
  { active, last, outX, outY, rows, starts, x, y, z }: Views, count: number, first: number, shift: number, connectsGaps: boolean,
): number {
  let [lastX, lastY, lastZ, flags] = last as unknown as [number, number, number, number];
  let kept = 0;
  for (let row = 0; row < count; row += 1) {
    if (hasBit(starts, row)) flags = IS_START;
    if (!hasBit(active, row)) {
      if (!connectsGaps) flags |= IS_START;
      continue;
    }
    const isStart = (flags & IS_START) !== 0;
    // More dots in the same square would not be visible either.
    if (shift > 0 && (flags & HAS_ROW) !== 0 && (!isStart || (flags & IS_DOT) !== 0) &&
        isSameSquare(x[row]!, y[row]!, z[row]!, lastX, lastY, lastZ, shift)) {
      // The dot becomes the start of a stroke that leaves the square.
      flags &= ~IS_START;
      continue;
    }
    rows[kept] = first + row + (isStart ? STROKE_START : 0);
    outX[kept] = lastX = x[row]!;
    outY[kept] = lastY = y[row]!;
    lastZ = z[row]!;
    kept += 1;
    flags = isStart ? HAS_ROW | IS_DOT : HAS_ROW;
  }
  last.set([lastX, lastY, lastZ, flags]);
  return kept;
}

function bound({ active, bounds, starts, x, y }: Views, count: number, total: number): void {
  for (let from = 0; from < count; from += BLOCK_ROWS) {
    let [minX, maxX, minY, maxY] = [0xffff_ffff, 0, 0xffff_ffff, 0];
    let isAround = false;
    for (let row = from; row < Math.min(total, from + BLOCK_ROWS + 1); row += 1) {
      const isWay = row > from && hasBit(active, row) && hasBit(active, row - 1) && !hasBit(starts, row);
      // The row after the block only belongs to the way to it.
      if (row === from + BLOCK_ROWS ? !isWay : !hasBit(active, row)) continue;
      const px = x[row]!;
      const py = y[row]!;
      if (isWay && Math.abs(x[row - 1]! - px) > 0x8000_0000) isAround = true;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const at = from / BLOCK_ROWS * 4;
    bounds[at] = isAround ? 0 : minX;
    bounds[at + 1] = isAround ? 0xffff_ffff : maxX;
    bounds[at + 2] = minY;
    bounds[at + 3] = maxY;
  }
}
