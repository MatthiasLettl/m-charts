import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import {
  getCoverageLevels, getSortedStep, iterateCoveragePhases, MAX_PHASE_ROWS, splitCoveragePhase, type CoverageOrder,
} from '../../plot-engine/core/coverage.js';
import { WebglCoverage } from '../../plot-engine/core/webglCoverage.js';
import { invalidateScatterRows, normalizeHoverSourceIndex } from './sourceSelection.js';
import {
  defineRows, extendWithRows, getRows, getRowsCount, listRows, type Rows,
} from '../../client-data-view/core/rowList.js';
import { createSelectionBitsInSteps, getKnownBits, type SelectionBits } from './selectionBits.js';
import { getVisibleRows } from './visibleRows.js';
import { checkScatterXOrder, isLongerScatterXSorted, isScatterXSorted } from './xOrder.js';
import { boundScatterColumns } from './columnCache.js';
import { isPreviewRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import type { AggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import { getStreamPreviewMs, ScatterAggregationProvider } from './aggregationProvider.js';
import { MAX_LIVE_BUBBLES } from './bubbles.js';
import { createScatterSample } from './scatterSample.js';
import type { ScatterWasmAggregationDiagnostics } from './wasmAggregation.js';
import { createLineCounter, type LineCounter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { WorkRun } from '../../plot-engine/core/workRun.js';
import { OwnArrays } from '../../plot-engine/core/ownArrays.js';
import { hasSameStyles } from '../../xy-plot/core/styleColumns.js';
import { createBubblePreview } from './bubblePreview.js';
import { replaceAggregationArrays } from './aggregation.js';
import { hasPlainColumns, MAX_WAITING_ROWS, takeColumns, WaitingCounts } from './waitingCounts.js';
import {
  BUBBLE_INSTANCE_BYTES, takeBubbleInstances, getAppBubbles, getBubbleRadii, getBubbleSource, getMaxBubbleCount, isAllBubbles, type BubbleSource,
} from './bubbleLayer.js';
import {
  createFastScatterLayout,
  rectToDevicePixels,
  type FastScatterPlotRect,
} from './transforms.js';
import { getSelectedPointSize } from './alphaPolicy.js';
import { FAST_SCATTER_MAX_OPACITY_SCALE } from './opacityScale.js';
import {
  createFastScatterEasterEggColorArray,
  createFastScatterEasterEggPlayback,
  getFastScatterEasterEggTotalDurationMs,
  updateFastScatterEasterEggPositions,
  type FastScatterEasterEggPlayback,
} from './easterEgg.js';
import type {
  FastScatterAggregationSet,
  FastScatterAggregationRequest,
  FastScatterBubbleAggregationSet,
  FastScatterEasterEggPlaybackOptions,
  FastScatterHeatmapAggregationSet,
  FastScatterHeatmapPalette,
  FastScatterHeatmapSubplotAggregation,
  FastScatterController,
  FastScatterControllerOptions,
  FastScatterMetricsEvent,
  FastScatterPlotSpec,
  FastScatterPointColumns,
  FastScatterRendererOptions,
  FastScatterTheme,
  FastScatterViewport,
  FastScatterVisualizationMode,
} from './types.js';
import { WebglRecords } from '../../plot-engine/core/webglRecords.js';
import {
  createScatterBubbleProgram, createScatterHeatmapProgram, type ScatterBubbleProgram, type ScatterHeatmapProgram,
} from './webgl/programs.js';
import { checkYColumn, ScatterWebglPoints, toGlRect, type ScatterPointLook } from './webgl/pointLayer.js';
import { estimateVisibleScatterPoints, resolveScatterDensityOverview } from './densityOverview.js';
import { countDensity } from './densityCounts.js';
import { getColorKeys, getColorPainting } from './pointStyles.js';
import { ScatterWebglDensityLayer, type DensityOptions, type DensityPlot } from './webgl/densityLayer.js';
import { getCutUnits, getMarkUnits, getMixingDelayMs, planMarks, SAMPLED_ROW_UNITS, type MarkPlan } from './markPlan.js';
import { getMarkAreaPx, sampleMarks } from './markSample.js';
import { ScatterInteractionImages, toImageSteps, type ImageStep, type ScatterImageContent, type ScatterPointTarget } from './webgl/interactionImages.js';
import { WebglMarkCuts } from './webgl/markCuts.js';
import { createWebglGpuTimer, type WebglGpuTimer } from '../../plot-engine/core/webglTimer.js';

export interface FastScatterWebglRendererOptions
  extends FastScatterRendererOptions {
  preserveDrawingBuffer?: boolean;
  aggregationBackend?: AggregationBackend;
}

interface PlotColumn {
  readonly plotId: string;
  readonly yKey: string;
}

/** How a frame draws its points. Equal for a complete frame and an image drawn in steps. */
interface PointScene {
  /** Show counts instead of glyphs, see `resolveScatterDensityOverview`. */
  densityFullCounts: readonly number[] | null;
  look: ScatterPointLook;
  pixelRatio: number;
  theme: FastScatterTheme;
  userOpacityScale: number;
  userPointSizeScale: number;
}

/** How the rows of a plot get into the picture. */
interface RowPlan extends MarkPlan {
  readonly end: number;
  readonly order: CoverageOrder;
  readonly start: number;
  /** What this asks of the GPU, see `getMarkUnits`. */
  readonly units: number;
}

/** How long the GPU takes for a unit of work, see `markPlan.ts`. A guess before the first of `frames`. */
interface Speed {
  frames: number;
  msPerUnit: number;
}

interface BubbleBuffers {
  readonly count: number;
  readonly origin: { readonly x: number; readonly y: number };
  /** For instances, or as a texture without a graphics card. */
  readonly records: WebGLBuffer | WebglRecords;
  readonly source: BubbleSource;
}

interface BubblePlot {
  readonly buffers: BubbleBuffers;
  readonly plotId: string;
  readonly radii: ReturnType<typeof getBubbleRadii>;
  readonly yKey: string;
}

interface Heatmap {
  readonly borderAlpha: number;
  readonly cellHeightPx: number;
  readonly cellWidthPx: number;
  readonly cells: WebglRecords;
  readonly subplot: FastScatterHeatmapSubplotAggregation;
}

interface AggregateUploadMetrics {
  aggregateBuildMs: number;
  aggregateDrawCalls: number;
  displayMode: 'bubble' | 'heatmap';
  totalAggregateCount: number;
  totalCellCount: number;
  totalPopulatedCellCount: number;
  totalVisiblePointCount: number;
  uploadBytes: number;
}

interface EasterEggPoints {
  color: Uint8Array;
  currentX: Float32Array;
  currentY: Float32Array;
  points: ScatterWebglPoints;
  size: Float32Array;
}

interface EasterEggFrame {
  elapsedMs: number;
  item: FastScatterSubplotRenderPlanItem;
  playback: FastScatterEasterEggPlayback;
}

export interface FastScatterSubplotRenderPlanItem {
  bufferIndex: number;
  cssRect: FastScatterPlotRect;
  deviceRect: FastScatterPlotRect;
  plotId: string;
  sharedXRange: FastScatterControllerOptions['viewport']['x'];
  yKey: string;
  yRange: FastScatterControllerOptions['viewport']['yByPlot'][string];
}

export interface FastScatterSubplotRenderPlan {
  items: FastScatterSubplotRenderPlanItem[];
  plotAreaPx: number;
  sharedSourceBuffers: true;
  subplotCount: number;
}

export interface FastScatterSelectedMaskBuildResult {
  selectedPointCount: number;
}

/** A frame, or the last part of an image, that the GPU got. */
interface FrameInWork {
  readonly at: number;
  readonly expectedMs: number;
  readonly learn: (durationMs: number) => void;
  readonly sync: WebGLSync;
}

const getExpectedMs = (frames: readonly FrameInWork[]) => frames.reduce((sum, { expectedMs }) => sum + expectedMs, 0);

interface PartialFrame {
  readonly at: number;
  readonly columns: FastScatterPointColumns;
  /** The points look different by now. */
  isOldLook?: boolean;
  /** Something changed since it started. */
  isOutdated?: boolean;
  readonly renderPlan: FastScatterSubplotRenderPlan;
  readonly viewport: FastScatterViewport;
}

const DEFAULT_THEME: FastScatterTheme = {
  alphaScaleMultiplier: 1,
  backgroundColor: [1, 1, 1, 1],
  bubbleColor: [6, 150, 125, 220],
  colorMixAmount: 0,
  colorMixColor: [255, 255, 255],
  defaultPointColor: [0, 0, 0, 255],
  selectedOverlayColor: [0.98, 0.72, 0.08, 0.95],
  subplotBackgroundColor: [0.965, 0.975, 0.988, 1],
};
const HEATMAP_CELL_BYTES = 16;
/** A gesture ends when the viewport stays the same for this long. */
const GESTURE_END_MS = 200;
/** A view keeps moving when the next one comes within this time. */
const MOVING_INTERVAL_MS = 100;
/** During a gesture, quicker frames show every point at once, and slower ones only follow when the last image no longer fits. */
const QUICK_FRAME_MS = 10;
const MAX_FOLLOWING_FRAME_MS = 150;
/** Images reach only this share past each side while the next one is on its way. */
const MOVING_MARGIN = 0.125;
/** With more rows, gestures move an image instead of drawing every frame. */
const MAX_GESTURE_ROWS = 1_000_000;
/** Less work says little about the time for more of it. */
const MIN_LEARNED_UNITS = 500_000;
/** A guess for the first picture, before anything is known about the graphics card. */
const GPU_UNIT_MS = 5e-6;
/** A careful guess for computers without a graphics card, so that the first picture of many rows does not stop them for seconds. */
const SOFTWARE_UNIT_MS = 2e-5;
const SOFTWARE_BUBBLE_MS = 5e-4;
/** Wait after a complete frame before drawing an image with margins for the next gesture. */
const NEXT_IMAGE_DELAY_MS = 150;
/** A complete frame that keeps the GPU or the CPU busy for longer is slow. */
const SLOW_FRAME_MS = 20;
/** Points that had to wait are drawn at once up to here, as soon as the GPU is free. */
const MAX_WAITED_FRAME_MS = 40;
/** A gesture has to wait for its first image, which takes longer in parts. */
const MAX_FIRST_IMAGE_MS = 60;
/** Less work for new rows of a stream is done at once. */
const MIN_GROWN_UNITS = 5_000_000;
/** Time between two looks at work of the GPU. */
const GPU_POLL_MS = 4;
const MAX_GPU_WAIT_MS = 2_000;
/** After this many canceled frames in a row, the next one is drawn to its end, and shows up although it is outdated. */
const MAX_CANCELED_FRAMES = 1;
/** Bubbles and heat maps are counted again this often while the viewport moves. */
const AGGREGATE_GESTURE_INTERVAL_MS = 100;
/** Images that only drawing needs are freed after this time without a new frame. */
const RELEASE_DELAY_MS = 2_000;
const DEFAULT_EASTER_EGG_COLOR_RGBA8: readonly [number, number, number, number] = [
  22,
  124,
  219,
  235,
];
// Colors of the heatmap, with straight steps between them.
//
// `viridis` and `magma` by Nathaniel Smith and Stefan van der Walt, CC0:
// https://github.com/BIDS/colormap
//
// `turbo` after the colormap Turbo, Copyright 2019 Google LLC, by Anton Mikhailov, under the
// Apache License 2.0, shortened to six colors. See THIRD_PARTY_NOTICES.md:
// https://gist.github.com/mikhailov-work/6a308c20e494d9e0ccc29036b28faa7a
const HEATMAP_PALETTES = {
  magma: [
    [0, 0, 4],
    [81, 18, 124],
    [183, 55, 121],
    [251, 136, 97],
    [252, 253, 191],
  ],
  turbo: [
    [48, 18, 59],
    [50, 101, 192],
    [40, 188, 235],
    [164, 252, 60],
    [251, 128, 34],
    [122, 4, 3],
  ],
  viridis: [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ],
} as const satisfies Record<
  Exclude<FastScatterHeatmapPalette, 'mono'>,
  readonly (readonly [number, number, number])[]
>;
const MIN_POINT_SIZE_SCALE = 0.1;
const MAX_POINT_SIZE_SCALE = 10;
const MIN_OPACITY_SCALE = 0.05;
const MAX_OPACITY_SCALE = FAST_SCATTER_MAX_OPACITY_SCALE;
const DEFAULT_HEATMAP_BIN_SIZE_PX = 12;
const BUBBLE_UNIFORM_COLOR_RGBA8: readonly [number, number, number, number] = [
  6,
  150,
  125,
  220,
];
const HEATMAP_BORDER_MIN_BIN_PX = 18;
const HEATMAP_LIGHT_BORDER_ALPHA = 0.16;
const HEATMAP_DARK_BORDER_ALPHA = 0.22;
const HOVER_OVERLAY_COLOR_LIGHT: readonly [number, number, number, number] = [
  0.08,
  0.12,
  0.18,
  0.95,
];
const HOVER_OVERLAY_COLOR_DARK: readonly [number, number, number, number] = [
  0.98,
  0.99,
  1,
  0.96,
];

/** Even large marks come in parts of so many rows. */
const MIN_PART_ROWS = 256;
/** Work for a pixel when a phase looks for what is covered and gets its own layer. */
const PHASE_UNITS_PER_PX = 0.1;

/** Fewer new rows replace the old ones within about a frame. */
const MIN_BACKGROUND_ROWS = 2 ** 23;

export class FastScatterWebglRenderer implements FastScatterController {
  private readonly canvas: HTMLCanvasElement;
  private readonly bubbleArray: WebGLVertexArrayObject;
  private readonly bubbleProgram: ScatterBubbleProgram;
  private readonly heatmapProgram: ScatterHeatmapProgram;
  private readonly gl: WebGL2RenderingContext;
  private readonly textureLimit: number;
  private readonly gpuTimer: WebglGpuTimer;
  /** Null when this browser cannot draw into floats. */
  private coverage?: WebglCoverage | null;
  private markCuts: WebglMarkCuts | null = null;
  private readonly points: ScatterWebglPoints;
  private releaseTimer?: number;
  private aggregateBuffersDirty = true;
  private aggregateColorsDirty = false;
  private aggregationBackend: 'typescript' | 'external' = 'typescript';
  private readonly aggregationProvider = new ScatterAggregationProvider();
  private readonly aggregationRun = new WorkRun<FastScatterAggregationSet>(() => this.giveUpPicture());
  private readonly previewRun = new WorkRun<FastScatterAggregationSet>();
  private readonly originRun = new WorkRun<object>();
  private readonly styleRun = new WorkRun<object>(() => this.giveUpPicture());
  /** Heat maps and bubbles do not show the styles of the rows, so these wait for the points. */
  private stylesMissing = false;
  /** New styles wait until the image in work is finished. */
  private stylesDirty = false;
  /** Puts the rows of a new chart on the GPU. Until then it shows some of them. */
  private readonly uploadRun = new WorkRun<{ readonly bytes: number }>(() => this.giveUpPicture());
  private uploadStartedAt = 0;
  private sample: { readonly count: number; readonly points: ScatterWebglPoints } | null = null;
  private readonly selectionRun = new WorkRun<SelectionBits>();
  private bubbleBuffers: BubbleBuffers[] = [];
  private bubblePlots: BubblePlot[] = [];
  private heatmaps: readonly Heatmap[] = [];
  private lastAggregation: FastScatterAggregationSet | null = null;
  private lastAggregateUploadMetrics: AggregateUploadMetrics | null = null;
  private plotColumns: readonly PlotColumn[] = [];
  private options: FastScatterControllerOptions;
  /** Newer options that the picture in work holds up. Without that, rows that come faster than pictures would never get one. */
  private waiting: FastScatterControllerOptions | null = null;
  /** What changed while options waited. The same objects can come back with other values. */
  private changedWaiting = { selection: false, spec: false };
  private readonly waitingCounts = new WaitingCounts();
  private readonly ownArrays = new OwnArrays<FastScatterPointColumns>();
  /** Whether the current rows have a picture with all of them or their counts. */
  private picture: 'due' | 'started' | 'shown' = 'due';
  /** The current rows had to wait, so that others probably follow. */
  private hadToWait = false;
  /** Whether an application gives the same array for other selections while rows wait. */
  private copiesSelection = false;
  private heldMetrics: FastScatterMetricsEvent[] | null = null;
  private animationFrame = 0;
  /** Null when this browser cannot add up floats. */
  private densityLayer?: ScatterWebglDensityLayer | null;
  private drawScheduledAt = 0;
  private disposed = false;
  private easterEggPoints: EasterEggPoints | null = null;
  private easterEggPlayback: FastScatterEasterEggPlayback | null = null;
  private firstCanvasRenderScheduleMs: number | null = null;
  /** Rows or a selection from the brush of a linked chart, for the next picture. */
  private followsBrush = false;
  private followEndTimer?: number;
  /** Whether the view moves, by a gesture or by views that come one after the other. */
  private gestureActive = false;
  private isMovedByCommits = false;
  /** When the view last changed. */
  private movedAt = -Infinity;
  private gestureEndTimer?: number;
  private rowsDirty = false;
  private selectionDirty = false;
  /** Finished frames to move during a gesture. Null when the GPU cannot hold them. */
  private images?: ScatterInteractionImages | null;
  private imageShown = false;
  private lastCompleteFrame = { at: 0, durationMs: 0 };
  /** How long the GPU took for each unit of work of the last bubbles. */
  private bubbleUnitMs = 0;
  private lastBubbleUnitMs = Number.POSITIVE_INFINITY;
  /** Whether no image shows the last bubbles yet. */
  private hasNewBubbles = false;
  /** The image that is in work or was drawn last. */
  private imageStart: { readonly at: number; readonly speed: Speed; readonly units: number; readonly viewport: FastScatterViewport } | null = null;
  private imageTimer?: number;
  private hasNewImage = false;
  private nextImageTimer?: number;
  private shownViewport?: FastScatterViewport;
  /** What the GPU may still work on, besides images. */
  private readonly framesInWork: FrameInWork[] = [];
  private framesTimer?: number;
  /** When the GPU was seen at work for the last time, and when it was done with the last frame. */
  private gpuBusyAt = 0;
  private gpuDoneAt = 0;
  private readonly markSpeed: Speed;
  /** The same for a row of the density. */
  private readonly densitySpeed: Speed;
  /** Whether the last scene shows the density. */
  private showsDensity = false;
  private densityCounter?: LineCounter | null;
  /** Rises with rows or styles that arrays from before can have. */
  private rowsVersion = 0;
  private readonly isSoftware: boolean;
  /** A slow complete frame that the GPU draws in parts beside the canvas. */
  private partialFrame: PartialFrame | null = null;
  private canceledFrames = 0;
  private heightCssPx = 0;
  private heightPx = 0;
  private hoverSourceIndex: number | null = null;
  private plotRects: FastScatterPlotRect[] = [];
  private lastRenderDrawCalls: number | undefined;
  private lastRenderSubplotCount: number | undefined;
  private selectedBits: Uint32Array = new Uint32Array(0);
  private selectedPointCount = 0;
  private selectedRows: Rows = new Uint32Array(0);
  private streamCapacity = 0;
  private isStreaming = false;
  private mixingTimer?: number;
  private previewTimer?: number;
  private nextPreviewCount = 0;
  private widthCssPx = 0;
  /** The size that the canvas gets with the next picture. */
  private widthPx = 0;

  constructor({
    canvas,
    preserveDrawingBuffer = false,
    ...options
  }: FastScatterWebglRendererOptions) {
    this.canvas = canvas;
    this.options = options;

    const gl = acquireWebgl2(canvas, {
      alpha: false,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer,
    });

    if (gl === null) {
      throw new Error('WebGL2 is unavailable in this browser.');
    }

    this.gl = gl;
    this.textureLimit = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    this.isSoftware = this.getGpuInfo().software === true;
    const msPerUnit = this.isSoftware ? SOFTWARE_UNIT_MS : GPU_UNIT_MS;
    this.markSpeed = { frames: this.isSoftware ? 2 : 0, msPerUnit };
    this.densitySpeed = { frames: 0, msPerUnit };
    const setupStartedAt = performance.now();
    this.points = new ScatterWebglPoints(gl, this.isSoftware);
    const pointsMs = performance.now() - setupStartedAt;
    this.bubbleProgram = createScatterBubbleProgram(gl, !this.isSoftware);
    this.heatmapProgram = createScatterHeatmapProgram(gl);
    this.gpuTimer = createWebglGpuTimer(gl);
    this.emitMetrics({
      durationMs: performance.now() - setupStartedAt,
      gpuTimerSupported: this.gpuTimer.supported,
      phase: 'init',
      pointCount: options.columns.x.length,
      detail: JSON.stringify({
        fragmentCompileMs: {
          bubble: this.bubbleProgram.metrics.fragmentCompileMs,
          heatmap: this.heatmapProgram.metrics.fragmentCompileMs,
        },
        gpuTimerSupported: this.gpuTimer.supported,
        linkMs: {
          bubble: this.bubbleProgram.metrics.linkMs,
          heatmap: this.heatmapProgram.metrics.linkMs,
        },
        shaderCompileMs: {
          bubble: this.bubbleProgram.metrics.shaderCompileMs,
          heatmap: this.heatmapProgram.metrics.shaderCompileMs,
          points: pointsMs,
        },
        vertexCompileMs: {
          bubble: this.bubbleProgram.metrics.vertexCompileMs,
          heatmap: this.heatmapProgram.metrics.vertexCompileMs,
        },
      }),
    });
    this.bubbleArray = gl.createVertexArray();
    gl.bindVertexArray(this.bubbleArray);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);
    this.hoverSourceIndex = normalizeHoverSourceIndex(
      options.hoverSourceIndex,
      options.columns,
    );
    this.selectedRows = getRows(options, 'selectedSourceIndices') ?? this.selectedRows;
    this.uploadColumnsWithMetrics(options.columns, options.spec, true);
    this.updateSelection();
  }

  update(options: Partial<FastScatterControllerOptions>): void {
    if (this.disposed) {
      return;
    }

    const previous = this.options.columns;
    const nextColumns = options.columns ?? previous;
    let columnsChanged = nextColumns !== previous;
    const specChanged = options.spec !== undefined && (options.spec !== this.options.spec || this.changedWaiting.spec);
    // A view keeps its source identities. Edits to style or visibility can
    // reuse VAOs and coordinates. Ordinary data replacements still re-upload.
    const reuseCoordinates = !specChanged && boundScatterColumns.has(nextColumns) &&
      boundScatterColumns.has(previous) && nextColumns.x === previous.x &&
      nextColumns.xOrder === previous.xOrder && nextColumns.sourceIndex === previous.sourceIndex &&
      this.options.spec.plots.every(({ yKey }) => previous.y[yKey] === nextColumns.y[yKey]);
    const replacesRows = (columnsChanged || specChanged) && !reuseCoordinates;
    // While points only show a sample of their rows, the one of newer rows can follow at once. Rows that had to wait can have
    // arrays of their own. With those of an application again, several updates in a frame would take turns with them.
    // Without a size or a page that shows it, no picture comes that rows could wait for.
    const isBusy = this.canShow && replacesRows && (this.picture === 'due' ? this.hadToWait : this.picture === 'started' && !(this.sample !== null && this.showsPoints));
    if (this.waiting !== null || isBusy) {
      const latest = extendWithRows(this.latestOptions, options);
      if (this.waiting !== null || (hasPlainColumns(this.options) && hasPlainColumns(latest))) {
        this.wait(latest, getRows(options, 'selectedSourceIndices'));
        return;
      }
    }
    const focusedPlotChanged =
      options.focusedPlotId !== undefined &&
      options.focusedPlotId !== this.options.focusedPlotId;
    const navigatorChanged =
      'navigatorCssPx' in options && options.navigatorCssPx !== this.options.navigatorCssPx;
    const nextRows = getRows(options, 'selectedSourceIndices');
    const selectionChanged = nextRows !== undefined && (nextRows !== this.selectedRows || this.changedWaiting.selection);
    const viewportChanged =
      options.viewport !== undefined && options.viewport !== this.options.viewport;
    const renderingModeChanged =
      options.renderingMode !== undefined &&
      options.renderingMode !== this.options.renderingMode;
    const overviewModeChanged =
      options.overviewMode !== undefined &&
      options.overviewMode !== this.options.overviewMode;
    const visualizationModeChanged =
      options.visualizationMode !== undefined &&
      normalizeFastScatterVisualizationMode(options.visualizationMode) !==
        normalizeFastScatterVisualizationMode(this.options.visualizationMode);
    const heatmapBinSizeChanged =
      options.heatmapBinSizePx !== undefined &&
      normalizeFastScatterHeatmapBinSizePx(options.heatmapBinSizePx) !==
        normalizeFastScatterHeatmapBinSizePx(this.options.heatmapBinSizePx);
    const heatmapPaletteChanged =
      options.heatmapPalette !== undefined &&
      normalizeFastScatterHeatmapPalette(options.heatmapPalette) !==
        normalizeFastScatterHeatmapPalette(this.options.heatmapPalette);
    const aggregationChanged =
      options.aggregation !== undefined &&
      options.aggregation !== this.options.aggregation;
    const pointSizeScaleChanged =
      options.pointSizeScale !== undefined &&
      normalizeFastScatterPointSizeScale(options.pointSizeScale) !==
        normalizeFastScatterPointSizeScale(this.options.pointSizeScale);
    const opacityScaleChanged =
      options.opacityScale !== undefined &&
      normalizeFastScatterOpacityScale(options.opacityScale) !==
        normalizeFastScatterOpacityScale(this.options.opacityScale);
    const themeChanged =
      options.theme !== undefined && options.theme !== this.options.theme;
    const hoverChanged =
      options.hoverSourceIndex !== undefined &&
      normalizeHoverSourceIndex(options.hoverSourceIndex, nextColumns) !==
        this.hoverSourceIndex;
    this.options = extendWithRows(this.options, options);

    if (replacesRows) {
      if (this.heldMetrics === null) this.waitingCounts.forget();
      this.hadToWait = false;
      this.picture = 'due';
      this.aggregationProvider.reset();
      this.deleteAggregateBuffers();
      this.uploadColumnsWithMetrics(this.options.columns, this.options.spec);
      this.rowsDirty = false;
      this.updateSelection();
      this.hoverSourceIndex = normalizeHoverSourceIndex(
        this.options.hoverSourceIndex,
        this.options.columns,
      );
      this.aggregateBuffersDirty = true;
    }

    const stylesChanged = !hasSameStyles(previous, nextColumns);
    const rowsChanged = reuseCoordinates && previous.activeMask !== nextColumns.activeMask;
    // Pictures of the next rows, while the images stay as they are.
    const followsBrush = rowsChanged && !stylesChanged && isPreviewRowMask(nextColumns.activeMask) &&
      normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points';
    if (reuseCoordinates && (columnsChanged || themeChanged)) {
      if (rowsChanged) {
        this.aggregationProvider.forgetFilter();
        this.rowsDirty = true;
        this.selectionDirty = this.selectionDirty || getRowsCount(this.selectedRows) > 0;
        this.followBrush(followsBrush);
      }
      if (stylesChanged) this.updateStyles(nextColumns);
      // The canvas can keep its picture until the new styles are there.
      if (stylesChanged && !rowsChanged && (this.styleRun.busy || this.stylesMissing || this.stylesDirty)) columnsChanged = false;
    }
    if (visualizationModeChanged) this.addMissingStyles();

    if (selectionChanged) {
      this.selectedRows = nextRows;
      this.aggregationProvider.forgetSelection();
      if (this.heldMetrics === null) this.waitingCounts.forget();
      this.selectionDirty = true;
      this.aggregateBuffersDirty = true;
    }
    // Points cannot wait for it.
    const needsSelection = visualizationModeChanged && this.selectionRun.busy;
    if (needsSelection) this.selectionDirty = true;

    if ((rowsChanged || selectionChanged || needsSelection) && !followsBrush && !this.keepsPartialFrame) this.updateRows();

    if (hoverChanged) {
      this.updateHoverSourceIndex(options.hoverSourceIndex ?? null);
    }

    if (specChanged || focusedPlotChanged || navigatorChanged) {
      this.updatePlotRects();
      this.aggregateBuffersDirty = true;
    }

    if (
      columnsChanged ||
      specChanged ||
      focusedPlotChanged ||
      navigatorChanged ||
      selectionChanged ||
      viewportChanged ||
      renderingModeChanged ||
      overviewModeChanged ||
      visualizationModeChanged ||
      heatmapBinSizeChanged ||
      heatmapPaletteChanged ||
      aggregationChanged ||
      pointSizeScaleChanged ||
      opacityScaleChanged ||
      themeChanged
    ) {
      if (
        columnsChanged ||
        specChanged ||
        focusedPlotChanged ||
        navigatorChanged ||
        selectionChanged ||
        viewportChanged ||
        visualizationModeChanged ||
        heatmapBinSizeChanged ||
        aggregationChanged
      ) {
        this.aggregateBuffersDirty = true;
      }
      if (heatmapPaletteChanged || pointSizeScaleChanged || themeChanged) this.aggregateColorsDirty = true;
      if (columnsChanged || specChanged || visualizationModeChanged || aggregationChanged) {
        this.aggregationRun.cancel();
        this.previewRun.cancel();
      }
      const isOtherPicture = (columnsChanged && !reuseCoordinates) || specChanged || focusedPlotChanged || navigatorChanged ||
        renderingModeChanged || overviewModeChanged || visualizationModeChanged || heatmapBinSizeChanged || aggregationChanged;
      if (
        isOtherPicture || (columnsChanged && !followsBrush) || (selectionChanged && !followsBrush) || heatmapPaletteChanged ||
        pointSizeScaleChanged || opacityScaleChanged || themeChanged
      ) {
        if (!isOtherPicture && this.keepsPartialFrame) {
          this.partialFrame!.isOldLook = true;
          this.images!.invalidate(true);
        } else {
          this.dropImages();
        }
      }
      this.scheduleDraw();
    }
  }

  private get canShow(): boolean {
    return !document.hidden && this.widthPx > 0 && this.heightPx > 0 && !this.gl.isContextLost();
  }

  private get latestOptions(): FastScatterControllerOptions {
    return this.waiting ?? this.options;
  }

  /** `givenRows` came with this update, if it has a selection. */
  private wait(options: FastScatterControllerOptions, givenRows: Rows | undefined): void {
    const { columns, spec } = options;
    for (const { yKey } of spec.plots) checkYColumn(columns.y[yKey], yKey);
    let isRefilled = false;
    const { columns: shown } = this.options;
    const { columns: latestColumns, spec: latestSpec } = this.latestOptions;
    const { changedWaiting } = this;
    if (spec !== latestSpec) changedWaiting.spec = true;
    const isOtherSelection = getRows(options, 'selectedSourceIndices') !== getRows(this.latestOptions, 'selectedSourceIndices');
    if (isOtherSelection) changedWaiting.selection = true;
    // The same array can have other rows.
    if (columns !== latestColumns || spec !== latestSpec || isOtherSelection || givenRows instanceof Uint32Array) this.waitingCounts.forget();
    if (columns !== latestColumns) {
      isRefilled = (boundScatterColumns.has(columns) ? hasRenewedValues(shown, columns) : columns === shown || !continues(columns, shown)) &&
        this.ownArrays.check(shown, columns, true);
      if (columns === shown && !boundScatterColumns.has(columns)) {
        isRefilled = true;
        this.ownArrays.copyAll();
      }
    }
    // The selection of the picture in work can have been filled again too.
    const shownRows = getRows(this.options, 'selectedSourceIndices');
    if (givenRows instanceof Uint32Array && shownRows instanceof Uint32Array && givenRows.length > 0 && givenRows.buffer === shownRows.buffer) {
      isRefilled = changedWaiting.selection = this.copiesSelection = true;
    }
    this.waiting = options;
    // A picture could mix the old values of arrays with the new ones.
    if (isRefilled || !this.canShow || !hasPlainColumns(options)) this.takeWaiting();
    else if (this.picture !== 'started') this.scheduleDraw();
  }

  private takeWaiting(): void {
    const { waiting } = this;
    if (waiting === null) return;
    this.waiting = null;
    this.picture = 'due';
    this.hadToWait = false;
    // Without a picture, only the rows so far need a copy, so that they count as new.
    const columns = hasPlainColumns(waiting) && (this.canShow || waiting.columns === this.options.columns) ? takeColumns(this.ownArrays, waiting.columns) : waiting.columns;
    if (boundScatterColumns.has(waiting.columns)) boundScatterColumns.add(columns);
    const options = extendWithRows(waiting, { columns });
    const rows = getRows(waiting, 'selectedSourceIndices');
    if (this.copiesSelection && rows instanceof Uint32Array) defineRows(options, 'selectedSourceIndices', this.ownArrays.copy(rows));
    this.waitingCounts.move(waiting, options);
    const metrics: FastScatterMetricsEvent[] = this.heldMetrics = [];
    try {
      this.update(options);
      this.hadToWait = true;
    } finally {
      this.heldMetrics = null;
      this.changedWaiting = { selection: false, spec: false };
    }
    // A listener that fails must not leave the rows half done.
    for (const event of metrics) this.options.onMetrics?.(event);
  }

  /** An error, also one of a listener, must not hold back the rows after these. */
  private guard(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.giveUpPicture();
      throw error;
    }
  }

  private giveUpPicture(): void {
    if (this.picture !== 'started') return;
    this.picture = 'shown';
    if (this.waiting === null) this.waitingCounts.forget();
    else this.scheduleDraw();
  }

  private finishPicture(): void {
    // A preview of bubbles comes before their counts.
    if (this.picture === 'due' || (this.aggregationRun.busy && this.lastAggregation === null)) return;
    if (this.picture === 'started') {
      this.picture = 'shown';
      if (this.waiting === null) this.waitingCounts.forget();
    }
    if (this.waiting !== null) {
      this.scheduleDraw();
      return;
    }
    // What is in work would bring the copies back. It gets another picture.
    if (this.aggregationRun.busy || this.uploadRun.busy || this.styleRun.busy) return;
    this.copiesSelection = false;
    const find = this.ownArrays.giveBack();
    if (find === null) return;
    if (this.originRun.busy) {
      // It would bring the copies back.
      this.originRun.cancel();
      this.scheduleDraw();
    }
    this.points.renameValues(find);
    this.aggregationProvider.renameValues(find);
    this.densityLayer?.renameValues(find);
    this.options = extendWithRows(this.options, { columns: find(this.options.columns) });
    const rows = getRows(this.options, 'selectedSourceIndices');
    if (rows !== undefined) defineRows(this.options, 'selectedSourceIndices', find(rows));
    this.selectedRows = find(this.selectedRows);
    replaceAggregationArrays(this.lastAggregation, find);
  }

  /** Previews may move a finished image. A commit shows every point, but one of many in a row may take a moment. */
  updateViewport(
    viewport: FastScatterViewport,
    { phase }: { readonly phase: 'commit' | 'preview' },
  ): void {
    if (this.disposed) return;
    window.clearTimeout(this.gestureEndTimer);
    const isPreview = phase === 'preview';
    const now = performance.now();
    // The view at the end of a gesture does not move on.
    this.isMovedByCommits = !isPreview && now - this.movedAt < MOVING_INTERVAL_MS && (this.isMovedByCommits || !this.gestureActive) &&
      normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points';
    this.movedAt = now;
    if (isPreview || this.isMovedByCommits) {
      this.gestureActive = true;
      this.gestureEndTimer = window.setTimeout(() => this.endGesture(), isPreview ? GESTURE_END_MS : MOVING_INTERVAL_MS);
    } else {
      this.endGesture();
    }
    this.update({ viewport });
  }

  private endGesture(): void {
    this.gestureActive = this.isMovedByCommits = false;
    if (this.imageShown) this.scheduleDraw();
  }

  /** During a brush in a linked chart, the plot shows finished pictures. Then it draws every point again. */
  private followBrush(follows: boolean): void {
    window.clearTimeout(this.followEndTimer);
    this.followsBrush = follows;
    if (!follows) return;
    this.followEndTimer = window.setTimeout(() => {
      this.followsBrush = false;
      if (this.imageShown || this.rowsDirty || this.images?.building) this.scheduleDraw();
    }, GESTURE_END_MS);
  }

  /** An image in work must not change halfway, so new rows and styles wait for the next draw. */
  private updateRows(): void {
    if (this.stylesDirty && this.canceledFrames < MAX_CANCELED_FRAMES) this.updateStyles(this.options.columns);
    if (this.rowsDirty) this.points.setActive(this.options.columns.activeMask);
    if (this.selectionDirty) this.updateSelection();
    this.rowsDirty = false;
  }

  /** Many rows take several frames. Until then the points keep their look. */
  private updateStyles(columns: FastScatterPointColumns): void {
    this.stylesDirty = false;
    this.rowsVersion += 1;
    if (!this.showsPoints) {
      this.styleRun.cancel();
      this.stylesMissing = true;
      return;
    }
    // Bubbles in work have no use for the styles, and points cannot start without them.
    if (this.keepsPartialFrame && !this.stylesMissing) {
      this.stylesDirty = true;
      return;
    }
    this.completeUpload();
    // Styles can read X and Y on the GPU, which stay where they are until the styles are there.
    this.originRun.cancel();
    const result = this.styleRun.start(this.points.writeStyles(columns), () => {
      this.stylesMissing = false;
      this.dropImages();
      this.scheduleDraw();
    });
    if (result !== null) this.stylesMissing = false;
  }

  /** A run in the background does it otherwise. */
  private addMissingStyles(): void {
    if (this.stylesMissing && this.showsPoints && !this.styleRun.busy && !this.uploadRun.busy) this.updateStyles(this.options.columns);
  }

  private get showsPoints(): boolean {
    return normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points';
  }

  /** Whether the image in work has to be finished. Otherwise many changes in a row would never get to the canvas. */
  private get keepsPartialFrame(): boolean {
    return this.partialFrame !== null && this.images?.building === true && this.canceledFrames >= MAX_CANCELED_FRAMES;
  }

  /** The finished images no longer match the options. */
  private dropImages(): void {
    this.hasNewImage = false;
    this.cancelPartialFrame();
    this.images?.invalidate();
    window.clearTimeout(this.nextImageTimer);
  }

  /** @internal New styles of the rows so far have to be there before other rows come. */
  settle(): Promise<void> | null {
    return this.waiting === null ? this.styleRun.idle : null;
  }

  /** @internal Stream columns are contiguous, and packed styles are already decoded. */
  appendData({ capacity, clientView, columns, startPoint }: {
    capacity: number;
    clientView?: object;
    columns: FastScatterPointColumns;
    startPoint: number;
  }): void {
    if (this.disposed) return;
    const count = columns.x.length;
    const previousCount = this.latestOptions.columns.x.length;
    // The rows so far can have other positions, for example after the difference to a row that is new.
    const isOther = clientView !== undefined && !continues(columns, this.latestOptions.columns);
    if (!isOther && (startPoint !== previousCount || count < startPoint)) {
      throw new Error(`Streamed scatter append starts at ${startPoint}; expected ${previousCount}.`);
    }
    if (isOther || this.waiting !== null) {
      this.update({ columns });
      return;
    }
    this.completeUpload();
    this.rowsVersion += 1;
    const startedAt = performance.now();
    const grow = count > this.streamCapacity;
    if (grow) this.streamCapacity = Math.max(count, capacity);
    this.originRun.cancel();
    this.styleRun.cancel();
    isLongerScatterXSorted(columns.x, this.options.columns.x);
    const { hasOwnColor } = this.points;
    const uploadBytes = this.points.append(columns, startPoint, this.streamCapacity, !this.stylesMissing);
    // Rows without a color can change theirs when others get one.
    if (this.points.hasOwnColor !== hasOwnColor) this.dropImages();
    this.options = extendWithRows(this.options, { columns });
    this.addMissingStyles();
    if (getRowsCount(this.selectedRows) > 0) {
      if (grow || this.selectionRun.busy) {
        this.updateSelection();
      } else {
        for (let row = startPoint; row < count; row++) {
          if (((this.selectedBits[row >>> 5] ?? 0) & (1 << (row & 31))) !== 0 && clientRowIsActive(columns.activeMask, row)) this.selectedPointCount++;
        }
      }
    }
    this.aggregationProvider.append();
    this.aggregateBuffersDirty = true;
    this.isStreaming = true;
    this.emitMetrics({
      phase: 'buffer-upload',
      pointCount: count,
      durationMs: performance.now() - startedAt,
      uploadBytes,
      detail: JSON.stringify({ backend: 'webgl2', capacity: this.streamCapacity, operation: 'stream-append', startPoint, uploadBytes }),
    });
    // Show early progress geometrically and keep slow or stalled streams
    // current. New rows on top of the last image cost little at any time.
    if (count >= this.nextPreviewCount || this.canGrowImage) {
      this.nextPreviewCount = count * 2;
      this.scheduleDraw();
    } else if (this.animationFrame === 0 && this.previewTimer === undefined) {
      // A steady producer must not postpone an already scheduled preview.
      this.previewTimer = window.setTimeout(() => this.scheduleDraw(), getStreamPreviewMs(this.lastAggregation, 150));
    }
  }

  /** @internal Flush the final prefix on success, abort or transport failure. */
  finishDataAppend(): void {
    this.isStreaming = false;
    if (!this.disposed) this.scheduleDraw();
  }

  resize(
    widthCssPx: number,
    heightCssPx: number,
    devicePixelRatio: number,
  ): void {
    if (this.disposed) {
      return;
    }

    const previousWidthCssPx = this.widthCssPx;
    const previousHeightCssPx = this.heightCssPx;
    this.widthCssPx = Math.max(0, widthCssPx);
    this.heightCssPx = Math.max(0, heightCssPx);
    const pixelRatio = normalizeDevicePixelRatio(devicePixelRatio);
    const width =
      this.widthCssPx > 0 ? Math.max(1, Math.floor(this.widthCssPx * pixelRatio)) : 0;
    const height =
      this.heightCssPx > 0
        ? Math.max(1, Math.floor(this.heightCssPx * pixelRatio))
        : 0;

    const canvasChanged = this.widthPx !== width || this.heightPx !== height;
    this.widthPx = width;
    this.heightPx = height;
    // A canvas that changes its size is empty, so it keeps its picture until the next one.
    if (width === 0 || height === 0 || this.shownViewport === undefined) this.sizeCanvas();
    // Observers also report the size a new plot already has.
    if (canvasChanged || this.widthCssPx !== previousWidthCssPx || this.heightCssPx !== previousHeightCssPx) {
      this.dropImages();
    }

    this.waitingCounts.forget();
    if (width === 0 || height === 0) this.takeWaiting();
    this.updatePlotRects();
    this.aggregateBuffersDirty = true;
    this.scheduleDraw();
  }

  render(): void {
    if (this.disposed) {
      return;
    }

    this.takeWaiting();
    if (!this.disposed) this.draw(true);
  }

  /** GPU behind this renderer, as the browser reports it. */
  getGpuInfo(): GpuInfo {
    return readWebglGpuInfo(this.gl);
  }

  /** `rust-wasm` is no longer among the answers, but callers may compare with it. */
  getAggregationDiagnostics(): { backend: 'external' | 'rust-wasm' | 'typescript'; wasm: ScatterWasmAggregationDiagnostics | undefined } {
    return { backend: this.aggregationBackend, wasm: undefined };
  }

  getAggregation(): FastScatterAggregationSet | null {
    // The other counts belong to the rows before.
    return this.waitingCounts.get(this.latestOptions) ?? (this.waiting === null ? this.lastAggregation : null);
  }

  /** @internal Counts right away what would otherwise wait for the next frames. */
  completeAggregation(): void {
    if (this.waiting !== null) {
      this.countWaiting(this.waiting);
      return;
    }
    const mode = normalizeFastScatterVisualizationMode(this.options.visualizationMode);
    if (this.disposed || mode === 'points' || this.gl.isContextLost()) return;
    // A hidden chart keeps the cells it showed last.
    if (this.widthPx === 0 || this.heightPx === 0) return;
    const previous = this.lastAggregation;
    this.guard(() => this.prepareAggregate(this.createRenderPlan(), mode, true));
    if (this.lastAggregation !== previous) this.scheduleDraw();
  }

  /** @internal */
  completeWaitingAggregation(): void {
    // The page would stand still for it.
    if (this.latestOptions.columns.x.length > MAX_WAITING_ROWS || this.waitingCounts.get(this.latestOptions) !== null) return;
    if (this.waiting !== null || (this.shownViewport !== undefined && this.lastAggregation === null)) this.completeAggregation();
  }

  private countWaiting(options: FastScatterControllerOptions): void {
    const mode = normalizeFastScatterVisualizationMode(options.visualizationMode);
    if (mode === 'points' || this.widthPx === 0 || this.heightPx === 0) return;
    this.waitingCounts.count(options, mode, (given) => this.getPlotRects(given));
  }

  playEasterEgg(options: FastScatterEasterEggPlaybackOptions = {}): boolean {
    if (this.disposed || this.easterEggPlayback !== null) {
      return false;
    }

    this.easterEggPlayback = createFastScatterEasterEggPlayback(options);
    this.dropImages();
    this.scheduleDraw();
    return true;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.waiting = null;
    this.waitingCounts.forget();
    this.aggregationRun.cancel();
    this.previewRun.cancel();
    this.originRun.cancel();
    this.styleRun.cancel();
    this.selectionRun.cancel();
    this.uploadRun.cancel();
    this.sample?.points.dispose();
    window.clearTimeout(this.mixingTimer);
    window.clearTimeout(this.previewTimer);
    window.clearTimeout(this.followEndTimer);
    window.clearTimeout(this.gestureEndTimer);
    window.clearTimeout(this.nextImageTimer);
    window.clearTimeout(this.imageTimer);
    if (this.animationFrame !== 0) {
      window.cancelAnimationFrame(this.animationFrame);
      this.animationFrame = 0;
    }
    this.forgetFrames();
    this.partialFrame = null;
    this.images?.dispose();

    const gl = this.gl;
    this.gpuTimer.dispose();
    window.clearTimeout(this.releaseTimer);
    this.points.dispose();
    this.coverage?.dispose();
    this.markCuts?.dispose();
    this.deleteAggregateBuffers();
    this.deleteEasterEgg();
    this.aggregationProvider.reset();
    this.densityLayer?.dispose();
    gl.deleteProgram(this.bubbleProgram.program);
    gl.deleteVertexArray(this.bubbleArray);
    gl.deleteProgram(this.heatmapProgram.program);
    this.emitMetrics({ phase: 'dispose' });
  }

  private uploadColumnsWithMetrics(
    columns: FastScatterPointColumns,
    spec: FastScatterPlotSpec,
    isFirst = false,
  ): void {
    // An application can have filled the array again.
    if (columns.sourceIndex !== undefined && !boundScatterColumns.has(columns)) invalidateScatterRows(columns.sourceIndex);
    this.uploadStartedAt = performance.now();
    this.rowsVersion += 1;
    this.streamCapacity = 0;
    this.isStreaming = false;
    this.originRun.cancel();
    this.styleRun.cancel();
    this.plotColumns = spec.plots.map(({ id, yKey }) => ({ plotId: id, yKey }));
    this.points.setActive(columns.activeMask);
    const { showsPoints } = this;
    this.stylesMissing = !showsPoints;
    const work = this.writeColumns(columns, showsPoints);
    const { activeMask, ids, x, y } = columns;
    const sample = isFirst || columns.x.length >= MIN_BACKGROUND_ROWS ? createScatterSample(showsPoints ? columns : { activeMask, ids, x, y }, this.plotColumns.map(({ yKey }) => yKey)) : null;
    if (sample === null) {
      this.finishUpload(this.uploadRun.complete(work)!.bytes);
      return;
    }
    this.sample = { count: sample.x.length, points: new ScatterWebglPoints(this.gl) };
    this.sample.points.setColumns(sample, this.plotColumns);
    const result = this.uploadRun.start(work, ({ bytes }) => {
      this.finishUpload(bytes);
      this.scheduleDraw();
    });
    if (result !== null) this.finishUpload(result.bytes);
  }

  /** Also finds out whether the rows are in the order of X, as the first draw needs to know. */
  private *writeColumns(columns: FastScatterPointColumns, hasStyles: boolean): RowWork<{ readonly bytes: number }> {
    const written = yield* this.points.writeColumns(columns, this.plotColumns, hasStyles);
    if (hasStyles && columns.xOrder === undefined) yield* checkScatterXOrder(columns.x);
    return written;
  }

  /** Puts the rows on the GPU that are not there yet. */
  private completeUpload(): void {
    const result = this.uploadRun.complete();
    if (result !== null) this.finishUpload(result.bytes);
  }

  private finishUpload(uploadBytes: number): void {
    this.sample?.points.dispose();
    this.sample = null;
    this.emitMetrics({
      durationMs: performance.now() - this.uploadStartedAt,
      phase: 'buffer-upload',
      pointCount: this.options.columns.x.length,
      uploadBytes,
      detail: JSON.stringify({ uploadBytes }),
    });
    this.addMissingStyles();
  }

  private drawSample(plan: FastScatterSubplotRenderPlan, { count, points }: NonNullable<typeof this.sample>): void {
    const { gl } = this;
    const { look, theme } = this.resolvePointScene(plan);
    this.clearCanvas();
    for (const { deviceRect, plotId, sharedXRange: xRange, yRange } of plan.items) {
      if (deviceRect.widthCssPx <= 0 || deviceRect.heightCssPx <= 0) continue;
      applyDeviceViewport(gl, this.heightPx, deviceRect);
      gl.clearColor(...theme.subplotBackgroundColor);
      gl.clear(gl.COLOR_BUFFER_BIT);
      points.draw({ count, isSelected: false, plotId, rect: toGlRect(deviceRect, this.heightPx), start: 0, xRange, yRange }, look);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
    gl.flush();
    this.options.onViewportRender?.(this.options.viewport);
  }

  private updatePlotRects(): void {
    this.plotRects = this.getPlotRects(this.options);
  }

  private getPlotRects({ focusedPlotId, navigatorCssPx, spec }: FastScatterControllerOptions): FastScatterPlotRect[] {
    const { heightCssPx, widthCssPx } = this;
    return widthCssPx > 0 && heightCssPx > 0
      ? createFastScatterLayout(spec, { focusedPlotId, heightCssPx, navigatorCssPx, widthCssPx }).plotRects
      : [];
  }

  private scheduleDraw(): void {
    // A listener may have done that.
    if (this.disposed) return;
    if (this.previewTimer !== undefined) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = undefined;
    }
    if (this.animationFrame !== 0) {
      return;
    }

    this.drawScheduledAt = performance.now();
    this.animationFrame = window.requestAnimationFrame(() => {
      const scheduleMs = performance.now() - this.drawScheduledAt;
      if (this.firstCanvasRenderScheduleMs === null) {
        this.firstCanvasRenderScheduleMs = scheduleMs;
      }
      // An upload would wait for a busy GPU, and the picture after it too.
      const busyMs = this.waiting !== null && this.picture !== 'started' && this.showsPoints && !this.gestureActive ? getExpectedMs(this.framesInWork) : 0;
      if (busyMs > QUICK_FRAME_MS && busyMs <= MAX_WAITED_FRAME_MS) {
        this.animationFrame = 0;
        this.scheduleDraw();
        return;
      }
      try {
        // This asks for no other frame, as the one for it is here.
        if (this.picture !== 'started') this.takeWaiting();
      } catch (error) {
        this.animationFrame = 0;
        this.scheduleDraw();
        throw error;
      }
      this.animationFrame = 0;
      if (!this.disposed) this.draw();
    });
  }

  private createRenderPlan(): FastScatterSubplotRenderPlan {
    return createFastScatterSubplotRenderPlan({
      pixelRatio: this.pixelRatio,
      plotBuffers: this.plotColumns,
      plotRects: this.plotRects,
      viewport: this.options.viewport,
    });
  }

  private get pixelRatio(): number {
    return normalizeDevicePixelRatio(this.widthPx / this.widthCssPx);
  }

  private sizeCanvas(): void {
    if (this.canvas.width !== this.widthPx) this.canvas.width = this.widthPx;
    if (this.canvas.height !== this.heightPx) this.canvas.height = this.heightPx;
  }

  private clearCanvas(): void {
    const gl = this.gl;
    this.sizeCanvas();
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.viewport(0, 0, this.widthPx, this.heightPx);
    gl.scissor(0, 0, this.widthPx, this.heightPx);
    gl.clearColor(...(this.options.theme ?? DEFAULT_THEME).backgroundColor);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  private resolvePointScene(renderPlan: FastScatterSubplotRenderPlan): PointScene {
    const { columns, viewport } = this.options;
    const overview = normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points'
      ? resolveScatterDensityOverview(
          columns, viewport, this.options.overviewMode,
          renderPlan.items.map(({ cssRect, plotId, yKey }) =>
            ({ areaCssPx: cssRect.widthCssPx * cssRect.heightCssPx, plotId, yKey })),
        )
      : null;
    if (overview?.active === true) this.densityLayer ??= ScatterWebglDensityLayer.create(this.gl);
    this.showsDensity = overview?.active === true && this.densityLayer !== null;
    const userPointSizeScale = normalizeFastScatterPointSizeScale(this.options.pointSizeScale);
    const userOpacityScale = normalizeFastScatterOpacityScale(this.options.opacityScale);
    const theme = this.options.theme ?? DEFAULT_THEME;
    const { pixelRatio } = this;
    const mix = theme.colorMixColor ?? [255, 255, 255];
    const [red, green, blue, alpha] = theme.defaultPointColor;
    return {
      densityFullCounts: this.showsDensity ? overview!.fullCounts : null,
      look: {
        alpha: userOpacityScale * (theme.alphaScaleMultiplier ?? 1),
        colorMix: [mix[0] / 255, mix[1] / 255, mix[2] / 255, Math.min(1, Math.max(0, theme.colorMixAmount ?? 0))],
        defaultColor: [red / 255, green / 255, blue / 255, alpha / 255],
        pointScale: userPointSizeScale * pixelRatio,
        selectedColor: theme.selectedOverlayColor,
        selectedGrowth: getSelectedPointSize(theme, 1).growth,
      },
      pixelRatio,
      theme,
      userOpacityScale,
      userPointSizeScale,
    };
  }

  /** Moves a finished image to the current viewport. False when a complete frame is due. */
  private drawImageFrame(renderPlan: FastScatterSubplotRenderPlan, startedAt: number): boolean {
    const { images } = this;
    const { items } = renderPlan;
    const followsBrush = this.followsBrush && this.shownViewport === this.options.viewport;
    if (!(this.gestureActive || followsBrush) || this.easterEggPlayback !== null || !images?.matches(items)) return false;
    const displayMode = normalizeFastScatterVisualizationMode(this.options.visualizationMode);
    if (displayMode === 'points' && !followsBrush && this.getExpectedFrameMs(renderPlan) <= QUICK_FRAME_MS) return false;
    // Past the image only the background shows, unless one frame may draw everything.
    if (!images.overlaps(items) && (this.isMovedByCommits || !(displayMode === 'points' && this.exceedsFrameBudget))) return false;
    const { at, durationMs } = this.lastCompleteFrame;
    if (displayMode === 'heatmap' && startedAt - at > Math.max(AGGREGATE_GESTURE_INTERVAL_MS, 3 * durationMs)) {
      return false;
    }
    const isNew = this.hasNewImage;
    this.hasNewImage = false;
    if ((isNew && followsBrush) || this.gestureActive) {
      this.clearCanvas();
      this.composeImage(renderPlan);
      this.gl.disable(this.gl.SCISSOR_TEST);
      this.imageShown = true;
    }
    if (displayMode !== 'heatmap') this.startNextImage(renderPlan);
    this.gl.flush();
    if (isNew) this.finishPicture();
    if (this.shownViewport === this.options.viewport && !isNew) return true;
    this.shownViewport = this.options.viewport;
    this.options.onViewportRender?.(this.options.viewport);
    this.emitMetrics({
      detail: JSON.stringify({ cachedInteractionFrame: !isNew, plotIds: items.map(({ plotId }) => plotId) }),
      displayMode,
      drawCalls: items.length,
      durationMs: performance.now() - startedAt,
      phase: 'render',
      pointCount: this.options.columns.x.length,
      subplotCount: renderPlan.subplotCount,
    });
    return true;
  }

  /** Starts another image while the last one is on the screen, if that no longer fits. */
  private startNextImage(renderPlan: FastScatterSubplotRenderPlan): void {
    const { images } = this;
    if (!images || images.building) return;
    if (normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'bubble') {
      this.startNextBubbleImage(renderPlan, images);
      return;
    }
    const isFollowing = this.isMovedByCommits || this.getExpectedFrameMs(renderPlan) <= MAX_FOLLOWING_FRAME_MS;
    const isStale = !this.canGrowImage && images.content?.rowCount !== this.options.columns.x.length;
    const isOutdated = () => this.isMovedByCommits
      ? this.imageStart?.viewport !== this.options.viewport
      // Images that only moved are as sharp as new ones.
      : isFollowing ? images.isOutdated(renderPlan.items, 1.001, MOVING_MARGIN) : images.isOutdated(renderPlan.items);
    if (!isStale && !this.rowsDirty && !this.selectionDirty && !(this.gestureActive && isOutdated())) return;
    this.startImage(renderPlan, !this.gestureActive ? 0 : isFollowing ? MOVING_MARGIN : undefined);
    this.continueImage();
  }

  /** Counts the bubbles for the view, then draws an image of them, and so on while the view moves. */
  private startNextBubbleImage(renderPlan: FastScatterSubplotRenderPlan, images: ScatterInteractionImages): void {
    if (!this.hasNewBubbles) {
      this.prepareAggregate(renderPlan, 'bubble', false);
      if (!this.hasNewBubbles) return;
    }
    this.startBubbleImage(renderPlan, images, MOVING_MARGIN);
    this.continueImage();
  }

  private startBubbleImage(renderPlan: FastScatterSubplotRenderPlan, images: ScatterInteractionImages, margin: number): void {
    this.imageStart = null;
    this.hasNewBubbles = false;
    images.start(renderPlan.items, this.widthPx, this.heightPx,
      (items, target) => this.drawBubblesInSteps(items, target, { getUnits: () => images.getUnits('bubbles') }),
      { rowCount: this.options.columns.x.length }, margin);
  }

  private get bubbleUnits(): number {
    return this.bubblePlots.reduce((sum, plot) => sum + plot.buffers.count * this.getBubbleUnits(plot), 0);
  }

  private get bubbleCount(): number {
    return this.bubbleBuffers.reduce((sum, { count }) => sum + count, 0);
  }

  /** How long the GPU probably needs for the bubbles. */
  private getBubblesMs(): number {
    return Math.max(Math.max(MIN_LEARNED_UNITS, this.bubbleUnits) * this.bubbleUnitMs, this.isSoftware ? this.bubbleCount * SOFTWARE_BUBBLE_MS : 0);
  }

  private learnBubbleSpeed(durationMs: number): void {
    const measured = durationMs / Math.max(MIN_LEARNED_UNITS, this.bubbleUnits);
    // Other work can hold up a single frame. A slow GPU needs as long for the next one.
    this.bubbleUnitMs = Math.min(measured, this.lastBubbleUnitMs);
    this.lastBubbleUnitMs = measured;
  }

  /** Work for a bubble of a single row. Larger ones grow at the same rate. */
  private getBubbleUnits({ radii }: BubblePlot): number {
    return getMarkUnits((2 * radii.single * this.pixelRatio) ** 2);
  }

  /** Infinite as long as nothing is known about more rows than a gesture may draw. */
  private getExpectedFrameMs(renderPlan: FastScatterSubplotRenderPlan): number {
    return !this.hasLearnedSpeed && this.exceedsFrameBudget ? Infinity : this.getUnitsMs(this.getUnitsToDraw(renderPlan));
  }

  /** How long the GPU probably needs for so much work. */
  private getUnitsMs(units: number): number {
    return Math.max(MIN_LEARNED_UNITS, units) * this.speed.msPerUnit;
  }

  private composeImage({ items }: FastScatterSubplotRenderPlan): void {
    this.images?.compose(items, (this.options.theme ?? DEFAULT_THEME).subplotBackgroundColor, (rect) =>
      applyDeviceViewport(this.gl, this.heightPx, rect));
  }

  /** Starts an image whose sides reach past the plots by a share of their size. */
  private startImage(renderPlan: FastScatterSubplotRenderPlan, margin?: number): void {
    this.updateRows();
    const scene = this.resolvePointScene(renderPlan);
    this.imageStart = { at: performance.now(), speed: this.speed, units: this.getUnitsToDraw(renderPlan), viewport: this.options.viewport };
    const rowCount = this.options.columns.x.length;
    const content = { canGrow: scene.densityFullCounts === null, isLayered: this.isStreaming && this.selectedPointCount > 0, rowCount };
    this.withImages((images) => images.start(renderPlan.items, this.widthPx, this.heightPx,
      (items, target) => this.drawPointsInSteps(scene, items, target, { canWait: true, getUnits: (kind) => images.getUnits(kind), rowCount }), content, margin));
  }

  /** Whether the new rows of a stream can go on top of the last image. */
  private get canGrowImage(): boolean {
    const content = this.images?.content;
    return this.isStreaming && content?.canGrow === true && (content.isLayered === true || this.selectedPointCount === 0) &&
      !this.rowsDirty && !this.selectionDirty;
  }

  /** Draws only the rows that a stream added since the last image. False when it needs a new one. */
  private growImage(renderPlan: FastScatterSubplotRenderPlan): boolean {
    const { images } = this;
    if (!this.canGrowImage || !images?.matches(renderPlan.items) || this.easterEggPlayback !== null) return false;
    const firstRow = images.content!.rowCount;
    const { length: count } = this.options.columns.x;
    // An image in work uses the same textures.
    if (firstRow === count || images.building) return true;
    const scene = this.resolvePointScene(renderPlan);
    if (scene.densityFullCounts !== null) return false;
    const unitsPerRow = getMarkUnits(this.getMarkArea(scene));
    const maxRows = Math.max(Math.ceil(MIN_GROWN_UNITS / unitsPerRow), this.hasLearnedSpeed ? Math.floor(QUICK_FRAME_MS / this.speed.msPerUnit / unitsPerRow) : 0);
    const rowCount = Math.min(count, firstRow + maxRows);
    images.grow(renderPlan.items, rowCount, (items, target) =>
      this.drawPointsInSteps(scene, items, target, { firstRow, getUnits: () => Number.POSITIVE_INFINITY, rowCount }));
    if (rowCount < count) this.scheduleDraw();
    if (this.order === 'sorted' && getSortedStep(count) > 1) this.mixLater(getMixingDelayMs(this.getUnitsMs(this.getUnitsToDraw(renderPlan))));
    return true;
  }

  private mixLater(delayMs: number): void {
    window.clearTimeout(this.mixingTimer);
    this.mixingTimer = window.setTimeout(() => {
      if (this.gestureActive) this.mixLater(delayMs);
      else if (this.canGrowImage) {
        this.dropImages();
        this.scheduleDraw();
      }
    }, delayMs);
  }

  /** Shows the image that has the new rows. False when it does not show this view exactly. */
  private drawGrownImage(renderPlan: FastScatterSubplotRenderPlan, startedAt: number): boolean {
    const { images } = this;
    if (this.gestureActive || !images?.fits(renderPlan.items)) return false;
    this.sharpenPositions(false);
    this.clearCanvas();
    this.composeImage(renderPlan);
    this.gl.disable(this.gl.SCISSOR_TEST);
    this.imageShown = false;
    this.shownViewport = this.options.viewport;
    this.gl.flush();
    this.finishPicture();
    this.options.onViewportRender?.(this.options.viewport);
    const { end, start } = this.getVisibleRows();
    this.emitMetrics({
      detail: JSON.stringify({ isGrown: true, plotIds: renderPlan.items.map(({ plotId }) => plotId) }),
      displayMode: 'points',
      drawCalls: renderPlan.subplotCount,
      durationMs: performance.now() - startedAt,
      phase: 'render',
      pointCount: images.content!.rowCount,
      selectedPointCount: this.selectedPointCount,
      subplotCount: renderPlan.subplotCount,
      visiblePointCount: end - start,
    });
    return true;
  }

  /** Draws the image in work beside the canvas, a part at once, so that the page stays responsive. */
  private continueImage(): void {
    window.clearTimeout(this.imageTimer);
    const { images, partialFrame } = this;
    if (images?.building !== true || this.gl.isContextLost()) {
      this.partialFrame = null;
      return;
    }
    if (!images.continue()) {
      this.imageTimer = window.setTimeout(() => this.guard(() => this.continueImage()), GPU_POLL_MS);
      return;
    }
    this.partialFrame = null;
    // Its last part can still be in work.
    if (this.imageStart !== null) {
      const { at, speed, units } = this.imageStart;
      this.watchFrame(QUICK_FRAME_MS, (durationMs) => this.learnSpeed(durationMs, units, speed), at);
    } else if (partialFrame !== null) this.watchFrame(QUICK_FRAME_MS, (durationMs) => this.learnBubbleSpeed(durationMs), partialFrame.at);
    if (this.gestureActive || this.followsBrush) {
      this.hasNewImage = true;
      this.scheduleDraw();
      if (this.gestureActive) this.startNextImage(this.createRenderPlan());
    } else if (partialFrame !== null) {
      if (partialFrame.isOldLook) images.expire();
      const { columns, viewport } = this.options;
      this.draw(false, partialFrame);
      if (partialFrame.isOldLook || partialFrame.isOutdated || viewport !== partialFrame.viewport || columns !== partialFrame.columns) this.scheduleDraw();
    }
  }

  /** Whether a complete frame of all rows may take longer than a gesture can wait. */
  private get exceedsFrameBudget(): boolean {
    return this.drawnRows > MAX_GESTURE_ROWS || this.getUnitsMs(this.mostUnits) > QUICK_FRAME_MS;
  }

  /** Selected points take a second pass. */
  private get drawnRows(): number {
    return this.options.columns.x.length * (this.selectedPointCount > 0 ? 2 : 1);
  }

  /** Work for a complete frame of all rows if nothing hides them. */
  private get mostUnits(): number {
    const areaPx = this.getMarkArea({ look: { pointScale: normalizeFastScatterPointSizeScale(this.options.pointSizeScale) * this.pixelRatio } });
    return this.drawnRows * this.options.spec.plots.length * getMarkUnits(areaPx);
  }

  /** Without memory for images every frame is complete, as with few points. */
  private withImages(action: (images: ScatterInteractionImages) => void): void {
    if (this.images === null) return;
    try {
      action(this.images ??= new ScatterInteractionImages(this.gl, this.isSoftware, this.speed.msPerUnit));
    } catch {
      this.images?.dispose();
      this.images = null;
    }
  }

  /** Keeps a complete frame for the next gesture if drawing it again would be slow. Without `content` it is the last image already. */
  private keepCompleteFrame(
    renderPlan: FastScatterSubplotRenderPlan, viewport: FastScatterViewport, displayMode: 'bubble' | 'heatmap' | 'points', cpuMs: number,
    content: ScatterImageContent | null,
  ): void {
    const { items } = renderPlan;
    const points = displayMode === 'points';
    const isBubble = displayMode === 'bubble';
    const durationMs = isBubble ? Math.max(cpuMs, this.getBubblesMs()) : cpuMs;
    const isLive = points ? !this.exceedsFrameBudget : durationMs <= SLOW_FRAME_MS &&
      (!isBubble || this.bubbleCount <= MAX_LIVE_BUBBLES);
    const { heightPx: height, widthPx: width } = this;
    this.imageShown = false;
    this.shownViewport = viewport;
    this.lastCompleteFrame = { at: performance.now(), durationMs };
    window.clearTimeout(this.nextImageTimer);
    if (this.easterEggPlayback !== null || !ScatterInteractionImages.isPossible(width, height, this.textureLimit)) return;
    if (isLive && !(points && this.isStreaming)) {
      // An older image would show counts of another view.
      this.images?.invalidate();
      return;
    }
    this.images?.cancelBuild();
    // An image with margins beats this frame as long as it still fits and is sharp.
    if (content === null || (points && this.images?.content?.rowCount === content.rowCount && !this.images.isOutdated(items, 1.001))) return;
    this.withImages((images) => images.capture(items, width, height, content));
    // Only plots that someone moves need the margins.
    if (points && this.gestureEndTimer !== undefined) {
      this.nextImageTimer = window.setTimeout(() => {
        if (this.gestureActive || this.animationFrame !== 0 || this.gl.isContextLost()) return;
        this.startImage(this.createRenderPlan());
        this.continueImage();
      }, NEXT_IMAGE_DELAY_MS);
    }
  }

  /** Tells `learn` how long the GPU takes for the frame that was just drawn, or for all that it got since `at`. */
  private watchFrame(expectedMs: number, learn: (durationMs: number) => void, at = performance.now()): void {
    const { gl } = this;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (sync === null) return;
    gl.flush();
    this.framesInWork.push({ at, expectedMs: Math.max(1, expectedMs), learn, sync });
    this.framesTimer ??= window.setTimeout(() => this.checkFrames(), GPU_POLL_MS);
  }

  private checkFrames(): void {
    const { framesInWork, gl } = this;
    const now = performance.now();
    const isDone = ({ at, sync }: FrameInWork) =>
      gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.UNSIGNALED || now - at > MAX_GPU_WAIT_MS;
    const firstInWork = framesInWork.findIndex((frame) => !isDone(frame));
    const done = framesInWork.splice(0, firstInWork === -1 ? framesInWork.length : firstInWork);
    if (done.length > 0) {
      const startedAt = Math.max(done[0]!.at, this.gpuDoneAt);
      // The GPU finished at some time since the last look. A busy page can hold up this one as well.
      this.gpuDoneAt = (Math.max(startedAt, this.gpuBusyAt) + now) / 2;
      const expectedMs = getExpectedMs(done);
      for (const frame of done) {
        gl.deleteSync(frame.sync);
        frame.learn((this.gpuDoneAt - startedAt) * frame.expectedMs / expectedMs);
      }
    }
    this.gpuBusyAt = now;
    this.framesTimer = framesInWork.length === 0 ? undefined : window.setTimeout(() => this.checkFrames(), GPU_POLL_MS);
  }

  private forgetFrames(): void {
    window.clearTimeout(this.framesTimer);
    this.framesTimer = undefined;
    for (const { sync } of this.framesInWork.splice(0)) this.gl.deleteSync(sync);
  }

  private get speed(): Speed {
    return this.showsDensity ? this.densitySpeed : this.markSpeed;
  }

  private learnSpeed(durationMs: number, units: number, speed: Speed): void {
    // Less work says more about the time to notice its end.
    if (units < MIN_LEARNED_UNITS) return;
    const measured = durationMs / units;
    // The first frame also waits for programs and rows, so the second one replaces it.
    speed.msPerUnit = speed.frames > 1 ? (speed.msPerUnit + measured) / 2 : measured;
    speed.frames += 1;
  }

  private get hasLearnedSpeed(): boolean {
    return this.speed.frames > 0;
  }

  private getUnitsToDraw(renderPlan: FastScatterSubplotRenderPlan): number {
    const scene = this.resolvePointScene(renderPlan);
    return renderPlan.items.reduce((sum, item) => sum + this.planMarks(scene, item, toGlRect(item.deviceRect, this.heightPx)).units, 0);
  }

  private getMarkArea({ look }: { readonly look: Pick<ScatterPointLook, 'pointScale'> }): number {
    return getMarkAreaPx(sampleMarks(this.options.columns, this.points.maxPointSize), look.pointScale);
  }

  /**
   * Draws a slow frame beside the canvas, a part of the rows at once, so that the
   * page stays responsive. The canvas keeps what it shows until the frame is
   * complete. False when the frame is fast enough to draw it at once.
   */
  private drawInParts(renderPlan: FastScatterSubplotRenderPlan): boolean {
    const hasImage = this.images?.matches(renderPlan.items) === true;
    if (this.waitsForImage(renderPlan)) return true;
    this.cancelPartialFrame();
    const isBubble = normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'bubble';
    // Browsers show nothing new until the GPU is done, and may tell too late that it is not. So frames must not pile up.
    const waitMs = this.gestureActive ? 0 : getExpectedMs(this.framesInWork);
    const drawMs = isBubble ? this.getBubblesMs() : waitMs > QUICK_FRAME_MS || this.exceedsFrameBudget ? this.getUnitsMs(this.getUnitsToDraw(renderPlan)) : 0;
    const isSlow = isBubble ? waitMs + drawMs > (this.gestureActive && !hasImage ? MAX_FIRST_IMAGE_MS : SLOW_FRAME_MS) : drawMs > 0 && waitMs + drawMs > SLOW_FRAME_MS;
    // New rows get their picture sooner at once than in parts, also when it first waits for the GPU. A page that is busy with more of them makes images seem slower than they are.
    if (isSlow && !isBubble && this.picture === 'started' && !this.gestureActive && !this.isStreaming &&
      drawMs <= (this.hadToWait ? MAX_WAITED_FRAME_MS : SLOW_FRAME_MS)) {
      if (waitMs === 0) return false;
      this.scheduleDraw();
      return true;
    }
    // Only images have a layer for the selection of a stream.
    if (
      !(isSlow || (!isBubble && this.isStreaming && this.selectedPointCount > 0)) || (this.gestureActive && hasImage) || this.easterEggPlayback !== null
    ) return false;
    const margin = this.gestureActive ? MOVING_MARGIN : 0;
    if (isBubble) {
      // The end of a count would cancel the image again, which then never gets done while the view moves.
      if (this.gestureActive && this.aggregationRun.busy) {
        this.aggregationRun.cancel();
        this.aggregateBuffersDirty = true;
      }
      this.withImages((images) => this.startBubbleImage(renderPlan, images, margin));
    } else this.startImage(renderPlan, margin);
    if (this.images?.building !== true) return false;
    this.partialFrame = { at: performance.now(), columns: this.options.columns, renderPlan, viewport: this.options.viewport };
    this.continueImage();
    return true;
  }

  /** Whether the canvas stays as it is until the image in work is done. */
  private waitsForImage(renderPlan: FastScatterSubplotRenderPlan): boolean {
    if (this.partialFrame === null || this.images?.building !== true) return false;
    // The rows that a stream added in the meantime come with the next frame.
    if (this.isStreaming) return true;
    // A gesture has nothing to move before the first image is there.
    if (!this.gestureActive || this.images.matches(renderPlan.items)) return false;
    this.partialFrame.isOutdated = true;
    return true;
  }

  private cancelPartialFrame(): void {
    if (this.partialFrame === null) return;
    this.partialFrame = null;
    this.canceledFrames += 1;
    this.images?.cancelBuild();
  }

  /** Moves the origin of columns that are too coarse for this view. Many rows take several frames. */
  private sharpenPositions(complete: boolean): void {
    if (!complete && (this.originRun.busy || this.styleRun.busy)) return;
    const moves = this.points.findOriginMoves(this.options.columns, this.options.viewport, { height: this.heightPx, width: this.widthPx });
    if (moves.length === 0) return;
    const work = this.points.moveOrigins(moves);
    if (complete) {
      this.originRun.complete(work);
    } else {
      this.originRun.start(work, () => {
        this.dropImages();
        this.scheduleDraw();
      });
    }
  }

  private draw(complete = false, partialFrame: PartialFrame | null = null): void {
    this.guard(() => this.drawFrame(complete, partialFrame));
  }

  /** `partialFrame` is complete and only has to get onto the canvas. */
  private drawFrame(complete: boolean, partialFrame: PartialFrame | null): void {
    if (
      this.widthCssPx <= 0 ||
      this.heightCssPx <= 0 ||
      this.widthPx <= 0 ||
      this.heightPx <= 0 ||
      this.gl.isContextLost()
    ) {
      return;
    }

    if (this.picture === 'due') this.picture = 'started';
    const startedAt = performance.now();
    const gl = this.gl;
    const pointCount = this.options.columns.x.length;
    const { pixelRatio } = this;
    const { renderPlan, viewport } = partialFrame ?? { renderPlan: this.createRenderPlan(), viewport: this.options.viewport };
    if (complete) this.completeUpload();
    if (this.stylesMissing && this.showsPoints) {
      // The canvas keeps its picture until the points have their look.
      if (!complete) return;
      this.styleRun.complete();
      this.stylesMissing = false;
    }
    if (this.sample !== null && normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points') {
      this.drawSample(renderPlan, this.sample);
      return;
    }
    if (partialFrame === null && !complete) {
      const isGrown = this.growImage(renderPlan);
      if (this.drawImageFrame(renderPlan, startedAt) || (isGrown && this.drawGrownImage(renderPlan, startedAt))) return;
    }
    if (partialFrame === null && !complete && this.keepsPartialFrame) {
      this.partialFrame!.isOutdated = true;
      return;
    }
    const visualizationMode = normalizeFastScatterVisualizationMode(
      this.options.visualizationMode,
    );
    const aggregateMode =
      visualizationMode === 'points' ? null : visualizationMode;
    // The canvas keeps what it shows until the first result is there.
    if (aggregateMode === 'bubble' && partialFrame === null && !complete && !this.isStreaming && this.waitsForImage(renderPlan)) return;
    if (aggregateMode !== null && !this.prepareAggregate(renderPlan, aggregateMode, complete)) return;
    if (aggregateMode !== 'heatmap' && partialFrame === null) {
      if (aggregateMode === null) {
        if (complete && this.stylesDirty) {
          this.cancelPartialFrame();
          this.updateStyles(this.options.columns);
        }
        if (complete) this.styleRun.complete();
        this.sharpenPositions(complete);
      }
      if (complete) this.cancelPartialFrame();
      else if (this.drawInParts(renderPlan)) return;
    }
    this.canceledFrames = 0;
    let drawCalls = 0;
    const previousGpuTiming = this.gpuTimer.poll();

    this.gpuTimer.begin();
    this.clearCanvas();
    const easterEggFrame = this.createEasterEggFrame(renderPlan);
    const easterEggPlotId = easterEggFrame?.item.plotId ?? null;
    const scene = this.resolvePointScene(renderPlan);
    const { densityFullCounts, theme, userOpacityScale, userPointSizeScale } = scene;
    const { end, start } = this.getVisibleRows();
    let visiblePointCount = end - start;
    let aggregateDrawCalls = 0;

    if (partialFrame !== null) {
      this.composeImage(renderPlan);
      drawCalls = renderPlan.subplotCount;
    } else if (aggregateMode === null) {
      drawCalls = this.drawPoints(scene, renderPlan.items, easterEggPlotId);
      if (easterEggFrame !== null) {
        drawCalls += this.drawEasterEgg(easterEggFrame, pixelRatio, theme);
      }
    } else {
      if (aggregateMode === 'bubble') {
        this.images?.cancelBuild();
        const steps = this.drawBubblesInSteps(renderPlan.items, { framebuffer: null, height: this.heightPx }, {
          getUnits: () => Number.POSITIVE_INFINITY, skipPlotId: easterEggPlotId,
        });
        while (steps.next().done !== true) aggregateDrawCalls += 1;
        drawCalls += aggregateDrawCalls;
        if (easterEggFrame !== null) {
          drawCalls += this.drawEasterEgg(easterEggFrame, pixelRatio, theme);
        }
      } else {
        aggregateDrawCalls = this.drawHeatmapAggregates({
          renderPlan,
          skipPlotId: easterEggPlotId,
          theme,
          userOpacityScale,
        });
        drawCalls = aggregateDrawCalls;
        if (easterEggFrame !== null) {
          this.clearEasterEggSubplot(easterEggFrame.item, theme);
          drawCalls += this.drawEasterEgg(easterEggFrame, pixelRatio, theme);
        }
      }
      visiblePointCount =
        this.lastAggregateUploadMetrics?.totalVisiblePointCount ?? pointCount;
    }

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    this.gpuTimer.end();
    this.keepCompleteFrame(renderPlan, viewport, visualizationMode, performance.now() - startedAt, partialFrame !== null ? null : {
      canGrow: aggregateMode === null && densityFullCounts === null && this.selectedPointCount === 0, rowCount: pointCount,
    });
    if (aggregateMode === 'bubble' && partialFrame === null) {
      this.watchFrame(this.getBubblesMs(), (durationMs) => this.learnBubbleSpeed(durationMs));
    } else if (aggregateMode === null && partialFrame === null && this.mostUnits >= MIN_LEARNED_UNITS) {
      const units = this.getUnitsToDraw(renderPlan);
      const { speed } = this;
      // The processor adds up the density.
      if (units >= MIN_LEARNED_UNITS) this.watchFrame(this.getUnitsMs(units), (durationMs) => this.learnSpeed(durationMs, units, speed), densityFullCounts === null ? undefined : startedAt);
    }
    gl.flush();
    this.finishPicture();
    this.options.onViewportRender?.(viewport);
    const cpuDurationMs = performance.now() - startedAt;
    this.lastRenderDrawCalls = drawCalls;
    this.lastRenderSubplotCount = renderPlan.subplotCount;
    const aggregateReady =
      aggregateMode === null || this.lastAggregation?.kind === aggregateMode;

    this.emitMetrics({
      drawCalls,
      durationMs: cpuDurationMs,
      gpuDurationMs: previousGpuTiming?.disjoint ? undefined : previousGpuTiming?.durationMs,
      gpuTimerSupported: this.gpuTimer.supported,
      phase: 'render',
      pointCount,
      aggregateCount:
        aggregateMode === 'bubble' && aggregateReady
          ? this.lastAggregateUploadMetrics?.totalAggregateCount
          : undefined,
      aggregateDrawCalls:
        aggregateMode === null || !aggregateReady ? undefined : aggregateDrawCalls,
      cellCount:
        aggregateMode === 'heatmap' && aggregateReady
          ? this.lastAggregateUploadMetrics?.totalCellCount
          : undefined,
      populatedCellCount:
        aggregateMode === 'heatmap' && aggregateReady
          ? this.lastAggregateUploadMetrics?.totalPopulatedCellCount
          : undefined,
      displayMode: aggregateMode ?? 'points',
      subplotCount: renderPlan.subplotCount,
      uploadBytes:
        aggregateMode === null || !aggregateReady
          ? undefined
          : this.lastAggregateUploadMetrics?.uploadBytes,
      visiblePointCount,
      detail: JSON.stringify({
        aggregate:
          aggregateMode === null
            ? null
            : !aggregateReady
              ? undefined
              : {
                backend: this.aggregationBackend,
                aggregateBuildMs: this.lastAggregateUploadMetrics?.aggregateBuildMs ?? 0,
                aggregateDrawCalls,
                displayMode: aggregateMode,
                totalAggregateCount:
                  this.lastAggregateUploadMetrics?.totalAggregateCount ?? 0,
                totalCellCount: this.lastAggregateUploadMetrics?.totalCellCount ?? 0,
                totalPopulatedCellCount:
                  this.lastAggregateUploadMetrics?.totalPopulatedCellCount ?? 0,
                totalVisiblePointCount:
                  this.lastAggregateUploadMetrics?.totalVisiblePointCount ?? 0,
                uploadBytes: this.lastAggregateUploadMetrics?.uploadBytes ?? 0,
              },
        cpuDurationMs,
        gpuDurationMs: previousGpuTiming?.disjoint
          ? null
          : previousGpuTiming?.durationMs ?? null,
        gpuTimerDisjoint: previousGpuTiming?.disjoint ?? false,
        gpuTimerSupported: this.gpuTimer.supported,
        firstCanvasRenderScheduleMs: this.firstCanvasRenderScheduleMs,
        overview: densityFullCounts === null ? 'points' : 'density',
        plotIds: renderPlan.items.map((item) => item.plotId),
        renderPolicy: {
          alphaScale: 1,
          blendMode: 'src-alpha-one-minus-src-alpha',
          densityPointsPerPixel: visiblePointCount / Math.max(1, renderPlan.plotAreaPx),
          effectivePointSizeScale: userPointSizeScale,
          effectiveOpacityScale: userOpacityScale,
          effectiveRenderingMode: visualizationMode,
          mode: 'normal-alpha',
          pointSizeScale: 1,
          requestedRenderingMode: this.options.renderingMode ?? 'points',
          userOpacityScale,
          userPointSizeScale,
          visualizationMode,
        },
        sharedSourceBuffers: renderPlan.sharedSourceBuffers,
        selectedOverlay: {
          drawCalls:
            (aggregateMode === null || aggregateMode === 'bubble') &&
            this.selectedPointCount > 0
              ? renderPlan.subplotCount
              : 0,
          selectedPointCount: this.selectedPointCount,
        },
        hoverOverlay: {
          drawCalls: 0,
          sourceIndex: this.hoverSourceIndex,
        },
        easterEgg: {
          active: easterEggFrame !== null,
          plotId: easterEggFrame?.item.plotId ?? null,
          pointCount: this.easterEggPoints?.currentX.length ?? 0,
        },
        sharedXRange: renderPlan.items.every(
          (item) => item.sharedXRange === this.options.viewport.x,
        ),
        yRanges: Object.fromEntries(
          renderPlan.items.map((item) => [item.plotId, item.yRange]),
        ),
      }),
    });

    if (this.easterEggPlayback !== null) {
      this.scheduleDraw();
    }
  }

  private drawPoints(
    scene: PointScene,
    items: readonly FastScatterSubplotRenderPlanItem[],
    skipPlotId: string | null,
  ): number {
    // An image in work uses the same textures.
    this.images?.cancelBuild();
    this.updateRows();
    const target = { framebuffer: null, height: this.heightPx };
    let drawCalls = 0;
    const steps = this.drawPointsInSteps(scene, items, target, { getUnits: () => Number.POSITIVE_INFINITY, skipPlotId });
    while (steps.next().done !== true) drawCalls += 1;
    return drawCalls;
  }

  /** The rows that can be in view. Marks reach into the plot from outside. */
  private getVisibleRows(range = this.options.viewport.x, pointSizeScale = normalizeFastScatterPointSizeScale(this.options.pointSizeScale)): { end: number; start: number } {
    const { columns } = this.options;
    const widthCssPx = Math.max(1, ...this.plotRects.map((rect) => rect.widthCssPx));
    const reachCssPx = 2 * this.points.maxPointSize * pointSizeScale + 4;
    const padding = Math.abs(range.max - range.min) * reachCssPx / widthCssPx;
    return getVisibleRows(
      columns.x, { max: Math.max(range.min, range.max) + padding, min: Math.min(range.min, range.max) - padding },
      columns.xOrder === undefined && isScatterXSorted(columns.x),
    );
  }

  private get order(): CoverageOrder {
    return this.points.hasOneColor ? 'any' : isScatterXSorted(this.options.columns.x) ? 'sorted' : 'last-first';
  }

  /** Decides how to draw the rows of a plot, and tells how much work that is. */
  private planMarks(
    scene: PointScene, { plotId, sharedXRange, yKey, yRange }: FastScatterSubplotRenderPlanItem, { height, width }: { readonly height: number; readonly width: number },
    { firstRow = 0, rowCount = Infinity } = {},
  ): RowPlan {
    const { columns } = this.options;
    const visible = this.getVisibleRows(sharedXRange, scene.userPointSizeScale);
    const start = Math.max(visible.start, firstRow);
    const end = Math.max(start, Math.min(visible.end, rowCount));
    const { order } = this;
    const plan = planMarks({
      canCut: () => this.markCuts?.isReady === true, count: end - start, getShown: () => estimateVisibleScatterPoints(columns, yKey, sharedXRange, yRange),
      height, largestPx: this.points.getLargestMarkPx(scene.look), opacity: scene.look.alpha * (this.points.hasOwnColor ? 1 : scene.look.defaultColor[3]),
      order, reachPx: this.points.getMaxRadiusPx(scene.look, false), rowCount: columns.x.length, sample: sampleMarks(columns, this.points.maxPointSize),
      scale: scene.look.pointScale, selectedCount: this.selectedPointCount, width,
    });
    const isDensity = scene.densityFullCounts !== null;
    if (!isDensity && plan.wantedCuts !== null) {
      this.prepareMarkCuts({ isUrgent: true, plotId, sampleStep: plan.wantedCuts.sampleStep * plan.sortedStep, step: plan.sortedStep });
    } else if (!isDensity && plan.mayCut && this.markCuts === null) {
      this.prepareMarkCuts({ isUrgent: false, plotId, sampleStep: 8 * plan.sortedStep, step: plan.sortedStep });
    }
    return { ...plan, end, order, start, units: isDensity ? end - start : plan.drawnUnits + plan.searchedRows * 1.5 };
  }

  /** Until the programs are there, large marks are drawn as a whole. That looks the same, but takes longer. */
  private prepareMarkCuts(options: Parameters<WebglMarkCuts['prepare']>[0]): void {
    // Without a graphics card, marks with corners of their own take much longer than whole ones.
    if (!this.isSoftware && this.getCoverage() !== null) (this.markCuts ??= new WebglMarkCuts(this.gl, this.points)).prepare(options);
  }

  /** Draws all points and pauses after every part of the rows. */
  private *drawPointsInSteps(
    scene: PointScene,
    items: readonly FastScatterSubplotRenderPlanItem[],
    target: ScatterPointTarget,
    { canWait = false, firstRow = 0, getUnits, rowCount = Infinity, skipPlotId = null }: {
      /** Whether other work may come between two steps. */
      canWait?: boolean;
      /** The rows before it are in the target. */
      firstRow?: number;
      getUnits(kind: ImageStep['kind']): number;
      rowCount?: number;
      skipPlotId?: string | null;
    },
  ): Generator<ImageStep, void> {
    const { gl } = this;
    const bindPlot = ({ deviceRect }: FastScatterSubplotRenderPlanItem, isSelected = false) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, isSelected && target.selected ? target.selected : target.framebuffer);
      applyDeviceViewport(gl, target.height, deviceRect);
    };
    // The plots share textures, so they take turns.
    for (const [index, item] of items.entries()) {
      const { deviceRect, plotId, sharedXRange, yRange } = item;
      const rect = toGlRect(deviceRect, target.height);
      const { areaPx, cuts, end, firstMarks, order, share, start, usesCoverage } = this.planMarks(scene, item, rect, { firstRow, rowCount });
      const isSkipped = plotId === skipPlotId;
      if (scene.densityFullCounts !== null && !isSkipped) {
        yield* this.sumDensity(scene, item, index, { end, start }, getUnits, canWait);
        this.toneDensity(scene, item, index, target);
        continue;
      }
      if (firstRow === 0) {
        if (target.selected) {
          bindPlot(item, true);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        bindPlot(item);
        gl.clearColor(...scene.theme.subplotBackgroundColor);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      if (isSkipped || end <= start || deviceRect.widthCssPx <= 0 || deviceRect.heightCssPx <= 0) continue;
      const coverage = usesCoverage ? this.getCoverage() : null;
      const unitsPerRow = getMarkUnits(areaPx);
      const totalRows = this.options.columns.x.length;
      for (const isSelected of this.selectedPointCount > 0 ? [false, true] : [false]) {
        const plot = { isSelected, plotId, xRange: sharedXRange, yRange };
        if (coverage === null) {
          for (let row = start; row < end;) {
            const next = Math.min(end, row + Math.max(MIN_PART_ROWS, Math.floor(getUnits('marks') / unitsPerRow)));
            bindPlot(item, isSelected);
            const count = next - row;
            this.points.draw({ ...plot, count, rect, start: row }, scene.look);
            row = next;
            yield { kind: 'marks', units: count * unitsPerRow };
          }
          continue;
        }
        const levelCount = getCoverageLevels(this.points.getMaxRadiusPx(scene.look, isSelected) * 2 + 2);
        coverage.begin(rect.width, rect.height, levelCount);
        const ownRect = { ...rect, x: 0, y: 0 };
        const usesCuts = cuts !== null && !isSelected;
        const shownShare = isSelected ? share * this.selectedPointCount / totalRows : share;
        const topUnits = usesCuts ? getCutUnits(cuts, areaPx) : getMarkUnits(areaPx * shownShare);
        if (usesCuts) {
          this.markCuts!.begin(cuts);
          const step = getSortedStep(totalRows) * cuts.sampleStep;
          const first = start - start % step;
          const sampledRows = Math.ceil((end - first) / step);
          for (let row = 0; row < sampledRows;) {
            const count = Math.min(sampledRows - row, Math.max(MIN_PART_ROWS, Math.floor(getUnits('marks') / SAMPLED_ROW_UNITS)));
            this.markCuts!.bindImage(cuts);
            this.points.draw({ ...plot, count, cuts: { ...cuts, isImage: true }, rect: ownRect, start: first + row * step, step }, scene.look);
            row += count;
            if (row === sampledRows) this.markCuts!.finish(cuts);
            yield { kind: 'marks', units: count * SAMPLED_ROW_UNITS };
          }
        }
        const phases = iterateCoveragePhases(start, end, {
          firstMarks, getMaxRows: () => MAX_PHASE_ROWS, order: isSelected ? 'any' : order, rowCount: totalRows, share: shownShare,
        });
        let hasLevels = false;
        for (const phase of phases) {
          hasLevels ||= phase.isRefreshed;
          const isCut = usesCuts && phase.isAbove;
          const kind = hasLevels ? 'covered' : isCut ? 'cut' : 'marks';
          const unitsPerMark = hasLevels ? 1 : topUnits;
          for (const { count, isLast, isNext, isRefreshed, start: firstOfPart } of splitCoveragePhase(phase, () => getUnits(kind) / unitsPerMark)) {
            const { levelCount: coveredLevelCount } = coverage.beginPhase({ hidesPixels: true, isAbove: phase.isAbove, isNext, isRefreshed }, this.points.coverageUnit);
            if (isCut) this.markCuts!.bind();
            this.points.draw({
              ...plot, count, coveredLevelCount, ...(isCut && { cuts: { ...cuts, isImage: false } }), rect: ownRect,
              skippedStep: phase.skippedStep, start: firstOfPart, step: phase.step,
            }, scene.look);
            if (isLast) coverage.endPhase();
            else gl.disable(gl.DEPTH_TEST);
            yield { kind, units: count * unitsPerMark + (hasLevels && (isLast || isRefreshed) ? rect.width * rect.height * PHASE_UNITS_PER_PX : 0) };
          }
        }
        bindPlot(item, isSelected);
        coverage.draw(rect.x, rect.y);
      }
    }
  }

  private getCoverage(): WebglCoverage | null {
    if (this.coverage === undefined) this.coverage = WebglCoverage.create(this.gl);
    this.releaseCoverageLater();
    return this.coverage;
  }

  private releaseCoverageLater(): void {
    window.clearTimeout(this.releaseTimer);
    this.releaseTimer = window.setTimeout(() => {
      if (this.images?.building === true) this.releaseCoverageLater();
      else {
        this.coverage?.release();
        this.markCuts?.release();
      }
    }, RELEASE_DELAY_MS);
  }

  /**
   * Adds up the points of each pixel, unless the last sums still fit. The processor is faster than drawing a point for
   * every row where all its cores can help, where there is no graphics card, and where only the selection has changed.
   */
  private *sumDensity(
    scene: PointScene, item: FastScatterSubplotRenderPlanItem, index: number, { end, start }: { readonly end: number; readonly start: number },
    getUnits: (kind: ImageStep['kind']) => number, canWait: boolean,
  ): Generator<ImageStep, void> {
    const layer = this.densityLayer!;
    const { points } = this;
    const { columns } = this.options;
    const { activeMask, x, y: { [item.yKey]: yValues } } = columns;
    const { theme } = scene;
    const [plot, options] = this.createDensityPlot(scene, item, index);
    const cells = layer.getCells(plot, options);
    const tint = points.getTint(scene.look);
    const { commonColor } = points;
    const place = [
      cells.width, cells.height, plot.xRange.min, plot.xRange.max, plot.yRange.min, plot.yRange.max, start, end, x, yValues, activeMask, this.rowsVersion,
    ];
    const colorsKey = [...place, ...tint, theme.colorMixAmount, ...(theme.colorMixColor ?? []), ...(commonColor ?? getColorKeys(columns))];
    const selectedKey = [...place, this.selectedPointCount > 0 && this.selectedBits];
    const needsColors = !layer.hasColors(colorsKey);
    const isQuick = !needsColors || this.isSoftware || (yValues !== undefined && hasThreads([x, yValues]));
    const counter = isQuick ? this.densityCounter ??= createLineCounter() : null;
    const count = (masks: readonly RowMask[], painting: RowPainting | null) =>
      toImageSteps(countDensity(cells, { columns, end, masks: activeMask === undefined ? masks : [activeMask, ...masks], painting, start, yKey: item.yKey }, counter!, canWait), canWait);
    let isKnown = counter !== null;
    if (isKnown && needsColors) {
      const painting = commonColor === null ? getColorPainting(columns) : null;
      const counts = commonColor === null && painting === null ? null : yield* count([], painting);
      isKnown = counts !== null;
      if (isKnown) layer.load(cells, counts, { color: commonColor ?? [1, 1, 1, 1], theme, tint });
    }
    if (isKnown && (needsColors || !layer.hasSelected(selectedKey))) {
      const counts = this.selectedPointCount > 0 ? yield* count([this.selectedBits], null) : null;
      isKnown = counts !== null || this.selectedPointCount === 0;
      if (isKnown) layer.load(cells, counts, null);
    }
    for (let row = start; row < end && !isKnown;) {
      const rowCount = Math.min(getUnits('density'), end - row);
      layer.accumulate(plot, options, { firstRow: row, isFirst: row === start, rowCount });
      row += rowCount;
      yield { kind: 'density', units: rowCount };
    }
    layer.keep(colorsKey, selectedKey);
  }

  private toneDensity(
    scene: PointScene,
    item: FastScatterSubplotRenderPlanItem,
    index: number,
    { framebuffer, height }: ScatterPointTarget,
  ): void {
    const gl = this.gl;
    const [plot, options] = this.createDensityPlot(scene, item, index);
    const radius = this.points.getUsualRadiusPx(scene.look);
    this.densityLayer!.countBlocks(plot, options, radius);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    applyDeviceViewport(gl, height, item.deviceRect);
    gl.clearColor(...scene.theme.subplotBackgroundColor);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.densityLayer!.tone(plot, options, { radius, targetHeight: height });
  }

  private createDensityPlot(
    { densityFullCounts, pixelRatio, theme, userOpacityScale }: PointScene,
    item: FastScatterSubplotRenderPlanItem,
    index: number,
  ): [DensityPlot, DensityOptions] {
    return [{
      deviceRect: item.deviceRect,
      fullCount: densityFullCounts![index]!,
      plotId: item.plotId,
      xRange: item.sharedXRange,
      yRange: item.yRange,
    }, { opacity: userOpacityScale, pixelRatio, points: this.points, theme }];
  }

  private createEasterEggFrame(
    renderPlan: FastScatterSubplotRenderPlan,
  ): EasterEggFrame | null {
    const playback = this.easterEggPlayback;
    if (playback === null) {
      return null;
    }

    const item = renderPlan.items[0];
    if (item === undefined) {
      return null;
    }

    const elapsedMs = performance.now() - playback.startedAt;
    if (elapsedMs >= getFastScatterEasterEggTotalDurationMs(playback)) {
      this.easterEggPlayback = null;
      this.deleteEasterEgg();
      return null;
    }

    return {
      elapsedMs,
      item,
      playback,
    };
  }

  private drawEasterEgg(
    frame: EasterEggFrame,
    pixelRatio: number,
    theme: FastScatterTheme,
  ): number {
    const { color, currentX, currentY, points, size } = this.easterEggPoints ??= createEasterEggPoints(this.gl, frame.playback, theme);
    if (currentX.length === 0) return 0;
    updateFastScatterEasterEggPositions(frame.playback, frame.elapsedMs, currentX, currentY);
    points.setColumns({ color, colorFormat: 'rgba8', ids: [], size, x: currentX, y: { y: currentY } }, [{ plotId: 'y', yKey: 'y' }]);
    applyDeviceViewport(this.gl, this.heightPx, frame.item.deviceRect);
    points.draw({
      count: currentX.length, isSelected: false, plotId: 'y', rect: toGlRect(frame.item.deviceRect, this.heightPx), start: 0,
      xRange: { max: 1, min: 0 }, yRange: { max: 1, min: 0 },
    }, {
      alpha: 1, colorMix: [1, 1, 1, 0], defaultColor: [1, 1, 1, 1], pointScale: pixelRatio, selectedColor: theme.selectedOverlayColor, selectedGrowth: 0,
    });
    // Other programs mix colors that are not multiplied with their opacity.
    this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
    return 1;
  }

  private clearEasterEggSubplot(
    item: FastScatterSubplotRenderPlanItem,
    theme: FastScatterTheme,
  ): void {
    this.gl.clearColor(...theme.subplotBackgroundColor);
    applyDeviceViewport(this.gl, this.heightPx, item.deviceRect);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  /**
   * Counts again if the view or the data changed. Frames show the last counts at
   * their place in the new view until that is done. False without any counts.
   */
  private prepareAggregate(
    renderPlan: FastScatterSubplotRenderPlan, displayMode: 'bubble' | 'heatmap', complete: boolean,
  ): boolean {
    const isShown = this.lastAggregateUploadMetrics?.displayMode === displayMode;
    if (!isShown && !this.aggregationRun.busy) this.aggregateBuffersDirty = true;
    if (this.aggregateBuffersDirty && (complete || !this.aggregationRun.busy)) {
      this.aggregateBuffersDirty = false;
      const external = this.options.aggregation;
      if (external !== undefined || renderPlan.items.length === 0) {
        if (external !== undefined) this.aggregationBackend = 'external';
        this.showAggregation(renderPlan, displayMode, external?.kind === displayMode ? external : null);
        return true;
      }
      this.aggregationBackend = 'typescript';
      const request = defineRows(createFastScatterAggregationRequest({
        displayMode,
        heatmapBinSizePx: this.options.heatmapBinSizePx,
        hoverSourceIndex: null,
        renderPlan,
        selectedSourceIndices: undefined,
        viewport: this.options.viewport,
      }), 'selectedSourceIndices', this.selectedRows);
      const work = this.aggregationProvider.start(this.options.columns, request);
      const aggregation = complete ? this.aggregationRun.complete(work) : this.aggregationRun.start(work, (result) => {
        this.showAggregation(this.createRenderPlan(), displayMode, result);
        this.scheduleDraw();
      }, this.aggregationRun.isSlow ? 0 : undefined);
      if (aggregation !== null) this.showAggregation(renderPlan, displayMode, aggregation);
      else if (!isShown && !(this.hadToWait && this.shownViewport !== undefined)) {
        const preview = createBubblePreview(this.options.columns, request);
        if (preview !== null) {
          this.previewRun.start(preview, (bubbles) => {
            this.showAggregation(this.createRenderPlan(), displayMode, bubbles);
            // Nothing but the picture knows about the preview.
            this.lastAggregation = null;
            this.scheduleDraw();
          }, 0);
        }
      }
    } else if (complete && this.aggregationRun.busy) {
      this.showAggregation(renderPlan, displayMode, this.aggregationRun.complete());
    }
    if (this.aggregateColorsDirty && this.lastAggregation?.kind === displayMode) {
      this.showAggregation(renderPlan, displayMode, this.lastAggregation);
    }
    return this.lastAggregateUploadMetrics?.displayMode === displayMode;
  }

  private showAggregation(
    renderPlan: FastScatterSubplotRenderPlan, displayMode: 'bubble' | 'heatmap', aggregation: FastScatterAggregationSet | null,
  ): void {
    this.previewRun.cancel();
    if (aggregation?.kind !== 'heatmap') this.showHeatmaps([]);
    this.hasNewBubbles = aggregation?.kind === 'bubble';
    // An image in work uses the last ones.
    if (this.hasNewBubbles) this.images?.cancelBuild();
    if (!this.hasNewBubbles) this.showBubbles([]);
    this.aggregateColorsDirty = false;
    this.lastAggregation = aggregation;
    if (aggregation === null || renderPlan.items.length === 0) {
      this.lastAggregateUploadMetrics = {
        aggregateBuildMs: 0,
        aggregateDrawCalls: 0,
        displayMode,
        totalAggregateCount: 0,
        totalCellCount: 0,
        totalPopulatedCellCount: 0,
        totalVisiblePointCount: 0,
        uploadBytes: 0,
      };
      return;
    }

    if (aggregation.kind === 'bubble') {
      const maxCount = getMaxBubbleCount(aggregation.subplots);
      const pointSizeScale = normalizeFastScatterPointSizeScale(this.options.pointSizeScale);
      const uploadBytes = this.showBubbles(aggregation.subplots.map((subplot, index) => {
        const { heightCssPx, widthCssPx } = (renderPlan.items[index] ?? renderPlan.items[0]!).cssRect;
        const { viewport } = this.options;
        return {
          plotId: subplot.plotId,
          radii: getBubbleRadii(maxCount, widthCssPx, heightCssPx, pointSizeScale),
          source: this.aggregationBackend === 'external' ? getAppBubbles(subplot)
            : getBubbleSource(subplot, viewport.x, viewport.yByPlot[subplot.plotId] ?? viewport.x),
          yKey: subplot.yKey,
        };
      }));
      this.lastAggregateUploadMetrics = {
        aggregateBuildMs: aggregation.metrics.aggregateBuildMs,
        aggregateDrawCalls: 0,
        displayMode: 'bubble',
        totalAggregateCount: aggregation.totalAggregateCount,
        totalCellCount: 0,
        totalPopulatedCellCount: 0,
        totalVisiblePointCount: sumBubbleVisiblePointCount(aggregation.subplots),
        uploadBytes,
      };
    } else {
      this.showHeatmaps(aggregation.subplots);
      this.lastAggregateUploadMetrics = {
        aggregateBuildMs: aggregation.metrics.aggregateBuildMs,
        aggregateDrawCalls: 0,
        displayMode: 'heatmap',
        totalAggregateCount: 0,
        totalCellCount: aggregation.totalCellCount,
        totalPopulatedCellCount: aggregation.totalPopulatedCellCount,
        totalVisiblePointCount: sumHeatmapVisiblePointCount(aggregation.subplots),
        uploadBytes: aggregation.totalCellCount * HEATMAP_CELL_BYTES,
      };
    }
  }

  /** Draws all bubbles and pauses after every part of them. */
  private *drawBubblesInSteps(
    items: readonly FastScatterSubplotRenderPlanItem[],
    target: ScatterPointTarget,
    { getUnits, skipPlotId = null }: { getUnits(): number; skipPlotId?: string | null },
  ): Generator<ImageStep, void> {
    const { gl } = this;
    const theme = this.options.theme ?? DEFAULT_THEME;
    for (const item of items) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      applyDeviceViewport(gl, target.height, item.deviceRect);
      gl.clearColor(...theme.subplotBackgroundColor);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const plot = this.bubblePlots.find(({ plotId, yKey }) => plotId === item.plotId && yKey === item.yKey);
      if (plot === undefined || item.plotId === skipPlotId) continue;
      const unitsPerBubble = this.getBubbleUnits(plot);
      for (let first = 0; first < plot.buffers.count;) {
        const count = Math.min(Math.max(MIN_PART_ROWS, Math.floor(getUnits() / unitsPerBubble)), plot.buffers.count - first);
        this.drawBubbles(item, target, plot, first, count);
        first += count;
        yield { kind: 'bubbles', units: count * unitsPerBubble };
      }
    }
  }

  private drawBubbles(
    { deviceRect, sharedXRange, yRange }: FastScatterSubplotRenderPlanItem, target: ScatterPointTarget,
    { buffers, radii }: BubblePlot, first: number, count: number,
  ): void {
    const { bubbleProgram: { program, uniforms }, gl, pixelRatio } = this;
    const theme = this.options.theme ?? DEFAULT_THEME;
    const [red, green, blue, alpha] = theme.bubbleColor ?? BUBBLE_UNIFORM_COLOR_RGBA8;
    const mix = theme.colorMixColor ?? [255, 255, 255];
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    applyDeviceViewport(gl, target.height, deviceRect);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(program);
    gl.uniform4f(uniforms.color, red / 255, green / 255, blue / 255, alpha / 255);
    gl.uniform4f(uniforms.hoverOverlayColor, ...getHoverOverlayColor(theme));
    gl.uniform1f(uniforms.opacityScale, normalizeFastScatterOpacityScale(this.options.opacityScale));
    gl.uniform4f(uniforms.selectedOverlayColor, ...theme.selectedOverlayColor);
    gl.uniform1f(uniforms.themeAlphaScaleMultiplier, theme.alphaScaleMultiplier ?? 1);
    gl.uniform1f(uniforms.themeColorMixAmount, theme.colorMixAmount ?? 0);
    gl.uniform3f(uniforms.themeColorMixColor, mix[0] / 255, mix[1] / 255, mix[2] / 255);
    gl.uniform2f(uniforms.xRange, sharedXRange.min - buffers.origin.x, sharedXRange.max - buffers.origin.x);
    gl.uniform2f(uniforms.yRange, yRange.min - buffers.origin.y, yRange.max - buffers.origin.y);
    gl.uniform4f(uniforms.radii, radii.single * pixelRatio, radii.perRow * pixelRatio, radii.max * pixelRatio, isAllBubbles(buffers.source) ? 1 : 0);
    gl.uniform2f(uniforms.viewportSizePx, deviceRect.widthCssPx, deviceRect.heightCssPx);
    const { records } = buffers;
    if (records instanceof WebglRecords) {
      gl.uniform1i(uniforms.bubbles, 0);
      records.bind(0);
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES, first * 6, count * 6);
      return;
    }
    gl.bindVertexArray(this.bubbleArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, records);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, first * BUBBLE_INSTANCE_BYTES);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
  }

  private drawHeatmapAggregates({
    renderPlan,
    skipPlotId,
    theme,
    userOpacityScale,
  }: {
    renderPlan: FastScatterSubplotRenderPlan;
    skipPlotId?: string | null;
    theme: FastScatterTheme;
    userOpacityScale: number;
  }): number {
    const gl = this.gl;
    const { program, uniforms } = this.heatmapProgram;
    let drawCalls = 0;

    gl.useProgram(program);
    gl.bindVertexArray(null);
    gl.uniform1i(uniforms.cells, 0);
    gl.uniform4f(uniforms.borderColor, ...getHeatmapBorderColor(theme));
    gl.uniform4f(uniforms.hoverOverlayColor, ...getHoverOverlayColor(theme));
    gl.uniform1f(uniforms.opacityScale, userOpacityScale);
    gl.uniform4f(uniforms.selectedOverlayColor, ...theme.selectedOverlayColor);

    for (const item of renderPlan.items) {
      if (item.plotId === skipPlotId) {
        continue;
      }
      const heatmap = this.heatmaps.find(({ subplot }) => subplot.plotId === item.plotId && subplot.yKey === item.yKey);
      if (heatmap === undefined) {
        continue;
      }

      const { xBinCount, xBinSize, xRange, yBinCount, yBinSize, yRange } = heatmap.subplot;
      const { height, width, x: left, y: bottom } = toGlRect(item.deviceRect, this.heightPx);
      const view = this.options.viewport.x;
      const xCells = (view.max - view.min) / xBinSize / width;
      const yCells = (item.yRange.max - item.yRange.min) / yBinSize / height;
      applyDeviceViewport(gl, this.heightPx, item.deviceRect);
      gl.clearColor(...theme.subplotBackgroundColor);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uniforms.borderAlpha, heatmap.borderAlpha);
      gl.uniform2f(uniforms.cellSizePx, heatmap.cellWidthPx, heatmap.cellHeightPx);
      gl.uniform4f(
        uniforms.grid, (view.min - xRange.min) / xBinSize - left * xCells, (item.yRange.min - yRange.min) / yBinSize - bottom * yCells, xCells, yCells,
      );
      gl.uniform2i(uniforms.gridSize, xBinCount, yBinCount);
      heatmap.cells.bind(0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      drawCalls += 1;
    }

    if (this.lastAggregateUploadMetrics !== null) {
      this.lastAggregateUploadMetrics = {
        ...this.lastAggregateUploadMetrics,
        aggregateDrawCalls: drawCalls,
      };
    }

    return drawCalls;
  }

  /** Uploads only bubbles that are not on the GPU yet. */
  private showBubbles(plots: readonly (Omit<BubblePlot, 'buffers'> & { readonly source: BubbleSource })[]): number {
    const previous = this.bubbleBuffers;
    let uploadBytes = 0;
    this.bubbleBuffers = [];
    this.bubblePlots = plots.map(({ source, ...plot }) => {
      let buffers = [...previous, ...this.bubbleBuffers].find((candidate) => candidate.source === source);
      if (buffers === undefined) {
        buffers = this.createBubbleBuffers(source);
        uploadBytes += buffers.count * BUBBLE_INSTANCE_BYTES;
      }
      if (!this.bubbleBuffers.includes(buffers)) this.bubbleBuffers.push(buffers);
      return { ...plot, buffers };
    });
    for (const buffers of previous) {
      if (this.bubbleBuffers.includes(buffers)) continue;
      if (buffers.records instanceof WebglRecords) buffers.records.dispose();
      else this.gl.deleteBuffer(buffers.records);
    }
    return uploadBytes;
  }

  private createBubbleBuffers(source: BubbleSource): BubbleBuffers {
    const { gl } = this;
    const { data, origin } = takeBubbleInstances(source);
    const records = this.isSoftware ? new WebglRecords(gl, 'Scatter bubbles') : gl.createBuffer();
    if (records instanceof WebglRecords) records.write(data);
    else {
      gl.bindBuffer(gl.ARRAY_BUFFER, records);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }
    return { count: source.aggregateCount, origin, records, source };
  }

  private showHeatmaps(subplots: readonly FastScatterHeatmapSubplotAggregation[]): void {
    const theme = this.options.theme ?? DEFAULT_THEME;
    const palette = normalizeFastScatterHeatmapPalette(this.options.heatmapPalette);
    const unused = this.heatmaps.map(({ cells }) => cells);
    this.heatmaps = subplots.map((subplot) => {
      const cells = unused.shift() ?? new WebglRecords(this.gl, 'Heat map cells');
      cells.write(createHeatmapCells(subplot, theme, palette));
      const cellWidthPx = subplot.plotWidthPx / Math.max(1, subplot.xBinCount);
      const cellHeightPx = subplot.plotHeightPx / Math.max(1, subplot.yBinCount);
      return { borderAlpha: resolveFastScatterHeatmapBorderAlpha(cellWidthPx, cellHeightPx, theme), cellHeightPx, cellWidthPx, cells, subplot };
    });
    for (const cells of unused) cells.dispose();
  }

  private deleteAggregateBuffers(): void {
    this.showBubbles([]);
    this.showHeatmaps([]);
    this.lastAggregation = null;
    this.lastAggregateUploadMetrics = null;
  }

  private deleteEasterEgg(): void {
    this.easterEggPoints?.points.dispose();
    this.easterEggPoints = null;
  }

  private updateSelection(): void {
    this.selectionDirty = false;
    const startedAt = performance.now();
    const { columns } = this.options;
    const pointCount = columns.x.length;
    const show = (selection: SelectionBits) => this.showSelection(selection, columns, startedAt);
    // Selected rows can arrive later. The adapter of a stream keeps IDs equal to rows.
    const capacity = Math.max(this.streamCapacity, pointCount);
    const known = getKnownBits(this.selectedRows, columns, capacity);
    if (known !== null) {
      this.selectionRun.cancel();
      show(known);
      return;
    }
    const work = capacity > pointCount
      ? createSelectionBitsInSteps(listRows(this.selectedRows), pointCount, columns.sourceIndex, undefined, capacity)
      : this.aggregationProvider.findSelectedRows(this.selectedRows, columns);
    // Heat maps and bubbles show the selection in their counts, which look for the same rows.
    const selection = normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points'
      ? this.selectionRun.complete(work)
      : this.selectionRun.start(work, show);
    if (selection !== null) show(selection);
  }

  private showSelection(
    { bitset, count }: SelectionBits, { activeMask, x: { length: pointCount } }: FastScatterPointColumns, startedAt: number,
  ): void {
    this.selectedBits = bitset;
    this.selectedPointCount = count > 0 && activeMask !== undefined ? countCommonBits(bitset, activeMask) : count;
    this.points.setSelected(bitset.length > 0 ? bitset : undefined);
    this.emitMetrics({
      durationMs: performance.now() - startedAt,
      phase: 'selection',
      pointCount,
      selectedPointCount: this.selectedPointCount,
      detail: JSON.stringify({ operation: 'selected-mask-overlay', uploadBytes: bitset.byteLength }),
    });
  }

  private updateHoverSourceIndex(hoverSourceIndex: number | null | undefined): void {
    const startedAt = performance.now();
    this.hoverSourceIndex = normalizeHoverSourceIndex(
      hoverSourceIndex,
      this.options.columns,
    );
    this.emitMetrics({
      drawCalls: this.lastRenderDrawCalls,
      durationMs: performance.now() - startedAt,
      phase: 'hover',
      pointCount: this.options.columns.x.length,
      subplotCount: this.lastRenderSubplotCount,
      detail: JSON.stringify({
        operation: 'hover-source-index-overlay',
        sourceIndex: this.hoverSourceIndex,
        uploadBytes: 0,
        webglDrawCalls: 0,
      }),
    });
  }

  private emitMetrics(metrics: Omit<FastScatterMetricsEvent, 'at'>): void {
    const event = { at: performance.now(), ...metrics };
    if (this.heldMetrics === null) this.options.onMetrics?.(event);
    else this.heldMetrics.push(event);
  }
}

