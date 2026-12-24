import type { FastScatterOverviewMode } from './densityOverview.js';
import type { FastScatterRenderingMode } from './alphaPolicy.js';
import type {
  FastScatterAggregateAxisRange,
  FastScatterAggregationMembershipSpan,
} from './aggregation.js';
import type {
  XyInteractionMode as FastScatterInteractionMode,
  XyAxisMode as FastScatterAxisMode,
  XyViewportChangeReason as FastScatterViewportChangeReason,
  XyViewportChangePhase as FastScatterViewportChangePhase,
  XyRange as FastScatterRange,
  XyViewport as FastScatterViewport,
  XyColumns as FastScatterPointColumns,
  XyPlotSpec as FastScatterPlotSpec,
  XySelectionEvent as FastScatterSelectionEvent,
  XyHoverEvent, XyMeasurementReference, XyMetricsEvent,
} from '../../xy-plot/core/types.js';

export const FAST_SCATTER_VISUALIZATION_MODES = [
  'points',
  'bubble',
  'heatmap',
] as const;
export type FastScatterVisualizationMode =
  (typeof FAST_SCATTER_VISUALIZATION_MODES)[number];

export type FastScatterAggregationMode = Exclude<
  FastScatterVisualizationMode,
  'points'
>;

export type FastScatterHeatmapPalette = 'mono' | 'viridis' | 'magma' | 'turbo';

export type FastScatterShapeCode = 0 | 1 | 2 | 3 | 4;

export interface FastScatterAggregationSubplotRequest {
  plotHeightPx: number;
  plotId: string;
  plotWidthPx: number;
  yKey: string;
  yRange: FastScatterRange;
}

export interface FastScatterAggregationRequestBase {
  hoverSourceIndex?: number | null;
  selectedSourceIndices?: Uint32Array;
  subplots: readonly FastScatterAggregationSubplotRequest[];
  xRange: FastScatterRange;
}

export interface FastScatterBubbleAggregationRequest
  extends FastScatterAggregationRequestBase {
  mode: 'bubble';
}

export interface FastScatterHeatmapAggregationRequest
  extends FastScatterAggregationRequestBase {
  heatBinPx: number;
  mode: 'heatmap';
}

export type FastScatterAggregationRequest =
  | FastScatterBubbleAggregationRequest
  | FastScatterHeatmapAggregationRequest;

export interface FastScatterAggregationBuildMetrics {
  aggregateBuildMs: number;
  resultBytes: number;
}

export interface FastScatterAggregationExecutionMetrics {
  aggregateBuildMs: number;
  mode: 'sync' | 'worker';
  observableMs: number;
  requestBytes: number;
  resultBytes: number;
  setupBytes: number;
  setupMs: number;
  transferBytes: number;
  transferMs: number;
}

export interface FastScatterBubbleSubplotAggregation {
  aggregateCount: number;
  centerX: Float64Array;
  centerY: Float64Array;
  counts: Uint32Array;
  hovered: Uint8Array;
  membershipCounts: Uint32Array;
  membershipOffsets: Uint32Array;
  plotId: string;
  representativeColor: Uint32Array;
  selectedCounts: Uint32Array;
  singletonCount: number;
  sourceIndices: Uint32Array;
  totalAggregateCount: number;
  yKey: string;
}

export interface FastScatterBubbleAggregationSet {
  kind: 'bubble';
  metrics: FastScatterAggregationBuildMetrics;
  pointCount: number;
  subplots: readonly FastScatterBubbleSubplotAggregation[];
  totalAggregateCount: number;
}

export interface FastScatterHeatmapCellLocation {
  cellIndex: number;
  xBin: number;
  yBin: number;
}

export interface FastScatterHeatmapSubplotAggregation {
  cellCount: number;
  counts: Uint32Array;
  heatBinPx: number;
  hovered: Uint8Array;
  membershipCounts: Uint32Array;
  membershipOffsets: Uint32Array;
  plotHeightPx: number;
  plotId: string;
  plotWidthPx: number;
  populatedCellCount: number;
  selectedCounts: Uint32Array;
  sourceIndices: Uint32Array;
  xBinCount: number;
  xBinSize: number;
  xRange: FastScatterRange;
  yBinCount: number;
  yBinSize: number;
  yKey: string;
  yRange: FastScatterRange;
}

export interface FastScatterHeatmapAggregationSet {
  kind: 'heatmap';
  metrics: FastScatterAggregationBuildMetrics;
  pointCount: number;
  subplots: readonly FastScatterHeatmapSubplotAggregation[];
  totalCellCount: number;
  totalPopulatedCellCount: number;
}

