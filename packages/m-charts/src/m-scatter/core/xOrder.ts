import type { FastScatterPointColumns } from './types.js';

export function isScatterXSorted(values: ArrayLike<number>): boolean {
  if ((values as { generatedOverlapIndex?: boolean }).generatedOverlapIndex) return true;
  let previous = Number.NEGATIVE_INFINITY;
  let invalidSeen = false;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index] ?? Number.NaN;
    if (!Number.isFinite(value)) {
      invalidSeen = true;
      continue;
    }
    // Binary-search culling treats invalid values as a trailing +infinity
    // bucket. A finite value after an invalid hole is therefore not sorted.
    if (invalidSeen || value < previous) return false;
    previous = value;
  }
  return true;
}

export function withProjectedXOrder(columns: FastScatterPointColumns): FastScatterPointColumns {
  const values = columns.x;
  let previous = Number.NEGATIVE_INFINITY;
  let naturallySorted = true;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index] ?? Number.NaN;
    if (!Number.isFinite(value) || value < previous) {
      naturallySorted = false;
      break;
    }
    previous = value;
  }
  if (naturallySorted) return { ...columns, xOrder: undefined };

  const indices = new Uint32Array(values.length);
  for (let index = 0; index < indices.length; index++) indices[index] = index;
  indices.sort((left, right) => {
    const leftValue = values[left] ?? Number.NaN;
    const rightValue = values[right] ?? Number.NaN;
    const leftFinite = Number.isFinite(leftValue);
    const rightFinite = Number.isFinite(rightValue);
    if (leftFinite !== rightFinite) return leftFinite ? -1 : 1;
    if (leftFinite && rightFinite && leftValue !== rightValue) return leftValue - rightValue;
    return left - right;
  });
  return { ...columns, xOrder: indices };
}
