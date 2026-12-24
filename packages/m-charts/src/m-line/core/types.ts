import type {
  XyColumns, XyHoverEvent, XyMetricsEvent, XyRange, XyViewport,
} from '../../xy-plot/core/types.js';

/** `area` also fills the space between a line and `areaBaseline`. */
export type LineVisualizationMode = 'line' | 'area';

/** Lines with more points than the pattern has room for are drawn solid. */
export type LineDash = 'solid' | 'dashed' | 'dotted' | 'dash-dot';

/** Red, green, blue and alpha from 0 to 255, like the color column of a row. */
export type LineColor = readonly [number, number, number, number];

export interface LineStyle {
  /** Defaults to the next color of `theme.lineColors`. */
  readonly color?: LineColor;
  /** Solid, dashed or dotted. */
  readonly dash?: LineDash;
  /** From 0 to 1. */
  readonly opacity?: number;
  /** In CSS pixels. Default 1.5. */
  readonly width?: number;
}

/** One line of a subplot, or one per series when the columns have `series`. */
export interface LineSpec extends LineStyle {
  /** Defaults to `yKey`. */
  readonly id?: string;
  /** Name in legends and tooltips. */
  readonly label?: string;
  /** Column in `columns.y` to draw. */
  readonly yKey: string;
}

/** Looks of one series. Wins over the looks of a `LineSpec`. */
export interface LineSeriesSpec extends LineStyle {
  readonly label?: string;
}

/** Either `lines`, or a `yKey` alone for a single line. */
export type LineSubplotSpec =
  | {
      /** Unique id of the subplot. */
      readonly id: string;
      /** Label of its y axis. */
      readonly label: string;
      /** The lines of this subplot. Not needed for a single line. */
      readonly lines: readonly LineSpec[];
      /** Column in `columns.y` to draw as a single line. Required without `lines`. */
      readonly yKey?: string;
    }
  | { readonly id: string; readonly label: string; readonly lines?: undefined; readonly yKey: string };

export interface LinePlotSpec {
  /** One entry per subplot, stacked from top to bottom. */
  readonly plots: readonly LineSubplotSpec[];
  /** Looks and labels by the codes in `columns.series`. */
  readonly series?: readonly LineSeriesSpec[];
  /** Label of the shared x axis. */
  readonly xLabel: string;
}

/**
 * The columns of a scatter plot, plus `series` and `width`. Rows may come in
 * any order. A row without a finite Y value leaves a gap.
 */
export interface LineColumns extends Omit<XyColumns, 'rotation' | 'rotationDegrees' | 'rotationRadians' | 'shape' | 'size'> {
  /** Series of each row from 0. Rows of one series form a line of their own. */
  readonly series?: Uint8Array | Uint16Array | Uint32Array;
  /** Line width per row in CSS pixels. 0 keeps the width of the line. */
  readonly width?: Float32Array;
}

/** Backgrounds, selection and guide have channels from 0 to 1, line colors from 0 to 255. */
export interface LineTheme {
  /** Background of the whole chart, as RGBA with channels from 0 to 1. */
  readonly backgroundColor?: readonly [number, number, number, number];
  /** Vertical line at the hovered position. Alpha 0 hides it. */
  readonly hoverGuideColor?: readonly [number, number, number, number];
  /** Colors of the lines, in order. They repeat when there are more lines. */
  readonly lineColors?: readonly LineColor[];
  /** Color of selected rows, as RGBA with channels from 0 to 1. */
  readonly selectedOverlayColor?: readonly [number, number, number, number];
  /** Background of each subplot, as RGBA with channels from 0 to 1. */
  readonly subplotBackgroundColor?: readonly [number, number, number, number];
}

/** What draws the same way on both renderers. */
export interface LineLooks {
  /** Edge of the filled area: a Y value, or an edge of the plot. Default 0. */
  areaBaseline?: number | 'bottom' | 'top';
  /** Opacity of the filled area relative to its line. Default 0.2. */
  areaOpacity?: number;
  /** Draws lines across missing and filtered rows. Default false. */
  connectGaps?: boolean;
  /** Multiplies every line width. Default 1. */
  lineWidthScale?: number;
  /** Multiplies every opacity. Default 1. */
  opacityScale?: number;
  /** Colors of the background, lines and selection. */
  theme?: LineTheme;
  /** `'line'` draws lines, `'area'` also fills the space below them. */
  visualizationMode?: LineVisualizationMode;
}

/** What tells one line apart from the others. */
interface LineIdentity {
  readonly color: LineColor;
  readonly label: string;
  /** `id` of the `LineSpec`, followed by `:` and the code when the columns have series. */
  readonly lineId: string;
  readonly plotId: string;
  /** Code from `columns.series`. */
  readonly series?: number;
  readonly yKey: string;
}

/** One line for a legend. */
export interface LineLegendItem extends LineIdentity {
  readonly dash: LineDash;
  readonly opacity: number;
  /** In CSS pixels, without `lineWidthScale`. */
  readonly width: number;
}

/** One line at the hovered position. */
export interface LineHoverValue extends LineIdentity {
  readonly canvasPoint: { readonly canvasX: number; readonly canvasY: number };
  readonly sourceIndex: number;
  readonly x: number;
  readonly y: number;
}

export interface LineHoverEvent extends XyHoverEvent {
  /** Nearest row of every line of every subplot, in the order of the spec. */
  readonly values: readonly LineHoverValue[];
  /** The line under the pointer. */
  readonly line: LineHoverValue;
}

export type LineMetricsEvent = XyMetricsEvent;
export type LineRange = XyRange;
export type LineViewport = XyViewport;
