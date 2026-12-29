import { createBlockReader, measureColumn, measureColumnInSteps } from '../../client-data-view/core/columnScan.js';
import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import type {
  XyPlotSpec,
  XyColumns,
  XyRange,
  XyViewport,
} from './types.js';
import type { XyEncodedAxis } from './encodedAxis.js';
import { namedYAxes } from './yAxes.js';

// Upload local coordinates before rounding to f32. Without this subtraction,
// adjacent epoch timestamps can collapse to the same GPU position. Keep the
// origin with the buffer so subsequent viewport changes use the same space.
function rangeOrigin(range?: XyRange): number {
  return range && Math.abs(range.min) > Math.abs(range.max - range.min) ? range.min : 0;
}

// Raw buffers survive pan, zoom and append. Choose their origin from the
// column, independently of the first viewport. Narrow types upload directly.
export function columnOrigin(values: XyColumns['x']): number | undefined {
  if (!(values instanceof Float64Array || values instanceof Uint32Array)) return 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!;
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
    // Once the data crosses zero, or spans at least its distance to zero,
    // shifting the origin cannot improve precision for the full column.
    if (Math.min(Math.abs(min), Math.abs(max)) <= max - min) return 0;
  }
  // The first stream batch can consist entirely of missing values.
  // Leave the origin unset until the first finite coordinates arrive.
  return Number.isFinite(min) ? min : undefined;
}

export function plotOrigin(viewport: XyViewport, plotId: string) {
  return { x: rangeOrigin(viewport.x), y: rangeOrigin(viewport.yByPlot[plotId]) };
}

export interface XyDataDomain {
  x: XyRange;
  yByPlot: Readonly<Record<string, XyRange>>;
  yByAxis?: XyViewport['yByAxis'];
}

export interface XyPlotRect {
  heightCssPx: number;
  id: string;
  widthCssPx: number;
  xCssPx: number;
  yCssPx: number;
}

export interface XyLayout {
  chartRect: XyPlotRect;
  heightCssPx: number;
  navigatorRect: XyPlotRect | null;
  plotRects: XyPlotRect[];
  widthCssPx: number;
  xAxisReservedCssPx: number;
  /** Space per named Y axis on either side, shared by aligned subplots. */
  yAxisWidthCssPx?: number;
}

export interface XyLayoutOptions {
  contextMinHeightCssPx?: number;
  contextWeight?: number;
  focusedPlotId?: string | null;
  focusedWeight?: number;
  gapCssPx?: number;
  heightCssPx: number;
  leftAxisCssPx?: number;
  navigatorCssPx?: number;
  rightPaddingCssPx?: number;
  topPaddingCssPx?: number;
  widthCssPx: number;
  xAxisCssPx?: number;
}

const MIN_SPAN = 1e-9;
const DEFAULT_GAP_CSS_PX = 8;
const DEFAULT_LEFT_AXIS_CSS_PX = 104;
const DEFAULT_NAVIGATOR_HEIGHT_CSS_PX = 28;
const DEFAULT_NAVIGATOR_GAP_CSS_PX = 8;
const DEFAULT_NAVIGATOR_HORIZONTAL_PADDING_CSS_PX = 56;
const DEFAULT_RIGHT_PADDING_CSS_PX = 12;
const DEFAULT_TOP_PADDING_CSS_PX = 12;
const DEFAULT_X_AXIS_CSS_PX = 48;
const RANGE_DOMAIN_PADDING_RATIO = 0.05;
const ENCODED_CATEGORY_DOMAIN_PADDING = 0.5;

export function calculateXyDomain(
  columns: XyColumns,
  spec: XyPlotSpec,
): XyDataDomain {
  const axisColumns = columns as XyColumns & {
    axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
    xKey?: string;
  };

  return {
    x: createPaddedRangeForColumn(
      columns.x,
      axisColumns.xKey === undefined
        ? undefined
        : axisColumns.axisByColumn?.[axisColumns.xKey],
    ),
    yByPlot: Object.fromEntries(
      spec.plots.map((plot) => [
        plot.id,
        createPaddedRangeForColumn(
          columns.y[plot.yKey],
          axisColumns.axisByColumn?.[plot.yKey],
          columns.activeMask,
        ),
      ]),
    ),
  };
}

export function createDefaultXyViewport(
  domain: XyDataDomain,
): XyViewport {
  return normalizeXyViewport(domain, domain);
}