/** Whether an application has filled arrays of a client view again, which has other objects for the same memory then. More rows of a stream have that too. */
function hasRenewedValues({ x, y }: FastScatterPointColumns, next: FastScatterPointColumns): boolean {
  const before = [x, ...Object.values(y)];
  return [next.x, ...Object.values(next.y)].some((after) => !before.includes(after) && before.some((values) =>
    ArrayBuffer.isView(values) && ArrayBuffer.isView(after) && values.buffer === after.buffer && !continues(after, values)));
}

export function normalizeFastScatterPointSizeScale(
  value: number | undefined,
): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 1;
  }

  return Math.min(MAX_POINT_SIZE_SCALE, Math.max(MIN_POINT_SIZE_SCALE, value));
}

export function normalizeFastScatterOpacityScale(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 1;
  }

  return Math.min(MAX_OPACITY_SCALE, Math.max(MIN_OPACITY_SCALE, value));
}

export function normalizeFastScatterVisualizationMode(
  value: FastScatterVisualizationMode | undefined,
): FastScatterVisualizationMode {
  return value === 'bubble' || value === 'heatmap' ? value : 'points';
}

export function normalizeFastScatterHeatmapBinSizePx(
  value: number | undefined,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_HEATMAP_BIN_SIZE_PX;
  }

  return Math.max(1, Math.floor(value));
}

