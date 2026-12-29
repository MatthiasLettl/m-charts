import type { FastScatterRange } from './types.js';

/** The rows that can lie in a range of X. All of them unless X is sorted. */
export function getVisibleRows(
  x: ArrayLike<number>, range: FastScatterRange, isSorted: boolean,
): { end: number; start: number } {
  if (!isSorted) return { end: x.length, start: 0 };
  const min = Math.min(range.min, range.max);
  const max = Math.max(range.min, range.max);
  return { end: findRow(x, (value) => value > max), start: findRow(x, (value) => value >= min) };
}

/** The first row that passes. Rows without a finite value come last. */
function findRow(x: ArrayLike<number>, isPast: (value: number) => boolean): number {
  let low = 0;
  let high = x.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const value = x[middle]!;
    if (!Number.isFinite(value) || isPast(value)) high = middle;
    else low = middle + 1;
  }
  return low;
}
