import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import {
  PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y,
  hasDerivedNormalizedValues,
  interpolateParallelRenderedNormalizedValue,
  parallelRenderedNormalizedValueToDisplayValue,
  projectParallelRenderedNormalizedValue,
  projectParallelViewportNormalizedValue,
  readParallelNormalizedValue,
  type ParallelAxisViewports,
  type ParallelBuffers,
  type ParallelNearestRecordResult,
  type ParallelNearestRecordQuery,
  type ParallelCompactNumericView,
} from './buffers.js';
import { getRowMaskIndices, rowMaskLength, setRowMaskCount } from '../../client-data-view/core/rowMask.js';
import { createLineFinder, MIN_KERNEL_ROWS, type LineFinder, type LineSearch } from '../../plot-engine/core/rowKernels.js';
import { isShared } from '../../plot-engine/core/rowKernelThreads.js';
import { isNumericColumn } from './columnRange.js';
import { readLineValues } from './lineTables.js';
import { MarkedRows } from './markedRows.js';

export function createParallelInspectionResult(
  buffers: ParallelBuffers,
  sourceIndex: number,
  pair: number,
  axisPosition: number,
  distancePx: number,
  viewports: ParallelAxisViewports,
): ParallelNearestRecordResult {
  const startAxis = buffers.axisOrder[pair]!;
  const endAxis = buffers.axisOrder[pair + 1]!;
  const activeAxisIndex = Math.max(
    0,
    Math.min(buffers.axisCount - 1, Math.round(axisPosition)),
  );
  const activeAxis = buffers.axisOrder[activeAxisIndex]!;
  const start = viewportNormalizedValue(
    buffers,
    startAxis,
    sourceIndex,
    viewports,
  );
  const end = viewportNormalizedValue(
    buffers,
    endAxis,
    sourceIndex,
    viewports,
  );
  const projection = Math.max(0, Math.min(1, axisPosition - pair));
  const record = buffers.recordIdentityBySourceIndex?.[sourceIndex];
  return {
    activeAxis,
    activeAxisValue:
      buffers.rawValuesByAxis[activeAxis]?.[sourceIndex] ?? Number.NaN,
    distancePx,
    id: buffers.ids[sourceIndex] ?? String(sourceIndex),
    normalizedAxisValue: readParallelNormalizedValue(
      buffers,
      activeAxis,
      sourceIndex,
    ),
    projectedAxisPosition: pair + projection,
    projectedNormalizedValue: interpolateParallelRenderedNormalizedValue(
      start,
      end,
      projection,
    ),
    ...(record === undefined ? {} : { record }),
    recordIndex: sourceIndex,
    segmentEndAxis: endAxis,
    segmentStartAxis: startAxis,
  };
}

export function resolveParallelHoverPairRange(
  axisCount: number,
  axisPosition: number,
  maxDistancePx: number,
  plotWidthPx: number,
): { count: number; start: number } {
  const pairCount = Math.max(0, axisCount - 1);
  if (pairCount === 0) return { count: 0, start: 0 };
  const base = Math.max(0, Math.min(pairCount - 1, Math.floor(axisPosition)));
  const axisSpacing = plotWidthPx / Math.max(1, axisCount - 1);
  const nearestAxis = Math.round(axisPosition);
  const nearAxis = nearestAxis > 0 && nearestAxis < axisCount - 1 &&
    Math.abs(axisPosition - nearestAxis) * axisSpacing <= maxDistancePx;
  return nearAxis
    ? { count: 2, start: nearestAxis - 1 }
    : { count: 1, start: base };
}

