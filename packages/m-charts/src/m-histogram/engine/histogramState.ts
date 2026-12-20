import type {
  HistogramAggregationSet,
  HistogramBinSizeState,
  HistogramHoverEvent,
  HistogramLayout,
  HistogramMeasurementEvent,
  HistogramRendererHoverBin,
  HistogramSelectionFilter,
  HistogramViewport,
} from '../core/index.js';
import type { HistogramOverlayDescriptor } from './histogramOverlays.js';

// Match the aggregation lookup: the last continuous setting for this subplot
// and parameter wins over any shared default, regardless of list order.
export function histogramBinSizeForAdjustment(
  state: Pick<HistogramStateSnapshot, 'aggregation' | 'binSizes'>,
  subplotId: string | undefined,
): HistogramBinSizeState | undefined {
  if (subplotId === undefined) return undefined;
  const subplot = state.aggregation.subplots.find((item) => item.subplotId === subplotId);
  if (!subplot) return undefined;
  const categorical = subplot.bins[0]?.descriptor.category !== undefined;
  let shared: HistogramBinSizeState | undefined;
  let fixed: HistogramBinSizeState | undefined;
  for (let i = state.binSizes.length - 1; i >= 0; i--) {
    const item = state.binSizes[i]!;
    if (item.parameterKey !== subplot.parameterKey) continue;
    if (item.subplotId === subplotId) {
      if (item.mode === 'fixed-category') fixed ??= item;
      else if (!categorical) return item;
    } else if (item.subplotId === '' && item.mode === 'continuous') {
      shared ??= item;
    }
  }
  if (!shared || categorical) return fixed;
  const binSize = subplot.continuousBinResolution?.requestedBinSize ?? shared.binSize;
  return { ...shared, binSize, subplotId };
}

export type HistogramRenderState = 'error' | 'idle' | 'ready' | 'rendering';
export type HistogramInteractionMode =
  | 'hover'
  | 'lasso'
  | 'measure'
  | 'pan'
  | 'select'
  | 'zoom';

export type HistogramCursorState =
  | 'crosshair'
  | 'default'
  | 'grabbing'
  | 'help'
  | 'not-allowed';

export interface HistogramRenderSnapshot {
  readonly aggregation: HistogramAggregationSet;
  readonly canvas: {
    readonly cssHeight: number;
    readonly cssWidth: number;
    readonly devicePixelRatio: number;
    readonly height: number;
    readonly width: number;
  };
  readonly hoverBin: HistogramRendererHoverBin | null;
  readonly layout: HistogramLayout;
  readonly renderState: HistogramRenderState;
  readonly renderStateMessage?: string;
}

export interface HistogramStateSnapshot {
  readonly activeSubplotId: string | null;
  readonly aggregation: HistogramAggregationSet;
  readonly axisMode: 'x' | 'xy' | 'y';
  readonly binSizes: readonly HistogramBinSizeState[];
  readonly cursor: HistogramCursorState;
  readonly focusedSubplotId: string | null;
  readonly hover: HistogramHoverEvent | null;
  readonly measurement: HistogramMeasurementEvent | null;
  readonly mode: HistogramInteractionMode;
  readonly overlays: readonly HistogramOverlayDescriptor[];
  readonly render: HistogramRenderSnapshot;
  readonly selectionFilters: readonly HistogramSelectionFilter[];
  readonly selectedSourceIndices: Uint32Array;
  readonly viewport: HistogramViewport;
}
