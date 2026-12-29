import { calculateXyDomain, createPaddedXyDomainRange, observedRange, type XyDataDomain } from '../../xy-plot/core/transforms.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import { SERIES_COLORS, SERIES_COLORS_DARK } from '../../xy-plot/core/seriesColors.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import { createYRanges, seriesRows, type XyAxesSubplot, type XyYAxis } from '../../xy-plot/core/yAxes.js';
import type { XyPlotSpec, XyRange, XySeriesRule } from '../../xy-plot/core/types.js';
import type { LineColor, LineColumns, LineDash, LinePlotSpec, LineSeriesSpec, LineSpec, LineStyle, LineSubplotSpec } from './types.js';

/** @internal A spec that the shared X/Y engine can read as well. */
export interface ResolvedLineSubplotSpec extends XyAxesSubplot {
  readonly lines: readonly LineSpec[];
}

/** @internal */
export interface ResolvedLinePlotSpec extends XyPlotSpec {
  readonly plots: readonly ResolvedLineSubplotSpec[];
  readonly series?: readonly LineSeriesSpec[];
}

/** Series colors for light backgrounds. */
export const DEFAULT_LINE_COLORS: readonly LineColor[] = SERIES_COLORS;
/** The same colors for dark backgrounds. */
export const DEFAULT_LINE_COLORS_DARK: readonly LineColor[] = SERIES_COLORS_DARK;

export const DEFAULT_LINE_WIDTH_CSS_PX = 1.5;

const resolvedSpecs = new WeakMap<LinePlotSpec, ResolvedLinePlotSpec>();

/** @internal The same spec gives the same result, so an update can tell that nothing changed. */
export function resolveLineSpec(spec: LinePlotSpec): ResolvedLinePlotSpec {
  let resolved = resolvedSpecs.get(spec);
  if (resolved === undefined) {
    resolved = {
      ...spec,
      plots: spec.plots.map((plot): ResolvedLineSubplotSpec => {
        const lines = plot.lines ?? [{ yKey: plot.yKey }];
        const yKey = plot.yKey ?? lines[0]?.yKey;
        if (yKey === undefined) throw new TypeError(`Line subplot "${plot.id}" needs at least one line.`);
        const ids = lines.map((line) => line.id ?? line.yKey);
        const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
        if (repeated !== undefined) {
          throw new TypeError(`Line subplot "${plot.id}" has two lines with the ID "${repeated}".`);
        }
        const scales = resolveAxes(plot, lines, spec.series);
        const primary = scales?.yAxes.find(({ id }) => id === scales.primaryYAxisId);
        return { id: plot.id, label: plot.label, lines, yKey: primary?.yKeys[0] ?? yKey, ...scales };
      }),
    };
    for (const series of spec.series ?? []) {
      const yAxisId = series?.yAxisId;
      if (yAxisId !== undefined && !resolved.plots.some((plot) => plot.yAxes?.some(({ id }) => id === yAxisId))) {
        throw new TypeError(`Unknown series Y axis "${yAxisId}".`);
      }
    }
    resolvedSpecs.set(spec, resolved);
    resolvedSpecs.set(resolved, resolved);
  }
  return resolved;
}

/** Resolve both data forms once. Domain, rendering, markers and selection must agree on the rows of each axis. */
function resolveAxes(
  plot: LineSubplotSpec, lines: readonly LineSpec[], series: readonly LineSeriesSpec[] = [],
): { primaryYAxisId: string; yAxes: XyYAxis[] } | undefined {
  const { yAxes, primaryYAxisId = yAxes?.[0]?.id } = plot;
  if (!yAxes && primaryYAxisId === undefined && lines.every((line) => line.yAxisId === undefined)) return undefined;
  const ids = new Set(yAxes?.map(({ id }) => id));
  if (yAxes && (!ids.size || ids.size !== yAxes.length || yAxes.some(({ id }) => typeof id !== 'string' || !id.trim()))) {
    throw new TypeError(`Line subplot "${plot.id}" needs unique, nonempty Y axis ids.`);
  }
  for (const id of [primaryYAxisId, ...lines.map(({ yAxisId }) => yAxisId)]) {
    if (id !== undefined && !ids.has(id)) throw new TypeError(`Unknown Y axis "${id}" of line subplot "${plot.id}".`);
  }
  if (!yAxes || primaryYAxisId === undefined) return undefined;
  // A series assignment applies only in subplots with an axis of that name.
  const assigned = series.flatMap((own, code) => {
    const yAxisId = own?.yAxisId;
    return yAxisId !== undefined && yAxisId !== primaryYAxisId && ids.has(yAxisId) ? [{ code, yAxisId }] : [];
  });
  const axes = yAxes.map(({ id, label, side }, index): XyYAxis => {
    if (side !== undefined && side !== 'left' && side !== 'right') {
      throw new TypeError(`Unknown side "${side}" of Y axis "${id}" in subplot "${plot.id}".`);
    }
    const primary = id === primaryYAxisId;
    const codes = assigned.filter(({ yAxisId }) => primary || id === yAxisId).map(({ code }) => code);
    const keys = new Map<string, XySeriesRule | undefined>();
    for (const { yAxisId, yKey } of lines) {
      if (yAxisId === id) keys.set(yKey, undefined);
      else if (yAxisId === undefined && (primary || codes.length) && !keys.has(yKey)) {
        keys.set(yKey, codes.length ? { codes, exclude: primary } : undefined);
      }
    }
    const rules = [...keys].flatMap(([key, rule]) => rule ? [[key, rule] as const] : []);
    return {
      id, label: label ?? (primary ? plot.label : id), side: side ?? (index === 0 ? 'left' : 'right'),
      yKeys: [...keys.keys()], ...(rules.length > 0 && { seriesByYKey: Object.setPrototypeOf(Object.fromEntries(rules), null) }),
    };
  });
  return { primaryYAxisId, yAxes: axes };
}

