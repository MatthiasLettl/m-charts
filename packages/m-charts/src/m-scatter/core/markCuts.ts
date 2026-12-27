import { COVERED_ALPHA } from '../../plot-engine/core/coverage.js';

/**
 * Rows that are sorted by X lie on each other like the tiles of a roof: of each mark, a strip at its
 * left edge shows, and later marks hide the rest. Phases that leave out hidden marks find none, so
 * each mark only gets the part that can show. The picture is the same as with whole marks.
 *
 * 1. A few of the rows go into a small image, whose cells add up how much the marks hide. Only marks
 *    count that hide a whole cell. Each cell has four sums, for marks that begin at most a certain
 *    distance to the left of it, the rungs of a ladder.
 * 2. A mark lies above all marks that begin further left. For each beginning, a table then has the last
 *    cell of each strip of the plot that still shows.
 * 3. All rows are drawn in their order, each mark in a few bands that end at that cell.
 *
 * All marks count as if they had the largest radius, so their beginnings have the order of the rows.
 * What reaches further, such as the corner of a turned square, is always drawn.
 *
 * As the marks do not have to be opaque, the image adds up the logarithms of what they let through.
 */
export interface MarkCuts {
  /** Parts of a mark from bottom to top. */
  readonly bands: number;
  /** Pixels per cell. */
  readonly cellPx: number;
  /** Cells of the image. */
  readonly columns: number;
  /** The table begins so many cells before the image. */
  readonly margin: number;
  /** Radius of the largest mark. */
  readonly radiusPx: number;
  readonly rows: number;
  readonly rungsPx: readonly [number, number, number, number];
  /** The image gets every so many rows, a power of two. */
  readonly sampleStep: number;
}

/** Cells of a strip of the table. */
export const STRIP_CELLS = 4;
/** What the marks have to add up to before a cell counts as hidden. Leaves room for the steps of 16 bit floats. */
export const HIDDEN_SUM = -Math.log(1 - COVERED_ALPHA) * 1.05;
/** What an opaque mark adds. */
export const OPAQUE_SUM = 8;

const LADDER = [0.03, 0.08, 0.2, 0.5] as const;
const MIN_SAMPLED_ROWS = 65_536;
const MAX_SAMPLED_ROWS = 262_144;
const MAX_SAMPLE_STEP = 32;
/** The pixels that whole marks may cost more than the table and the bands. */
const MIN_SAVED_PX = 1.4e8;
const BAND_PX = 320;

/** Null when it is cheaper to draw whole marks. */
export function planMarkCuts({ height, markAreaPx, maxReachPx, opacity, radiusPx, rowCount, width }: {
  readonly height: number;
  readonly markAreaPx: number;
  /** How far any mark reaches from its center. */
  readonly maxReachPx: number;
  readonly opacity: number;
  /** Radius of the largest mark. */
  readonly radiusPx: number;
  /** The rows to draw, without the ones that a filter hides. */
  readonly rowCount: number;
  readonly width: number;
}): MarkCuts | null {
  if (rowCount * (markAreaPx - BAND_PX) < MIN_SAVED_PX) return null;
  const cellPx = Math.max(1, Math.ceil(radiusPx / 25));
  const [columns, rows] = [Math.ceil(width / cellPx), Math.ceil(height / cellPx)];
  // Marks that let light through need more of them to hide something, and so do small marks.
  const wanted = (opacity > 0.97 ? 1 : 4) * width * height * 1_000 / radiusPx ** 2;
  const sampledRows = Math.min(MAX_SAMPLED_ROWS, Math.max(MIN_SAMPLED_ROWS, wanted));
  return {
    bands: radiusPx >= 48 ? 4 : radiusPx >= 24 ? 2 : 1,
    cellPx, columns,
    margin: Math.ceil((radiusPx + maxReachPx) / cellPx) + 2,
    radiusPx, rows,
    rungsPx: LADDER.map((share) => Math.max(cellPx * 1.01, share * radiusPx)) as unknown as MarkCuts['rungsPx'],
    sampleStep: Math.min(MAX_SAMPLE_STEP, 2 ** Math.max(0, Math.round(Math.log2(rowCount / sampledRows)))),
  };
}
