import { getFirstMarks, getSortedStep, MIN_COVERAGE_ROWS, type CoverageOrder } from '../../plot-engine/core/coverage.js';
import { planMarkCuts, type MarkCuts } from './markCuts.js';
import { getMarkAreaPx, type MarkSample } from './markSample.js';

/** Pixels that take a graphics card about as long as reading a row. Both of them are a unit of work. */
const UNIT_PX = 32;
/** Marks with more pixels are drawn like many rows. */
const MIN_COVERAGE_PX = 3e8;
/** With so many pixels, somewhat larger marks would be cut. */
const MIN_PREPARED_PX = 3e7;
/** Work for a row of the image that cuts come from. */
export const SAMPLED_ROW_UNITS = 60;

/** Work for a mark on average, see `UNIT_PX`. */
export const getMarkUnits = (areaPx: number): number => 1 + areaPx / UNIT_PX;
/** The same for one that is cut. */
export const getCutUnits = ({ bands }: MarkCuts, areaPx: number): number => 8 + 10 * bands + areaPx / 1_000;

/** New rows of a stream lie on top of a mixed order. They get their place in it once no others came for this long. */
export const getMixingDelayMs = (frameMs: number): number => Math.max(300, 10 * frameMs);

/** How the rows of a plot get into the picture. */
export interface MarkPlan {
  /** Pixels of the square around a mark on average. */
  readonly areaPx: number;
  /** Null to draw whole marks. */
  readonly cuts: MarkCuts | null;
  /** Work for marks that nothing hides yet. */
  readonly drawnUnits: number;
  readonly firstMarks: number;
  /** Whether somewhat larger marks would be cut. */
  readonly mayCut: boolean;
  /** Rows that are looked at to leave out hidden marks. */
  readonly searchedRows: number;
  /** Estimates how many of the rows are visible at all. */
  readonly share: number;
  /** Of rows that are sorted by X, every so many come on top in their order. */
  readonly sortedStep: number;
  /** Whether to leave out marks that others hide. */
  readonly usesCoverage: boolean;
  /** The cuts that would help once they are possible. */
  readonly wantedCuts: MarkCuts | null;
}

export interface MarkPlanInput {
  /** Whether marks can be cut by now. Only asked when they may be, so it can prepare that. */
  canCut(): boolean;
  /** Rows in view. */
  readonly count: number;
  /** Estimates how many of them are visible at all. */
  getShown(): number;
  readonly height: number;
  /** Radius of the largest mark. */
  readonly largestPx: number;
  /** For `getFirstMarks`. */
  readonly mostFirstMarks?: number;
  /** Of the look, without the one of the rows. */
  readonly opacity: number;
  readonly order: CoverageOrder;
  /** How far any mark reaches from its center. */
  readonly reachPx: number;
  /** All rows of the plot. */
  readonly rowCount: number;
  readonly sample: MarkSample;
  /** Pixels per unit of size. */
  readonly scale: number;
  readonly selectedCount: number;
  readonly width: number;
}

/** Decides how to draw the rows of a plot, and tells how much work that is. Equal on both renderers. */
export function planMarks({
  canCut, count, getShown, height, largestPx, mostFirstMarks, opacity: lookOpacity, order, reachPx, rowCount, sample, scale, selectedCount, width,
}: MarkPlanInput): MarkPlan {
  const areaPx = getMarkAreaPx(sample, scale);
  const sortedStep = order === 'sorted' ? getSortedStep(rowCount) : 1;
  const px = count * areaPx;
  const mayCut = order === 'sorted' && px > MIN_PREPARED_PX;
  const isReady = mayCut && canCut();
  const pixelUnits = areaPx / UNIT_PX;
  // Rows in a mixed order keep it, however few of them are in view.
  if (count <= MIN_COVERAGE_ROWS && px <= MIN_COVERAGE_PX && sortedStep === 1) {
    return {
      areaPx, cuts: null, drawnUnits: count * getMarkUnits(areaPx) + (selectedCount === 0 ? 0 : count + Math.min(count, selectedCount) * pixelUnits),
      firstMarks: 0, mayCut, searchedRows: 0, share: 1, sortedStep, usesCoverage: false, wantedCuts: null,
    };
  }
  const shown = Math.min(count, getShown());
  const opacity = Math.min(1, sample.opacity * lookOpacity);
  const firstMarks = getFirstMarks({ areaPx: width * height, markAreaPx: areaPx, opacity }, mostFirstMarks);
  const wantedCuts = order !== 'sorted' ? null
    : planMarkCuts({ height, markAreaPx: areaPx, maxReachPx: reachPx, opacity, radiusPx: largestPx, rowCount: shown / sortedStep, width });
  const cuts = isReady ? wantedCuts : null;
  const top = count / sortedStep;
  const drawn = order === 'sorted' ? shown / sortedStep : Math.min(shown, 3 * firstMarks);
  return {
    areaPx, cuts, firstMarks, mayCut,
    drawnUnits: (cuts === null ? top + drawn * pixelUnits : top * getCutUnits(cuts, areaPx)) +
      (selectedCount === 0 ? 0 : Math.min(selectedCount, 3 * firstMarks) * pixelUnits),
    searchedRows: (top < count || order !== 'sorted' ? count : 0) + (selectedCount === 0 ? 0 : count),
    share: shown / Math.max(1, count), sortedStep,
    usesCoverage: count > MIN_COVERAGE_ROWS || cuts !== null || order !== 'sorted' || sortedStep > 1, wantedCuts,
  };
}