export type FastScatterAggregationSet =
  | FastScatterBubbleAggregationSet
  | FastScatterHeatmapAggregationSet;

export interface FastScatterAggregationExecutionResult {
  aggregation: FastScatterAggregationSet;
  metrics: FastScatterAggregationExecutionMetrics;
}

export interface FastScatterTheme {
  /** Multiplies the opacity of all points. */
  alphaScaleMultiplier?: number;
  /** Background of the whole chart, as RGBA with channels from 0 to 1. */
  backgroundColor: readonly [number, number, number, number];
  /** Color of the circles in the bubble view, as RGBA from 0 to 255. */
  bubbleColor?: readonly [number, number, number, number];
  /** How far point colors move towards `colorMixColor`, from 0 to 1. */
  colorMixAmount?: number;
  /** Color that all point colors are mixed with, as RGB from 0 to 255. */
  colorMixColor?: readonly [number, number, number];
  /** Color of points without their own, as RGBA from 0 to 255. */
  defaultPointColor: readonly [number, number, number, number];
  /** Color of selected rows, as RGBA with channels from 0 to 1. */
  selectedOverlayColor: readonly [number, number, number, number];
  /** How much larger the mark of a selected point is than the point, from 0 (its size) to 1. Default 1. */
  selectedPointGrowth?: number;
  /** Background of each subplot, as RGBA with channels from 0 to 1. */
  subplotBackgroundColor: readonly [number, number, number, number];
}

export interface FastScatterHoverGridIndex {
  readonly cellOffsets: Uint32Array;
  readonly pointIndices: Uint32Array;
  readonly xBinCount: number;
  readonly xMax: number;
  readonly xMin: number;
  readonly yBinCount: number;
  readonly yMax: number;
  readonly yMin: number;
  readonly yKey: string;
}

export interface FastScatterCompactHoverIndex {
  readonly blockOccupancy: Uint32Array;
  readonly blockSize: number;
  readonly occupancyWordsPerBlock: number;
  readonly overviewIndices: Uint32Array;
  readonly yBinCount: number;
  readonly yBins: Uint8Array;
  readonly yKey: string;
  readonly yMax: number;
  readonly yMin: number;
}

export interface FastScatterHoverIndexSet {
  readonly compactByYKey?: Readonly<Record<string, FastScatterCompactHoverIndex>>;
  readonly gridsByYKey: Readonly<Record<string, FastScatterHoverGridIndex>>;
  readonly pointCount: number;
}

export interface FastScatterHoverEvent extends XyHoverEvent {
  /** The hovered bubble or heatmap cell, when counts are shown. */
  aggregate?: {
    axis?: {
      readonly x: FastScatterAggregateAxisRange;
      readonly y: FastScatterAggregateAxisRange;
    };
    count: number;
    kind: 'bubble' | 'heatmap';
    membership?: FastScatterAggregationMembershipSpan;
    sampleIds?: readonly string[];
    visual?:
      | {
          aggregateIndex: number;
          kind: 'bubble';
          radiusCssPx: number;
        }
      | {
          cellIndex: number;
          kind: 'heatmap';
          xBin: number;
          yBin: number;
        };
    xLabel: string;
    yLabel: string;
  };
}

export interface FastScatterMeasurementReference extends XyMeasurementReference {
  aggregate?: FastScatterHoverEvent['aggregate'];
}

export interface FastScatterMeasurementEvent {
  current: FastScatterMeasurementReference | null;
  reference: FastScatterMeasurementReference;
}

export interface FastScatterMetricsEvent extends XyMetricsEvent {
  visiblePointCount?: number;
  aggregateDrawCalls?: number;
  aggregateCount?: number;
  cellCount?: number;
  populatedCellCount?: number;
  displayMode?: FastScatterVisualizationMode;
}

export interface FastScatterEasterEggPlaybackOptions {
  color?: readonly [number, number, number, number];
  enterDurationMs?: number;
  exitDurationMs?: number;
  holdDurationMs?: number;
  pointSizePx?: number;
  staggerMs?: number;
  word?: string;
}