export function resolveParallelInspectionGeometry(
  buffers: ParallelBuffers,
  sourceIndex: number,
  query: {
    axisPosition: number;
    normalizedValue: number;
    plotHeightPx: number;
    plotWidthPx: number;
  },
  viewports: ParallelAxisViewports,
  pairRange: { count: number; start: number },
): { distancePx: number; pair: number } | null {
  if (!clientRowIsActive(buffers.activeMask, sourceIndex) || pairRange.count === 0 || buffers.axisCount < 2) return null;
  const axisSpan = Math.max(1, buffers.axisCount - 1);
  const pointerX = query.axisPosition / axisSpan * query.plotWidthPx;
  const pointerY = (
    1 - parallelRenderedNormalizedValueToDisplayValue(query.normalizedValue)
  ) * query.plotHeightPx;
  let best: { distancePx: number; pair: number } | null = null;
  for (let offset = 0; offset < pairRange.count; offset += 1) {
    const pair = pairRange.start + offset;
    if (pair < 0 || pair >= buffers.axisCount - 1) continue;
    const startValue = viewportNormalizedValue(
      buffers,
      buffers.axisOrder[pair]!,
      sourceIndex,
      viewports,
    );
    const endValue = viewportNormalizedValue(
      buffers,
      buffers.axisOrder[pair + 1]!,
      sourceIndex,
      viewports,
    );
    const startX = pair / axisSpan * query.plotWidthPx;
    const endX = (pair + 1) / axisSpan * query.plotWidthPx;
    const startY = (
      1 - parallelRenderedNormalizedValueToDisplayValue(startValue)
    ) * query.plotHeightPx;
    const endY = (
      1 - parallelRenderedNormalizedValueToDisplayValue(endValue)
    ) * query.plotHeightPx;
    const deltaX = endX - startX;
    const deltaY = endY - startY;
    const denominator = Math.max(
      Number.EPSILON,
      deltaX * deltaX + deltaY * deltaY,
    );
    const projection = Math.max(0, Math.min(1,
      ((pointerX - startX) * deltaX + (pointerY - startY) * deltaY) /
        denominator,
    ));
    const distance = Math.hypot(
      pointerX - (startX + deltaX * projection),
      pointerY - (startY + deltaY * projection),
    );
    if (best === null || distance < best.distancePx) {
      best = { distancePx: distance, pair };
    }
  }
  return best;
}

export function viewportNormalizedValue(
  buffers: ParallelBuffers,
  axis: string,
  sourceIndex: number,
  viewports: ParallelAxisViewports,
): number {
  const normalized = readParallelNormalizedValue(buffers, axis, sourceIndex);
  if (!Number.isFinite(normalized)) {
    return PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y;
  }
  const viewport = viewports[axis];
  const domain = buffers.domainsByAxis[axis];
  if (viewport === null || viewport === undefined || domain === undefined) {
    return projectParallelRenderedNormalizedValue(normalized);
  }
  const values = buffers.rawValuesByAxis[axis];
  const raw = (values as ParallelCompactNumericView | undefined)?.__parallelCompactGetValue?.(sourceIndex)
    ?? values?.[sourceIndex] ?? Number.NaN;
  return projectParallelViewportNormalizedValue(
    (raw - viewport.min) / Math.max(Number.EPSILON, viewport.max - viewport.min),
  );
}

export type ParallelInspectionQuery = Omit<ParallelNearestRecordQuery, 'buffers'> & {
  /** Return false to abandon a pending lookup after leaving or changing the view. */
  readonly isCurrent?: () => boolean;
};

const AXIS_MIN = PARALLEL_AXIS_MIN_DISPLAY_VALUE;
const AXIS_MAX = PARALLEL_AXIS_MAX_DISPLAY_VALUE;
const BELOW = PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE;
const ABOVE = PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE;

/** Places the values of an axis between the edges of the canvas. */
export class InspectionColumn {
  readonly min: number;
  readonly scale: number;
  readonly values: Parameters<typeof readLineValues>[0];
  /** Whether all values outside of the axis lie on the two lines for them. */
  readonly zoomed: boolean;
  readonly max: number;
  private readonly span: number;

  constructor(buffers: ParallelBuffers, axis: string, viewports: ParallelAxisViewports) {
    const viewport = viewports[axis];
    const normalized = viewport || hasDerivedNormalizedValues(buffers, axis) ? undefined : buffers.normalizedValuesByAxis[axis];
    const domain = normalized ? { max: 1, min: 0 } : viewport ?? buffers.domainsByAxis[axis];
    this.min = domain?.min ?? 0;
    this.max = domain?.max ?? Number.NaN;
    this.span = this.max - this.min;
    this.scale = (AXIS_MAX - AXIS_MIN) / this.span;
    this.values = normalized ?? buffers.rawValuesByAxis[axis];
    this.zoomed = viewport != null;
  }