export function normalizeFastScatterHeatmapPalette(
  value: FastScatterHeatmapPalette | undefined,
): FastScatterHeatmapPalette {
  return value === 'viridis' || value === 'magma' || value === 'turbo'
    ? value
    : 'mono';
}

export function createFastScatterAggregationRequest({
  displayMode,
  heatmapBinSizePx,
  hoverSourceIndex,
  renderPlan,
  selectedSourceIndices,
  viewport,
}: {
  displayMode: 'bubble' | 'heatmap';
  heatmapBinSizePx: number | undefined;
  hoverSourceIndex: number | null;
  renderPlan: FastScatterSubplotRenderPlan;
  selectedSourceIndices: Uint32Array | undefined;
  viewport: FastScatterControllerOptions['viewport'];
}): FastScatterAggregationRequest {
  const subplots = renderPlan.items.map((item) => ({
    plotHeightPx: item.cssRect.heightCssPx,
    plotId: item.plotId,
    plotWidthPx: item.cssRect.widthCssPx,
    yKey: item.yKey,
    yRange: item.yRange,
  }));

  if (displayMode === 'bubble') {
    return {
      hoverSourceIndex,
      mode: 'bubble',
      selectedSourceIndices,
      subplots,
      xRange: viewport.x,
    };
  }

  return {
    heatBinPx: normalizeFastScatterHeatmapBinSizePx(heatmapBinSizePx),
    hoverSourceIndex,
    mode: 'heatmap',
    selectedSourceIndices,
    subplots,
    xRange: viewport.x,
  };
}

