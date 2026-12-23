import { combineRowMasks, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createPolygonGrid, type PolygonGrid } from './polygonGrid.js';
import { createRowTest, type SelectionColumns } from './selection.js';

/** Fewer rows are faster on the CPU than a round trip to the GPU. */
const MIN_GPU_ROWS = 100_000;
/** Coarse on purpose: the GPU also runs the exact test near the sides. */
const GPU_GRID_SIZE = 256;
/** An exact test against a long outline takes microseconds per row. */
const ROWS_PER_CHECK = 1024;
const SLICE_MS = 8;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** A rectangle, or the outline `points` with their bounds as `x` and `y`. */
export interface ScatterSelectionShape {
  readonly points?: readonly Point[];
  readonly x: { readonly max: number; readonly min: number };
  readonly y: { readonly max: number; readonly min: number };
  readonly yKey: string;
}

/** @internal */
export interface ScatterGpuSelectionRequest {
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
export interface ScatterGpuSelectionResult {
  readonly inside: Uint32Array;
  readonly uncertain: Uint32Array;
}

/** @internal Returns null when the data on the GPU cannot answer the request. */
export type SelectScatterRowsOnGpu = (
  request: ScatterGpuSelectionRequest,
) => Promise<ScatterGpuSelectionResult | null>;

/** Renderers that select on the GPU. Not a method, since custom renderers may have one of the same name. */
export const scatterGpuSelections = new WeakMap<object, SelectScatterRowsOnGpu>();

export interface ScatterRowSelection {
  readonly backend: 'cpu' | 'webgpu';
  /** Rows inside the shape, whether a client view shows them or not. */
  readonly rows: RowMask;
}

/**
 * Finds the rows inside a shape without blocking the page. The rows equal the
 * ones of the synchronous selection. Returns null once `isCurrent` is false.
 */
export async function selectScatterRows(
  columns: SelectionColumns,
  shape: ScatterSelectionShape,
  isCurrent: () => boolean,
  selectOnGpu?: SelectScatterRowsOnGpu,
): Promise<ScatterRowSelection | null> {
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
      const test = createRowTest({ ...columns, activeMask: undefined }, y, shape, false);
      const rows = result.inside;
      const uncertain = rowMaskToIndices(result.uncertain);
      const finished = await runInSlices(0, uncertain.length, isCurrent, (index) => {
        const row = uncertain[index]!;
        if (test.matches(row)) rows[row >>> 5]! |= 1 << (row & 31);
        else rows[row >>> 5]! &= ~(1 << (row & 31));
      });
      return finished ? { backend: 'webgpu', rows } : null;
    }
  }

  // Looking for a sorted X column would block the page like the search itself.
  const test = createRowTest({ ...columns, activeMask: undefined }, y, shape, false);
  const rows = new Uint32Array(Math.ceil(rowCount / 32));
  const finished = await runInSlices(test.startIndex, test.endIndex, isCurrent, (index) => {
    const row = test.order === undefined ? index : test.order[index]!;
    if (test.matches(row)) rows[row >>> 5]! |= 1 << (row & 31);
  });
  return finished ? { backend: 'cpu', rows } : null;
}

/** Visits every index and lets the page work in between. Stops with false once `isCurrent` is false. */
async function runInSlices(
  start: number, end: number, isCurrent: () => boolean, visit: (index: number) => void,
): Promise<boolean> {
  let deadline = performance.now() + SLICE_MS;
  for (let from = start; from < end; from += ROWS_PER_CHECK) {
    const to = Math.min(end, from + ROWS_PER_CHECK);
    for (let index = from; index < to; index += 1) visit(index);
    if (to < end && performance.now() >= deadline) {
      await yieldToPage();
      if (!isCurrent()) return false;
      deadline = performance.now() + SLICE_MS;
    }
  }
  return true;
}

/** Sorted source indices of the rows that are also active. */
export function rowsToSourceIndices(
  rows: RowMask,
  { activeMask, sourceIndex }: Pick<SelectionColumns, 'activeMask' | 'sourceIndex'>,
): Uint32Array {
  const indices = rowMaskToIndices(
    activeMask === undefined ? rows : combineRowMasks(rows, activeMask, 'intersect'),
  );
  return sourceIndex === undefined ? indices : indices.map((row) => sourceIndex[row] ?? row).sort();
}

function createGpuRequest(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  shape: ScatterSelectionShape,
): ScatterGpuSelectionRequest | null {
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

/** Unlike timers, messages are not delayed in nested calls or background tabs. */
function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