export function normalizeXyViewport(
  viewport: XyViewport,
  fallback: XyDataDomain,
): XyViewport {
  return {
    x: normalizeRange(viewport.x, fallback.x),
    ...(fallback.yByAxis && { yByAxis: Object.fromEntries(Object.entries(fallback.yByAxis).map(([plotId, axes]) => [
      plotId, Object.fromEntries(Object.entries(axes).map(([id, range]) => [id, normalizeRange(viewport.yByAxis?.[plotId]?.[id], range)])),
    ])) }),
    yByPlot: Object.fromEntries(
      Object.entries(fallback.yByPlot).map(([plotId, fallbackRange]) => [
        plotId,
        normalizeRange(viewport.yByPlot[plotId], fallbackRange),
      ]),
    ),
  };
}

export function axisToPixel(
  value: number,
  range: XyRange,
  pixelMin: number,
  pixelMax: number,
): number {
  const span = safeSpan(range);
  const t = (value - range.min) / span;

  return pixelMin + t * (pixelMax - pixelMin);
}

export function pixelToAxis(
  pixel: number,
  range: XyRange,
  pixelMin: number,
  pixelMax: number,
): number {
  const pixelSpan = pixelMax - pixelMin;
  if (pixelSpan === 0) {
    return range.min;
  }

  return range.min + ((pixel - pixelMin) / pixelSpan) * safeSpan(range);
}

export function axisToClip(value: number, range: XyRange): number {
  return ((value - range.min) / safeSpan(range)) * 2 - 1;
}

export function clipToAxis(value: number, range: XyRange): number {
  return range.min + ((value + 1) / 2) * safeSpan(range);
}

export function createXyPlotRects(
  spec: XyPlotSpec,
  options: XyLayoutOptions,
): XyPlotRect[] {
  return createXyLayout(spec, options).plotRects;
}

export function createXyLayout(
  spec: XyPlotSpec,
  options: XyLayoutOptions,
): XyLayout {
  const focusedPlotId = normalizeFocusedPlotId(spec, options.focusedPlotId);
  const gap = options.gapCssPx ?? DEFAULT_GAP_CSS_PX;
  // Every row keeps the same X positions, even if only one of them has a right axis.
  const axes = spec.plots.map(namedYAxes);
  const named = axes.some((row) => row !== undefined);
  const count = (side: 'left' | 'right') => Math.max(0, ...axes.map((row) =>
    row?.filter((axis) => axis.side === side).length ?? (side === 'left' ? 1 : 0)));
  const left = named ? count('left') : 1;
  const right = named ? count('right') : 0;
  // On a phone two axes together need about a third of the width. Leave at least half for the data.
  const share = Math.min(0.18, 0.48 / Math.max(1, left + right));
  const slot = Math.min(DEFAULT_LEFT_AXIS_CSS_PX, Math.floor(options.widthCssPx * share));
  const margin = (n: number) => n === 0 ? DEFAULT_RIGHT_PADDING_CSS_PX : n * slot;
  const leftAxis = options.leftAxisCssPx ?? (named ? margin(left) : DEFAULT_LEFT_AXIS_CSS_PX);
  const rightPadding = options.rightPaddingCssPx ?? margin(right);
  const topPadding = options.topPaddingCssPx ?? DEFAULT_TOP_PADDING_CSS_PX;
  const xAxis = options.xAxisCssPx ?? DEFAULT_X_AXIS_CSS_PX;
  const navigatorReserved =
    options.navigatorCssPx ?? DEFAULT_NAVIGATOR_HEIGHT_CSS_PX + DEFAULT_NAVIGATOR_GAP_CSS_PX;
  const plotCount = Math.max(1, spec.plots.length);
  const contextMinHeight = Math.max(1, options.contextMinHeightCssPx ?? 76);
  const contextWeight = Math.max(0.01, options.contextWeight ?? 1);
  const focusedWeight = Math.max(contextWeight, options.focusedWeight ?? 3.25);
  const width = Math.max(1, options.widthCssPx - leftAxis - rightPadding);
  const availableHeight = Math.max(
    1,
    options.heightCssPx -
      topPadding -
      xAxis -
      navigatorReserved -
      gap * (plotCount - 1),
  );
  const rowHeights =
    focusedPlotId === null
      ? Array.from({ length: spec.plots.length }, () =>
          Math.max(1, availableHeight / plotCount),
        )
      : createFocusedRowHeights({
          availableHeight,
          contextMinHeight,
          contextWeight,
          focusedPlotId,
          focusedWeight,
          spec,
        });
  let yCssPx = topPadding;

  const plotRects = spec.plots.map((plot, index) => {
    const heightCssPx = rowHeights[index] ?? 1;
    const rect = {
      heightCssPx,
      id: plot.id,
      widthCssPx: width,
      xCssPx: leftAxis,
      yCssPx,
    };
    yCssPx += heightCssPx + gap;

    return rect;
  });
  const lastPlotRect = plotRects.at(-1);
  const navigatorHeight = Math.max(
    1,
    Math.min(DEFAULT_NAVIGATOR_HEIGHT_CSS_PX, navigatorReserved - DEFAULT_NAVIGATOR_GAP_CSS_PX),
  );
  const navigatorX = Math.min(named ? leftAxis : DEFAULT_NAVIGATOR_HORIZONTAL_PADDING_CSS_PX, options.widthCssPx - 1);
  const navigatorY =
    lastPlotRect === undefined
      ? topPadding
      : lastPlotRect.yCssPx + lastPlotRect.heightCssPx + xAxis;
  const navigatorRect =
    navigatorReserved <= DEFAULT_NAVIGATOR_GAP_CSS_PX ||
    options.widthCssPx <= 0 ||
    options.heightCssPx <= 0
      ? null
      : {
          heightCssPx: Math.max(
            1,
            Math.min(navigatorHeight, options.heightCssPx - navigatorY),
          ),
          id: 'x-navigator',
          widthCssPx: Math.max(1, options.widthCssPx - navigatorX - rightPadding),
          xCssPx: navigatorX,
          yCssPx: Math.max(0, navigatorY),
        };

  return {
    ...(named && { yAxisWidthCssPx: slot }),
    chartRect: {
      heightCssPx: Math.max(1, options.heightCssPx - topPadding - navigatorReserved),
      id: 'scatter-fast-chart',
      widthCssPx: width,
      xCssPx: leftAxis,
      yCssPx: topPadding,
    },
    heightCssPx: Math.max(0, options.heightCssPx),
    navigatorRect,
    plotRects,
    widthCssPx: Math.max(0, options.widthCssPx),
    xAxisReservedCssPx: xAxis,
  };
}

