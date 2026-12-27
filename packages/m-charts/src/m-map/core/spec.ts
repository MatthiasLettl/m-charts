import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { createRowRunner, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { boundColumns } from '../../xy-plot/core/columnCache.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import { SERIES_COLORS, SERIES_COLORS_DARK } from '../../xy-plot/core/seriesColors.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import type {
  MapColor, MapColumns, MapLayerSpec, MapLayerType, MapLegendItem, MapPlotSpec, MapSeriesSpec, MapTheme,
} from './types.js';

/** Layer colors for light basemaps. */
export const DEFAULT_MAP_COLORS: readonly MapColor[] = SERIES_COLORS;
/** The same colors for dark basemaps. */
export const DEFAULT_MAP_COLORS_DARK: readonly MapColor[] = SERIES_COLORS_DARK;
export const DEFAULT_MAP_THEME: Required<MapTheme> = {
  backgroundColor: [0, 0, 0, 0],
  hoverColor: [0.07, 0.09, 0.15, 0.9],
  layerColors: DEFAULT_MAP_COLORS,
  selectedOverlayColor: [0.98, 0.72, 0.08, 0.95],
};
export const DEFAULT_MAP_POINT_SIZE_CSS_PX = 4;
export const DEFAULT_MAP_LINE_WIDTH_CSS_PX = 2;
export const DEFAULT_MAP_RAY_LENGTH_METERS = 1000;
const MAX_SERIES = 65_536;
export const MAP_SHAPES = ['circle', 'square', 'triangle', 'pin', 'arrow'] as const;
export const MAP_DASHES = ['solid', 'dashed', 'dotted', 'dash-dot'] as const;

export type ResolvedMapLayer = MapLayerSpec & { readonly id: string };

/** @internal */
export interface ResolvedMapSpec extends MapPlotSpec {
  readonly layers: readonly ResolvedMapLayer[];
}

const resolvedSpecs = new WeakMap<MapPlotSpec, ResolvedMapSpec>();

/** @internal The same spec gives the same result, so an update can tell that nothing changed. */
export function resolveMapSpec(spec: MapPlotSpec): ResolvedMapSpec {
  let resolved = resolvedSpecs.get(spec);
  if (resolved === undefined) {
    if (!Array.isArray(spec?.layers) || spec.layers.length === 0) {
      throw new TypeError('A map needs at least one layer in `spec.layers`.');
    }
    const ids = new Set<string>();
    for (const { id } of spec.layers) {
      if (id === undefined) continue;
      if (ids.has(id)) throw new TypeError(`The map has two layers with the ID "${id}".`);
      ids.add(id);
    }
    resolved = {
      ...spec,
      layers: spec.layers.map((layer): ResolvedMapLayer => {
        if (!['line', 'point', 'ray', 'segment'].includes(layer.type)) {
          throw new TypeError(`Unknown map layer "${String((layer as MapLayerSpec).type)}".`);
        }
        let id: string = layer.id ?? layer.type;
        for (let number = 2; layer.id === undefined && ids.has(id); number += 1) id = `${layer.type}-${number}`;
        ids.add(id);
        return { ...layer, id };
      }),
    };
    resolvedSpecs.set(spec, resolved);
    resolvedSpecs.set(resolved, resolved);
  }
  return resolved;
}

/** @internal Every column in `columns.y` that a layer reads. */
export function getMapLayerKeys(layer: MapLayerSpec): readonly string[] {
  const keys = [layer.yKey, layer.xKey, layer.altitudeKey];
  if (layer.type === 'segment') keys.push(layer.endXKey, layer.endYKey, layer.endAltitudeKey);
  if (layer.type === 'point') keys.push(layer.angleKey);
  if (layer.type === 'ray') keys.push(layer.angleKey, layer.lengthKey);
  return [...new Set(keys.filter((key) => key !== undefined))];
}

/** @internal */
export function validateMapColumns(columns: MapColumns, { layers }: ResolvedMapSpec): void {
  const rowCount = columns.x.length;
  for (const layer of layers) {
    for (const key of getMapLayerKeys(layer)) {
      const values = columns.y[key];
      if (values === undefined) throw new TypeError(`Map layer "${layer.id}" needs the column "${key}".`);
      if (values.length !== rowCount) {
        throw new TypeError(`The column "${key}" has ${values.length} rows for ${rowCount} positions.`);
      }
    }
  }
  if (columns.series !== undefined && columns.series.length !== rowCount) {
    throw new TypeError(`The series column has ${columns.series.length} rows for ${rowCount} positions.`);
  }
}

/** Of columns that never change in place. */
const seriesCounts = new WeakMap<ArrayLike<number>, number>();

/** @internal The rows before `start` have `known` series. */
export function countSeries(columns: MapColumns, known = 1, start = 0): number {
  const { series } = columns;
  if (series === undefined) return 1;
  const isBound = boundColumns.has(columns as unknown as XyColumns);
  let count = isBound ? seriesCounts.get(series) : undefined;
  if (count !== undefined) return count;
  count = Math.max(known, findLargestCode(series, start) + 1);
  // Codes count the paths, so an ID in this column would ask for billions of them.
  if (count > MAX_SERIES) throw new RangeError(`Series codes must be below ${MAX_SERIES}, found ${count - 1}.`);
  if (isBound) seriesCounts.set(series, count);
  return count;
}

function findLargestCode(series: ArrayLike<number>, start: number): number {
  if (isNumberArray(series) && series.length - start >= MIN_KERNEL_ROWS) {
    const codes = series.subarray(start);
    const range = createRowRunner({ arg: { op: 'all' }, op: 'measure', values: codes })?.run(0, codes.length).ranges[0];
    if (range !== undefined) return range.max;
  }
  let largest = 0;
  for (let row = start; row < series.length; row += 1) if (series[row]! > largest) largest = series[row]!;
  return largest;
}

/** @internal What a layer looks like without the styles of its rows. */
export interface LayerLook {
  readonly color: MapColor;
  readonly dash: number;
  readonly opacity: number;
  /** Set when the layer or series has a width. */
  readonly width: number;
}

/** @internal Colors follow the series, or the layer when there are no series. */
export function getLayerLook(
  spec: ResolvedMapSpec, layerIndex: number, series: number | undefined, colors: readonly MapColor[],
): LayerLook {
  const layer = spec.layers[layerIndex]!;
  const stroke = layer.type === 'point' ? undefined : layer;
  const own: MapSeriesSpec | undefined = series === undefined ? undefined : spec.series?.[series];
  const palette = colors.length === 0 ? DEFAULT_MAP_COLORS : colors;
  return {
    color: own?.color ?? layer.color ?? palette[(series ?? layerIndex) % palette.length]!,
    dash: Math.max(0, MAP_DASHES.indexOf(own?.dash ?? stroke?.dash ?? 'solid')),
    opacity: (own?.opacity ?? 1) * (layer.opacity ?? 1),
    width: own?.width ?? stroke?.width ?? DEFAULT_MAP_LINE_WIDTH_CSS_PX,
  };
}

const TYPE_LABELS: Record<MapLayerType, string> = { line: 'Path', point: 'Points', ray: 'Directions', segment: 'Connections' };

/** @internal */
export function getMapLegend(
  spec: ResolvedMapSpec, columns: MapColumns, colors: readonly MapColor[],
): MapLegendItem[] {
  const seriesCount = columns.series === undefined ? 0 : countSeries(columns);
  return spec.layers.flatMap((layer, index): MapLegendItem[] => {
    if (layer.visible === false) return [];
    const label = layer.label ?? TYPE_LABELS[layer.type];
    if (seriesCount === 0) {
      return [{ color: getLayerLook(spec, index, undefined, colors).color, label, layerId: layer.id, type: layer.type }];
    }
    return Array.from({ length: seriesCount }, (_, series) => {
      const seriesLabel = spec.series?.[series]?.label ?? `Series ${series}`;
      return {
        color: getLayerLook(spec, index, series, colors).color,
        label: spec.layers.length === 1 ? seriesLabel : `${seriesLabel}, ${label}`,
        layerId: layer.id,
        series,
        type: layer.type,
      };
    });
  });
}

/** @internal Name of a column for people. */
export function getMapColumnTitle(columns: MapColumns, key: string): string {
  const { axisByColumn } = columns as MapColumns & { axisByColumn?: Readonly<Record<string, XyEncodedAxis>> };
  return axisByColumn?.[key]?.title ?? key;
}