function normalizeEasterEggColor(
  color: readonly [number, number, number, number] | undefined,
  theme?: FastScatterTheme,
): readonly [number, number, number, number] {
  const fallback = theme?.defaultPointColor ?? DEFAULT_EASTER_EGG_COLOR_RGBA8;
  return [
    normalizeRgba8Channel(color?.[0] ?? fallback[0]),
    normalizeRgba8Channel(color?.[1] ?? fallback[1]),
    normalizeRgba8Channel(color?.[2] ?? fallback[2]),
    normalizeRgba8Channel(color?.[3] ?? fallback[3]),
  ];
}

function normalizeRgba8Channel(value: number): number {
  if (!Number.isFinite(value)) {
    return 255;
  }
  return Math.max(0, Math.min(255, Math.round(value)));
}

function normalizeBubbleMaxCount(
  value: number | undefined,
  counts: Uint32Array,
): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.max(1, Math.floor(value));
  }

  return getMaxBubbleCount([{ counts }]);
}

export function createFastScatterBubbleRadiusPx(
  counts: Uint32Array,
  plotWidthPx: number,
  plotHeightPx: number,
  pointSizeScale = 1,
  options: {
    maxCount?: number;
  } = {},
): Float32Array {
  const radii = new Float32Array(counts.length);
  if (counts.length === 0) {
    return radii;
  }

  const { perRow, single } = getBubbleRadii(
    normalizeBubbleMaxCount(options.maxCount, counts), plotWidthPx, plotHeightPx,
    normalizeFastScatterPointSizeScale(pointSizeScale),
  );
  for (let index = 0; index < counts.length; index += 1) {
    const count = counts[index]!;
    radii[index] = count === 0 ? 0 : single + perRow * (count - 1);
  }
  return radii;
}

