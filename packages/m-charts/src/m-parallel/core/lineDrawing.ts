import type { ParallelFastTheme } from './webglSegmentRenderer.js';
import {
  PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA,
  PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION,
  PARALLEL_DENSITY_PRESELECTED_ALPHA,
  PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA,
  PARALLEL_DENSITY_SELECTED_ALPHA,
  PARALLEL_LONE_LINE_ALPHA,
} from './density.js';
import { heavyThreshold } from './lineTables.js';

/**
 * How both renderers draw a table of line counts without drawing the lines.
 *
 * A pixel is covered by all lines (a, b) with `a (1 - t) + b t = y`, which is
 * itself a line through the table. Adding up one table along such lines for
 * every pixel is a discrete Radon transform. As in the approximate one that
 * Rim describes (2020, arXiv 1908.00887), sums over short blocks for a few
 * slopes are combined to sums over longer blocks for more slopes. The time
 * depends on the size of the picture alone, not on the number of lines.
 *
 * The first half of the columns has slopes up to one along `b`, the second
 * half along `a`. Every cell adds to exactly one row per column, so no line
 * gets lost or counts twice.
 *
 * Blocks round, so a line can be a row of pixels off. Next to pixels without
 * any line this would show as a ragged edge. There the picture at rest adds up
 * cell by cell. If the table has few cells, all of them are drawn as lines.
 *
 * With colors, a second picture adds up the share of every line in each pixel
 * that it touches. It tells the mean color, and the first one the number of
 * lines. Where two sets of lines cross, the numbers round at different places,
 * so their means would draw rings that are not in the data.
 */
export const LINE_BLOCK_1 = 8;
export const LINE_BLOCK_2 = 64;

/** Stored line counts stay below the largest 16-bit float. */
export const LINE_COUNT_LIMIT = 60_000;

/** Factor that keeps color sums of `count` lines inside a 16-bit float. */
export function lineSumScale(count: number, steepest: number): number {
  return Math.min(1, LINE_COUNT_LIMIT / (Math.max(1, count) * Math.max(1, steepest)));
}

/** Lines that are easy to see next to a pixel without any. */
export const LINE_EDGE_LINES = 4;

/** Pixels with this many lines are inside of a crowd, far more than the few cells at its edge can hold. */
export function lineCrowd(count: number): number {
  return 16 * Math.max(LINE_EDGE_LINES, heavyThreshold(count, false));
}

/** How the numbers of lines on a pixel become its color. */
export interface LineComposite {
  background: readonly number[];
  /** Color per layer, with the opacity that every further line adds. */
  colors: readonly (readonly number[])[];
  /** Opacity per layer of the first line on a pixel. */
  first: readonly number[];
  /** How much a selection takes the color out of the background. */
  gray: number;
  /** Opacity per layer after adding up its lines. */
  strength: readonly number[];
}

export function createLineComposite(
  theme: ParallelFastTheme, lineAlpha: number, opacityScale: number, selectionActive: boolean, styled: boolean,
): LineComposite {
  const opacity = (alpha: number, color: readonly number[]) => Math.max(0, Math.min(0.98, alpha * color[3]! * opacityScale));
  const lineColor = styled ? [0, 0, 0, 1] : theme.lineColor;
  const layers = [
    [theme.lineColor, opacity(lineAlpha, lineColor)],
    [theme.preselectedColor, opacity(PARALLEL_DENSITY_PRESELECTED_ALPHA, theme.preselectedColor)],
    [theme.selectedColor, opacity(PARALLEL_DENSITY_SELECTED_ALPHA, theme.selectedColor)],
  ] as const;
  return {
    background: theme.backgroundColor,
    colors: layers.map(([color, alpha]) => [color[0], color[1], color[2], alpha]),
    // A line on its own would hardly show at the opacity that suits a crowd.
    first: [opacity(lineAlpha + PARALLEL_LONE_LINE_ALPHA, lineColor), layers[1][1], layers[2][1]],
    gray: selectionActive ? PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION : 0,
    strength: selectionActive
      ? [PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA, PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA, 1] : [1, 1, 1],
  };
}
