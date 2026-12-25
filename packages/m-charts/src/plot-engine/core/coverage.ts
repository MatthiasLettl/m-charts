/**
 * Draws marks from the last row to the first and leaves out the ones that later
 * marks cover completely. The image is the same as with all marks in the order
 * of their rows, but the work depends on the pixels and not on the rows.
 *
 * It is occlusion culling with a hierarchy of covered pixels as in Greene et al.
 * 1993 (https://doi.org/10.1145/166117.166147), with opacity instead of depth.
 */

/** A pixel is covered when less than half a step of an 8 bit color can still show through. */
export const COVERED_ALPHA = 1 - 1 / 512;
/** Below this many rows it is cheaper to draw all marks. */
export const MIN_COVERAGE_ROWS = 200_000;
/** Marks of the first phase. About as many cover a dense part of a plot. */
const FIRST_PHASE_MARKS = 262_144;
/** New marks after which looking for covered pixels again pays off. */
const REFRESH_MARKS = 131_072;
/** Larger marks are always drawn. */
export const MAX_COVERAGE_LEVELS = 7;
/** Phases take a multiple of this many rows, except for the last ones. */
export const COVERAGE_BLOCK_ROWS = 2_048;
/** WebGL reads a column of four bytes per row in steps of at most 63 rows. */
const MAX_STEP = 32;

/**
 * `last-first` finds the covered marks of rows in any order. `any` is for marks
 * of one color, whose order does not change the image. It takes every nth row
 * first, so it also works when neighboring rows lie next to each other.
 * `in-order` draws all marks. It suits rows that are sorted by X: their marks
 * hardly cover each other completely, and looking for them costs more.
 */
export type CoverageOrder = 'any' | 'in-order' | 'last-first';

/** The rows `start`, `start + step`, and so on. */
export interface CoveragePhase {
  readonly count: number;
  /** Whether the marks go above those of the phases before it, and not below. */
  readonly isAbove: boolean;
  /** Whether to look for covered pixels before this phase. */
  readonly isRefreshed: boolean;
  readonly start: number;
  readonly step: number;
}

interface CoverageOptions {
  readonly order?: CoverageOrder;
  /** Estimates how many of the rows are visible at all. */
  readonly share?: number;
}

/**
 * Splits rows into phases. Each phase only draws marks that the phases before it
 * do not cover. The limit can change while the phases are drawn.
 */
export function* iterateCoveragePhases(
  start: number, end: number, { getMaxRows, order = 'last-first', share = 1 }: CoverageOptions & { getMaxRows(): number },
): Generator<CoveragePhase, void> {
  const getLimit = () => Math.max(1, Math.floor(getMaxRows() / COVERAGE_BLOCK_ROWS)) * COVERAGE_BLOCK_ROWS;
  if (order === 'in-order') {
    for (let row = start; row < end;) {
      const count = Math.min(getLimit(), end - row);
      yield { count, isAbove: true, isRefreshed: false, start: row, step: 1 };
      row += count;
    }
    return;
  }
  const visibleShare = Math.min(1, Math.max(1e-6, share));
  let size = Math.ceil(FIRST_PHASE_MARKS / visibleShare / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS;
  let marks = 0;
  let step = 1;
  while (order === 'any' && step < MAX_STEP && (end - start) / step > size) step *= 2;
  // Every nth row, then those in the middle between them, and so on.
  const parts = [{ offset: 0, step }];
  for (; step > 1; step /= 2) parts.push({ offset: step / 2, step });
  for (const part of parts) {
    let left = Math.ceil((end - start - part.offset) / part.step);
    while (left > 0) {
      const count = Math.min(getLimit(), size, left);
      const isRefreshed = marks >= REFRESH_MARKS;
      if (isRefreshed) marks = 0;
      left -= count;
      yield { count, isAbove: false, isRefreshed, start: start + part.offset + left * part.step, step: part.step };
      marks += count * visibleShare;
      if (count === size) size *= 2;
    }
  }
}

/** All phases at once, see `iterateCoveragePhases`. */
export function createCoveragePhases(
  start: number, end: number, { maxRows, ...options }: CoverageOptions & { readonly maxRows: number },
): CoveragePhase[] {
  return [...iterateCoveragePhases(start, end, { ...options, getMaxRows: () => maxRows })];
}

/**
 * Halvings of the image that a mark needs. Level 0 has a texel for 2 x 2 pixels,
 * and level n tells whether a square of 2^n texels is covered.
 */
export function getCoverageLevels(maxDiameterPx: number): number {
  const texels = Math.ceil(Math.max(1, maxDiameterPx) / 2) + 1;
  return Math.min(MAX_COVERAGE_LEVELS, Math.floor(Math.log2(texels)) + 1);
}