  /** Exact place of a value, rounded like the values on the GPU. */
  display(raw: number): number {
    const { max, min, span } = this;
    if (raw >= min && raw <= max && span > 0) return Math.fround(AXIS_MIN + (raw - min) / span * (AXIS_MAX - AXIS_MIN));
    const value = !Number.isFinite(raw) ? Number.NaN : span === 0 ? 0.5 : (raw - min) / span;
    return Math.fround(parallelRenderedNormalizedValueToDisplayValue(!Number.isFinite(value)
      ? PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y : this.zoomed ? projectParallelViewportNormalizedValue(value) : value));
  }

  /** Writes the heights of some rows to every `stride`th number from `at` on, 1 for the upper edge. */
  writeHeights(rows: Uint32Array, out: Float32Array, at: number, stride: number): void {
    const { max, min, scale, values } = this;
    const read = (values as ParallelCompactNumericView | undefined)?.__parallelCompactGetValue ?? ((row: number) => values?.[row] ?? Number.NaN);
    if (!isNumericColumn(values) || !(max > min)) {
      for (let index = 0; index < rows.length; index++) out[at + index * stride] = this.display(read(rows[index]!));
      return;
    }
    for (let index = 0; index < rows.length; index++) {
      const raw = values[rows[index]!]!;
      out[at + index * stride] = raw >= min && raw <= max ? (raw - min) * scale + AXIS_MIN : this.display(raw);
    }
  }
}

/**
 * Lists the rows whose line may pass within `reach` of the pointer, and leaves
 * out those that surely do not. `share` is the place of the pointer between the
 * axes and `y` its height.
 */
function listNearRows(
  left: InspectionColumn, right: InspectionColumn, a: ReturnType<typeof readLineValues>, b: ReturnType<typeof readLineValues>,
  from: number, to: number, share: number, y: number, reach: number, near: Uint32Array,
): number {
  const { shift: shiftA, values: valuesA } = a;
  const { shift: shiftB, values: valuesB } = b;
  const { min: minA, scale: scaleA } = left;
  const { min: minB, scale: scaleB } = right;
  const clean = left.zoomed && right.zoomed;
  const rest = 1 - share;
  // Between the ends of an axis and the lines for values outside of it, `placed` is off by up to this much.
  const wide = reach + Math.max(AXIS_MIN - BELOW, ABOVE - AXIS_MAX);
  let maybe = 0;
  for (let row = from; row < to; row++) {
    const valueA = valuesA[row - shiftA]!;
    const placedA = Math.min(ABOVE, Math.max(BELOW, (valueA - valueA + valueA - minA) * scaleA + AXIS_MIN));
    const valueB = valuesB[row - shiftB]!;
    const placedB = Math.min(ABOVE, Math.max(BELOW, (valueB - valueB + valueB - minB) * scaleB + AXIS_MIN));
    // Without a branch, which processors often predict wrong here. Missing and infinite values become no numbers and always stay.
    near[maybe] = row;
    maybe += 1 - Number(Math.abs(placedA * rest + placedB * share - y) > wide);
  }
  let count = 0;
  for (let i = 0; i < maybe; i++) {
    const row = near[i]!;
    const valueA = valuesA[row - shiftA]!;
    const placedA = Math.min(ABOVE, Math.max(BELOW, (valueA - valueA + valueA - minA) * scaleA + AXIS_MIN));
    const valueB = valuesB[row - shiftB]!;
    const placedB = Math.min(ABOVE, Math.max(BELOW, (valueB - valueB + valueB - minB) * scaleB + AXIS_MIN));
    if (Math.abs(placedA * rest + placedB * share - y) > reach && (placedA >= AXIS_MIN && placedA <= AXIS_MAX || clean && (placedA === BELOW || placedA === ABOVE)) &&
      (placedB >= AXIS_MIN && placedB <= AXIS_MAX || clean && (placedB === BELOW || placedB === ABOVE))) continue;
    near[count++] = row;
  }
  return count;
}

const INSPECTION_STEP = 32_768;
/** Rows that a kernel takes a few milliseconds for, alone and on all cores. */
const KERNEL_STEP = 2 ** 21;
const SHARED_STEP = 2 ** 25;