export function rectToDevicePixels(
  rect: XyPlotRect,
  devicePixelRatio: number,
): XyPlotRect {
  return {
    heightCssPx: Math.round(rect.heightCssPx * devicePixelRatio),
    id: rect.id,
    widthCssPx: Math.round(rect.widthCssPx * devicePixelRatio),
    xCssPx: Math.round(rect.xCssPx * devicePixelRatio),
    yCssPx: Math.round(rect.yCssPx * devicePixelRatio),
  };
}

export function createPaddedXyDomainRange(
  range: XyRange,
  axis: XyEncodedAxis | undefined,
): XyRange {
  if (axis?.kind === 'categorical' || axis?.kind === 'boolean') {
    const categoryRange = rangeForEncodedCategories(axis);

    return {
      max: categoryRange.max + ENCODED_CATEGORY_DOMAIN_PADDING,
      min: categoryRange.min - ENCODED_CATEGORY_DOMAIN_PADDING,
    };
  }

  return padContinuousRange(normalizeRange(range, { min: 0, max: 1 }));
}

function createPaddedRangeForColumn(
  column: ArrayLike<number> | undefined,
  axis: XyEncodedAxis | undefined,
  activeMask?: Uint32Array,
): XyRange {
  const range = encodedRange(axis) ?? observedRange(column, activeMask) ?? { min: 0, max: 1 };
  return createPaddedXyDomainRange(range, axis);
}

export function encodedRange(axis: XyEncodedAxis | undefined): XyRange | undefined {
  const range = axis?.domain;
  return range && Number.isFinite(range.min) && Number.isFinite(range.max) && range.max >= range.min
    ? range : undefined;
}

/** The range of X as in `calculateXyDomain`, with pauses. */
export function* findXyDomainX(columns: XyColumns): RowWork<XyRange> {
  const { axisByColumn, xKey } = columns as XyColumns & { axisByColumn?: Readonly<Record<string, XyEncodedAxis>>; xKey?: string };
  const axis = xKey === undefined ? undefined : axisByColumn?.[xKey];
  return createPaddedXyDomainRange(encodedRange(axis) ?? (yield* measureColumnInSteps(columns.x, getValueRows(columns, [columns.x]))) ?? { min: 0, max: 1 }, axis);
}

