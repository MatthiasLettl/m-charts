import { isRowMarked, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { ROWS_PER_STEP, type RowWork } from '../../plot-engine/core/rowWork.js';
import type { XyRange, XySeriesRule, XySubplotSpec, XyViewport } from './types.js';

/** The scales exposed to custom axes in a layout snapshot. */
export interface XyYAxis {
  readonly id: string;
  readonly label: string;
  readonly side: 'left' | 'right';
  /** Columns of this axis, including those shared with other axes. */
  readonly yKeys: readonly string[];
  /** Only present when some series of a column use another axis. */
  readonly seriesByYKey?: Readonly<Record<string, XySeriesRule>>;
}

export interface XyAxesSubplot extends XySubplotSpec {
  readonly primaryYAxisId?: string;
  readonly yAxes?: readonly XyYAxis[];
}

/** Reads the extra scales that a chart resolved. Charts with one unnamed scale need no extra fields. */
export function namedYAxes(plot: XyAxesSubplot): readonly XyYAxis[] | undefined {
  return plot.yAxes;
}

export function findYAxis(axes: readonly XyYAxis[] | undefined, axisId: string | undefined): XyYAxis | undefined {
  return axisId === undefined ? undefined : axes?.find(({ id }) => id === axisId);
}

export function extraYRange(viewport: XyViewport, plotId: string, axisId: string): XyRange | undefined {
  const ranges = viewport.yByAxis?.[plotId];
  return ranges && Object.hasOwn(ranges, axisId) ? ranges[axisId] : undefined;
}

export function getYRange(viewport: XyViewport, plotId: string, axisId?: string): XyRange | undefined {
  return axisId === undefined ? viewport.yByPlot[plotId] : extraYRange(viewport, plotId, axisId) ?? viewport.yByPlot[plotId];
}

/** A named primary lives only in yByPlot. Older views can lack the additional ranges. */
export function hasYRanges(viewport: XyViewport, plots: readonly XyAxesSubplot[]): boolean {
  return plots.every(({ id, yAxes, primaryYAxisId }) => !yAxes || (viewport.yByPlot[id] && yAxes.every((axis) => {
    const range = extraYRange(viewport, id, axis.id);
    return axis.id === primaryYAxisId ? range === undefined : range !== undefined;
  })));
}

/** Keeps a single source of truth for the primary range, including for old saved views. */
export function createYRanges<P extends XyAxesSubplot>(
  plots: readonly P[], range: (plot: P, axis?: XyYAxis) => XyRange,
): Omit<XyViewport, 'x'> {
  const extra: [string, Record<string, XyRange>][] = [];
  const yByPlot = Object.fromEntries(plots.map((plot) => {
    const axes = plot.yAxes;
    const primary = findYAxis(axes, plot.primaryYAxisId);
    if (axes && axes.length > 1) {
      extra.push([plot.id, Object.fromEntries(axes.filter((axis) => axis !== primary).map((axis) => [axis.id, range(plot, axis)]))]);
    }
    return [plot.id, range(plot, primary)];
  }));
  return extra.length === 0 ? { yByPlot } : { yByPlot, yByAxis: Object.fromEntries(extra) };
}

/** A Y gesture has one pixel anchor and one transform for each scale of the affected subplot. */
export function moveYRanges(
  viewport: XyViewport, plotId: string, move?: (range: XyRange) => XyRange,
): Omit<XyViewport, 'x'> {
  const { yByPlot, yByAxis } = viewport;
  const extra = yByAxis?.[plotId];
  return {
    yByPlot: move ? { ...yByPlot, [plotId]: move(yByPlot[plotId]!) } : yByPlot,
    ...(yByAxis && { yByAxis: move && extra ? {
      ...yByAxis, [plotId]: Object.fromEntries(Object.entries(extra).map(([id, range]) => [id, move(range)])),
    } : yByAxis }),
  };
}

type SeriesColumns = { readonly series?: Uint8Array | Uint16Array | Uint32Array; readonly x: ArrayLike<number> };

export const getSeries = (columns: SeriesColumns) => columns.series;

/** A row belongs to its series even if several series share the same Y column. */
export function matchesSeries(columns: SeriesColumns, rule: XySeriesRule | undefined, row: number): boolean {
  return rule === undefined || (columns.series !== undefined && rule.codes.includes(columns.series[row]!)) !== !!rule.exclude;
}

/** Limit a domain or selection to the series that this axis draws. Never change a shared input mask. */
export function* seriesRows(columns: SeriesColumns, rule: XySeriesRule, rows?: RowMask | null): RowWork<RowMask> {
  const { series, x: { length } } = columns;
  const result = new Uint32Array(rowMaskLength(length));
  const codes = new Set(rule.codes);
  const exclude = !!rule.exclude;
  for (let from = 0; from < length; from += ROWS_PER_STEP) {
    const end = Math.min(from + ROWS_PER_STEP, length);
    for (let row = from; row < end; row += 1) {
      if ((!rows || isRowMarked(rows, row)) && (series !== undefined && codes.has(series[row]!)) !== exclude) {
        result[row >>> 5]! |= 1 << (row & 31);
      }
    }
    yield;
  }
  return result;
}
