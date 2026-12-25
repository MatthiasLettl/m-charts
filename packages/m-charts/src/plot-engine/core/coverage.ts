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
/** Phases start at a multiple of this many rows. */
export const COVERAGE_BLOCK_ROWS = 2_048;

export interface CoveragePhase {
  readonly count: number;
  /** Whether to look for covered pixels before this phase. */
  readonly isRefreshed: boolean;
  readonly start: number;
}

/**
 * Splits rows into phases, the last rows first. Each phase only draws marks that
 * the phases before it do not cover. `share` estimates how many of the rows are
 * visible at all. The limit can change while the phases are drawn.
 */
export function* iterateCoveragePhases(
  start: number, end: number, { getMaxRows, share = 1 }: { getMaxRows(): number; readonly share?: number },
): Generator<CoveragePhase, void> {
  const visibleShare = Math.min(1, Math.max(1e-6, share));
  let size = FIRST_PHASE_MARKS / visibleShare;
  let marks = 0;
  let to = end;
  while (to > start) {
    const limit = Math.max(1, Math.floor(getMaxRows() / COVERAGE_BLOCK_ROWS)) * COVERAGE_BLOCK_ROWS;
    const rows = Math.min(limit, size);
    const from = Math.max(start, Math.floor((to - rows) / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS);
    const isRefreshed = marks >= REFRESH_MARKS;
    if (isRefreshed) marks = 0;
    yield { count: to - from, isRefreshed, start: from };
    marks += (to - from) * visibleShare;
    if (rows === size) size *= 2;
    to = from;
  }
}

/** All phases at once, see `iterateCoveragePhases`. */
export function createCoveragePhases(
  start: number, end: number, { maxRows, share }: { readonly maxRows: number; readonly share?: number },
): CoveragePhase[] {
  return [...iterateCoveragePhases(start, end, { getMaxRows: () => maxRows, share })];
}

/**
 * Halvings of the image that a mark needs. Level 0 has a texel for 2 x 2 pixels,
 * and level n tells whether a square of 2^n texels is covered.
 */
export function getCoverageLevels(maxDiameterPx: number): number {
  const texels = Math.ceil(Math.max(1, maxDiameterPx) / 2) + 1;
  return Math.min(MAX_COVERAGE_LEVELS, Math.floor(Math.log2(texels)) + 1);
}