export function resolveFastScatterHeatmapBorderAlpha(
  cellWidthPx: number,
  cellHeightPx: number,
  theme: FastScatterTheme = DEFAULT_THEME,
): number {
  if (Math.min(cellWidthPx, cellHeightPx) < HEATMAP_BORDER_MIN_BIN_PX) {
    return 0;
  }

  return isDarkTheme(theme)
    ? HEATMAP_DARK_BORDER_ALPHA
    : HEATMAP_LIGHT_BORDER_ALPHA;
}

export function createFastScatterHeatmapColors(
  counts: Uint32Array,
  populatedCellIndices: readonly number[],
  theme: FastScatterTheme = DEFAULT_THEME,
  palette: FastScatterHeatmapPalette = 'mono',
): Uint8Array {
  const colors = new Uint8Array(populatedCellIndices.length * 4);
  if (populatedCellIndices.length === 0) {
    return colors;
  }

  let maxCount = 0;
  for (const index of populatedCellIndices) {
    maxCount = Math.max(maxCount, counts[index] ?? 0);
  }

  const normalizedPalette = normalizeFastScatterHeatmapPalette(palette);
  const baseRgb = theme.defaultPointColor;
  const backgroundRgb = theme.subplotBackgroundColor;

  for (let outputIndex = 0; outputIndex < populatedCellIndices.length; outputIndex += 1) {
    const cellIndex = populatedCellIndices[outputIndex] ?? 0;
    const count = counts[cellIndex] ?? 0;
    const intensity =
      maxCount <= 0 ? 0 : Math.sqrt(count / Math.max(1, maxCount));
    const rgbMix = 0.2 + intensity * 0.8;
    const alpha = 48 + intensity * 176;
    const offset = outputIndex * 4;
    const [red, green, blue] =
      normalizedPalette === 'mono'
        ? [
            backgroundRgb[0] * (1 - rgbMix) + baseRgb[0] * rgbMix,
            backgroundRgb[1] * (1 - rgbMix) + baseRgb[1] * rgbMix,
            backgroundRgb[2] * (1 - rgbMix) + baseRgb[2] * rgbMix,
          ]
        : interpolateHeatmapPalette(normalizedPalette, intensity);
    colors[offset] = Math.round(red);
    colors[offset + 1] = Math.round(green);
    colors[offset + 2] = Math.round(blue);
    colors[offset + 3] = Math.round(alpha);
  }

  return colors;
}

