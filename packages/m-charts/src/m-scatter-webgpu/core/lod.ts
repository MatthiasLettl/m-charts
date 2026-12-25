/** @deprecated There is no such limit since 1.5. */
export const FAST_SCATTER_WEBGPU_MAX_RENDERED_POINTS_PER_SUBPLOT = 1_000_000;

/** @deprecated The renderer draws all points since 1.5. */
export function calculateFastScatterWebgpuLodRange(
  visibleStart: number,
  visibleEnd: number,
  maxPoints = FAST_SCATTER_WEBGPU_MAX_RENDERED_POINTS_PER_SUBPLOT,
): { count: number; start: number; stride: number } {
  const start = Math.max(0, Math.floor(visibleStart));
  const end = Math.max(start, Math.floor(visibleEnd));
  const visibleCount = end - start;
  const budget = Math.max(1, Math.floor(maxPoints));
  const stride = Math.max(1, Math.ceil(visibleCount / budget));
  if (stride === 1) return { count: visibleCount, start, stride };
  const alignedStart = Math.floor(start / stride) * stride;
  const count = Math.max(1, Math.floor((end - alignedStart) / stride));
  return { count, start: alignedStart, stride };
}

/** @deprecated The renderer draws all points since 1.5. */
export function calculateFastScatterWebgpuLodPointIndex(
  start: number,
  instanceIndex: number,
  stride: number,
): number {
  const normalizedStart = Math.max(0, Math.floor(start));
  const normalizedInstanceIndex = Math.max(0, Math.floor(instanceIndex));
  const normalizedStride = Math.max(1, Math.floor(stride));
  if (normalizedStride === 1) return normalizedStart + normalizedInstanceIndex;
  const bucketIndex = Math.floor(normalizedStart / normalizedStride) + normalizedInstanceIndex;
  let value = (Math.imul(bucketIndex, 747_796_405) + 2_891_336_453) >>> 0;
  value = Math.imul(
    ((value >>> ((value >>> 28) + 4)) ^ value) >>> 0,
    277_803_737,
  ) >>> 0;
  value = ((value >>> 22) ^ value) >>> 0;
  return normalizedStart + normalizedInstanceIndex * normalizedStride +
    (value % normalizedStride);
}

/** @deprecated The renderer draws all points since 1.5. */
export function isFastScatterWebgpuLodPoint(
  pointIndex: number,
  start: number,
  count: number,
  stride: number,
): boolean {
  if (!Number.isInteger(pointIndex) || pointIndex < start || count <= 0) return false;
  const normalizedStride = Math.max(1, Math.floor(stride));
  const instanceIndex = Math.floor((pointIndex - start) / normalizedStride);
  return instanceIndex >= 0 && instanceIndex < count &&
    calculateFastScatterWebgpuLodPointIndex(start, instanceIndex, normalizedStride) === pointIndex;
}
