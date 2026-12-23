import { calculateXyDomain, createPaddedXyDomainRange, observedRange, type XyDataDomain } from '../../xy-plot/core/transforms.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import type { XyPlotSpec, XyRange, XySubplotSpec } from '../../xy-plot/core/types.js';
import type { LineColor, LineColumns, LineDash, LinePlotSpec, LineSeriesSpec, LineSpec, LineStyle } from './types.js';

/** @internal A spec that the shared X/Y engine can read as well. */
export interface ResolvedLineSubplotSpec extends XySubplotSpec {
  readonly lines: readonly LineSpec[];
}

/** @internal */
export interface ResolvedLinePlotSpec extends XyPlotSpec {
  readonly plots: readonly ResolvedLineSubplotSpec[];
  readonly series?: readonly LineSeriesSpec[];
}

/**
 * Eight colors that people with color vision deficiencies can tell apart from
 * their neighbors, for light backgrounds.
 */
export const DEFAULT_LINE_COLORS: readonly LineColor[] = [
  [37, 125, 224, 255], [244, 114, 48, 255], [0, 184, 148, 255], [242, 166, 0, 255],
  [238, 127, 172, 255], [0, 138, 23, 255], [106, 76, 226, 255], [236, 70, 71, 255],
];

/** The same colors for dark backgrounds. */
export const DEFAULT_LINE_COLORS_DARK: readonly LineColor[] = [
  [51, 140, 237, 255], [231, 102, 36, 255], [0, 168, 136, 255], [210, 142, 5, 255],
  [226, 77, 139, 255], [10, 172, 35, 255], [152, 135, 239, 255], [235, 98, 99, 255],
];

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
        return { id: plot.id, label: plot.label, lines, yKey };
      }),
    };
    resolvedSpecs.set(spec, resolved);
    resolvedSpecs.set(resolved, resolved);
  }
  return resolved;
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
}

/** Every line of the spec. Colors follow the line and not what is visible. */
export function createLineEntries(
  { plots, series: seriesSpecs }: ResolvedLinePlotSpec,
  columns: LineColumns,
  seriesCount: number,
  colors: readonly LineColor[] = DEFAULT_LINE_COLORS,
): LineEntry[] {
  const hasSeries = columns.series !== undefined;
  return plots.flatMap(({ id: plotId, lines }) => lines.flatMap((line, lineIndex) => {
    if (columns.y[line.yKey] === undefined) {
      throw new TypeError(`Line "${line.id ?? line.yKey}" of subplot "${plotId}" needs the column "${line.yKey}".`);
    }
    const lineId = line.id ?? line.yKey;
    const lineLabel = line.label ?? getColumnTitle(columns, line.yKey);
    return Array.from({ length: hasSeries ? seriesCount : 1 }, (_, series): LineEntry => {
      const own = hasSeries ? seriesSpecs?.[series] : undefined;
      const style = <K extends keyof LineStyle>(key: K) => own?.[key] ?? line[key];
      const seriesLabel = own?.label ?? `Series ${series}`;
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
      };
    });
  }));
}

function getColumnTitle(columns: LineColumns, yKey: string): string {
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
  const yByPlot = Object.fromEntries(resolved.plots.map((plot) => {
    const keys = getLineYKeys(plot);
    const axis = axisByColumn?.[plot.yKey];
    if (axis?.kind === 'categorical' || axis?.kind === 'boolean') return [plot.id, createPaddedXyDomainRange(axis.domain, axis)];
    const ranges = keys.map((key) => observedRange(columns.y[key], columns.activeMask, columns.x))
      .filter((range) => range !== undefined);
    if (ranges.length > 0 && areaBaseline !== undefined) ranges.push({ max: areaBaseline, min: areaBaseline });
    const range: XyRange = ranges.length === 0 ? { max: 1, min: 0 } : {
      max: Math.max(...ranges.map(({ max }) => max)), min: Math.min(...ranges.map(({ min }) => min)),
    };
    const padded = createPaddedXyDomainRange(range, axis);
    // An area stands on its edge instead of floating above the axis.
    return [plot.id, areaBaseline === undefined ? padded : {
      max: range.max === areaBaseline && range.min < range.max ? areaBaseline : padded.max,
      min: range.min === areaBaseline ? areaBaseline : padded.min,
    }];
  }));
  return { x, yByPlot };
}