function interpolateHeatmapPalette(
  palette: Exclude<FastScatterHeatmapPalette, 'mono'>,
  value: number,
): readonly [number, number, number] {
  const stops = HEATMAP_PALETTES[palette];
  const scaled = clampUnitFraction(value) * (stops.length - 1);
  const lowerIndex = Math.floor(scaled);
  const upperIndex = Math.min(stops.length - 1, lowerIndex + 1);
  const fraction = scaled - lowerIndex;
  const lower = stops[lowerIndex]!;
  const upper = stops[upperIndex]!;

  return [
    lower[0] + (upper[0] - lower[0]) * fraction,
    lower[1] + (upper[1] - lower[1]) * fraction,
    lower[2] + (upper[2] - lower[2]) * fraction,
  ];
}

export function buildFastScatterSelectedMask(
  mask: Uint8Array,
  selectedSourceIndices: Uint32Array,
  pointCount: number,
): FastScatterSelectedMaskBuildResult {
  mask.fill(0);
  let selectedPointCount = 0;

  for (const sourceIndex of selectedSourceIndices) {
    if (sourceIndex < pointCount && mask[sourceIndex] === 0) {
      mask[sourceIndex] = 255;
      selectedPointCount += 1;
    }
  }

  return { selectedPointCount };
}

