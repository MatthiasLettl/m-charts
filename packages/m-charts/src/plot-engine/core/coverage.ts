/**
 * Draws marks from the last row to the first and leaves out the ones that later
 * marks cover completely. The image is the same as with all marks in the order
 * of their rows, but the work depends on the pixels and not on the rows.
 *
 * It is occlusion culling as in Zhang et al., "Visibility Culling using Hierarchical
 * Occlusion Maps", SIGGRAPH 1997, https://doi.org/10.1145/258734.258781: what lies
 * on top comes first, and a pyramid of its opacity tells what else can be seen.
 * Before, Greene et al. used a pyramid of depths ("Hierarchical Z-Buffer Visibility",
 * SIGGRAPH 1993, https://doi.org/10.1145/166117.166147).
 */

/** A pixel is covered when less than half a step of an 8 bit color can still show through. */
export const COVERED_ALPHA = 1 - 1 / 512;
/** Below this many rows it is cheaper to draw all marks. */
export const MIN_COVERAGE_ROWS = 200_000;
/** Marks of the first phase. About as many cover a dense part of a plot. */
const FIRST_PHASE_MARKS = 262_144;
/** Larger marks are always drawn. */
export const MAX_COVERAGE_LEVELS = 9;
/** Phases take a multiple of this many rows, except for the last ones. */
export const COVERAGE_BLOCK_ROWS = 2_048;
/** The first rows of `any` are at most this far apart. */
const MAX_STEP = COVERAGE_BLOCK_ROWS;
/** Graphics cards read rows that are only so far apart about as fast as neighbors. */
const MAX_NEAR_STEP = 8;
/** Rows between two looks at what is covered. */
export const MAX_PHASE_ROWS = 4_194_304;
/** Up to so many rows that are sorted by X are all drawn in their order. */
const MAX_SORTED_ROWS = 1_000_000;
/** Of more rows, at most this many come on top in their order. */
const MAX_TOP_ROWS = 262_144;
/** The first phase puts about so many opaque marks on top of each other in each place. */
const FIRST_LAYERS = 32;
const MIN_FIRST_MARKS = 2_048;
/** Masks have a word for so many rows. */
const WORD_ROWS = 32;

/**
 * `last-first` finds the covered marks of rows in any order.
 *
 * `any` is for marks of one color, whose order does not change the image. It
 * takes every nth row first, so it also works when neighboring rows lie next to
 * each other. Unless n is small, the others then follow in one go, as graphics
 * cards are slow to read rows that are far apart.
 *
 * `sorted` is for rows that are sorted by X and have colors of their own. The
 * left edge of each mark shows, as no later row lies there, so nothing could be
 * left out. That order says nothing but X again. Up to a million rows still keep it.
 * With more, every nth row comes on top in that order, then those in the middle
 * between them, and so on. A row keeps its place in this order in every view.
 */
export type CoverageOrder = 'any' | 'last-first' | 'sorted';

/** The rows `start`, `start + step`, and so on. */
export interface CoveragePhase {
  readonly count: number;
  /** Whether the marks go above those of the phases before it, and not below. */
  readonly isAbove: boolean;
  /** Whether to look for covered pixels before this phase. */
  readonly isRefreshed: boolean;
  /** Every so many rows, beginning with the first one, the phase leaves out one that is there already. */
  readonly skippedStep?: number;
  readonly start: number;
  readonly step: number;
}

/** The same for whole words of rows. Each phase takes `run` words after every `stride` ones. */
export interface CoverageWordPhase extends CoveragePhase {
  readonly run?: number;
  /** One of the rows that `skippedStep` leaves out, unless it is the first one. */
  readonly skippedRow?: number;
  readonly stride?: number;
}

/** What is drawn at once of a phase. */
export interface CoveragePhasePart extends CoverageWordPhase {
  readonly isLast: boolean;
  /** Whether it goes on with the part before it. */
  readonly isNext: boolean;
}

interface CoverageOptions {
  /** Marks of the first phase. Looking for covered pixels again pays off after half as many. */
  readonly firstMarks?: number;
  readonly order?: CoverageOrder;
  /** Estimates how many of the rows are visible at all. */
  readonly share?: number;
}

/** Marks for the first phase that hide most of what lies below them, unless they are so small that more cost nothing. */
export function getFirstMarks({ areaPx, markAreaPx, opacity }: {
  /** Pixels of the plot. */
  readonly areaPx: number;
  readonly markAreaPx: number;
  readonly opacity: number;
}, most = FIRST_PHASE_MARKS): number {
  // How many marks hide a place, and more of them, as they lie there by chance.
  const layers = Math.log(1 - COVERED_ALPHA) / Math.log(1 - Math.min(COVERED_ALPHA, Math.max(0.02, opacity)));
  return Math.round(Math.min(most, Math.max(MIN_FIRST_MARKS, Math.max(FIRST_LAYERS, layers + 4 * Math.sqrt(layers)) * areaPx / markAreaPx)));
}

