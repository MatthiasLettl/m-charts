export {
  createParallelInspectionResult as createParallelWebgpuInspectionResult,
  resolveParallelHoverPairRange as resolveParallelWebgpuHoverPairRange,
  resolveParallelInspectionGeometry as resolveParallelWebgpuInspectionGeometry,
} from '../../m-parallel/core/inspection.js';

/** Maps a GPU hover-population index back to the public source record. */
export function resolveParallelWebgpuHoverSourceIndex(
  populationIndex: number,
  representativeSourceIndices?: Uint32Array,
): number | null {
  if (!Number.isSafeInteger(populationIndex) || populationIndex < 0) {
    return null;
  }
  if (representativeSourceIndices === undefined) {
    return populationIndex;
  }
  return populationIndex < representativeSourceIndices.length
    ? representativeSourceIndices[populationIndex]!
    : null;
}
