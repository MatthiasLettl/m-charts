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
import { readLineValues } from './lineTables.js';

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
class InspectionColumn {
  readonly offset: number;
  readonly scale: number;
  readonly values: Parameters<typeof readLineValues>[0];
  /** Whether all values outside of the axis lie on the two lines for them. */
  readonly zoomed: boolean;
  private readonly max: number;
  private readonly min: number;
  private readonly span: number;

  constructor(buffers: ParallelBuffers, axis: string, viewports: ParallelAxisViewports) {
    const viewport = viewports[axis];
    const normalized = viewport || hasDerivedNormalizedValues(buffers, axis) ? undefined : buffers.normalizedValuesByAxis[axis];
    const domain = normalized ? { max: 1, min: 0 } : viewport ?? buffers.domainsByAxis[axis];
    this.min = domain?.min ?? 0;
    this.max = domain?.max ?? Number.NaN;
    this.span = this.max - this.min;
    this.scale = (AXIS_MAX - AXIS_MIN) / this.span;
    this.offset = AXIS_MIN - this.min * this.scale;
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
  const { offset: offsetA, scale: scaleA } = left;
  const { offset: offsetB, scale: scaleB } = right;
  const clean = left.zoomed && right.zoomed;
  const rest = 1 - share;
  // Between the ends of an axis and the lines for values outside of it, `placed` is off by up to this much.
  const wide = reach + Math.max(AXIS_MIN - BELOW, ABOVE - AXIS_MAX);
  let maybe = 0;
  for (let row = from; row < to; row++) {
    const placedA = Math.min(ABOVE, Math.max(BELOW, valuesA[row - shiftA]! * scaleA + offsetA));
    const placedB = Math.min(ABOVE, Math.max(BELOW, valuesB[row - shiftB]! * scaleB + offsetB));
    // Without a branch, which processors often predict wrong here. Missing values are not numbers and always stay.
    near[maybe] = row;
    maybe += 1 - Number(Math.abs(placedA * rest + placedB * share - y) > wide);
  }
  let count = 0;
  for (let i = 0; i < maybe; i++) {
    const row = near[i]!;
    const placedA = Math.min(ABOVE, Math.max(BELOW, valuesA[row - shiftA]! * scaleA + offsetA));
    const placedB = Math.min(ABOVE, Math.max(BELOW, valuesB[row - shiftB]! * scaleB + offsetB));
    if (Math.abs(placedA * rest + placedB * share - y) > reach && (placedA >= AXIS_MIN && placedA <= AXIS_MAX || clean && (placedA === BELOW || placedA === ABOVE)) &&
      (placedB >= AXIS_MIN && placedB <= AXIS_MAX || clean && (placedB === BELOW || placedB === ABOVE))) continue;
    near[count++] = row;
  }
  return count;
}

const INSPECTION_STEP = 32_768;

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
  const near = new Uint32Array(Math.min(INSPECTION_STEP, recordCount));
  let hits = new Uint32Array(Math.min(256, recordCount));
  let count = 0;
  let nearest = -1;
  let nearestPair = -1;
  let best = Infinity;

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

  let sliceStart = performance.now();
  for (let from = 0; from < recordCount; from += INSPECTION_STEP) {
    if (performance.now() - sliceStart > 8) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!current()) return null;
      sliceStart = performance.now();
    }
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
  return {
    ...createParallelInspectionResult(buffers, nearest, nearestPair, axisPosition, Math.sqrt(best), viewports),
    hitRadiusPx: radius,
    sourceIndices: hits.subarray(0, count),
  };
}
