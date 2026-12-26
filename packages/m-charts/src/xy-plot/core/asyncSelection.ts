import { rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { runInSlices } from '../../client-data-view/core/slices.js';
import { createPolygonGrid, type PolygonGrid } from './polygonGrid.js';
import { createRowSearch, createRowTest, type RowShape, type SelectionColumns } from './selection.js';

export { yieldToPage } from '../../plot-engine/core/rowWork.js';
export { rowsToSourceIndices } from './selection.js';

/** Fewer rows are faster on the CPU than a round trip to the GPU. */
const MIN_GPU_ROWS = 100_000;
/** Coarse on purpose: the GPU also runs the exact test near the sides. */
const GPU_GRID_SIZE = 256;
const SLICE_MS = 8;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** A rectangle, or the outline `points` with their bounds as `x` and `y`. */
export interface SelectionShape extends RowShape {
  readonly yKey: string;
}

/** @internal */
export interface GpuSelectionRequest {
  readonly grid: PolygonGrid;
  /**
   * Distance from the outline in grid cells below which the exact test may
   * accept a point outside of it.
   */
  readonly outlineTolerance: number;
  readonly points: readonly Point[];
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
  readonly yKey: string;
}

/** @internal One bit per row. `uncertain` rows are too close to the outline for 32-bit floats. */
export interface GpuSelectionResult {
  readonly inside: Uint32Array;
  readonly uncertain: Uint32Array;
}

/** @internal Returns null when the data on the GPU cannot answer the request. */
export type SelectRowsOnGpu = (
  request: GpuSelectionRequest,
) => Promise<GpuSelectionResult | null>;

/** Renderers that select on the GPU. Not a method, since custom renderers may have one of the same name. */
export const gpuSelections = new WeakMap<object, SelectRowsOnGpu>();

export interface RowSelection {
  readonly backend: 'cpu' | 'webgpu';
  /** Rows inside the shape, whether a client view shows them or not. */
  readonly rows: RowMask;
}

/**
 * Finds the rows inside a shape without blocking the page. The rows equal the
 * ones of the synchronous selection. Returns null once `isCurrent` is false.
 */
export async function selectRows(
  columns: SelectionColumns,
  shape: SelectionShape,
  isCurrent: () => boolean,
  selectOnGpu?: SelectRowsOnGpu,
): Promise<RowSelection | null> {
  const rowCount = columns.x.length;
  const y = columns.y[shape.yKey];
  if (y === undefined) return { backend: 'cpu', rows: new Uint32Array(Math.ceil(rowCount / 32)) };
  const request = rowCount < MIN_GPU_ROWS || selectOnGpu === undefined
    ? null
    : createGpuRequest(columns.x, y, shape);
  if (request !== null) {
    const result = await selectOnGpu!(request);
    if (!isCurrent()) return null;
    if (result !== null) {
      const rows = result.inside;
      const uncertain = rowMaskToIndices(result.uncertain);
      const test = createRowTest({ x: columns.x, xOrder: columns.xOrder }, y, shape, false, uncertain.length);
      const finished = await runInSlices(0, uncertain.length, SLICE_MS, isCurrent, (from, to) => {
        for (let index = from; index < to; index += 1) {
          const row = uncertain[index]!;
          if (test.matches(row)) rows[row >>> 5]! |= 1 << (row & 31);
          else rows[row >>> 5]! &= ~(1 << (row & 31));
        }
      });
      return finished ? { backend: 'webgpu', rows } : null;
    }
  }

  // Looking for a sorted X column would block the page like the search itself.
  const { end, rows, run, start } = createRowSearch(columns, y, shape, false);
  return await runInSlices(start, end, SLICE_MS, isCurrent, run) ? { backend: 'cpu', rows } : null;
}

function createGpuRequest(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  shape: SelectionShape,
): GpuSelectionRequest | null {
  const points = shape.points ?? [
    { x: shape.x.min, y: shape.y.min },
    { x: shape.x.max, y: shape.y.min },
    { x: shape.x.max, y: shape.y.max },
    { x: shape.x.min, y: shape.y.max },
  ];
  const grid = createPolygonGrid(points, GPU_GRID_SIZE);
  if (grid === null) return null;
  return {
    grid,
    outlineTolerance: shape.points === undefined ? 0 : getOutlineTolerance(points, grid),
    points, x, y, yKey: shape.yKey,
  };
}

/** The exact polygon test accepts points up to an absolute distance from a side. */
function getOutlineTolerance(points: readonly Point[], { cellHeight, cellWidth }: PolygonGrid): number {
  let distance = 1e-9;
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length]!;
    const length = Math.hypot(next.x - point.x, next.y - point.y);
    if (length > 0) distance = Math.max(distance, 1e-9 / length);
  });
  return 2 * distance / Math.min(cellWidth, cellHeight);
}