/** Of rows that are sorted by X, every so many come on top. */
export function getSortedStep(rowCount: number): number {
  return rowCount <= MAX_SORTED_ROWS ? 1 : 2 ** Math.ceil(Math.log2(rowCount / MAX_TOP_ROWS));
}

const floorToBlocks = (rows: number) => Math.max(1, Math.floor(rows / COVERAGE_BLOCK_ROWS)) * COVERAGE_BLOCK_ROWS;

/**
 * Splits rows into phases. Each phase only draws marks that the phases before it
 * do not cover. The limit can change while the phases are drawn. It can be another
 * one while nothing is covered, as all marks are drawn then.
 */
export function* iterateCoveragePhases(
  start: number, end: number,
  { firstMarks = FIRST_PHASE_MARKS, getMaxRows, order = 'last-first', rowCount = end, share = 1 }: CoverageOptions & {
    getMaxRows(isCovered: boolean): number;
    /** For `sorted`, all rows of the plot. */
    readonly rowCount?: number;
  },
): Generator<CoveragePhase, void> {
  const getLimit = (isCovered: boolean) => floorToBlocks(getMaxRows(isCovered));
  const visibleShare = Math.min(1, Math.max(1e-6, share));
  let size = Math.ceil(firstMarks / visibleShare / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS;
  let marks = 0;
  let step = order === 'sorted' ? getSortedStep(rowCount) : 1;
  while (order === 'any' && step < MAX_STEP && (end - start) / step > size) step *= 2;
  // Sorted rows keep their place in the order of all rows.
  const origin = order === 'sorted' ? 0 : start;
  const getFirst = (offset: number, step: number) => origin + offset + Math.max(0, Math.ceil((start - origin - offset) / step)) * step;
  if (order === 'sorted') {
    const first = getFirst(0, step);
    const topRows = Math.max(0, Math.ceil((end - first) / step));
    for (let row = 0; row < topRows;) {
      const count = Math.min(getLimit(false), topRows - row);
      yield { count, isAbove: true, isRefreshed: false, start: first + row * step, step };
      row += count;
    }
    marks = Math.max(firstMarks, topRows * visibleShare);
    size = Math.max(size, Math.ceil(topRows / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS);
  }
  const parts: { readonly offset: number; readonly skippedStep?: number; readonly step: number }[] = order === 'sorted' ? [] : [{ offset: 0, step }];
  if (order === 'any' && step > MAX_NEAR_STEP) parts.push({ offset: 0, skippedStep: step, step: 1 });
  // Every nth row, then those in the middle between them, and so on.
  else for (; step > 1; step /= 2) parts.push({ offset: step / 2, step });
  let isCovered = false;
  for (const part of parts) {
    const first = getFirst(part.offset, part.step);
    let left = Math.ceil((end - first) / part.step);
    while (left > 0) {
      const isRefreshed = marks >= firstMarks / 2;
      isCovered ||= isRefreshed;
      const most = Math.min(getLimit(isCovered), size, left);
      // Whole blocks are left for the other phases, so that shaders can read masks by the word.
      const count = left - Math.ceil((left - most) / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS;
      if (isRefreshed) marks = 0;
      left -= count;
      yield {
        count, isAbove: false, isRefreshed, start: first + left * part.step, step: part.step,
        ...(part.skippedStep && { skippedStep: part.skippedStep }),
      };
      marks += count * visibleShare;
      if (most === size) size *= 2;
    }
  }
}

/**
 * Splits a phase into parts, in the order of its rows. Colors are rounded where a phase ends,
 * so only the parts may depend on the speed of the GPU. Then the image is always the same.
 */
export function* splitCoveragePhase(phase: CoverageWordPhase, getMaxRows: () => number): Generator<CoveragePhasePart, void> {
  const { run, step, stride = 0 } = phase;
  const runRows = (run ?? 0) * WORD_ROWS;
  for (let row = 0; row < phase.count;) {
    const most = run === undefined ? floorToBlocks(getMaxRows()) : Math.max(1, Math.floor(getMaxRows() / runRows)) * runRows;
    const count = Math.min(most, phase.count - row);
    yield {
      ...phase, count, isLast: row + count === phase.count, isNext: row > 0, isRefreshed: phase.isRefreshed && row === 0,
      start: phase.start + (run === undefined ? row * step : row / runRows * stride * WORD_ROWS),
    };
    row += count;
  }
}

/** All phases at once, see `iterateCoveragePhases`. */
export function createCoveragePhases(
  start: number, end: number, { maxRows, ...options }: CoverageOptions & { readonly maxRows: number; readonly rowCount?: number },
): CoveragePhase[] {
  return [...iterateCoveragePhases(start, end, { ...options, getMaxRows: () => maxRows })];
}

/**
 * Phases like `any` for shaders, which read rows in words. All phases take words
 * from everywhere, so that also the first ones see every pattern in the rows.
 * The odd distance keeps them from following one that repeats. As the order does
 * not matter, each phase can go above the ones before it, which needs no second image.
 */
export function createScatteredPhases(
  start: number, end: number, { firstMarks = FIRST_PHASE_MARKS, maxRows, share = 1 }: Omit<CoverageOptions, 'order'> & { readonly maxRows: number },
): CoverageWordPhase[] {
  const first = start - start % WORD_ROWS;
  const wordCount = Math.ceil((end - first) / WORD_ROWS);
  const limit = Math.max(1, Math.floor(maxRows / WORD_ROWS));
  const size = Math.min(limit, firstMarks / WORD_ROWS / Math.min(1, Math.max(1e-6, share)));
  const stride = Math.max(1, Math.floor(wordCount / size)) | 1;
  const groups = Math.ceil(wordCount / stride);
  const lastWords = wordCount - (groups - 1) * stride;
  const maxRun = Math.max(1, Math.floor(limit / groups));
  const phases: CoverageWordPhase[] = [];
  for (let offset = 0; offset < stride;) {
    const run = Math.min(Math.max(1, offset * 3), maxRun, stride - offset);
    const inLast = Math.min(run, Math.max(0, lastWords - offset));
    // The last word can have fewer rows.
    const missing = inLast > 0 && offset + inLast === lastWords ? first + wordCount * WORD_ROWS - end : 0;
    const count = ((groups - 1) * run + inLast) * WORD_ROWS - missing;
    if (count > 0) phases.push({ count, isAbove: true, isRefreshed: offset > 0, run, start: first + offset * WORD_ROWS, step: 1, stride });
    offset += run;
  }
  return phases;
}

/**
 * Phases like `sorted` for shaders. The rows below the top ones come in words: first some from
 * everywhere, and then those in the middle between the words before. How far the first ones are apart
 * depends on all rows, so that each row keeps its place in this order in every view.
 */
export function createSortedPhases(
  start: number, end: number, { firstMarks = 0, maxRows, rowCount, share = 1 }: Omit<CoverageOptions, 'order'> & { readonly maxRows: number; readonly rowCount: number },
): CoverageWordPhase[] {
  const step = getSortedStep(rowCount);
  // Rows before the start are out of view.
  const first = start - start % Math.max(step, WORD_ROWS);
  const topRows = Math.ceil((end - first) / step);
  const topLimit = Math.max(COVERAGE_BLOCK_ROWS, Math.floor(maxRows));
  const phases: CoverageWordPhase[] = [];
  for (let row = 0; row < topRows; row += topLimit) {
    phases.push({ count: Math.min(topLimit, topRows - row), isAbove: true, isRefreshed: false, start: first + row * step, step });
  }
  if (step === 1) return phases;
  const words = { end: Math.ceil(end / WORD_ROWS), start: Math.floor(first / WORD_ROWS) };
  const limit = Math.max(1, Math.floor(maxRows / WORD_ROWS));
  let marks = topRows * share;
  const add = (offset: number, stride: number) => {
    const from = Math.max(0, Math.ceil((words.start - offset) / stride));
    for (let last = Math.ceil((words.end - offset) / stride); last > from;) {
      const next = Math.max(from, last - limit);
      // The last word can have fewer rows.
      const count = Math.min((last - next) * WORD_ROWS, (last - 1 - next) * WORD_ROWS + end - (offset + (last - 1) * stride) * WORD_ROWS);
      const isRefreshed = marks >= firstMarks / 2;
      phases.push({
        count, isAbove: false, isRefreshed, run: 1, skippedRow: 0, skippedStep: step, start: (offset + next * stride) * WORD_ROWS, step: 1, stride,
      });
      marks = (isRefreshed ? 0 : marks) + count * share;
      last = next;
    }
  };
  add(0, step);
  for (let stride = step; stride > 1; stride /= 2) add(stride / 2, stride);
  return phases;
}

/**
 * Halvings of the image that a mark needs. Level 0 has a texel for 2 x 2 pixels,
 * and level n tells whether a square of 2^n texels is covered.
 */
export function getCoverageLevels(maxDiameterPx: number): number {
  const texels = Math.ceil(Math.max(1, maxDiameterPx) / 2) + 1;
  return Math.min(MAX_COVERAGE_LEVELS, Math.floor(Math.log2(texels)) + 1);
}