export function createFastScatterSubplotRenderPlan({
  pixelRatio,
  plotBuffers,
  plotRects,
  viewport,
}: {
  pixelRatio: number;
  plotBuffers: readonly PlotColumn[];
  plotRects: readonly FastScatterPlotRect[];
  viewport: FastScatterControllerOptions['viewport'];
}): FastScatterSubplotRenderPlan {
  const items: FastScatterSubplotRenderPlanItem[] = [];
  let plotAreaPx = 0;

  for (const [plotIndex, plotBuffer] of plotBuffers.entries()) {
    const cssRect = plotRects[plotIndex];
    const yRange = viewport.yByPlot[plotBuffer.plotId];

    if (cssRect === undefined || yRange === undefined) {
      continue;
    }

    items.push({
      bufferIndex: plotIndex,
      cssRect,
      deviceRect: rectToDevicePixels(cssRect, pixelRatio),
      plotId: plotBuffer.plotId,
      sharedXRange: viewport.x,
      yKey: plotBuffer.yKey,
      yRange,
    });
    plotAreaPx +=
      Math.max(0, Math.floor(cssRect.widthCssPx * pixelRatio)) *
      Math.max(0, Math.floor(cssRect.heightCssPx * pixelRatio));
  }

  return {
    items,
    plotAreaPx,
    sharedSourceBuffers: true,
    subplotCount: items.length,
  };
}