/** @internal Every column of a subplot. */
export function getLineYKeys({ lines }: ResolvedLineSubplotSpec): readonly string[] {
  return [...new Set(lines.map(({ yKey }) => yKey))];
}

/** One line on the canvas. */
export interface LineEntry {
  readonly color: LineColor;
  readonly dash: LineDash;
  readonly id: string;
  readonly label: string;
  readonly opacity: number;
  readonly plotId: string;
  /** Position in `starts` of the row order. */
  readonly series: number;
  /** Whether the columns have series. */
  readonly hasSeries: boolean;
  readonly width: number;
  readonly yKey: string;
  readonly yAxisId?: string;
  /** Lines that can share a prepared picture. */
  readonly scaleId: string;
}

/** Unambiguous even when ids contain colons or other punctuation. */
export const lineScaleId = (plotId: string, axisId?: string): string => JSON.stringify([plotId, axisId]);

/** Every line of the spec. Colors follow the line and not what is visible. */
export function createLineEntries(
  { plots, series: seriesSpecs }: ResolvedLinePlotSpec,
  columns: LineColumns,
  seriesCount: number,
  colors: readonly LineColor[] = DEFAULT_LINE_COLORS,
): LineEntry[] {
  const hasSeries = columns.series !== undefined;
  return plots.flatMap(({ id: plotId, lines, yAxes, primaryYAxisId }) => lines.flatMap((line, lineIndex) => {
    if (columns.y[line.yKey] === undefined) {
      throw new TypeError(`Line "${line.id ?? line.yKey}" of subplot "${plotId}" needs the column "${line.yKey}".`);
    }
    const lineId = line.id ?? line.yKey;
    const lineLabel = line.label ?? getColumnTitle(columns, line.yKey);
    return Array.from({ length: hasSeries ? seriesCount : 1 }, (_, series): LineEntry => {
      const own = hasSeries ? seriesSpecs?.[series] : undefined;
      const style = <K extends keyof LineStyle>(key: K) => own?.[key] ?? line[key];
      const seriesLabel = own?.label ?? `Series ${series}`;
      const yAxisId = line.yAxisId ??
        (own?.yAxisId !== undefined && yAxes?.some(({ id }) => id === own.yAxisId) ? own.yAxisId : primaryYAxisId);
      return {
        color: style('color') ?? colors[(lineIndex * seriesCount + series) % Math.max(1, colors.length)] ??
          DEFAULT_LINE_COLORS[0]!,
        dash: style('dash') ?? 'solid',
        hasSeries,
        id: hasSeries ? `${lineId}:${series}` : lineId,
        label: !hasSeries ? lineLabel : lines.length === 1 ? seriesLabel : `${seriesLabel}, ${lineLabel}`,
        opacity: (own?.opacity ?? 1) * (line.opacity ?? 1),
        plotId,
        series,
        width: style('width') ?? DEFAULT_LINE_WIDTH_CSS_PX,
        yKey: line.yKey,
        scaleId: lineScaleId(plotId, yAxisId),
        ...(yAxisId !== undefined && { yAxisId }),
      };
    });
  }));
}

export function getColumnTitle(columns: LineColumns, yKey: string): string {
  const { axisByColumn } = columns as LineColumns & { axisByColumn?: Readonly<Record<string, XyEncodedAxis>> };
  return axisByColumn?.[yKey]?.title ?? yKey;
}

/**
 * Range of every axis with some room around the data. Pass `areaBaseline` for
 * filled areas, so that their edge is part of the range.
 */
export function calculateLineDomain(
  columns: LineColumns,
  spec: LinePlotSpec,
  { areaBaseline }: { readonly areaBaseline?: number } = {},
): XyDataDomain {
  const resolved = resolveLineSpec(spec);
  const { axisByColumn } = columns as LineColumns & { axisByColumn?: Readonly<Record<string, XyEncodedAxis>> };
  const { x } = calculateXyDomain(columns, { plots: [], xLabel: spec.xLabel });
  const ranges = createYRanges(resolved.plots, (plot, scale) => {
    const keys = scale?.yKeys ?? getLineYKeys(plot);
    const axis = scale && !keys.length ? undefined : axisByColumn?.[keys[0] ?? plot.yKey];
    if (axis?.kind === 'categorical' || axis?.kind === 'boolean') return createPaddedXyDomainRange(axis.domain, axis);
    const ranges = keys.map((key) => {
      const rule = scale?.seriesByYKey?.[key];
      const rows = rule ? runNow(seriesRows(columns, rule, columns.activeMask)) : columns.activeMask;
      return observedRange(columns.y[key], rows, columns.x);
    })
      .filter((range) => range !== undefined);
    if (ranges.length > 0 && areaBaseline !== undefined) ranges.push({ max: areaBaseline, min: areaBaseline });
    const range: XyRange = ranges.length === 0 ? { max: 1, min: 0 } : {
      max: Math.max(...ranges.map(({ max }) => max)), min: Math.min(...ranges.map(({ min }) => min)),
    };
    const padded = createPaddedXyDomainRange(range, axis);
    // An area stands on its edge instead of floating above the axis.
    return areaBaseline === undefined ? padded : {
      max: range.max === areaBaseline && range.min < range.max ? areaBaseline : padded.max,
      min: range.min === areaBaseline ? areaBaseline : padded.min,
    };
  });
  return { x, ...ranges };
}
