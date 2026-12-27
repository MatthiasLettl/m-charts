import { KERNEL_ROWS } from '../../plot-engine/core/rowKernelProgram.js';
import { createKernelMemory } from '../../plot-engine/core/rowKernels.js';
import type { PolygonGrid } from '../../xy-plot/core/polygonGrid.js';
import { WORLD_UNITS } from './mercator.js';

/** Cells of a grid in each direction, as in `touch.rs`. */
export const GRID_SIZE = 512;
/** Classes of a cell in the memory of the kernel, by the ones of `PolygonGrid`. Outside is the largest distance. */
const CELLS = Uint8Array.of(254, 255, 0);
const ROOM = KERNEL_ROWS + 8;
const WORDS = KERNEL_ROWS / 32 + 4;
/** In the order of the memory. */
const SIZES = [['x', ROOM], ['y', ROOM], ['points', WORDS], ['ways', WORDS], ['found', WORDS], ['open', WORDS]] as const;
const HEAD_BYTES = 4 * 8 + 4 * 4;
const CELLS_AT = SIZES.reduce((sum, [, size]) => sum + size * 4, HEAD_BYTES);

/** Up to `KERNEL_ROWS` rows of a path, with one bit for each of them. */
export type TouchedWays = Readonly<Record<typeof SIZES[number][0], Uint32Array>> & {
  /**
   * Finds the rows of `points` that touch the outline, together with the way to the next row if they are in `ways`. The
   * ones in `open` still need an exact test.
   */
  find(count: number): void;
};

interface TouchKernels {
  measure_touch(ways: number): void;
  touch(ways: number, count: number): void;
}

/** Where an outline is, in steps from an origin. */
export interface TouchGrid {
  readonly grid: PolygonGrid;
  readonly originX: number;
  readonly originY: number;
}

/** Without a grid or without WebAssembly all rows need the exact test. */
export function openTouchedWays(outline: TouchGrid | null, hasKernels = true): TouchedWays {
  const memory = hasKernels && outline !== null ? createKernelMemory(CELLS_AT + GRID_SIZE ** 2) : null;
  if (memory === null) {
    const views = createViews(new ArrayBuffer(CELLS_AT), 0);
    const find = (count: number) => {
      views.found.fill(0);
      views.open.set(views.points.subarray(0, Math.ceil(count / 32)));
    };
    return { ...views, find };
  }
  const { base, buffer } = memory;
  const { grid: { cellHeight, cells, cellWidth, minX, minY }, originX, originY } = outline!;
  // From the middle of the grid, near which places have to be the most precise.
  const [halfWidth, halfHeight] = [cellWidth * GRID_SIZE / 2, cellHeight * GRID_SIZE / 2];
  const [x, y] = [Math.floor(minX + halfWidth), Math.min(WORLD_UNITS - 1 - originY, Math.max(-originY, Math.floor(minY + halfHeight)))];
  new Float64Array(buffer, base, 4).set([(x - minX) / cellWidth, (y - minY) / cellHeight, 1 / cellWidth, 1 / cellHeight]);
  // With a way of up to half a world.
  new Uint32Array(buffer, base + 4 * 8, 4).set([originX + x, originY + y, Math.ceil(halfWidth / WORLD_UNITS), 0]);
  const target = new Uint8Array(buffer, base + CELLS_AT, cells.length);
  for (let cell = 0; cell < cells.length; cell += 1) target[cell] = CELLS[cells[cell]!]!;
  const kernels = memory.exports as unknown as TouchKernels;
  kernels.measure_touch(base);
  return { ...createViews(buffer, base), find: (count) => { kernels.touch(base, count); } };
}

function createViews(buffer: ArrayBuffer, base: number): Record<typeof SIZES[number][0], Uint32Array> {
  let at = base + HEAD_BYTES;
  return Object.fromEntries(SIZES.map(([name, size]) => {
    const view = new Uint32Array(buffer, at, size);
    at += size * 4;
    return [name, view];
  })) as Record<typeof SIZES[number][0], Uint32Array>;
}