function applyDeviceViewport(
  gl: WebGL2RenderingContext,
  canvasHeight: number,
  deviceRect: FastScatterPlotRect,
): void {
  const y = Math.max(0, canvasHeight - deviceRect.yCssPx - deviceRect.heightCssPx);
  gl.viewport(
    deviceRect.xCssPx,
    y,
    deviceRect.widthCssPx,
    deviceRect.heightCssPx,
  );
  gl.scissor(
    deviceRect.xCssPx,
    y,
    deviceRect.widthCssPx,
    deviceRect.heightCssPx,
  );
}

function clampUnitFraction(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(1, value));
}

function collectPopulatedHeatmapCellIndices(
  aggregation: FastScatterHeatmapAggregationSet['subplots'][number],
): number[] {
  const indices: number[] = [];
  for (let index = 0; index < aggregation.cellCount; index += 1) {
    if ((aggregation.counts[index] ?? 0) > 0) {
      indices.push(index);
    }
  }

  return indices;
}

/** Four numbers per cell for the heat map shader. Cells without rows have no opacity. */
function createHeatmapCells(
  subplot: FastScatterHeatmapSubplotAggregation, theme: FastScatterTheme, palette: FastScatterHeatmapPalette,
): Float32Array {
  const { cellCount, counts, hovered, selectedCounts } = subplot;
  const populated = collectPopulatedHeatmapCellIndices(subplot);
  const colors = createFastScatterHeatmapColors(counts, populated, theme, palette);
  const cells = new Float32Array(cellCount * HEATMAP_CELL_BYTES / Float32Array.BYTES_PER_ELEMENT);
  populated.forEach((cell, index) => {
    const color = index * 4;
    const offset = cell * 4;
    cells[offset] = colors[color]! << 16 | colors[color + 1]! << 8 | colors[color + 2]!;
    cells[offset + 1] = colors[color + 3]! / 255;
    cells[offset + 2] = clampUnitFraction((selectedCounts[cell] ?? 0) / Math.max(1, counts[cell] ?? 0));
    cells[offset + 3] = hovered[cell] ?? 0;
  });
  return cells;
}

export function getHoverOverlayColor(
  theme: FastScatterTheme,
): readonly [number, number, number, number] {
  return isDarkTheme(theme) ? HOVER_OVERLAY_COLOR_DARK : HOVER_OVERLAY_COLOR_LIGHT;
}

export function getHeatmapBorderColor(
  theme: FastScatterTheme,
): readonly [number, number, number, number] {
  return isDarkTheme(theme)
    ? [1, 1, 1, 1]
    : [0.08, 0.12, 0.18, 1];
}

function isDarkTheme(theme: FastScatterTheme): boolean {
  const background = theme.backgroundColor;
  const luminance =
    0.2126 * background[0] + 0.7152 * background[1] + 0.0722 * background[2];

  return luminance < 0.5;
}

function sumBubbleVisiblePointCount(
  subplots: readonly FastScatterBubbleAggregationSet['subplots'][number][],
): number {
  let total = 0;
  for (const subplot of subplots) {
    for (let index = 0; index < subplot.counts.length; index += 1) total += subplot.counts[index]!;
  }

  return total;
}

function sumHeatmapVisiblePointCount(
  subplots: readonly FastScatterHeatmapAggregationSet['subplots'][number][],
): number {
  let total = 0;
  for (const subplot of subplots) {
    for (let index = 0; index < subplot.counts.length; index += 1) total += subplot.counts[index]!;
  }

  return total;
}

function countCommonBits(a: Uint32Array, b: Uint32Array): number {
  let count = 0;
  for (let index = 0; index < a.length; index += 1) {
    let word = a[index]! & (b[index] ?? 0);
    word -= (word >>> 1) & 0x5555_5555;
    word = (word & 0x3333_3333) + ((word >>> 2) & 0x3333_3333);
    count += Math.imul((word + (word >>> 4)) & 0x0f0f_0f0f, 0x0101_0101) >>> 24;
  }
  return count;
}

function createEasterEggPoints(gl: WebGL2RenderingContext, { layout, options }: FastScatterEasterEggPlayback, theme: FastScatterTheme): EasterEggPoints {
  const count = layout.points.length;
  return {
    color: createFastScatterEasterEggColorArray(layout, options.color === undefined ? undefined : normalizeEasterEggColor(options.color, theme)),
    currentX: new Float32Array(count),
    currentY: new Float32Array(count),
    points: new ScatterWebglPoints(gl),
    size: new Float32Array(count).fill(options.pointSizePx),
  };
}

function normalizeDevicePixelRatio(devicePixelRatio: number): number {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) {
    return 1;
  }

  return Math.min(4, devicePixelRatio);
}