/** Raw extrema, without a display range for an empty or constant column. */
export function observedRange(
  column: ArrayLike<number> | undefined,
  activeMask?: Uint32Array,
  /** Rows without a finite X are left out. */
  x?: ArrayLike<number>,
): XyRange | undefined {
  if (column === undefined || column.length === 0) return undefined;
  return measureColumn(column.length, createBlockReader(column), activeMask, x && createBlockReader(x));
}

/** Whether one of the rows has a finite value. Most columns have one in their first rows. */
export function hasNumber(column: ArrayLike<number>, activeMask?: Uint32Array): boolean {
  const read = createBlockReader(column);
  for (let start = 0; start < column.length; start += KERNEL_ROWS) {
    if (measureColumn(Math.min(column.length, start + KERNEL_ROWS), read, activeMask, undefined, start) !== undefined) return true;
  }
  return false;
}

function rangeForEncodedCategories(axis: XyEncodedAxis): XyRange {
  if (axis.kind !== 'categorical' && axis.kind !== 'boolean') {
    return axis.domain;
  }

  if (axis.categories.length === 0) {
    return { min: 0, max: 1 };
  }

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const category of axis.categories) {
    min = Math.min(min, category.encoded);
    max = Math.max(max, category.encoded);
  }

  return normalizeRange({ min, max }, { min: 0, max: 1 });
}

function padContinuousRange(range: XyRange): XyRange {
  const span = safeSpan(range);
  const padding = Math.max(MIN_SPAN, span * RANGE_DOMAIN_PADDING_RATIO);

  return {
    max: range.max + padding,
    min: range.min - padding,
  };
}

function normalizeFocusedPlotId(
  spec: XyPlotSpec,
  focusedPlotId: string | null | undefined,
): string | null {
  if (focusedPlotId === null || focusedPlotId === undefined) {
    return null;
  }

  return spec.plots.some((plot) => plot.id === focusedPlotId) ? focusedPlotId : null;
}

function createFocusedRowHeights({
  availableHeight,
  contextMinHeight,
  contextWeight,
  focusedPlotId,
  focusedWeight,
  spec,
}: {
  availableHeight: number;
  contextMinHeight: number;
  contextWeight: number;
  focusedPlotId: string;
  focusedWeight: number;
  spec: XyPlotSpec;
}): number[] {
  if (spec.plots.length <= 1) {
    return [availableHeight];
  }

  const contextCount = spec.plots.filter((plot) => plot.id !== focusedPlotId).length;
  const minimumContextTotal = contextMinHeight * contextCount;
  const minimumFocusedHeight = contextMinHeight;
  if (availableHeight <= minimumContextTotal + minimumFocusedHeight) {
    const contextHeight = Math.max(
      1,
      (availableHeight - minimumFocusedHeight) / contextCount,
    );
    const focusedHeight = Math.max(
      1,
      availableHeight - contextHeight * contextCount,
    );

    return spec.plots.map((plot) =>
      plot.id === focusedPlotId ? focusedHeight : contextHeight,
    );
  }

  const weightedContextHeight = Math.max(
    contextMinHeight,
    availableHeight /
      (focusedWeight / contextWeight + contextCount),
  );
  const contextHeight = Math.min(
    weightedContextHeight,
    Math.max(contextMinHeight, (availableHeight - contextMinHeight) / contextCount),
  );
  const focusedHeight = Math.max(
    contextMinHeight,
    availableHeight - contextHeight * contextCount,
  );

  return spec.plots.map((plot) =>
    plot.id === focusedPlotId ? focusedHeight : contextHeight,
  );
}

function normalizeRange(
  range: XyRange | undefined,
  fallback: XyRange,
): XyRange {
  if (
    range === undefined ||
    !Number.isFinite(range.min) ||
    !Number.isFinite(range.max) ||
    range.min > range.max
  ) {
    return normalizeRange(fallback, { min: 0, max: 1 });
  }

  if (range.min === range.max) {
    const padding = Math.max(1, Math.abs(range.min) * 0.05);
    return { min: range.min - padding, max: range.max + padding };
  }

  if (range.max - range.min < MIN_SPAN) {
    const center = (range.min + range.max) / 2;
    return { min: center - MIN_SPAN / 2, max: center + MIN_SPAN / 2 };
  }

  return { min: range.min, max: range.max };
}

function safeSpan(range: XyRange): number {
  return Math.max(MIN_SPAN, range.max - range.min);
}
