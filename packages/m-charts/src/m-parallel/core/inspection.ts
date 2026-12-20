import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import {
  PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y,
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

/** WebGL2 uses the same per-axis display coordinates for picking and drawing. */
export function projectParallelDisplayColumn(
  buffers: ParallelBuffers,
  axis: string,
  viewport: ParallelAxisViewports[string],
  result: Float32Array,
): Float32Array {
  const values = buffers.rawValuesByAxis[axis];
  const read = (values as ParallelCompactNumericView | undefined)?.__parallelCompactGetValue;
  const normalized = buffers.normalizedValuesDerivedFromRaw ? undefined : buffers.normalizedValuesByAxis[axis];
  const domain = viewport ?? buffers.domainsByAxis[axis];
  const span = domain ? domain.max - domain.min : Number.NaN;
  for (let row = 0; row < buffers.recordCount; row++) {
    const raw = read ? read(row) : values?.[row] ?? Number.NaN;
    const value = !viewport && normalized
      ? normalized[row]!
      : !Number.isFinite(raw) ? Number.NaN : span === 0 ? 0.5 : (raw - (domain?.min ?? 0)) / span;
    result[row] = parallelRenderedNormalizedValueToDisplayValue(
      !Number.isFinite(value) ? PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y :
        viewport ? projectParallelViewportNormalizedValue(value) : value,
    );
  }
  return result;
}

/** Report all matching rows in source order, including coincident paths.
 * A bounded candidate list (the legacy hover index) cannot recover overlaps.
 */
export async function inspectParallelColumns(
  buffers: ParallelBuffers,
  query: ParallelInspectionQuery,
  viewports: ParallelAxisViewports,
  column: (axis: number) => Float32Array,
  sameGeometry: () => boolean,
): Promise<ParallelNearestRecordResult | null> {
  const current = () => sameGeometry() && query.isCurrent?.() !== false;
  if (!current()) return null;
  const { axisPosition, normalizedValue, plotWidthPx, plotHeightPx } = query;
  if (buffers.axisCount < 2 || plotWidthPx <= 0 || plotHeightPx <= 0 ||
      !Number.isFinite(axisPosition) || !Number.isFinite(normalizedValue)) return null;
  const radius = Math.max(0, Math.min(3, query.maxDistancePx));
  const range = resolveParallelHoverPairRange(buffers.axisCount, axisPosition, radius, plotWidthPx);
  const width = plotWidthPx / (buffers.axisCount - 1);
  const y = parallelRenderedNormalizedValueToDisplayValue(normalizedValue);
  const columns = Array.from({ length: range.count + 1 }, (_, i) => column(range.start + i));
  let hits = new Uint32Array(Math.min(256, buffers.recordCount));
  let count = 0;
  let nearest = -1;
  let nearestPair = -1;
  let best = Infinity;
  let sliceStart = performance.now();
  for (let row = 0; row < buffers.recordCount; row++) {
    if ((row & 0x7fff) === 0 && performance.now() - sliceStart > 8) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!current()) return null;
      sliceStart = performance.now();
    }
    if (!clientRowIsActive(buffers.activeMask, row)) continue;
    let matched = false;
    for (let i = 0; i < range.count; i++) {
      const pair = range.start + i;
      const left = columns[i]![row]!;
      const right = columns[i + 1]![row]!;
      const dx = (axisPosition - pair) * width;
      const dy = (y - left) * plotHeightPx;
      const height = (right - left) * plotHeightPx;
      const t = Math.max(0, Math.min(1, (dx * width + dy * height) / (width * width + height * height)));
      const d2 = (dx - t * width) ** 2 + (dy - t * height) ** 2;
      if (!(d2 <= radius * radius)) continue;
      matched = true;
      if (d2 < best) {
        best = d2;
        nearest = row;
        nearestPair = pair;
      }
    }
    if (!matched) continue;
    if (count === hits.length) {
      const next = new Uint32Array(Math.min(buffers.recordCount, hits.length * 2));
      next.set(hits);
      hits = next;
    }
    hits[count++] = row;
  }
  if (nearest < 0 || !current()) return null;
  return {
    ...createParallelInspectionResult(buffers, nearest, nearestPair, axisPosition, Math.sqrt(best), viewports),
    hitRadiusPx: radius,
    sourceIndices: hits.subarray(0, count),
  };
}
