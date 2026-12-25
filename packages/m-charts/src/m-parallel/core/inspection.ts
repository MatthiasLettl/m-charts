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

interface InspectionColumn {
  /** Position between the edges of the canvas, rounded like the values on the GPU. */
  display(value: number): number;
  /** Values from `min` to `max` lie on the axis, at `offset + value * scale`. */
  max: number;
  min: number;
  offset: number;
  scale: number;
  values: Parameters<typeof readLineValues>[0];
}

function createInspectionColumn(buffers: ParallelBuffers, axis: string, viewports: ParallelAxisViewports): InspectionColumn {
  const viewport = viewports[axis];
  const normalized = viewport || buffers.normalizedValuesDerivedFromRaw ? undefined : buffers.normalizedValuesByAxis[axis];
  const domain = normalized ? { max: 1, min: 0 } : viewport ?? buffers.domainsByAxis[axis];
  const min = domain?.min ?? 0;
  const span = domain ? domain.max - domain.min : Number.NaN;
  const bottom = parallelRenderedNormalizedValueToDisplayValue(0);
  const scale = (parallelRenderedNormalizedValueToDisplayValue(1) - bottom) / span;
  return {
    display(raw) {
      const value = !Number.isFinite(raw) ? Number.NaN : span === 0 ? 0.5 : (raw - min) / span;
      return Math.fround(parallelRenderedNormalizedValueToDisplayValue(!Number.isFinite(value)
        ? PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y : viewport ? projectParallelViewportNormalizedValue(value) : value));
    },
    max: span > 0 ? min + span : -Infinity,
    min: span > 0 ? min : Infinity,
    offset: bottom - min * scale,
    scale,
    values: normalized ?? buffers.rawValuesByAxis[axis],
  };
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
    createInspectionColumn(buffers, buffers.axisOrder[range.start + i]!, viewports));
  const scratch: Float64Array[] = [];
  // Most rows are far away. A line of slope `m` that is `v` above or below the pointer
  // is at least `v / (1 + m)` away from it, which takes two multiplications to rule out.
  const reach = (radius * (1 + plotHeightPx / width) + 1e-3) / plotHeightPx;
  let hits = new Uint32Array(Math.min(256, recordCount));
  let count = 0;
  let nearest = -1;
  let nearestPair = -1;
  let best = Infinity;

  /** Rows of one step near the lines of one pair, marked with a bit per pair. */
  const near = new Uint8Array(Math.min(INSPECTION_STEP, recordCount));
  const markNear = (parts: ReturnType<typeof readLineValues>[], pair: number, from: number, to: number) => {
    const left = columns[pair]!;
    const right = columns[pair + 1]!;
    const { shift: shiftA, values: a } = parts[pair]!;
    const { shift: shiftB, values: b } = parts[pair + 1]!;
    const { max: maxA, min: minA } = left;
    const { max: maxB, min: minB } = right;
    const part = Math.max(0, Math.min(1, axisPosition - range.start - pair));
    const scaleA = left.scale * (1 - part);
    const scaleB = right.scale * part;
    const offset = left.offset * (1 - part) + right.offset * part - y;
    const bit = 1 << pair;
    let any = 0;
    for (let row = from; row < to; row++) {
      const valueA = a[row - shiftA]!;
      const valueB = b[row - shiftB]!;
      const above = valueA * scaleA + valueB * scaleB + offset;
      if ((above > reach || above < -reach) && valueA >= minA && valueA <= maxA && valueB >= minB && valueB <= maxB) continue;
      near[row - from]! |= bit;
      any = 1;
    }
    return any !== 0;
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
    let any = false;
    for (let pair = 0; pair < range.count; pair++) any = markNear(parts, pair, from, to) || any;
    if (!any) continue;
    for (let row = from; row < to; row++) {
      const pairs = near[row - from]!;
      if (pairs === 0) continue;
      near[row - from] = 0;
      if (activeMask !== undefined && !clientRowIsActive(activeMask, row)) continue;
      let matched = false;
      for (let i = 0; i < range.count; i++) {
        if ((pairs & (1 << i)) === 0) continue;
        const pair = range.start + i;
        const left = columns[i]!.display(parts[i]!.values[row - parts[i]!.shift]!);
        const right = columns[i + 1]!.display(parts[i + 1]!.values[row - parts[i + 1]!.shift]!);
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
        const next = new Uint32Array(Math.min(recordCount, hits.length * 2));
        next.set(hits);
        hits = next;
      }
      hits[count++] = row;
    }
  }
  if (nearest < 0 || !current()) return null;
  return {
    ...createParallelInspectionResult(buffers, nearest, nearestPair, axisPosition, Math.sqrt(best), viewports),
    hitRadiusPx: radius,
    sourceIndices: hits.subarray(0, count),
  };
}