/** The rows of a result whose list is only written when something reads it. */
const inspectedRows = new WeakMap<object, MarkedRows>();
/** The same rows for each list, also when an application gives it back. */
const listedRows = new WeakMap<Uint32Array, MarkedRows>();

export function getListedRows(list: Uint32Array): MarkedRows {
  let rows = listedRows.get(list);
  if (rows === undefined) listedRows.set(list, rows = MarkedRows.list(list));
  return rows;
}

export function listRows(rows: MarkedRows): Uint32Array {
  listedRows.set(rows.rows, rows);
  return rows.rows;
}

export function getInspectedRows(result: { readonly sourceIndices?: Uint32Array }): MarkedRows | undefined {
  return inspectedRows.get(result) ?? (result.sourceIndices && getListedRows(result.sourceIndices));
}

/** Gives the rows to a result, or to a copy of it. */
export function addInspectedRows<T extends object>(result: T, rows: MarkedRows): T & { readonly sourceIndices: Uint32Array } {
  Object.defineProperty(result, 'sourceIndices', {
    configurable: true, enumerable: true,
    get: () => listRows(rows),
  });
  inspectedRows.set(result, rows);
  return result as T & { readonly sourceIndices: Uint32Array };
}

/** A result with other fields that still lists its rows as late as before. */
export function extendInspection<T extends { readonly sourceIndices?: Uint32Array }, More extends object>(result: T, more: More): T & More {
  const rows = inspectedRows.get(result);
  if (rows === undefined) return { ...result, ...more };
  const descriptors = Object.getOwnPropertyDescriptors(result);
  return addInspectedRows(Object.assign(Object.defineProperties({}, descriptors) as T, more), rows);
}

/** Report all matching rows in source order, including coincident paths.
 * A bounded candidate list (the legacy hover index) cannot recover overlaps.
 */