export interface FastScatterControllerOptions {
  /** The data. Columns are used as they are and must not be changed afterwards. */
  columns: FastScatterPointColumns;
  /** A lookup grid you built ahead of time. The chart builds its own without it. */
  hoverIndex?: FastScatterHoverIndexSet | null;
  /** Shows only this subplot. */
  focusedPlotId?: string | null;
  /** Height reserved below the plots for the navigator, in CSS pixels. Defaults to 36. */
  navigatorCssPx?: number;
  /** What to draw: subplots, axes and layers. */
  spec: FastScatterPlotSpec;
  /** Visible x range and the y range of each subplot. */
  viewport: FastScatterViewport;
  /** The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. */
  mode: FastScatterInteractionMode;
  /** For bindings of your own. The default gestures take their axes from `gestures`. */
  axisMode: FastScatterAxisMode;
  /** How overlapping points are combined. */
  renderingMode?: FastScatterRenderingMode;
  /**
   * What a plot shows while more than a million points are visible. `density`
   * shows every point as a count per pixel, and glyphs again after zooming in.
   * Defaults to `points`.
   */
  overviewMode?: FastScatterOverviewMode;
  /** Multiplies the opacity of all points. */
  opacityScale?: number;
  /** Multiplies the size of all points. */
  pointSizeScale?: number;
  /** Colors of the background, points and selection. */
  theme?: FastScatterTheme;
  /** Draws every point, counts in bubbles, or counts in a heatmap. */
  visualizationMode?: FastScatterVisualizationMode;
  /** Size of a heatmap cell in CSS pixels. */
  heatmapBinSizePx?: number;
  /** Colors of the heatmap. */
  heatmapPalette?: FastScatterHeatmapPalette;
  /** Counts you computed yourself for the heatmap or bubbles. */
  aggregation?: FastScatterAggregationSet | null;
  /** Source rows shown as selected. */
  selectedSourceIndices?: Uint32Array;
  /** Source row shown as hovered. */
  hoverSourceIndex?: number | null;
  /** Called with every `viewportchange`. */
  onViewportChange?: (
    viewport: FastScatterViewport,
    reason: FastScatterViewportChangeReason,
    phase: FastScatterViewportChangePhase,
  ) => void;
  /** Called with every `selectionchange`. */
  onSelectionChange?: (selection: FastScatterSelectionEvent) => void;
  /** Called with every `hoverchange`. */
  onHoverChange?: (hover: FastScatterHoverEvent | null) => void;
  /** Called with every `measurementchange`. */
  onMeasurementChange?: (measurement: FastScatterMeasurementEvent | null) => void;
  /** Called with every `metrics`. */
  onMetrics?: (metrics: FastScatterMetricsEvent) => void;
  /** @internal Renderer hook: called after a frame for `viewport` was submitted to the canvas. */
  /** Called with every `viewportrender`. */
  onViewportRender?: (viewport: FastScatterViewport) => void;
}

/** Backend-neutral renderer input shared by the WebGL2 and WebGPU adapters. */
export interface FastScatterRendererOptions extends FastScatterControllerOptions {
  canvas: HTMLCanvasElement;
}

export interface FastScatterController {
  update(options: Partial<FastScatterControllerOptions>): void;
  resize(widthCssPx: number, heightCssPx: number, devicePixelRatio: number): void;
  render(): void;
  dispose(): void;
}

export type {
  XyTypedNumericArray as FastScatterTypedNumericArray,
  XyColorArray as FastScatterColorArray,
  XyInteractionMode as FastScatterInteractionMode,
  XyAxisMode as FastScatterAxisMode,
  XySelectionKind as FastScatterSelectionKind,
  XySelectionTool as FastScatterSelectionTool,
  XyViewportChangeReason as FastScatterViewportChangeReason,
  XyViewportChangePhase as FastScatterViewportChangePhase,
  XyRange as FastScatterRange,
  XySelectionSource as FastScatterSelectionSource,
  XyViewport as FastScatterViewport,
  XyColumns as FastScatterPointColumns,
  XyRecordIdentity as FastScatterRecordIdentity,
  XyPointAxisKind as FastScatterPointAxisKind,
  XyPointAxisMetadata as FastScatterPointAxisMetadata,
  XyPointAxisMetadataBase as FastScatterPointAxisMetadataBase,
  XyNumericPointAxisMetadata as FastScatterNumericPointAxisMetadata,
  XyCategoricalPointAxisMetadata as FastScatterCategoricalPointAxisMetadata,
  XyDatetimeNsPointAxisMetadata as FastScatterDatetimeNsPointAxisMetadata,
  XyPlotSpec as FastScatterPlotSpec,
  XySubplotSpec as FastScatterSubplotSpec,
  XyPointRef as FastScatterPointRef,
  XyCanvasPoint as FastScatterCanvasPoint,
  XySelectionEvent as FastScatterSelectionEvent,
  XySelectionFilter as FastScatterSelectionFilter,
  XySelectionDimension as FastScatterSelectionDimension,
  XySelectionCategoryValue as FastScatterSelectionCategoryValue,
} from '../../xy-plot/core/types.js';