export async function inspectParallelColumns(
  buffers: ParallelBuffers,
  query: ParallelInspectionQuery,
  viewports: ParallelAxisViewports,
  sameGeometry: () => boolean,
): Promise<ParallelNearestRecordResult | null> {
  const current = () => sameGeometry() && query.isCurrent?.() !== false;
  if (!current()) return null;
  const { axisPosition, normalizedValue, plotWidthPx, plotHeightPx } = query;
  if (buffers.axisCount < 2 || plotWidthPx <= 0 || plotHeightPx <= 0 ||
      !Number.isFinite(axisPosition) || !Number.isFinite(normalizedValue)) return null;
  const { activeMask, recordCount } = buffers;
  const radius = Math.max(0, Math.min(3, query.maxDistancePx));
  const range = resolveParallelHoverPairRange(buffers.axisCount, axisPosition, radius, plotWidthPx);
  const width = plotWidthPx / (buffers.axisCount - 1);
  const y = parallelRenderedNormalizedValueToDisplayValue(normalizedValue);
  const columns = Array.from({ length: range.count + 1 }, (_, i) =>
    new InspectionColumn(buffers, buffers.axisOrder[range.start + i]!, viewports));
  const scratch: Float64Array[] = [];
  // Most rows are far away. A line of slope `m` that is `v` above or below the pointer
  // is at least `v / (1 + m)` away from it, which takes two multiplications to rule out.
  const reach = (radius * (1 + plotHeightPx / width) + 1e-3) / plotHeightPx;
  let hits = new Uint32Array(0);
  let count = 0;
  let nearest = -1;
  let nearestPair = -1;
  let best = Infinity;
  const createResult = (rows: MarkedRows) => addInspectedRows({
    ...createParallelInspectionResult(buffers, nearest, nearestPair, axisPosition, Math.sqrt(best), viewports), hitRadiusPx: radius,
  }, rows);
  let sliceStart = performance.now();
  const canGoOn = async () => {
    if (performance.now() - sliceStart > 8) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
    return current();
  };

  const finder = createFinder(columns, activeMask, recordCount, {
    height: plotHeightPx, radius, width, x: columns.slice(1).map((_, pair) => (axisPosition - range.start - pair) * width), y,
  });
  if (finder !== null) {
    const mask = new Uint32Array(rowMaskLength(recordCount));
    const step = columns.every(({ values }) => isShared(values as Float64Array)) ? SHARED_STEP : KERNEL_STEP;
    for (let from = 0; from < recordCount; from += step) {
      if (!await canGoOn()) return null;
      const found = finder.find(from, Math.min(recordCount, from + step), mask);
      count += found.count;
      if (found.nearest === null || found.nearest.square >= best) continue;
      best = found.nearest.square;
      nearest = found.nearest.row;
      nearestPair = range.start + found.nearest.pair;
    }
    if (nearest < 0) return null;
    setRowMaskCount(mask, count);
    return createResult(new MarkedRows(count, () => getRowMaskIndices(mask), mask, activeMask));
  }

  const near = new Uint32Array(Math.min(INSPECTION_STEP, recordCount));

  const checkRows = (rows: number, pair: number, parts: ReturnType<typeof readLineValues>[]) => {
    const left = columns[pair]!;
    const right = columns[pair + 1]!;
    const { shift: shiftA, values: a } = parts[pair]!;
    const { shift: shiftB, values: b } = parts[pair + 1]!;
    const dx = (axisPosition - range.start - pair) * width;
    if (count + rows > hits.length) {
      const next = new Uint32Array(Math.min(recordCount * range.count, Math.max(count + rows, hits.length * 2)));
      next.set(hits);
      hits = next;
    }
    for (let i = 0; i < rows; i++) {
      const row = near[i]!;
      if (activeMask !== undefined && !clientRowIsActive(activeMask, row)) continue;
      const start = left.display(a[row - shiftA]!);
      const dy = (y - start) * plotHeightPx;
      const height = (right.display(b[row - shiftB]!) - start) * plotHeightPx;
      const t = Math.max(0, Math.min(1, (dx * width + dy * height) / (width * width + height * height)));
      const missX = dx - t * width;
      const missY = dy - t * height;
      const d2 = missX * missX + missY * missY;
      if (!(d2 <= radius * radius)) continue;
      if (d2 < best || (d2 === best && row < nearest)) {
        best = d2;
        nearest = row;
        nearestPair = range.start + pair;
      }
      hits[count++] = row;
    }
  };

  for (let from = 0; from < recordCount; from += INSPECTION_STEP) {
    if (!await canGoOn()) return null;
    const to = Math.min(recordCount, from + INSPECTION_STEP);
    const parts = columns.map((column, i) =>
      readLineValues(column.values, from, to, () => (scratch[i] ??= new Float64Array(near.length))));
    const before = count;
    for (let pair = 0; pair < range.count; pair++) {
      const first = count;
      const share = Math.max(0, Math.min(1, axisPosition - range.start - pair));
      const rows = listNearRows(columns[pair]!, columns[pair + 1]!, parts[pair]!, parts[pair + 1]!, from, to, share, y, reach, near);
      checkRows(rows, pair, parts);
      // Both sides of an axis list their rows in order. A row on both counts once.
      if (pair > 0 && first > before && count > first) {
        const both = hits.subarray(before, count).sort();
        count = before + 1;
        for (let i = 1; i < both.length; i++) if (both[i] !== both[i - 1]) hits[count++] = both[i]!;
      }
    }
  }
  if (nearest < 0 || !current()) return null;
  return createResult(MarkedRows.list(hits.subarray(0, count)));
}

/** Null when this browser or these columns need the slower way. */
function createFinder(
  columns: readonly InspectionColumn[], activeMask: Uint32Array | undefined, rowCount: number, point: Omit<LineSearch, 'axes' | 'rows'>,
): LineFinder | null {
  if (rowCount < MIN_KERNEL_ROWS || activeMask !== undefined && activeMask.length < rowMaskLength(rowCount)) return null;
  const axes: LineSearch['axes'][number][] = [];
  for (const { max, min, values, zoomed } of columns) {
    if (!isNumericColumn(values)) return null;
    axes.push({ isZoomed: zoomed, max, min, values });
  }
  return createLineFinder({ ...point, axes, rows: activeMask === undefined ? { op: 'all' } : { mask: activeMask, op: 'mask' } });
}
