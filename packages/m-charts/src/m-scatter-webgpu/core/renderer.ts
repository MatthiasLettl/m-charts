import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { getSelectedPointSize } from '../../m-scatter/core/alphaPolicy.js';
import { getHeatmapBorderColor, getHoverOverlayColor } from '../../m-scatter/core/renderer.js';
import { scatterColumnOrigin, scatterPlotOrigin } from '../../m-scatter/core/transforms.js';
import {
  createFastScatterHeatmapColors,
  createFastScatterLayout,
  normalizeFastScatterOpacityScale,
  normalizeFastScatterHeatmapPalette,
  normalizeFastScatterPointSizeScale,
  normalizeFastScatterVisualizationMode,
  rectToDevicePixels,
  resolveFastScatterHeatmapBorderAlpha,
  type FastScatterAggregationRequest,
  type FastScatterAggregationSet,
  type FastScatterHeatmapSubplotAggregation,
  type FastScatterControllerOptions,
  type FastScatterClientViewEvaluation,
  type FastScatterDataDomain,
  type FastScatterEasterEggPlaybackOptions,
  type FastScatterMetricsEvent,
  type FastScatterPlotSpec,
  type FastScatterPointColumns,
  type FastScatterPlotRect,
  type FastScatterRange,
  type FastScatterTheme,
  type FastScatterViewport,
} from '../../m-scatter/core/index.js';
import {
  createFastScatterEasterEggColorArray,
  createFastScatterEasterEggPlayback,
  getFastScatterEasterEggTotalDurationMs,
  updateFastScatterEasterEggPositions,
  type FastScatterEasterEggPlayback,
} from '../../m-scatter/core/easterEgg.js';
import type {
  FastScatterRendererLike,
  FastScatterRendererViewportUpdateContext,
} from '../../m-scatter/engine/index.js';
import type { FastScatterRendererAppendOptions } from '../../m-scatter/engine/types.js';
import { createDeviceRestart } from '../../plot-engine-webgpu/core/deviceRestart.js';
import { WebgpuTimestampProfiler, type WebgpuTimestampFrame } from '../../plot-engine-webgpu/core/timestampProfiler.js';
import { readWebgpuGpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { leaseWebgpuContext, type LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { createLargeBuffer, markAll, paceUploads, writeData, writeWords } from '../../plot-engine-webgpu/core/upload.js';
import { isPreviewRowMask } from '../../client-data-view/core/rowMask.js';
import { createCoveragePhases, createScatteredPhases, createSortedPhases, getSortedStep, splitCoveragePhase, type CoverageWordPhase } from '../../plot-engine/core/coverage.js';
import { getCutUnits, getMarkUnits, getMixingDelayMs, planMarks, SAMPLED_ROW_UNITS } from '../../m-scatter/core/markPlan.js';
import { getScatterPipelines, type ScatterPipelines } from './pipelines.js';
import {
  encodeFastScatterWebgpuRange,
  encodeFastScatterWebgpuValue,
} from './packing.js';
import { getCompactBytes, getCompactEncoding, isCompact, type CompactColumn } from './compactColumn.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { OwnArrays } from '../../plot-engine/core/ownArrays.js';
import { createPauses } from '../../plot-engine/core/pauses.js';
import {
  scatterGpuSelections,
  type ScatterGpuSelectionRequest, type ScatterGpuSelectionResult,
} from '../../m-scatter/core/asyncSelection.js';
import { estimateVisibleScatterPoints, resolveScatterDensityOverview } from '../../m-scatter/core/densityOverview.js';
import { getStreamPreviewMs, ScatterAggregationProvider, type ScatterAggregationHelp } from '../../m-scatter/core/aggregationProvider.js';
import { createScatterSample } from '../../m-scatter/core/scatterSample.js';
import { createBubblePreview } from '../../m-scatter/core/bubblePreview.js';
import { defineRows, extendWithRows, getRows, getRowsCount, listRows } from '../../client-data-view/core/rowList.js';
import { createRowPainter, createRowRunner, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { findOwnSource, findRowNumbers } from '../../plot-engine/core/rowNumbers.js';
import { runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { WorkRun } from '../../plot-engine/core/workRun.js';
import { findOriginMoves, type OriginMove, type OriginUser } from '../../m-scatter/core/nearOrigin.js';
import { isCachedViewNear, isCachedViewOutdated, locateInImage } from '../../m-scatter/core/cachedView.js';
import { getVisibleRows } from '../../m-scatter/core/visibleRows.js';
import { createSelectionBits, createSelectionBitsInSteps, getKnownBits, type SelectionBits } from '../../m-scatter/core/selectionBits.js';
import { checkScatterXOrder, isScatterXSorted } from '../../m-scatter/core/xOrder.js';
import {
  BUBBLE_INSTANCE_BYTES, takeBubbleInstances, getAppBubbles, getBubbleRadii, getBubbleSource, getMaxBubbleCount, isAllBubbles, type BubbleSource,
} from '../../m-scatter/core/bubbleLayer.js';
import { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, MAX_LIVE_BUBBLES } from '../../m-scatter/core/bubbles.js';
import { ScatterDensityLayer, type ScatterDensityPlot } from './densityLayer.js';
import { createScatterPointGroup, ScatterPointLayer, type ScatterPointBuffers } from './pointLayer.js';
import { BubbleGpuMemory, countBubblesWithGpu } from './bubbleCounter.js';
import { CountSpeed } from './countSpeed.js';
import { countHeatmapWithGpu, findCellRowsWithGpu } from './heatmapCounter.js';
import { heatmapRowFinders, replaceHeatmapArrays } from '../../m-scatter/core/heatmap.js';
import { findRepeatedRowsWithGpu } from './repeatedRows.js';
import { selectScatterRowsWithGpu } from './gpuSelection.js';
import { ScatterPointStyles } from './pointStyles.js';
import { addWork, NO_WORK, usualSpeed, WorkSpeed, type Work } from './workSpeed.js';
import { hasOwnColors, hasOwnForms } from '../../m-scatter/core/pointStyles.js';
import { getStylePainting, hasSameStyles } from '../../xy-plot/core/styleColumns.js';
import type {
  FastScatterWebgpuAggregationBackend,
  FastScatterWebgpuDiagnostics,
  FastScatterWebgpuPackedStyles,
  FastScatterWebgpuRendererOptions,
} from './types.js';

interface EncodedColumn {
  buffer: GPUBuffer;
  byteLength: number;
  encoding: ColumnEncoding;
  awaitingValues?: boolean;
  /** Set while the buffer belongs to a shared device's column cache. */
  release?: () => void;
  reused?: boolean;
  storageMode: 0 | 1 | 2;
  /** The array that the buffer holds, unset for generated values. */
  values?: ArrayLike<number>;
}

interface ColumnEncoding {
  offset: number;
  scale: number;
}

interface PlotResources {
  bindGroup: GPUBindGroup;
  compositeBindGroup: GPUBindGroup;
  compositeUniformBuffer: GPUBuffer;
  plotId: string;
  selectedBindGroup: GPUBindGroup;
  selectedUniformBuffer: GPUBuffer;
  readonly speed: WorkSpeed;
  uniformBuffer: GPUBuffer;
  y: EncodedColumn;
  sourceY: EncodedColumn;
  yKey: string;
}

interface ColumnUser extends OriginUser<EncodedColumn> {
  /** Unset for X. */
  readonly plot: PlotResources | undefined;
}

type ColumnMove = OriginMove<EncodedColumn, ColumnUser>;

interface GpuResources extends ScatterPipelines {
  cacheHeight: number;
  cacheTexture: GPUTexture;
  cacheView: GPUTextureView;
  cacheWidth: number;
  /** Created with the first frame that shows counts. */
  densityLayer: ScatterDensityLayer | null;
  /** Created with the first frame that has many rows. */
  pointLayer: ScatterPointLayer | null;
  identitySourceOrder: boolean;
  inverseSourceIndex?: Uint32Array;
  plots: PlotResources[];
  pointCapacity: number;
  selectedBuffer: GPUBuffer;
  selectedCapacity: number;
  selectedCount: number;
  selectedDense: boolean;
  /** The styles to draw: of the source, or as a client view computes them. */
  styles: ScatterPointStyles;
  sourceStyles: ScatterPointStyles;
  /** Whether `sourceStyles` are still to come, since heat maps and bubbles do not show them. */
  lacksStyles: boolean;
  uploadBytes: number;
  workTexture: GPUTexture;
  workView: GPUTextureView;
  x: EncodedColumn;
  sourceX: EncodedColumn;
  xIndexedMode: 0 | 1 | 2;
  xSorted: boolean;
  /** Columns of the client view, and of plots that need another origin than others with their column. */
  clientViewBuffers: Set<GPUBuffer>;
  clientViewAppliedEvaluation: FastScatterClientViewEvaluation | null;
  /** The one that `styles` belong to. Heat maps and bubbles do not show them, so they can be older. */
  styledEvaluation: FastScatterClientViewEvaluation | null;
  /** Whether `visibleBuffer` marks all of them. */
  showsAllRows: boolean;
  visibleBuffer: GPUBuffer;
  visibleBufferBytes: number;
}

interface AggregatePlotResources {
  readonly bindGroup: GPUBindGroup;
  /** Cells: their size. Bubbles: the radius with one row, and of every further row. */
  readonly cellHeightPx: number;
  readonly cellWidthPx: number;
  readonly instances: AggregateInstances;
  /** Bubbles never get larger than that. */
  readonly maxRadiusPx: number;
  readonly plotId: string;
  readonly uniformBuffer: GPUBuffer;
  readonly yKey: string;
}

interface AggregateInstances {
  readonly buffer: GPUBuffer;
  readonly count: number;
  readonly origin: { readonly x: number; readonly y: number };
  /** The bubbles in the buffer. */
  readonly source?: BubbleSource;
}

interface EasterEggResources {
  bindGroup: GPUBindGroup;
  buffer: GPUBuffer;
  currentX: Float32Array;
  currentY: Float32Array;
  instanceData: ArrayBuffer;
  pointCount: number;
  uniformBuffer: GPUBuffer;
}

interface EasterEggFrame {
  elapsedMs: number;
  playback: FastScatterEasterEggPlayback;
  plotId: string;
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
const UNIFORM_BYTES = 128;
const PLOT_UNIFORM_BYTES = 256;
const AGGREGATE_UNIFORM_BYTES = 144;
const HEATMAP_INSTANCE_BYTES = 32;
const EMPTY_BUFFER_BYTES = 4;
const BUILD_YIELD_INTERVAL = 262_144;
const UPLOAD_CHUNK_POINTS = 262_144;
const UPLOAD_FLUSH_CHUNKS = 16;
const MAX_UPLOAD_STAGING_BYTES =
  UPLOAD_FLUSH_CHUNKS * UPLOAD_CHUNK_POINTS * 4;
/** More of the largest marks would take longer than an image of the screen. */
const FIRST_PHASE_MARKS = 65_536;
/** Colors are rounded where a phase ends, so this must not depend on the speed of the GPU. */
const MAX_PHASE_ROWS = 2 ** 24;
/** The GPU gets about this much of a frame at once, so that cached frames can come in between. */
const EXACT_SLICE_MS = 16;
/** The same during a gesture, which needs a cached frame for each image of the screen. */
const GESTURE_SLICE_MS = 5;
/** Parts of frames that wait for the GPU at once. A second one lets it go on while the page learns about the first one. */
const MAX_PARTS_IN_WORK = 2;
/** Slower frames wait for the end of a gesture. */
const MAX_GESTURE_FRAME_MS = 250;
/** Images that only drawing needs are freed after this time without a new frame. */
const RELEASE_DELAY_MS = 2_000;
/** Bubbles that take longer than this leave the time above it to everything else while the view moves. */
const QUICK_BUBBLES_MS = 100;
/** After this many canceled frames in a row, the next one ends before anything changes. */
const MAX_CANCELED_FRAMES = 1;
/** A size that keeps changing cancels every frame. After this many of them, the GPU gets the next one at once. */
const MAX_RESIZED_FRAMES = 3;
/** Work for a pixel when a phase looks for what is covered and gets its own layer, see `markPlan.ts`. */
const PHASE_UNITS_PER_PX = 0.1;
const INVALID_POINT_INDEX = 0xffff_ffff;
/** The cached frame is this much larger than the plot, so that a gesture can move it. */
const INTERACTION_CACHE_OVERSCAN = 1.5;
/** The same while frames follow a view that keeps moving. They show it again before long. */
const MOVING_OVERSCAN = 1.25;
/** Frames that take longer do not follow a moving view, but wait until they are needed. */
const MAX_FOLLOWING_FRAME_MS = 150;
/** A view keeps moving when the next one comes within this time. */
const MOVING_INTERVAL_MS = 100;
// Ten frames per second leave GPU time for interactions and uploads while a stream grows.
const STREAMING_PREVIEW_INTERVAL_MS = 100;
/** Rows that go to the GPU at once, up to 1 MB. Chromium takes three times as long for all of them with larger parts. */
const UPLOAD_ROWS = 262_144;
const PLOT_UNIFORM_SCRATCH = new ArrayBuffer(PLOT_UNIFORM_BYTES);
const COMPOSITE_UNIFORM_SCRATCH = new Float32Array(
  UNIFORM_BYTES / Float32Array.BYTES_PER_ELEMENT,
);

function calculateWebgpuBufferRequirements(pointCapacity: number): { requiredBufferSize: number; requiredStorageBufferBindingSize: number } {
  // Every column takes at most four bytes per row.
  const bytes = Math.max(EMPTY_BUFFER_BYTES, pointCapacity * 4);
  return { requiredBufferSize: bytes, requiredStorageBufferBindingSize: bytes };
}

/** A frame with all points. It can take several turns of the GPU. */
interface ExactFrame {
  encoder: GPUCommandEncoder;
  /** All steps that the GPU does not have yet. */
  part: FrameStep;
  /** Whether it only adds rows to the last frame. */
  readonly isGrowing: boolean;
  /** Whether the view has moved on since the frame began. */
  isBehind: boolean;
  readonly overscan: number;
  /** The time that the GPU may take at once. */
  readonly sliceMs: number;
  timing?: WebgpuTimestampFrame | null;
  /** What `steps` adds next. */
  nextStep: FrameStep | null;
  /** What the GPU got so far, or gets with the next part. */
  work: FrameWork;
  selected?: SelectedLayer | null;
  /** Yields the next step before it adds the commands. */
  readonly steps: Generator<FrameStep, void, undefined>;
  readonly viewport: FastScatterViewport;
}

/** Work for the GPU, and how fast it gets through it. */
interface FrameStep {
  readonly speed: WorkSpeed;
  readonly work: Work;
}

const NO_STEP: FrameStep = { speed: usualSpeed, work: NO_WORK };

/** All work of a frame, by the speed that tells how long it takes. */
type FrameWork = ReadonlyMap<WorkSpeed, Work>;
const addStep = (total: FrameWork, { speed, work }: FrameStep): FrameWork => new Map(total).set(speed, addWork(total.get(speed) ?? NO_WORK, work));
const addFrame = (first: FrameWork, second: FrameWork): FrameWork =>
  [...second].reduce((total, [speed, work]) => addStep(total, { speed, work }), first);
const getStepMs = ({ speed, work }: FrameStep): number => speed.getMs(work);
/** The pointer has the cells of this many rows counted at once, if they still wait for their picture. */
const MAX_WAITING_ROWS = 2_000_000;

interface CachedFrameSnapshot {
  /** Whether it shows points of `rowCount` rows, and more of them can go on top. */
  canGrow: boolean;
  readonly overscan: number;
  /** Where the plots are in the texture. */
  readonly rects: readonly DeviceRect[];
  readonly rowCount: number;
  /** The selected points, if they have a layer of their own, so that more points fit below them. */
  readonly selected: SelectedLayer | null;
  /** The view that the frame is for. */
  readonly view: FastScatterViewport;
  /** What these rects show, with their margins. */
  readonly viewport: FastScatterViewport;
}

interface SelectedLayer {
  readonly bindGroups: readonly GPUBindGroup[];
  readonly texture: GPUTexture;
  readonly uniforms: readonly GPUBuffer[];
  readonly view: GPUTextureView;
}

type DeviceRect = ReturnType<typeof rectToDevicePixels>;

export class FastScatterWebgpuRenderer implements FastScatterRendererLike {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  private aggregateDirty = true;
  private aggregateVisualDirty = false;
  private aggregatedMode: 'bubble' | 'heatmap' | null = null;
  /** The layout that the shown counts belong to, or null before the first ones. */
  private shownRects: readonly FastScatterPlotRect[] | null = null;
  private bubbleTimer: ReturnType<typeof setTimeout> | undefined;
  /** The view that was counted last. */
  private countedViewport: FastScatterViewport | null = null;
  /** When the last bubbles of a moving view were wanted, and when they were on the screen. */
  private lastBubbles = { doneAt: 0, startedAt: 0 };
  /** Whether the bubbles are those of a sample, until all rows are counted. */
  private showsPreview = false;
  private aggregatePlots: AggregatePlotResources[] = [];
  private aggregation: FastScatterAggregationSet | null = null;
  private aggregationBackend: 'external' | 'typescript' = 'typescript';
  private readonly aggregationBackendPreference: FastScatterWebgpuAggregationBackend;
  private readonly aggregationProvider = new ScatterAggregationProvider();
  private readonly aggregationRun = new WorkRun<FastScatterAggregationSet>(() => { this.giveUpPicture(); });
  private readonly bubbleMemory = new BubbleGpuMemory();
  private readonly heatmapSpeed = new CountSpeed();
  /** Rows of the current count that the processor took over from the graphics card. */
  private processorRows = 0;
  private readonly previewRun = new WorkRun<FastScatterAggregationSet>();
  private readonly originRun = new WorkRun<ReadonlyMap<ColumnMove, EncodedColumn>>(() => { this.giveUpPicture(); });
  private readonly selectionRun = new WorkRun<SelectionBits>(() => { this.giveUpPicture(); });
  private animationFrame = 0;
  private canceledFrameCount = 0;
  /** Whether the selection still has to go to the GPU. */
  private hasNewSelection = false;
  private isMoving = false;
  /** When the view last changed. */
  private movedAt = -Infinity;
  private wasGesture = false;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private exactFrame: ExactFrame | null = null;
  private releaseTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  private cacheReady = false;
  private cacheSnapshot: CachedFrameSnapshot | null = null;
  private context: LeasedWebgpuContext | null = null;
  private devicePixelRatio = 1;
  private disposed = false;
  private readonly lifetime = new AbortController();
  private exactRequested = true;
  private easterEggPlayback: FastScatterEasterEggPlayback | null = null;
  private easterEggResources: EasterEggResources | null = null;
  private firstFrameComplete: Promise<void>;
  private firstFrameResolved = false;
  private firstInteractiveFrame: Promise<void>;
  private interactiveFrameResolved = false;
  private inFlightCachedFrameCount = 0;
  private inFlightExactFrameCount = 0;
  /** When the GPU last finished something of this plot. */
  private gpuIdleAt = 0;
  private partsInWork = 0;
  private gpu: GpuResources | null = null;
  private gpuTimer: WebgpuTimestampProfiler | null = null;
  private heightCssPx = 0;
  private lastCachedGpuMs: number | undefined;
  private lastExactGpuMs: number | undefined;
  private lastVisibleRange = { end: 0, start: 0 };
  /** The rows in the view of the last frame with all points, and what the GPU did for it. */
  private lastFrame: { readonly rowsInView: number; readonly work: FrameWork } = { rowsInView: 0, work: new Map() };
  private options: FastScatterControllerOptions;
  private pendingDraw = false;
  /** The last frame waits to be moved until the GPU has shown an earlier view. */
  private pendingCachedDraw = false;
  /** Whether the last rows or styles did not get onto the graphics card. */
  private hasFailed = false;
  private pointCapacity: number;
  private sampleReady = false;
  private rebuildVersion = 0;
  /** The last rebuild that has ended. */
  private builtVersion = 0;
  /** What to show after the rows of `options`, which still get their picture. Newer options replace the ones that wait. */
  private waiting: { readonly clientView: FastScatterClientViewEvaluation | null; readonly options: FastScatterControllerOptions } | null = null;
  /** Whether the last rebuild has no complete picture yet. */
  private awaitsPicture = false;
  /** Whether the arrays of `options` can have other values by now, as an application may fill them again. */
  private isRefilled = false;
  private readonly ownArrays = new OwnArrays<FastScatterPointColumns>();
  /** Whether the rows that wait are not valid. Only others get another try. */
  private isRejected = false;
  /** Counts for a query about rows that are not on the graphics card yet. */
  private latestCounts: { readonly aggregation: FastScatterAggregationSet; readonly options: FastScatterControllerOptions } | null = null;
  private settling: (() => void)[] = [];
  private coalescedFrameCount = 0;
  private submittedFrameCount = 0;
  private settledFrameCount = 0;
  private streamingAppendPending = false;
  private pendingSelectionBits?: Uint32Array;
  private streamingQueuedUploadBytes = 0;
  private streamingPreviewTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private nextStreamingPreviewAt = 0;
  private widthCssPx = 0;
  /** The size that the canvas gets with the next picture. */
  private canvasSize = { height: 0, width: 0 };
  private hasPicture = false;
  private clientViewEvaluation: FastScatterClientViewEvaluation | null;
  private clientViewUploadBytes = 0;
  private totalSourceUploadBytes = 0;
  private sourceBufferBuildCount = 0;
  private clientViewResourceTask: Promise<void> | null = null;
  /** Set while a new device takes the place of a lost one. */
  private restoreTask: Promise<void> | null = null;
  private readonly restart: ReturnType<typeof createDeviceRestart>;
  /** Adds the rows of a stream that still wait for the GPU. */
  private publishWaiting: (() => void) | null = null;
  private readonly rendererOptions: Pick<
    FastScatterWebgpuRendererOptions, 'canvas' | 'dataDomain' | 'indexedStyle' | 'lifecycle' | 'packedStyles' | 'pointCapacity' | 'requestTimestampQuery' | 'sharedGpu'
  >;
  /** The rows of a client view without its styles and formulas. */
  private sourceColumns: FastScatterPointColumns;
  private resolveFirstFrame!: () => void;
  private resolveInteractiveFrame!: () => void;

  constructor({
    aggregationBackend, canvas, dataDomain, indexedStyle, initialClientView, lifecycle, packedStyles, pointCapacity, requestTimestampQuery, sharedGpu,
    sourceColumns, ...options
  }: FastScatterWebgpuRendererOptions) {
    // All of them would keep the first rows after others have replaced them.
    this.rendererOptions = { canvas, dataDomain, indexedStyle, lifecycle, packedStyles, pointCapacity, requestTimestampQuery, sharedGpu };
    this.restart = createDeviceRestart(() => this.initialize(), lifecycle ?? {
      onContextLost: ({ message, reason }) => {
        this.emitMetrics({ detail: JSON.stringify({ backend: 'webgpu', message, reason }), phase: 'context-lost' });
      },
      onContextRestored: () => { this.emitMetrics({ phase: 'context-restored' }); },
    }, async () => {
      // A hidden page draws nothing.
      if (document.hidden) return;
      await new Promise(requestAnimationFrame);
      await this.waitForGpuIdle();
    });
    scatterGpuSelections.set(this, (request) => this.#selectRows(request));
    heatmapRowFinders.set(this, (yKey, { columns: { x: { length: rowCount }, x: xValues }, end, grid, start, yValues }, isMarked) => {
      const known = this.waiting === null ? this.#getCountColumns(yKey, xValues, yValues) : null;
      return known && findCellRowsWithGpu(known.device, grid, isMarked, { end, rowCount, start, x: known.x, y: known.y }, known.isCurrent)
        .catch(() => null);
    });
    this.aggregationBackendPreference = aggregationBackend ?? 'auto';
    this.clientViewEvaluation = initialClientView ?? null;
    this.pointCapacity = normalizePointCapacity(pointCapacity, options.columns.x.length);
    this.sourceColumns = sourceColumns ?? options.columns;
    this.options = initialClientView === undefined
      ? options
      : { ...options, columns: initialClientView.interactionColumns };
    this.firstFrameComplete = new Promise<void>((resolve) => {
      this.resolveFirstFrame = resolve;
    });
    this.firstInteractiveFrame = new Promise<void>((resolve) => {
      this.resolveInteractiveFrame = resolve;
    });
    this.interactive = this.initialize().then(() => this.firstInteractiveFrame);
    this.ready = this.interactive.then(() => this.firstFrameComplete);
    // Consumers commonly await only `interactive`; keep the stronger settled
    // promise rejecting for explicit awaiters without surfacing an unhandled
    // sibling rejection when initialization itself fails.
    void this.ready.catch(() => undefined);
  }

  update(options: Partial<FastScatterControllerOptions>): void {
    if (this.disposed) return;
    const previous = this.latestOptions;
    const rebuild =
      (this.clientViewEvaluation === null && options.columns !== undefined && options.columns !== previous.columns) ||
      (options.spec !== undefined && options.spec !== previous.spec);
    // What the graphics card has belongs to the options so far, so that others take their place together with the rows.
    if (this.context !== null && (rebuild || this.waiting !== null)) {
      this.wait({ options: extendWithRows(previous, options) });
      return;
    }
    const nextRows = getRows(options, 'selectedSourceIndices');
    const selectionChanged = nextRows !== undefined && nextRows !== getRows(previous, 'selectedSourceIndices');
    const viewportChanged = options.viewport !== undefined &&
      !areViewportsEqual(options.viewport, previous.viewport);
    const navigatorChanged =
      'navigatorCssPx' in options && options.navigatorCssPx !== previous.navigatorCssPx;
    const nonViewportDrawChanged = navigatorChanged ||
      (options.focusedPlotId !== undefined && options.focusedPlotId !== previous.focusedPlotId) ||
      (options.aggregation !== undefined && options.aggregation !== previous.aggregation) ||
      (options.heatmapBinSizePx !== undefined && options.heatmapBinSizePx !== previous.heatmapBinSizePx) ||
      (options.heatmapPalette !== undefined && options.heatmapPalette !== previous.heatmapPalette) ||
      (options.opacityScale !== undefined && options.opacityScale !== previous.opacityScale) ||
      (options.pointSizeScale !== undefined && options.pointSizeScale !== previous.pointSizeScale) ||
      (options.renderingMode !== undefined && options.renderingMode !== previous.renderingMode) ||
      (options.overviewMode !== undefined && options.overviewMode !== previous.overviewMode) ||
      (options.theme !== undefined && !areThemesEqual(options.theme, previous.theme)) ||
      (options.visualizationMode !== undefined && options.visualizationMode !== previous.visualizationMode);
    const drawChanged = viewportChanged || nonViewportDrawChanged;
    if (nonViewportDrawChanged || selectionChanged || rebuild) this.stopGrowing();
    const aggregateDataChanged =
      selectionChanged || viewportChanged ||
      (options.aggregation !== undefined && options.aggregation !== previous.aggregation) ||
      (options.columns !== undefined && options.columns !== previous.columns) ||
      (options.focusedPlotId !== undefined && options.focusedPlotId !== previous.focusedPlotId) ||
      navigatorChanged ||
      (options.heatmapBinSizePx !== undefined && options.heatmapBinSizePx !== previous.heatmapBinSizePx) ||
      (options.spec !== undefined && options.spec !== previous.spec) ||
      (options.visualizationMode !== undefined && options.visualizationMode !== previous.visualizationMode);
    /** Counts in the background are of no use any more. */
    const countsObsolete =
      (options.aggregation !== undefined && options.aggregation !== previous.aggregation) ||
      (options.columns !== undefined && options.columns !== previous.columns) ||
      (options.spec !== undefined && options.spec !== previous.spec) ||
      (options.visualizationMode !== undefined && options.visualizationMode !== previous.visualizationMode);
    const aggregateVisualChanged =
      (options.pointSizeScale !== undefined && options.pointSizeScale !== previous.pointSizeScale) ||
      (options.heatmapPalette !== undefined && options.heatmapPalette !== previous.heatmapPalette) ||
      (options.theme !== undefined && !areThemesEqual(options.theme, previous.theme) &&
        normalizeFastScatterVisualizationMode(
          options.visualizationMode ?? previous.visualizationMode,
        ) === 'heatmap');
    this.options = extendWithRows(previous, options);
    if (this.clientViewEvaluation === null) this.sourceColumns = this.options.columns;
    this.nameMode();

    if (selectionChanged) this.aggregationProvider.forgetSelection();
    if (aggregateDataChanged) this.aggregateDirty = true;
    if (countsObsolete) {
      this.aggregationRun.cancel();
      this.previewRun.cancel();
    }
    // Without a device, the new rows are the current ones right away.
    if (rebuild) {
      this.deleteAggregateResources();
      this.forgetCounts();
      this.latestCounts = null;
      this.pointCapacity = normalizePointCapacity(this.rendererOptions.pointCapacity, this.options.columns.x.length);
    }
    // Counts read the columns as they are.
    if (!this.showsPoints) this.originRun.cancel();
    if (aggregateVisualChanged) this.aggregateVisualDirty = true;

    // Points cannot wait for a selection that is still looked up.
    const needsSelection = this.selectionRun.busy && options.visualizationMode !== undefined &&
      options.visualizationMode !== previous.visualizationMode;
    if ((selectionChanged || needsSelection) && this.context !== null && this.gpu !== null) {
      if (this.isFinishing) this.hasNewSelection = true;
      else this.updateSelectedRows();
    }
    if (options.visualizationMode !== undefined && this.isViewOutdated) void this.showClientView();
    if (drawChanged || selectionChanged) {
      this.exactRequested = true;
      this.scheduleDraw();
    }
  }

  async applyClientView(evaluation: FastScatterClientViewEvaluation): Promise<void> {
    if (this.disposed) return;
    if (this.waiting !== null) {
      this.wait({ clientView: evaluation, options: extendWithRows(this.waiting.options, { columns: evaluation.interactionColumns }) });
      return;
    }
    this.clientViewEvaluation = evaluation;
    this.options = extendWithRows(this.options, { columns: evaluation.interactionColumns });
    if (this.context === null || this.gpu === null) return;
    await this.showClientView();
  }

  private async showClientView(): Promise<void> {
    try {
      await this.applyClientViewResources();
      this.reportRecovery();
    } catch (error) {
      this.hasFailed = true;
      this.rendererOptions.lifecycle?.onError?.(error);
    }
  }

  /** @internal Other rows, the change of a client view or a new device have to be ready before more rows come. */
  settle(): Promise<void> | null {
    if (this.restoreTask !== null) return this.restoreTask;
    if (this.isRebuilding || this.awaitsRebuild) return new Promise((resolve) => { this.settling.push(resolve); });
    return this.clientViewResourceTask?.catch(() => undefined) ?? null;
  }

  private settleRebuilds(): void {
    for (const resolve of this.settling.splice(0)) resolve();
  }

  private get latestOptions(): FastScatterControllerOptions {
    return this.waiting?.options ?? this.options;
  }

  private nameMode(): void {
    this.rendererOptions.canvas.dataset.renderer = `webgpu-${normalizeFastScatterVisualizationMode(this.latestOptions.visualizationMode)}`;
  }

  private get isRebuilding(): boolean {
    return this.builtVersion !== this.rebuildVersion;
  }

  /** Whether the rows that wait have to wait for a picture, and not for an application that corrects them. */
  private get awaitsRebuild(): boolean {
    return this.waiting !== null && this.awaitsPicture;
  }

  /** Keeps the newest options until the rows before them have their picture. Without that, rows that come faster than pictures would never get one. */
  private wait({ clientView = this.waiting?.clientView ?? null, options }: {
    readonly clientView?: FastScatterClientViewEvaluation | null; readonly options: FastScatterControllerOptions;
  }): void {
    const { columns, spec } = this.latestOptions;
    if (options.columns !== columns || options.spec !== spec) this.isRejected = false;
    // The same object can come back later with other values.
    if (options.columns !== columns) this.latestCounts = null;
    this.waiting = { clientView, options };
    this.nameMode();
    if (this.clientViewEvaluation === null && options.columns !== columns) {
      if (this.ownArrays.check(this.options.columns, options.columns, this.isRebuilding || this.awaitsPicture) && !this.isRefilled) {
        // A picture could mix their old values with the new ones.
        this.isRefilled = true;
        this.cancelExactFrame();
        for (const run of [this.aggregationRun, this.originRun, this.previewRun, this.selectionRun]) run.cancel();
      }
    }
    this.rebuildWaiting();
  }

  private rebuildWaiting(): void {
    if (this.waiting === null || this.context === null || this.isRebuilding || this.isRejected) return;
    const canDraw = !document.hidden && this.canvasSize.width > 0 && this.canvasSize.height > 0;
    if (this.awaitsPicture && canDraw && !this.isRefilled) return;
    void this.replaceRows();
  }

  /** Call this only without resources for the options so far. */
  private takeWaiting(): void {
    this.isRefilled = false;
    this.isRejected = false;
    const { waiting } = this;
    if (waiting === null) return;
    this.waiting = null;
    this.clientViewEvaluation = waiting.clientView ?? this.clientViewEvaluation;
    this.options = waiting.options;
    if (this.clientViewEvaluation === null) {
      this.options = extendWithRows(this.options, { columns: this.ownArrays.take(this.options.columns) });
      this.sourceColumns = this.options.columns;
    }
    if (this.latestCounts !== null && hasSameCounts(this.latestCounts.options, waiting.options)) this.latestCounts = { ...this.latestCounts, options: this.options };
    this.pointCapacity = normalizePointCapacity(this.rendererOptions.pointCapacity, this.options.columns.x.length);
    this.forgetCounts();
    this.aggregationProvider.forgetSelection();
  }

  /** An error, also one of a listener, must not hold back the rows after these. */
  private guard<T>(draw: () => T): T {
    try {
      return draw();
    } catch (error) {
      this.giveUpPicture();
      throw error;
    }
  }

  private giveUpPicture(): void {
    if (!this.awaitsPicture) return;
    this.awaitsPicture = false;
    this.rebuildWaiting();
    if (!this.isRebuilding) this.settleRebuilds();
  }

  /** The rows of the last rebuild are on the screen, with all counts and their selection. */
  private finishPicture(): void {
    if (!this.awaitsPicture || this.showsPreview || this.selectionRun.busy) return;
    this.awaitsPicture = false;
    if (this.waiting !== null) {
      this.rebuildWaiting();
      return;
    }
    this.latestCounts = null;
    const { gpu } = this;
    const find = this.ownArrays.giveBack();
    if (find === null || gpu === null) return;
    if (this.originRun.busy) {
      // It would bring the copies back.
      this.originRun.cancel();
      this.exactRequested = true;
      this.scheduleDraw();
    }
    for (const column of [gpu.x, gpu.sourceX, ...gpu.plots.flatMap(({ sourceY, y }) => [sourceY, y])]) column.values = find(column.values);
    this.options = extendWithRows(this.options, { columns: find(this.options.columns) });
    this.sourceColumns = find(this.sourceColumns);
    if (this.aggregation?.kind === 'heatmap') for (const subplot of this.aggregation.subplots) replaceHeatmapArrays(subplot, find);
  }

  async appendData({
    capacity,
    clientView,
    columns,
    maxPointSize,
    packedStyles,
    sourceColumns = columns,
    startPoint,
  }: FastScatterRendererAppendOptions): Promise<void> {
    if (this.disposed) return;
    const previousCount = this.latestOptions.columns.x.length;
    if (startPoint !== previousCount || columns.x.length < startPoint) {
      throw new Error(
        `Streamed scatter append starts at ${startPoint}; expected ${previousCount}.`,
      );
    }
    validatePointColumns(columns, this.latestOptions.spec);
    if (this.waiting !== null) {
      this.sourceColumns = sourceColumns;
      this.wait({ clientView, options: extendWithRows(this.waiting.options, { columns }) });
      return;
    }
    const nextPointCapacity = normalizePointCapacity(capacity, columns.x.length);
    const context = this.context;
    const gpu = this.gpu;
    const publish = () => {
      this.options = extendWithRows(this.options, { columns });
      this.pointCapacity = nextPointCapacity;
      this.sourceColumns = sourceColumns;
      this.clientViewEvaluation = clientView ?? null;
    };
    if (context === null || gpu === null) {
      publish();
      return;
    }
    // When the device is lost meanwhile, the next one gets these rows together with the others.
    const waitFor = async <T>(work: Promise<T>): Promise<T> => {
      this.publishWaiting = publish;
      try { return await work; } finally { this.publishWaiting = null; }
    };
    if (gpu.lacksStyles) {
      await waitFor(this.addSourceStyles(gpu));
      if (this.disposed || this.gpu !== gpu) return;
    }
    const shown = gpu.clientViewAppliedEvaluation;
    // The rows so far can have other positions, for example after the difference to a row that is new.
    const isContinued = clientView === undefined || continues(clientView, shown);
    const hasStyles = isContinued && gpu.styledEvaluation === shown;

    this.originRun.cancel();
    const grew = nextPointCapacity > gpu.pointCapacity;
    if (grew) {
      this.cancelExactFrame();
      growGpuPointResources(
        context.device,
        gpu,
        nextPointCapacity,
        startPoint,
      );
      if (this.disposed || this.gpu !== gpu) return;
    }
    const startedAt = performance.now();
    const indexedXRangeCompatible = isIndexedXRangeCompatible(
      columns.x,
      startPoint,
      gpu.xIndexedMode,
    );
    let materializedIndexedX = false;
    if (!indexedXRangeCompatible) {
      const nextX = await waitFor(createEncodedColumn(
        context.device,
        columns.x,
        'm-scatter-webgpu/x-stream-materialized',
        nextPointCapacity,
        this.rendererOptions.dataDomain?.x,
      ));
      if (this.disposed || this.gpu !== gpu) {
        nextX.buffer.destroy();
        return;
      }
      this.cancelExactFrame();
      // It would lack the new rows.
      this.originRun.cancel();
      const previousX = gpu.x;
      gpu.x = nextX;
      gpu.sourceX = nextX;
      gpu.xIndexedMode = 0;
      recreatePlotBindGroups(context.device, gpu);
      releaseEncodedColumn(previousX);
      materializedIndexedX = true;
    }
    // Queue growth before publishing the larger logical count. Later writes and
    // draws execute after the GPU-to-GPU prefix copies on the same queue.
    publish();
    if ((grew || this.selectionRun.busy) && getRowsCount(getRows(this.options, 'selectedSourceIndices')) > 0) {
      this.updateSelectedRows();
    } else if (this.pendingSelectionBits) {
      // The selection was written for the reserved capacity. Only the
      // newly visible part contributes to the count and draw decision.
      for (let row = startPoint; row < columns.x.length; row++) {
        if (this.pendingSelectionBits[row >>> 5]! & (1 << (row & 31)) && clientRowIsActive(columns.activeMask, row)) gpu.selectedCount++;
      }
      gpu.selectedDense = gpu.selectedCount > 0;
      if (columns.x.length === gpu.pointCapacity) this.pendingSelectionBits = undefined;
    }

    const { queue } = context.device;
    let uploadBytes = materializedIndexedX ? gpu.x.byteLength : 0;
    const added = new Map<EncodedColumn, FastScatterPointColumns['x']>();
    if (gpu.xIndexedMode === 0 && !materializedIndexedX) added.set(gpu.sourceX, sourceColumns.x);
    for (const { sourceY, yKey } of gpu.plots) added.set(sourceY, sourceColumns.y[yKey]!);
    if (isContinued) {
      if (gpu.x !== gpu.sourceX) added.set(gpu.x, columns.x);
      for (const { y, yKey } of gpu.plots) added.set(y, columns.y[yKey]!);
    }
    for (const [column, values] of added) uploadBytes += uploadEncodedColumnRange(queue, column, values, startPoint, columns.x.length);
    // Rows without a color can change theirs when others get one.
    const { hasOwnColor } = gpu.styles;
    const newRows = { capacity: gpu.pointCapacity, start: startPoint };
    const appendedStyles = [gpu.sourceStyles.append({ ...newRows, columns: sourceColumns, maxPointSize, packed: packedStyles })];
    if (hasStyles && gpu.styles !== gpu.sourceStyles) appendedStyles.push(gpu.styles.append({ ...newRows, columns }));
    if (appendedStyles.some(({ isRebound }) => isRebound)) recreatePlotBindGroups(context.device, gpu);
    for (const { bytes } of appendedStyles) uploadBytes += bytes;
    if (gpu.styles.hasOwnColor !== hasOwnColor) this.stopGrowing();
    if (clientView !== undefined && !isContinued) await this.applyClientViewResources();
    else if (clientView !== undefined) {
      const { activeMask, metrics: { activeRowCount, rowCount } } = clientView;
      // A larger buffer starts with all rows.
      const firstWord = gpu.showsAllRows && shown!.metrics.activeRowCount < shown!.metrics.rowCount ? 0 : startPoint >>> 5;
      writeWords(queue, gpu.visibleBuffer, activeMask.subarray(firstWord), firstWord * 4);
      uploadBytes += (activeMask.length - firstWord) * 4;
      gpu.showsAllRows = activeRowCount === rowCount;
      gpu.clientViewAppliedEvaluation = clientView;
      gpu.styledEvaluation = hasStyles ? clientView : null;
    }
    if (this.disposed || this.gpu !== gpu) return;

    gpu.xSorted = gpu.xSorted && (
      gpu.xIndexedMode !== 0 || isScatterXSorted(columns.x, startPoint)
    );
    gpu.uploadBytes += uploadBytes;
    this.streamingQueuedUploadBytes += uploadBytes;
    this.aggregationProvider.append();
    this.aggregateDirty = true;
    // Appending points makes the cached frame incomplete, but it does not make
    // it unsafe to transform. Keep the last completed frame available for
    // interaction while the next exact frame is queued. This is especially
    // important when a large stream appends faster than the GPU can render:
    // discarding the cache here would stall every zoom/pan behind the in-flight
    // point draw even though a usable frame is already resident.
    this.sampleReady = false;
    this.exactRequested = true;
    this.streamingAppendPending = true;
    this.emitMetrics({
      durationMs: performance.now() - startedAt,
      phase: 'buffer-upload',
      pointCount: columns.x.length,
      uploadBytes,
      detail: JSON.stringify({
        backend: 'webgpu',
        capacity: gpu.pointCapacity,
        operation: 'stream-append',
        startPoint,
        uploadBytes,
      }),
    });
    this.scheduleStreamingPreview();
    if (this.streamingQueuedUploadBytes >= MAX_UPLOAD_STAGING_BYTES) {
      // Bound implementation-owned writeBuffer staging. Awaiting the queue
      // yields the event loop, so cached pointer interaction remains live while
      // the producer applies backpressure instead of forcing a synchronous
      // driver-side allocation on a later batch.
      this.streamingQueuedUploadBytes = 0;
      await waitForGpuWork(context.device.queue);
    }
  }

  async finishDataAppend(): Promise<void> {
    if (this.disposed) return;
    this.pendingSelectionBits = undefined;
    if (this.streamingPreviewTimer !== null) {
      globalThis.clearTimeout(this.streamingPreviewTimer);
      this.streamingPreviewTimer = null;
    }
    this.streamingAppendPending = false;
    const context = this.context;
    const gpu = this.gpu;
    if (context !== null && gpu !== null) {
      // Do not overlap retained writeBuffer staging and preview work with the
      // largest settled draw at the stream's peak resident size.
      this.streamingQueuedUploadBytes = 0;
      await waitForGpuWork(context.device.queue);
      if (this.disposed || this.context !== context || this.gpu !== gpu) return;
    }
    this.exactRequested = true;
    this.scheduleDraw();
  }

  updateViewport(
    viewport: FastScatterViewport,
    context: FastScatterRendererViewportUpdateContext,
  ): void {
    if (this.disposed) return;
    if (this.waiting !== null) {
      const { options: latest } = this.waiting;
      // Rows with a view of their own may be elsewhere.
      const isFollowing = latest.spec === this.options.spec && areViewportsEqual(latest.viewport, this.options.viewport);
      this.waiting = { ...this.waiting, options: extendWithRows(latest, { viewport }) };
      if (!isFollowing) return;
    }
    const changed = !areViewportsEqual(viewport, this.options.viewport);
    this.options = extendWithRows(this.options, { viewport });
    const mode = normalizeFastScatterVisualizationMode(this.options.visualizationMode);
    const drawnCount = this.aggregatePlots.reduce((total, { instances }) => total + instances.count, 0);
    if (mode === 'heatmap' || (mode === 'bubble' && drawnCount <= MAX_LIVE_BUBBLES)) {
      // Quickly drawn at their new place, without the blur of a scaled image.
      this.aggregateDirty = true;
      this.exactRequested = true;
      this.scheduleDraw();
      return;
    }
    const isGesture = context.phase === 'preview';
    if (isGesture && !changed) return;
    this.aggregateDirty ||= !isGesture;
    const now = performance.now();
    // A single view at the end of a gesture or of its own does not move on.
    this.isMoving = isGesture || (!this.wasGesture && now - this.movedAt < MOVING_INTERVAL_MS);
    this.movedAt = now;
    this.wasGesture = isGesture;
    const snapshot = this.cacheReady ? this.cacheSnapshot : null;
    if (snapshot !== null) {
      // A stream asks for its frames itself.
      const isRequested = this.exactRequested && !this.streamingAppendPending;
      const canFollow = this.canFollow();
      const canStart = canFollow && this.exactFrame === null && this.partsInWork < MAX_PARTS_IN_WORK;
      if (canStart && this.getExpectedFrameMs() <= GESTURE_SLICE_MS) {
        this.exactRequested = true;
        this.drawExactFrame();
        return;
      }
      this.exactRequested = false;
      this.drawCachedFrameImmediately();
      if (canStart) {
        this.exactRequested = true;
        this.drawExactFrame();
        return;
      }
      if (!isRequested) {
        if (isGesture && !canFollow) {
          this.drawGestureFrame(snapshot);
          return;
        }
        const frame = this.exactFrame;
        if (frame !== null && this.isMoving && isCachedViewNear(viewport, frame.viewport)) {
          // Views would cancel each other's frames for as long as they come faster than the GPU draws.
          frame.isBehind = true;
          return;
        }
      }
    }
    this.exactRequested = true;
    this.scheduleDraw();
  }

  /** Whether frames are quick enough to draw them all the time while the view moves. */
  private canFollow(): boolean {
    return this.isMoving && performance.now() - this.movedAt < MOVING_INTERVAL_MS && !this.streamingAppendPending &&
      this.easterEggPlayback === null && this.showsPoints &&
      this.getExpectedFrameMs() <= MAX_FOLLOWING_FRAME_MS;
  }

  /** As long as the last frame, or less when fewer rows are in view by now. */
  private getExpectedFrameMs(): number {
    const { rowsInView, work } = this.lastFrame;
    return [...work].reduce((sum, [speed, done]) => sum + speed.getMs(done), 0) * Math.min(1, this.countRowsInView() / Math.max(1, rowsInView));
  }

  private countRowsInView({ x }: FastScatterViewport = this.options.viewport): number {
    const { end, start } = getVisibleRows(this.options.columns.x, x, this.gpu?.xSorted ?? false);
    return end - start;
  }

  /** Renews the cached frame during a gesture that has moved too far away from it. */
  private drawGestureFrame({ overscan, viewport }: CachedFrameSnapshot): void {
    if (!this.showsPoints) {
      this.renewBubbles();
      return;
    }
    if (
      this.exactFrame !== null || this.inFlightExactFrameCount > 0 || this.streamingAppendPending ||
      Math.max(this.getExpectedFrameMs(), usualSpeed.getMs({ row: this.countRowsInView() * this.options.spec.plots.length })) > MAX_GESTURE_FRAME_MS ||
      !isCachedViewOutdated(this.options.viewport, viewport, overscan)
    ) return;
    this.drawExactFrame(GESTURE_SLICE_MS);
  }

  /**
   * Counts the bubbles of a view that moves, then draws them, and so on until they fit. The last picture moves meanwhile.
   * A slow GPU gets time for everything else between two of them.
   */
  private renewBubbles(): void {
    globalThis.clearTimeout(this.bubbleTimer);
    const { context, gpu } = this;
    if (
      this.disposed || context === null || gpu === null || this.aggregatedMode !== 'bubble' || this.streamingAppendPending ||
      this.isRefilled || this.aggregationRun.busy || this.exactFrame !== null || this.inFlightExactFrameCount > 0 ||
      this.countedViewport === null || areViewportsEqual(this.countedViewport, this.options.viewport)
    ) return;
    const { doneAt, startedAt } = this.lastBubbles;
    const pauseMs = 2 * doneAt - startedAt - QUICK_BUBBLES_MS - performance.now();
    if (pauseMs > 0) {
      this.bubbleTimer = globalThis.setTimeout(() => this.renewBubbles(), pauseMs);
      return;
    }
    this.aggregateDirty = true;
    this.lastBubbles.startedAt = performance.now();
    this.prepareAggregate(context.device, gpu);
    if (!this.aggregationRun.busy) this.drawExactFrame(GESTURE_SLICE_MS);
  }

  resize(widthCssPx: number, heightCssPx: number, devicePixelRatio: number): void {
    if (this.disposed) return;
    this.widthCssPx = Math.max(0, widthCssPx);
    this.heightCssPx = Math.max(0, heightCssPx);
    this.devicePixelRatio = normalizeDevicePixelRatio(devicePixelRatio);
    const width = this.widthCssPx > 0
      ? Math.max(1, Math.floor(this.widthCssPx * this.devicePixelRatio))
      : 0;
    const height = this.heightCssPx > 0
      ? Math.max(1, Math.floor(this.heightCssPx * this.devicePixelRatio))
      : 0;
    this.canvasSize = { height, width };
    this.latestCounts = null;
    // A canvas that changes its size is empty, so it keeps its picture until the next one.
    if (width === 0 || height === 0 || !this.hasPicture) this.sizeCanvas();
    this.cancelExactFrame();
    this.cacheReady = false;
    this.aggregateDirty = true;
    this.exactRequested = true;
    this.scheduleDraw();
    // Without a size, there is no picture to wait for.
    if (this.awaitsPicture) this.rebuildWaiting();
  }

  private sizeCanvas(): void {
    const { canvas } = this.rendererOptions;
    const { height, width } = this.canvasSize;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }

  render(): void {
    if (!this.disposed) this.scheduleDraw();
  }

  getAggregation(): FastScatterAggregationSet | null {
    if (this.latestCounts !== null && hasSameCounts(this.latestCounts.options, this.latestOptions)) return this.latestCounts.aggregation;
    // The counts belong to the rows before.
    return this.waiting === null ? this.aggregation : null;
  }

  /** @internal Counts right away what would otherwise wait for the next frames. */
  completeAggregation(): void {
    const { context, gpu } = this;
    if (this.disposed) return;
    if (context === null || gpu === null || this.waiting !== null) {
      this.countLatest();
      return;
    }
    if (this.showsPoints) return;
    // A hidden chart keeps the cells it showed last.
    if (this.canvasSize.width === 0 || this.canvasSize.height === 0) return;
    const previous = this.aggregation;
    this.guard(() => this.prepareAggregate(context.device, gpu, true));
    if (this.aggregation === previous) return;
    this.exactRequested = true;
    this.scheduleDraw();
  }

  /** @internal */
  completeWaitingAggregation(): void {
    // The page would stand still for it.
    if (this.latestOptions.columns.x.length > MAX_WAITING_ROWS) return;
    const isCounting = this.hasPicture && this.aggregation === null && (this.isRebuilding || this.awaitsPicture);
    if (!this.disposed && (this.waiting !== null || isCounting)) this.countLatest();
  }

  private countLatest(): void {
    const options = this.latestOptions;
    const mode = normalizeFastScatterVisualizationMode(options.visualizationMode);
    if (mode === 'points' || options.aggregation !== undefined || this.canvasSize.width === 0 || this.canvasSize.height === 0 ||
      (this.latestCounts !== null && hasSameCounts(this.latestCounts.options, options))) return;
    const request = createAggregationRequest(options, mode, this.getPlotRects(options));
    this.latestCounts = { aggregation: runNow(new ScatterAggregationProvider().start(options.columns, request)), options };
  }

  private getPlotRects(options: FastScatterControllerOptions): readonly FastScatterPlotRect[] {
    return createFastScatterLayout(options.spec, {
      focusedPlotId: options.focusedPlotId, heightCssPx: this.heightCssPx, navigatorCssPx: options.navigatorCssPx, widthCssPx: this.widthCssPx,
    }).plotRects;
  }

  playEasterEgg(options: FastScatterEasterEggPlaybackOptions = {}): boolean {
    if (this.disposed || this.easterEggPlayback !== null) return false;
    this.easterEggPlayback = createFastScatterEasterEggPlayback(options);
    this.exactRequested = true;
    this.scheduleDraw();
    return true;
  }

  /** All plots show the same rows. */
  isPointRendered(pointIndex: number, plotId?: string): boolean;
  isPointRendered(pointIndex: number): boolean {
    const { columns, visualizationMode } = this.latestOptions;
    if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= columns.x.length) return false;
    if (normalizeFastScatterVisualizationMode(visualizationMode) !== 'points') return false;
    if (!clientRowIsActive(columns.activeMask, pointIndex)) return false;
    if (this.clientViewEvaluation !== null || !this.sampleReady) return true;
    const { end, start } = this.lastVisibleRange;
    return pointIndex >= start && pointIndex < end;
  }

  // Subclasses can have a method of the same name.
  async #selectRows(request: ScatterGpuSelectionRequest): Promise<ScatterGpuSelectionResult | null> {
    const { context, gpu } = this;
    const y = gpu?.plots.find((plot) => plot.yKey === request.yKey)?.y;
    if (context === null || gpu === null || y === undefined) return null;
    const { x, xIndexedMode } = gpu;
    // The buffers can lag behind the plot while a new view or new rows upload.
    // Refilled arrays keep their identity, but need new buffers.
    const isCurrent = () => !this.disposed && !this.isRebuilding && this.waiting === null &&
      this.gpu === gpu && gpu.x === x &&
      (xIndexedMode === 0 ? x.values : this.options.columns.x) === request.x && y.values === request.y &&
      gpu.plots.some((plot) => plot.y === y);
    if (!isCurrent()) return null;
    try {
      return await selectScatterRowsWithGpu(context.device, request, xIndexedMode === 0 ? x : {
        // Some buffer has to be bound. Row numbers above 2^24 are as exact as other stored values.
        get buffer() { return y.buffer; }, encoding: { offset: 0, scale: 1 }, storageMode: xIndexedMode === 1 ? 3 : 4,
      }, y, isCurrent);
    } catch {
      // Without the device, for example after it was lost, the CPU still answers.
      return null;
    }
  }

  /** Null while the buffers wait for these rows. */
  #getCountColumns(yKey: string, xValues: ArrayLike<number>, yValues: ArrayLike<number>) {
    const { context, gpu } = this;
    const plot = gpu?.plots.find((candidate) => candidate.yKey === yKey);
    if (context === null || gpu === null || plot === undefined || this.isRebuilding) return null;
    const { x, xIndexedMode } = gpu;
    const { y } = plot;
    if (xIndexedMode === 2 || (xIndexedMode === 0 && x.values !== xValues) || y.values !== yValues) return null;
    return {
      device: context.device, gpu, isCurrent: () => !this.disposed && this.gpu === gpu && gpu.x === x && plot.y === y,
      // Some buffer has to be bound for row numbers too.
      x: xIndexedMode === 0 ? x : { buffer: y.buffer, encoding: { offset: 0, scale: 1 }, storageMode: 3 as const }, y,
    };
  }

  readonly #aggregationHelp: ScatterAggregationHelp = {
    // The selection can come later than the counts.
    countHeatmap: (yKey, { columns, end, grid, start, yValues }) => {
      const known = this.#getCountColumns(yKey, columns.x, yValues);
      if (known === null || known.gpu.clientViewAppliedEvaluation !== this.clientViewEvaluation) return null;
      const rowCount = end - start;
      if (this.heatmapSpeed.prefersProcessor(rowCount)) {
        this.processorRows += rowCount;
        return null;
      }
      const { device, gpu, isCurrent, x, y } = known;
      const { selectedBuffer, visibleBuffer: visible } = gpu;
      const isSelectionKnown = !this.selectionRun.busy;
      const startedAt = performance.now();
      return countHeatmapWithGpu(
        device, grid, { end, selected: isSelectionKnown && gpu.selectedCount > 0 ? selectedBuffer : null, start, visible, x, y },
        () => isCurrent() && gpu.selectedBuffer === selectedBuffer && gpu.visibleBuffer === visible,
      ).then((found) => {
        if (found !== null) this.heatmapSpeed.addGpuCount(rowCount, performance.now() - startedAt);
        return found && (isSelectionKnown ? found : { ...found, selectedCounts: undefined });
      })
        // Without the device, for example after it was lost, the processor counts.
        .catch(() => null);
    },
    countBubbles: ({ selection, x: xValues, yKey, yValues, ...query }, isWanted) => {
      const known = this.#getCountColumns(yKey, xValues, yValues);
      if (known === null || known.gpu.clientViewAppliedEvaluation !== this.clientViewEvaluation) return null;
      const { device, gpu, isCurrent, x, y } = known;
      const { visibleBuffer: visible } = gpu;
      // The renderer can still look for the selected rows, which are known here.
      const own = selection === null || !this.selectionRun.busy ? null
        : device.createBuffer({ size: selection.bitset.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
      if (own !== null) writeWords(device.queue, own, selection!.bitset);
      const selected = selection === null ? null : own ?? gpu.selectedBuffer;
      return countBubblesWithGpu(
        device, { ...query, selection, x: xValues, yKey, yValues }, { selected, visible, x, y },
        () => isWanted() && isCurrent() && gpu.visibleBuffer === visible && (selected === null || selected === own || gpu.selectedBuffer === selected),
        { memory: this.bubbleMemory },
      ).catch(() => null).finally(() => own?.destroy());
    },
    findRepeatedRows: (yKey, xValues, yValues) => {
      const known = this.#getCountColumns(yKey, xValues, yValues);
      return known && findRepeatedRowsWithGpu(known.device, { rowCount: xValues.length, x: known.x, y: known.y }, known.isCurrent).catch(() => null);
    },
  };

  getDiagnostics(): FastScatterWebgpuDiagnostics {
    const aggregateBytes = calculateAggregateGpuResidentBytes(this.aggregatePlots) + this.bubbleMemory.byteLength;
    const residentBytes = (this.gpu === null
      ? aggregateBytes
      : calculateGpuResidentBytes(this.gpu) + aggregateBytes);
    const requirements = calculateWebgpuBufferRequirements(this.pointCapacity);
    const visualizationMode = normalizeFastScatterVisualizationMode(
      this.options.visualizationMode,
    );
    const { aggregation } = this;
    const aggregateTotalCount = aggregation === null
      ? 0
      : aggregation.kind === 'bubble' ? aggregation.totalAggregateCount : aggregation.totalPopulatedCellCount;
    const aggregateRenderedCount = aggregation?.kind === 'bubble'
      ? aggregation.subplots.reduce((total, subplot) => total + subplot.aggregateCount, 0)
      : aggregateTotalCount;
    // Older browsers have no `info`.
    const adapterInfo = this.context?.adapter.info as GPUAdapterInfo | undefined;
    const visiblePointCount = this.lastVisibleRange.end - this.lastVisibleRange.start;
    const settledExact = visualizationMode === 'points' || visualizationMode === 'heatmap' || aggregateRenderedCount === aggregateTotalCount;
    return {
      adapterInfo: adapterInfo && {
        architecture: adapterInfo.architecture,
        description: adapterInfo.description,
        device: adapterInfo.device,
        vendor: adapterInfo.vendor,
      },
      ...readWebgpuGpuInfo(this.context?.adapter),
      aggregationBackend: this.aggregationBackend,
      aggregationBackendPreference: this.aggregationBackendPreference,
      aggregationWasm: undefined,
      backend: 'webgpu',
      pointCount: this.latestOptions.columns.x.length,
      pointCapacity: this.pointCapacity,
      ready: this.context !== null && this.gpu !== null && this.waiting === null,
      selectedPointCount: this.gpu?.selectedCount ?? 0,
      selectedStorageBytes: (this.gpu?.selectedCapacity ?? 1) * Uint32Array.BYTES_PER_ELEMENT,
      selectedStorageMode: this.gpu?.selectedDense === true ? 'bitset' : 'indices',
      settledExact,
      settledFrameCount: this.settledFrameCount,
      settledPointCoverage: visualizationMode === 'points'
        ? 1
        : aggregateTotalCount === 0
          ? 1
          : aggregateRenderedCount / aggregateTotalCount,
      timestampQuerySupported: this.context?.timestampQuerySupported ?? false,
      lastExactGpuMs: this.lastExactGpuMs,
      lastCachedGpuMs: this.lastCachedGpuMs,
      lodPointCount: visualizationMode === 'points'
        ? Math.min(visiblePointCount, this.clientViewEvaluation?.metrics.activeRowCount ?? visiblePointCount)
        : aggregateRenderedCount,
      lodPointBudget: visualizationMode === 'points'
        ? visiblePointCount
        : MAX_BUBBLE_AGGREGATES_PER_SUBPLOT * Math.max(1, this.aggregatePlots.length),
      lodStride: visualizationMode === 'points'
        ? 1
        : Math.max(1, Math.ceil(aggregateTotalCount / Math.max(1, aggregateRenderedCount))),
      overviewRepresentativeCount: 0,
      uploadBytes: this.gpu?.uploadBytes ?? 0,
      cacheBytes: this.gpu === null
        ? 0
        : this.gpu.cacheWidth * this.gpu.cacheHeight * 8,
      cacheReady: this.cacheReady && !this.isViewOutdated,
      coalescedFrameCount: this.coalescedFrameCount,
      deviceLimits: this.context === null ? undefined : {
        maxBufferSize: this.context.limits.maxBufferSize,
        maxStorageBufferBindingSize: this.context.limits.maxStorageBufferBindingSize,
        maxStorageBuffersPerShaderStage: this.context.limits.maxStorageBuffersPerShaderStage,
      },
      estimatedPeakBytes: residentBytes + (this.gpu === null ? 0 : MAX_UPLOAD_STAGING_BYTES),
      exactReady: this.firstFrameResolved,
      interactionCacheOverscan: INTERACTION_CACHE_OVERSCAN,
      interactiveReady: this.interactiveFrameResolved,
      residentBytes,
      requiredBufferSize: requirements.requiredBufferSize,
      requiredStorageBufferBindingSize: requirements.requiredStorageBufferBindingSize,
      submittedFrameCount: this.submittedFrameCount,
      clientView: this.clientViewEvaluation === null ? undefined : {
        activePointCount: this.clientViewEvaluation.metrics.activeRowCount,
        evaluationBackend: this.clientViewEvaluation.metrics.backend,
        evaluationMs: this.clientViewEvaluation.metrics.durationMs,
        revision: this.clientViewEvaluation.revision,
        appliedRevision: this.gpu?.clientViewAppliedEvaluation?.revision ?? null,
        pending: this.gpu === null || this.isViewOutdated,
        sourceUploadBytes: 0,
        totalSourceUploadBytes: this.totalSourceUploadBytes,
        sourceBufferBuildCount: this.sourceBufferBuildCount,
        styleSource: this.clientViewEvaluation.sourceStyleMode === 'ignore'
          ? 'client-only'
          : Object.values(this.clientViewEvaluation.styles)
              .some((channel) => channel !== undefined)
            ? 'client-composed'
            : 'source',
        viewUploadBytes: this.clientViewUploadBytes,
      },
    };
  }

  /** Wait for work already submitted to this plot's GPU queue. */
  async waitForGpuIdle(): Promise<void> {
    await this.ready;
    // A frame in work submits its next part as soon as the GPU is idle.
    do {
      await this.clientViewResourceTask;
      if (this.context !== null) await waitForGpuWork(this.context.device.queue);
    } while (this.exactFrame !== null);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetime.abort();
    this.pendingSelectionBits = undefined;
    if (!this.firstFrameResolved) {
      this.firstFrameResolved = true;
      this.resolveFirstFrame();
    }
    if (!this.interactiveFrameResolved) {
      this.interactiveFrameResolved = true;
      this.resolveInteractiveFrame();
    }
    this.rebuildVersion += 1;
    this.waiting = null;
    this.latestCounts = null;
    this.settleRebuilds();
    if (this.animationFrame !== 0) {
      globalThis.cancelAnimationFrame(this.animationFrame);
      this.animationFrame = 0;
    }
    if (this.streamingPreviewTimer !== null) {
      globalThis.clearTimeout(this.streamingPreviewTimer);
      this.streamingPreviewTimer = null;
    }
    globalThis.clearTimeout(this.bubbleTimer);
    globalThis.clearTimeout(this.releaseTimer);
    globalThis.clearTimeout(this.restTimer);
    this.destroyResources();
    this.gpuTimer?.dispose();
    this.gpuTimer = null;
    this.context?.canvasContext.unconfigure();
    this.context?.release();
    this.context = null;
    this.emitMetrics({ phase: 'dispose' });
  }

  private async initialize(): Promise<void> {
    const startedAt = performance.now();
    try {
      const requirements = calculateWebgpuBufferRequirements(this.pointCapacity);
      const context = await leaseWebgpuContext({
        canvas: this.rendererOptions.canvas,
        onDeviceLost: (info) => this.handleDeviceLost(info),
        powerPreference: 'high-performance',
        requestTimestampQuery: this.rendererOptions.requestTimestampQuery ?? true,
        requiredBufferSize: requirements.requiredBufferSize,
        requiredStorageBufferBindingSize: requirements.requiredStorageBufferBindingSize,
        sharedGpu: this.rendererOptions.sharedGpu,
      });
      if (this.disposed) {
        context.release();
        return;
      }
      this.context = context;
      this.gpuTimer = new WebgpuTimestampProfiler(
        context.device,
        context.timestampQuerySupported,
      );
      this.emitMetrics({
        durationMs: performance.now() - startedAt,
        gpuTimerSupported: context.timestampQuerySupported,
        phase: 'init',
        pointCount: this.options.columns.x.length,
        detail: JSON.stringify({
          backend: 'webgpu',
          limits: context.limits,
          timestampQuerySupported: context.timestampQuerySupported,
        }),
      });
      await this.rebuildResources();
    } catch (error) {
      this.hasFailed = true;
      this.emitMetrics({
        durationMs: performance.now() - startedAt,
        phase: 'init',
        pointCount: this.options.columns.x.length,
        detail: JSON.stringify({
          backend: 'webgpu',
          error: error instanceof Error ? error.message : String(error),
          status: 'error',
        }),
      });
      throw error;
    }
  }

  private async replaceRows(): Promise<void> {
    try {
      await this.rebuildResources();
      this.reportRecovery();
    } catch (error) {
      this.hasFailed = true;
      if (!this.disposed) this.rendererOptions.lifecycle?.onError?.(error);
    }
  }

  private reportRecovery(): void {
    if (this.gpu === null || !this.hasFailed) return;
    this.hasFailed = false;
    this.rendererOptions.lifecycle?.onRecovered?.();
  }

  /** Brings the newest rows to the graphics card. The ones that come meanwhile wait for the picture of these. */
  private async rebuildResources(): Promise<void> {
    const context = this.context;
    if (context === null || this.disposed) return;
    const version = ++this.rebuildVersion;
    this.awaitsPicture = false;
    let isAccepted = false;
    let isReady = false;
    try {
      if (this.gpu !== null) {
        await waitForGpuWork(context.device.queue);
        if (this.disposed || version !== this.rebuildVersion) return;
      }
      const { columns, spec } = this.latestOptions;
      validatePointColumns(this.clientViewEvaluation === null ? columns : this.sourceColumns, spec);
      assertPackedStylesCanRebuild(this.rendererOptions.packedStyles, columns.x.length);
      if (this.gpu !== null) this.destroyResources();
      this.takeWaiting();
      isAccepted = true;
      await this.createResources(context, version);
      isReady = true;
    } finally {
      if (version === this.rebuildVersion) {
        this.builtVersion = version;
        this.awaitsPicture = isReady && this.gpu !== null;
        // Options that are not valid wait for an application that corrects them.
        this.isRejected = !isAccepted;
        this.rebuildWaiting();
        if (!this.isRebuilding && !this.awaitsRebuild) this.settleRebuilds();
      }
    }
  }

  private async createResources(context: LeasedWebgpuContext, version: number): Promise<void> {
    const startedAt = performance.now();
    const isStale = () => this.disposed || version !== this.rebuildVersion || this.isRefilled;
    const columns = this.clientViewEvaluation === null ? this.options.columns : this.sourceColumns;
    const { spec } = this.options;
    if (!this.hasPicture) void this.showSample(context, version).catch(() => undefined);
    const next = await createGpuResources(
      context,
      columns,
      spec,
      this.rendererOptions.indexedStyle === true,
      this.rendererOptions.packedStyles,
      this.pointCapacity,
      this.rendererOptions.dataDomain,
      this.clientViewEvaluation !== null,
      this.lifetime.signal,
      // A growing source writes into its buffers, so only complete ones are shared.
      this.rendererOptions.pointCapacity === undefined,
      this.showsPoints,
    );
    if (isStale()) {
      destroyGpuResources(next);
      return;
    }
    this.totalSourceUploadBytes += next.uploadBytes;
    this.sourceBufferBuildCount += 1;
    this.originRun.cancel();
    this.gpu = next;
    if (this.isViewOutdated) {
      await this.applyClientViewResources();
      if (isStale()) return;
    }
    this.deleteAggregateResources();
    this.aggregateDirty = true;
    this.cacheReady = false;
    this.cacheSnapshot = null;
    this.sampleReady = false;
    this.exactRequested = true;
    this.updateSelectedRows();
    this.emitMetrics({
      durationMs: performance.now() - startedAt,
      phase: 'buffer-upload',
      pointCount: columns.x.length,
      uploadBytes: next.uploadBytes,
      detail: JSON.stringify({
        backend: 'webgpu',
        compactSelectionOverlay: true,
        precisionEncoding: 'normalized-f32',
        styleMode: next.styles.mode,
        styleStrideBytes: next.styles.byteLength / Math.max(1, next.pointCapacity),
        uploadBytes: next.uploadBytes,
        xSorted: next.xSorted,
      }),
    });
    this.scheduleDraw();
  }

  /** Draws some of the points while the others are on their way to the GPU. */
  private async showSample(context: LeasedWebgpuContext, version: number): Promise<void> {
    const { indexedStyle, packedStyles } = this.rendererOptions;
    const { options: { spec } } = this;
    if (!this.showsPoints || indexedStyle === true || packedStyles !== undefined) return;
    const columns = createScatterSample(this.clientViewEvaluation?.renderColumns ?? this.options.columns, spec.plots.map(({ yKey }) => yKey));
    if (columns === null) return;
    const gpu = await createGpuResources(context, columns, spec, false, undefined, undefined, undefined, true, this.lifetime.signal);
    const { canvasSize: canvas, options } = this;
    if (!this.disposed && version === this.rebuildVersion && options.spec === spec && !this.hasPicture && canvas.width > 0 && canvas.height > 0) {
      const theme = options.theme ?? DEFAULT_THEME;
      const layout = createFastScatterLayout(spec, {
        focusedPlotId: options.focusedPlotId, heightCssPx: this.heightCssPx, navigatorCssPx: options.navigatorCssPx, widthCssPx: this.widthCssPx,
      });
      this.sizeCanvas();
      const encoder = context.device.createCommandEncoder({ label: 'm-scatter-webgpu/sample' });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          clearValue: toGpuColor(theme.backgroundColor), loadOp: 'clear', storeOp: 'store', view: context.canvasContext.getCurrentTexture().createView(),
        }],
        label: 'm-scatter-webgpu/sample',
      });
      for (const [index, plot] of gpu.plots.entries()) {
        const rect = layout.plotRects[index] && rectToDevicePixels(layout.plotRects[index], this.devicePixelRatio);
        const yRange = options.viewport.yByPlot[plot.plotId];
        if (rect === undefined || yRange === undefined) continue;
        writePlotUniforms(context.device, plot.uniformBuffer, {
          canvasHeight: canvas.height, canvasWidth: canvas.width, devicePixelRatio: this.devicePixelRatio, indexedPass: false,
          opacityScale: normalizeFastScatterOpacityScale(options.opacityScale),
          plotHeight: rect.heightCssPx, plotWidth: rect.widthCssPx, plotX: rect.xCssPx, plotY: rect.yCssPx,
          pointIndexBase: 0, pointSizeScale: normalizeFastScatterPointSizeScale(options.pointSizeScale), selectedIndexMode: 0, selectedPass: false,
          styles: gpu.styles, theme, xIndexOrigin: 0, xRange: encodeFastScatterWebgpuRange(options.viewport.x, gpu.x.encoding), xReadMode: getXReadMode(gpu),
          yRange: encodeFastScatterWebgpuRange(yRange, plot.y.encoding), yStorageMode: plot.y.storageMode,
        });
        setScissor(pass, rect, canvas);
        pass.setBindGroup(0, plot.bindGroup);
        pass.setPipeline(gpu.backgroundPipeline);
        pass.draw(3);
        pass.setPipeline(gpu.pointPipeline);
        pass.draw(4, columns.x.length);
      }
      pass.end();
      context.device.queue.submit([encoder.finish()]);
    }
    destroyGpuResources(gpu);
  }

  private get showsPoints(): boolean {
    return normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points';
  }

  /** Whether the GPU still lacks something that the mode shows. */
  private get isViewOutdated(): boolean {
    const { clientViewEvaluation: evaluation, gpu, showsPoints } = this;
    return gpu !== null && ((showsPoints && gpu.lacksStyles) || (evaluation !== null &&
      (gpu.clientViewAppliedEvaluation !== evaluation || (showsPoints && gpu.styledEvaluation !== evaluation))));
  }

  private async addSourceStyles(gpu: GpuResources): Promise<void> {
    const { device } = this.context!;
    const styles = await ScatterPointStyles.fromColumns(
      device, this.clientViewEvaluation === null ? this.options.columns : this.sourceColumns, gpu.pointCapacity,
    );
    if (this.disposed || this.gpu !== gpu || !gpu.lacksStyles) {
      styles.destroy();
      return;
    }
    if (gpu.styles === gpu.sourceStyles) gpu.styles = styles;
    gpu.sourceStyles.destroy();
    gpu.sourceStyles = styles;
    gpu.lacksStyles = false;
    gpu.uploadBytes += styles.byteLength;
    this.totalSourceUploadBytes += styles.byteLength;
    recreatePlotBindGroups(device, gpu);
    this.exactRequested = true;
    this.scheduleDraw();
  }

  private applyClientViewResources(): Promise<void> {
    if (this.clientViewResourceTask !== null) return this.clientViewResourceTask;
    // Retain only the latest requested projection plus one in-flight upload.
    // Rapid mutations must not queue closures retaining every derived array.
    const task = Promise.resolve().then(async () => {
      while (!this.disposed && this.isViewOutdated) {
        if (this.showsPoints && this.gpu!.lacksStyles) {
          await this.addSourceStyles(this.gpu!);
          continue;
        }
        if (this.clientViewEvaluation === null) return;
        // During a brush in a linked chart, each picture is finished before the next one takes the latest rows.
        if (this.isFinishing || (this.exactFrame !== null && this.followsBrush(this.clientViewEvaluation))) {
          await waitForGpuWork(this.context!.device.queue);
          continue;
        }
        await this.materializeClientViewResources(this.clientViewEvaluation);
      }
    }).finally(() => { this.clientViewResourceTask = null; });
    this.clientViewResourceTask = task;
    return task;
  }

  /** Whether only the rows change, and the last picture can stay until the next one is ready. */
  private followsBrush({ activeMask, renderColumns, sourceStyleMode }: FastScatterClientViewEvaluation): boolean {
    const shown = this.gpu?.clientViewAppliedEvaluation;
    return this.cacheReady && shown != null && isPreviewRowMask(activeMask) &&
      this.showsPoints &&
      shown.sourceStyleMode === sourceStyleMode && hasSameStyles(shown.renderColumns, renderColumns) &&
      shown.renderColumns.x === renderColumns.x &&
      Object.keys(renderColumns.y).every((key) => shown.renderColumns.y[key] === renderColumns.y[key]);
  }

  private async materializeClientViewResources(
    evaluation: FastScatterClientViewEvaluation,
  ): Promise<void> {
    const context = this.context;
    const gpu = this.gpu;
    if (context === null || gpu === null || this.disposed) return;
    if (this.clientViewEvaluation !== evaluation) return;
    const startedAt = performance.now();
    const previous = gpu.clientViewAppliedEvaluation;
    const { transformedX, transformedYKeys } = evaluation;
    const showsAllRows = evaluation.metrics.activeRowCount === evaluation.metrics.rowCount;
    const sameMask = gpu.showsAllRows === showsAllRows && (showsAllRows || previous?.activeMask === evaluation.activeMask);
    const followsBrush = this.followsBrush(evaluation);
    let viewUploadBytes = sameMask ? 0 : evaluation.activeMask.byteLength;
    let committed = false;
    let computedStyles: ScatterPointStyles | null = null;
    // Plots keep their columns while the coordinates stay the same. An origin can
    // move until the commit, so nothing before it may hold on to their buffers.
    const keepsX = transformedX ? previous?.renderColumns.x === evaluation.renderColumns.x : previous?.transformedX !== true;
    const keepsY = ({ yKey }: PlotResources) => transformedYKeys.has(yKey)
      ? previous?.renderColumns.y[yKey] === evaluation.renderColumns.y[yKey]
      : previous?.transformedYKeys.has(yKey) !== true;
    const created: EncodedColumn[] = [];
    const createColumn = async (values: ArrayLike<number>, name: string) => {
      const column = await createEncodedColumn(
        context.device, values, `m-scatter-webgpu/client-view/${name}`, gpu.pointCapacity,
      );
      created.push(column);
      viewUploadBytes += column.byteLength;
      return column;
    };
    try {
      const nextX = transformedX && !keepsX ? await createColumn(evaluation.renderColumns.x, 'x') : gpu.sourceX;
      if (nextX !== gpu.sourceX) await runInSlices(checkScatterXOrder(evaluation.renderColumns.x), () => this.clientViewEvaluation === evaluation);
      const nextYByKey = new Map<string, EncodedColumn>();
      for (const plot of gpu.plots) {
        const values = evaluation.renderColumns.y[plot.yKey];
        if (keepsY(plot) || nextYByKey.has(plot.yKey) || !transformedYKeys.has(plot.yKey) || values === undefined) continue;
        nextYByKey.set(plot.yKey, await createColumn(values, `y/${plot.yKey}`));
      }

      const { showsPoints: showsStyles } = this;
      const styled = gpu.styledEvaluation;
      const reuseStyles = !showsStyles || (styled?.sourceStyleMode === evaluation.sourceStyleMode &&
        hasSameStyles(styled.renderColumns, evaluation.renderColumns));
      const hasComputedStyles = Object.values(evaluation.styles).some((channel) => channel !== undefined);
      if (!reuseStyles && (evaluation.sourceStyleMode === 'ignore' || hasComputedStyles)) {
        const { packedStyles } = this.rendererOptions;
        if (evaluation.sourceStyleMode === 'preserve' && packedStyles !== undefined && !('data' in packedStyles)) {
          const composed = await ScatterPointStyles.compose(gpu.sourceStyles, evaluation);
          computedStyles = composed;
        } else {
          // The columns must stay where they are until the styles are there. No frame moves them meanwhile.
          this.originRun.cancel();
          const floats = new Map([gpu.sourceX, ...gpu.plots.map(({ sourceY }) => sourceY)]
            .filter(({ encoding: { offset, scale }, values }) => values instanceof Float32Array && offset === 0 && scale === 1).map(({ buffer, values }) => [values as unknown, buffer]));
          computedStyles = await ScatterPointStyles.fromColumns(
            context.device, evaluation.renderColumns, gpu.pointCapacity, {
              base: gpu.styles === gpu.sourceStyles ? null : gpu.styles, floats, isGrowing: this.rendererOptions.pointCapacity !== undefined,
            },
          );
        }
      }
      if (this.disposed || this.gpu !== gpu || this.clientViewEvaluation !== evaluation) return;

      if (!sameMask) {
        writeWords(context.device.queue, gpu.visibleBuffer, evaluation.activeMask);
        gpu.showsAllRows = showsAllRows;
      }
      const keepsCoordinates = keepsX && gpu.plots.every(keepsY);
      const isSamePicture = previous !== null && !showsStyles && sameMask && keepsCoordinates;
      if (!isSamePicture) this.cancelExactFrame();
      if (!keepsCoordinates) this.originRun.cancel();
      gpu.clientViewAppliedEvaluation = evaluation;
      if (showsStyles) gpu.styledEvaluation = evaluation;
      if (!keepsX) gpu.x = nextX;
      gpu.xIndexedMode = 0;
      gpu.xSorted = isScatterXSorted(evaluation.renderColumns.x);
      for (const plot of gpu.plots) if (!keepsY(plot)) plot.y = nextYByKey.get(plot.yKey) ?? plot.sourceY;
      const previousBuffers = gpu.clientViewBuffers;
      gpu.clientViewBuffers = new Set([
        ...(gpu.x === gpu.sourceX ? [] : [gpu.x.buffer]),
        ...gpu.plots.filter(({ sourceY, y }) => y !== sourceY).map(({ y }) => y.buffer),
      ]);
      const previousStyles = gpu.styles;
      if (!reuseStyles) gpu.styles = computedStyles ?? gpu.sourceStyles;
      computedStyles?.takeOver();
      viewUploadBytes += computedStyles?.uploadBytes ?? 0;
      recreatePlotBindGroups(context.device, gpu);
      committed = true;
      for (const buffer of previousBuffers) {
        if (!gpu.clientViewBuffers.has(buffer)) buffer.destroy();
      }
      if (previousStyles !== gpu.styles && previousStyles !== gpu.sourceStyles) previousStyles.destroy();

      this.clientViewUploadBytes = viewUploadBytes;
      gpu.uploadBytes += viewUploadBytes;
      if (!isSamePicture) {
        if (!keepsCoordinates) this.forgetCounts();
        else if (!sameMask) this.aggregationProvider.forgetFilter();
        this.aggregationRun.cancel();
        this.aggregateDirty = true;
        this.stopGrowing();
        if (!followsBrush) {
          this.cacheReady = false;
          this.cacheSnapshot = null;
        }
        this.sampleReady = false;
        this.exactRequested = true;
      }
      this.emitMetrics({
        durationMs: performance.now() - startedAt,
        phase: 'buffer-upload',
        pointCount: evaluation.metrics.rowCount,
        uploadBytes: viewUploadBytes,
        detail: JSON.stringify({
          activePointCount: evaluation.metrics.activeRowCount,
          backend: 'webgpu',
          evaluationMs: evaluation.metrics.durationMs,
          operation: 'client-view-update',
          revision: evaluation.revision,
          sourceUploadBytes: 0,
          viewUploadBytes,
        }),
      });
      if (this.exactRequested) this.scheduleDraw();
    } finally {
      if (!committed) {
        computedStyles?.destroy();
        for (const { buffer } of created) buffer.destroy();
      }
    }
  }

  private updateSelectedRows(): void {
    this.guard(() => { this.uploadSelectedRows(); });
  }

  private uploadSelectedRows(): void {
    const { gpu } = this;
    this.hasNewSelection = false;
    if (this.context === null || gpu === null) return;
    const startedAt = performance.now();
    const { columns } = this.options;
    const { x, sourceIndex } = columns;
    const rows = getRows(this.options, 'selectedSourceIndices') ?? new Uint32Array(0);
    let selection: SelectionBits | null = getKnownBits(rows, columns, gpu.pointCapacity);
    if (selection !== null) {
      this.selectionRun.cancel();
    } else if (this.showsPoints) {
      this.selectionRun.cancel();
      selection = createSelectionBits(
        listRows(rows), x.length, gpu.identitySourceOrder ? undefined : sourceIndex,
        gpu.inverseSourceIndex, gpu.identitySourceOrder ? gpu.pointCapacity : x.length,
      );
    } else {
      // Heat maps and bubbles show the selection in their counts, which look for the same rows.
      const work = gpu.identitySourceOrder && gpu.pointCapacity > x.length
        ? createSelectionBitsInSteps(listRows(rows), x.length, undefined, undefined, gpu.pointCapacity)
        : this.aggregationProvider.findSelectedRows(rows, columns);
      selection = this.selectionRun.start(work, (found) => {
        if (this.gpu !== gpu) return;
        this.showSelection(found, startedAt);
        this.exactRequested = true;
        this.scheduleDraw();
      });
    }
    if (selection !== null) this.showSelection(selection, startedAt);
    this.exactRequested = true;
    this.scheduleDraw();
  }

  private showSelection({ bitset: upload, count, pending }: SelectionBits, startedAt: number): void {
    const { context, gpu } = this;
    if (context === null || gpu === null) return;
    this.pendingSelectionBits = pending ? upload : undefined;
    const dense = count > 0;
    const requiredCapacity = Math.max(1, nextPowerOfTwo(upload.length));
    let bufferChanged = false;
    if (requiredCapacity > gpu.selectedCapacity) {
      this.cancelExactFrame();
      gpu.selectedBuffer.destroy();
      gpu.selectedBuffer = context.device.createBuffer({
        label: 'm-scatter-webgpu/selected-bitset',
        size: requiredCapacity * Uint32Array.BYTES_PER_ELEMENT,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      });
      gpu.selectedCapacity = requiredCapacity;
      bufferChanged = true;
    }
    writeWords(context.device.queue, gpu.selectedBuffer, upload);
    gpu.selectedCount = count;
    gpu.selectedDense = dense;
    if (bufferChanged) recreatePlotBindGroups(context.device, gpu);
    this.emitMetrics({
      durationMs: performance.now() - startedAt,
      phase: 'selection',
      pointCount: this.options.columns.x.length,
      selectedPointCount: count,
      uploadBytes: upload.byteLength,
      detail: JSON.stringify({
        backend: 'webgpu',
        sampledOverlay: true,
        selectionBitsetUpload: dense,
        operation: 'selected-index-overlay',
        uploadBytes: upload.byteLength,
      }),
    });
  }

  private scheduleDraw(): void {
    if (this.animationFrame !== 0 || this.disposed) {
      if (this.animationFrame !== 0) this.coalescedFrameCount += 1;
      return;
    }
    this.animationFrame = globalThis.requestAnimationFrame(() => {
      this.animationFrame = 0;
      this.drawFrame();
    });
  }

  private drawCachedFrameImmediately(): void {
    if (this.easterEggPlayback !== null) {
      this.exactRequested = true;
      this.scheduleDraw();
      return;
    }
    this.cancelAnimationFrame();
    this.drawCachedFrame();
  }

  private cancelAnimationFrame(): void {
    if (this.animationFrame === 0) return;
    globalThis.cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.coalescedFrameCount += 1;
  }

  private drawFrame(): void {
    // The rows that a stream added in the meantime come with the next frame.
    if (this.exactFrame?.isGrowing === true && this.canGrowFrame()) {
      this.pendingDraw = true;
      return;
    }
    if (this.isFinishing) {
      this.exactFrame!.isBehind = true;
      return;
    }
    const cachedFrame = !this.exactRequested && this.cacheReady && this.cacheSnapshot !== null;
    if (!cachedFrame && (this.canFollow() ? this.partsInWork >= MAX_PARTS_IN_WORK : this.inFlightExactFrameCount >= 1)) {
      this.coalescedFrameCount += 1;
      this.pendingDraw = true;
      return;
    }
    if (cachedFrame) {
      this.drawCachedFrame();
      return;
    }
    this.drawExactFrame(this.cacheReady && (this.isMoving || isPreviewRowMask(this.options.columns.activeMask)) ? GESTURE_SLICE_MS : EXACT_SLICE_MS);
  }

  /** Whether the frame in work ends before anything changes. Changes that come fast would cancel all frames otherwise. */
  private get isFinishing(): boolean {
    return this.exactFrame !== null && this.canceledFrameCount >= MAX_CANCELED_FRAMES;
  }

  private drawExactFrame(sliceMs = EXACT_SLICE_MS): void {
    this.guard(() => { this.startExactFrame(sliceMs); });
  }

  private startExactFrame(sliceMs: number): void {
    const context = this.context;
    const gpu = this.gpu;
    if (this.isViewOutdated || this.isRefilled) return;
    const canvas = this.canvasSize;
    if (
      this.disposed || context === null || gpu === null ||
      canvas.width <= 0 || canvas.height <= 0 ||
      this.widthCssPx <= 0 || this.heightCssPx <= 0
    ) return;

    this.cancelExactFrame();
    if (this.hasNewSelection) this.updateSelectedRows();
    this.cancelAnimationFrame();
    this.exactRequested = false;
    // The canvas keeps what it shows until the first counts are there.
    if (!this.prepareAggregate(context.device, gpu)) return;
    this.sharpenPositions(context.device, gpu);
    const visualizationMode = normalizeFastScatterVisualizationMode(this.options.visualizationMode);
    const isPoints = visualizationMode === 'points';
    const isFollowing = this.canFollow();
    const frame: ExactFrame = {
      encoder: context.device.createCommandEncoder({ label: 'm-scatter-webgpu/frame' }),
      isBehind: false,
      isGrowing: this.canGrowFrame(),
      nextStep: null,
      // The other modes count only the rows in view.
      overscan: !isPoints ? 1 : Math.min(isFollowing ? MOVING_OVERSCAN : INTERACTION_CACHE_OVERSCAN, getMaxOverscan(context.device, canvas)),
      sliceMs: isFollowing ? GESTURE_SLICE_MS : sliceMs,
      steps: this.encodeExactFrame(() => frame, context, gpu),
      viewport: this.options.viewport,
      part: NO_STEP,
      work: new Map(),
    };
    this.exactFrame = frame;
    this.continueExactFrame(context, frame);
  }

  /** Moves the origin of columns that are too coarse for this view. Many rows take several frames. */
  private sharpenPositions(device: GPUDevice, gpu: GpuResources): void {
    if (this.originRun.busy || !this.showsPoints) return;
    const canvas = this.canvasSize;
    const { viewport } = this.options;
    const users: ColumnUser[] = [];
    const add = (column: EncodedColumn, range: FastScatterRange | undefined, sizePx: number, plot?: PlotResources) => {
      if (range === undefined || column.values === undefined || column.storageMode !== 0) return;
      users.push({ column, origin: column.encoding.offset, plot, range, sizePx });
    };
    if (gpu.xIndexedMode === 0) add(gpu.x, viewport.x, canvas.width);
    for (const plot of gpu.plots) add(plot.y, viewport.yByPlot[plot.plotId], canvas.height, plot);
    const moves = findOriginMoves<EncodedColumn, ColumnUser>(users);
    if (moves.length === 0) return;
    const move = (moved: ReadonlyMap<ColumnMove, EncodedColumn>) => {
      this.cancelExactFrame();
      this.stopGrowing();
      const previous = new Set(gpu.plots.map(({ y }) => y));
      for (const [{ column, isReplaced, users }, next] of moved) {
        if (isReplaced) {
          if (gpu.clientViewBuffers.delete(column.buffer)) gpu.clientViewBuffers.add(next.buffer);
          releaseEncodedColumn({ ...column });
          Object.assign(column, next);
          continue;
        }
        gpu.clientViewBuffers.add(next.buffer);
        for (const { plot } of users) plot!.y = next;
      }
      for (const { sourceY, y } of gpu.plots) for (const column of [sourceY, y]) previous.delete(column);
      for (const column of previous) {
        gpu.clientViewBuffers.delete(column.buffer);
        releaseEncodedColumn(column);
      }
      recreatePlotBindGroups(device, gpu);
    };
    const work = moveColumns(device, moves, gpu.pointCapacity);
    const moved = this.originRun.start(work, (result) => {
      move(result);
      this.exactRequested = true;
      this.scheduleDraw();
    });
    if (moved !== null) move(moved);
  }

  /** Buffers and textures of the frame may change after this. */
  private cancelExactFrame(): void {
    const frame = this.exactFrame;
    if (frame === null) return;
    this.exactFrame = null;
    this.canceledFrameCount += 1;
    frame.timing?.cancel?.();
    // It may have drawn some of its rows.
    if (frame.isGrowing) this.stopGrowing();
    else destroySelectedLayer(frame.selected);
  }

  /** Whether the rows that a stream added can go on top of the last frame. */
  private canGrowFrame(): boolean {
    const snapshot = this.cacheSnapshot;
    return this.cacheReady && this.streamingAppendPending && snapshot?.canGrow === true && this.easterEggPlayback === null &&
      this.clientViewEvaluation === (this.gpu?.clientViewAppliedEvaluation ?? null) && (snapshot.selected !== null || this.gpu?.selectedCount === 0) &&
      normalizeFastScatterVisualizationMode(this.options.visualizationMode) === 'points' &&
      areViewportsEqual(snapshot.view, this.options.viewport);
  }

  /** The last frame no longer matches the options, so the next one has to draw all rows. */
  private stopGrowing(): void {
    if (this.cacheSnapshot !== null) this.cacheSnapshot.canGrow = false;
  }

  /** Hands the steps of a frame to the GPU, as many at once as it finishes in a short time. */
  private continueExactFrame(context: LeasedWebgpuContext, frame: ExactFrame): void {
    while (this.partsInWork < MAX_PARTS_IN_WORK || this.canceledFrameCount >= MAX_RESIZED_FRAMES) {
      do {
        const { nextStep: next, part } = frame;
        if (next !== null) {
          frame.part = { speed: next.speed, work: addWork(part.work, next.work) };
          frame.work = addStep(frame.work, next);
        }
        const step = frame.steps.next();
        if (step.done === true) return;
        frame.nextStep = step.value;
      } while (getStepMs(frame.part) === 0 || (
        frame.nextStep.speed === frame.part.speed && getStepMs(frame.part) + getStepMs(frame.nextStep) <= frame.sliceMs
      ));
      this.submitExactFrame(context, frame);
      this.watchPart(context, frame);
      frame.part = NO_STEP;
    }
  }

  /** Learns how long the GPU takes for this work, and gives it more work after that. */
  private watchPart(context: LeasedWebgpuContext, { part: { speed, work } }: ExactFrame, onDone?: () => void): void {
    const submittedAt = performance.now();
    this.partsInWork += 1;
    void waitForGpuWork(context.device.queue).then(() => {
      const now = performance.now();
      const durationMs = now - Math.max(submittedAt, this.gpuIdleAt);
      usualSpeed.learn(durationMs, work);
      if (speed !== usualSpeed) speed.learn(durationMs, work);
      this.gpuIdleAt = now;
    }, () => undefined).then(() => {
      this.partsInWork -= 1;
      if (this.disposed) return;
      this.guard(() => {
        onDone?.();
        const frame = this.exactFrame;
        if (frame !== null) this.continueExactFrame(context, frame);
        else if (this.exactRequested && this.canFollow()) this.drawExactFrame();
      });
    });
  }

  private submitExactFrame(context: LeasedWebgpuContext, frame: ExactFrame): void {
    context.device.queue.submit([frame.encoder.finish()]);
    frame.encoder = context.device.createCommandEncoder({ label: 'm-scatter-webgpu/frame' });
  }

  private *encodeExactFrame(
    getFrame: () => ExactFrame, context: LeasedWebgpuContext, gpu: GpuResources,
  ): Generator<FrameStep, void, undefined> {
    const frame = getFrame();
    const { options } = this;
    const canvas = this.canvasSize;
    const startedAt = performance.now();
    this.ensureCacheTexture(context.device, context.format, gpu, canvas.width, canvas.height);
    const theme = options.theme ?? DEFAULT_THEME;
    const layout = createFastScatterLayout(options.spec, {
      focusedPlotId: options.focusedPlotId,
      heightCssPx: this.heightCssPx,
      navigatorCssPx: options.navigatorCssPx,
      widthCssPx: this.widthCssPx,
    });
    const displayRenderPlan = layout.plotRects.map((rect) =>
      rectToDevicePixels(rect, this.devicePixelRatio)
    );
    const renderPlan = displayRenderPlan.map((rect) => addMargins(rect, frame.overscan));
    const easterEggFrame = this.createEasterEggFrame(gpu);
    const renderViewport = addViewportMargins(options.viewport, displayRenderPlan, renderPlan);
    const visualizationMode = normalizeFastScatterVisualizationMode(
      options.visualizationMode,
    );
    const frameAggregation = this.aggregation;
    const aggregateResidentBytes = calculateAggregateGpuResidentBytes(this.aggregatePlots);
    const drawColumns = gpu.clientViewAppliedEvaluation?.renderColumns ?? options.columns;
    const overview = visualizationMode === 'points' && !this.streamingAppendPending
      ? resolveScatterDensityOverview(
          options.columns, options.viewport, options.overviewMode,
          gpu.plots.map(({ plotId, yKey }, index) => {
            const rect = layout.plotRects[index];
            return { areaCssPx: rect === undefined ? 0 : rect.widthCssPx * rect.heightCssPx, plotId, yKey };
          }),
        )
      : null;
    const userPointSizeScale = normalizeFastScatterPointSizeScale(options.pointSizeScale);
    const maxPlotWidthCssPx = layout.plotRects.reduce(
      (max, rect) => Math.max(max, rect.widthCssPx),
      1,
    );
    const xSpan = Math.abs(renderViewport.x.max - renderViewport.x.min);
    const xPadding = (xSpan * gpu.styles.maxPointSize * userPointSizeScale) / maxPlotWidthCssPx;
    const { isGrowing } = frame;
    const rowCount = drawColumns.x.length;
    const rowsInView = getVisibleRows(drawColumns.x, {
      max: renderViewport.x.max + xPadding,
      min: renderViewport.x.min - xPadding,
    }, gpu.xSorted);
    const visibleRange = !isGrowing ? rowsInView
      : { end: rowsInView.end, start: Math.min(rowsInView.end, Math.max(rowsInView.start, this.cacheSnapshot!.rowCount)) };
    const visibleCount = visibleRange.end - visibleRange.start;
    const rowsInViewCount = rowsInView.end - rowsInView.start;
    const order = gpu.styles.hasOneColor ? 'any' : gpu.xSorted ? 'sorted' : 'last-first';
    this.lastVisibleRange = rowsInView;
    const timingMetadata = { cpuDurationMs: 0, drawCalls: 0, visibleCount: rowsInViewCount };
    const timingFrame = this.gpuTimer?.beginFrame((gpuDurationMs) => {
      if (this.disposed || this.gpu !== gpu) return;
      this.lastExactGpuMs = gpuDurationMs;
      this.emitMetrics({
        aggregateCount: frameAggregation?.kind === 'bubble'
          ? frameAggregation.totalAggregateCount
          : undefined,
        cellCount: frameAggregation?.kind === 'heatmap'
          ? frameAggregation.totalCellCount
          : undefined,
        displayMode: visualizationMode,
        drawCalls: timingMetadata.drawCalls,
        durationMs: timingMetadata.cpuDurationMs,
        gpuDurationMs,
        gpuTimerSupported: true,
        phase: 'render',
        pointCount: options.columns.x.length,
        populatedCellCount: frameAggregation?.kind === 'heatmap'
          ? frameAggregation.totalPopulatedCellCount
          : undefined,
        selectedPointCount: gpu.selectedCount,
        subplotCount: gpu.plots.length,
        visiblePointCount: timingMetadata.visibleCount,
        detail: JSON.stringify({
          aggregate: createAggregateMetricDetail(
            frameAggregation,
            this.aggregationBackend,
          ),
          backend: 'webgpu',
          cacheBytes: gpu.cacheWidth * gpu.cacheHeight * 8,
          cachedInteractionFrame: false,
          coalescedFrameCount: this.coalescedFrameCount,
          cpuDurationMs: timingMetadata.cpuDurationMs,
          lodPointCount: rowsInViewCount,
          lodPointBudget: rowsInViewCount,
          lodStride: 1,
          settledExact: true,
          settledPointCoverage: 1,
          estimatedPeakBytes:
            calculateGpuResidentBytes(gpu) + aggregateResidentBytes + MAX_UPLOAD_STAGING_BYTES,
          profileOnly: true,
          progressiveExact: false,
          residentBytes: calculateGpuResidentBytes(gpu) + aggregateResidentBytes,
          submittedFrameCount: this.submittedFrameCount,
        }),
      });
    }) ?? null;
    frame.timing = timingFrame;
    const densityPlots = overview?.active === true && visibleCount > 0
      ? gpu.plots.flatMap((plot, index): ScatterDensityPlot[] => {
          const rect = renderPlan[index];
          return rect === undefined || easterEggFrame?.plotId === plot.plotId ? [] : [{
            buffers: getPointBuffers(gpu, plot),
            fullCount: overview.fullCounts[index]!,
            id: plot.plotId,
            rect: { height: rect.heightCssPx, width: rect.widthCssPx, x: rect.xCssPx, y: rect.yCssPx },
            uniforms: plot.uniformBuffer,
          }];
        })
      : [];
    let drawCalls = densityPlots.length;
    if (densityPlots.length > 0) {
      const layer = gpu.densityLayer ??= new ScatterDensityLayer(context.device, context.format);
      layer.resize(gpu.cacheWidth, gpu.cacheHeight, this.devicePixelRatio);
    }
    const encodedX = encodeXRangeForRender(renderViewport.x, gpu.x.encoding, gpu.xIndexedMode);
    const createPointUniforms = (
      plot: PlotResources, yRange: FastScatterRange, canvas: PointCanvas, selectedPass: boolean,
    ): PlotUniformInput => ({
      ...canvas,
      devicePixelRatio: this.devicePixelRatio,
      indexedPass: false,
      opacityScale: selectedPass ? 1 : normalizeFastScatterOpacityScale(options.opacityScale),
      pointIndexBase: visibleRange.start,
      styles: gpu.styles,
      pointSizeScale: userPointSizeScale,
      selectedIndexMode: selectedPass || (densityPlots.length > 0 && gpu.selectedCount > 0) ? 1 : 0,
      selectedPass,
      theme,
      xIndexOrigin: encodedX.origin,
      xReadMode: getXReadMode(gpu),
      xRange: encodedX.range,
      yRange: encodeFastScatterWebgpuRange(yRange, plot.y.encoding),
      yStorageMode: plot.y.storageMode,
    });
    if (densityPlots.length > 0) {
      for (const [plotIndex, plot] of gpu.plots.entries()) {
        const rect = renderPlan[plotIndex];
        const yRange = renderViewport.yByPlot[plot.plotId];
        if (rect === undefined || yRange === undefined) continue;
        writePlotUniforms(context.device, plot.uniformBuffer, createPointUniforms(plot, yRange, {
          canvasHeight: gpu.cacheHeight, canvasWidth: gpu.cacheWidth,
          plotHeight: rect.heightCssPx, plotWidth: rect.widthCssPx, plotX: rect.xCssPx, plotY: rect.yCssPx,
        }, false));
      }
    }
    let startWrites = timingFrame === null
      ? undefined
      : { ...timingFrame.timestampWrites, endOfPassWriteIndex: undefined };
    if (densityPlots.length > 0) {
      const [red, green, blue] = theme.colorMixColor ?? [255, 255, 255];
      const steps = gpu.densityLayer!.count(densityPlots, {
        ...visibleRange,
        color: gpu.styles.getTint(theme.defaultPointColor),
        hasColors: !gpu.styles.hasOneColor,
        maxRows: usualSpeed.getMaxRows(frame.sliceMs),
        mix: [red / 255, green / 255, blue / 255, Math.min(1, Math.max(0, theme.colorMixAmount ?? 0))],
      });
      for (const { encode, rows } of steps) {
        yield { speed: usualSpeed, work: { row: rows } };
        encode(frame.encoder, startWrites);
        startWrites = undefined;
      }
      for (const plot of densityPlots) {
        gpu.densityLayer!.countBlocks(frame.encoder, plot, {
          opacity: normalizeFastScatterOpacityScale(options.opacityScale),
          radius: Math.max(1, gpu.styles.usualPointSize * userPointSizeScale * this.devicePixelRatio),
          selectedColor: theme.selectedOverlayColor,
        });
      }
    }

    const selected = frame.selected = isGrowing ? this.cacheSnapshot!.selected
      : this.streamingAppendPending && visualizationMode === 'points' && gpu.selectedCount > 0 ? createSelectedLayer(context.device, context.format, gpu) : null;
    const view = this.cacheReady && !isGrowing ? gpu.workView : gpu.cacheView;
    let pass: GPURenderPassEncoder | null = null;
    let passView: GPUTextureView | null = null;
    const cleared = new Set<GPUTextureView>(isGrowing ? [view, ...selected ? [selected.view] : []] : []);
    const openPass = (rect: (typeof renderPlan)[number], isSelected = false): GPURenderPassEncoder => {
      const target = isSelected && selected !== null ? selected.view : view;
      if (passView !== target) closePass();
      pass ??= frame.encoder.beginRenderPass({
        colorAttachments: [{
          clearValue: target === view ? toGpuColor(theme.backgroundColor) : [0, 0, 0, 0], loadOp: cleared.has(target) ? 'load' : 'clear',
          storeOp: 'store', view: target,
        }],
        label: 'm-scatter-webgpu/points-pass',
        timestampWrites: startWrites,
      });
      startWrites = undefined;
      passView = target;
      cleared.add(target);
      pass.setViewport(0, 0, gpu.cacheWidth, gpu.cacheHeight, 0, 1);
      setScissor(pass, rect, { height: gpu.cacheHeight, width: gpu.cacheWidth });
      return pass;
    };
    const closePass = () => {
      pass?.end();
      pass = null;
    };
    const imageWidth = Math.max(1, ...renderPlan.map(({ widthCssPx }) => Math.ceil(widthCssPx) + 1));
    const imageHeight = Math.max(1, ...renderPlan.map(({ heightCssPx }) => Math.ceil(heightCssPx) + 1));
    const sample = gpu.styles.getSample(drawColumns);
    const sizeScale = userPointSizeScale * this.devicePixelRatio;
    const lookOpacity = normalizeFastScatterOpacityScale(options.opacityScale) * (theme.alphaScaleMultiplier ?? 1) *
      (gpu.styles.hasOwnColor ? 1 : theme.defaultPointColor[3] / 255);
    let quickWork = NO_WORK;

    for (const [plotIndex, plot] of gpu.plots.entries()) {
      const rect = renderPlan[plotIndex];
      const yRange = renderViewport.yByPlot[plot.plotId];
      if (rect === undefined || yRange === undefined || rect.widthCssPx <= 0 || rect.heightCssPx <= 0) {
        continue;
      }
      const plotCanvas: PointCanvas = {
        canvasHeight: gpu.cacheHeight, canvasWidth: gpu.cacheWidth,
        plotHeight: rect.heightCssPx, plotWidth: rect.widthCssPx, plotX: rect.xCssPx, plotY: rect.yCssPx,
      };
      const density = densityPlots.find(({ id }) => id === plot.plotId);
      if (density === undefined) {
        writePlotUniforms(context.device, plot.uniformBuffer, createPointUniforms(plot, yRange, plotCanvas, false));
      }
      const background = openPass(rect);
      if (!isGrowing) {
        background.setBindGroup(0, plot.bindGroup);
        background.setPipeline(gpu.backgroundPipeline);
        background.draw(3);
        drawCalls += 1;
      }
      if (easterEggFrame?.plotId === plot.plotId) {
        const resources = this.ensureEasterEggResources(
          context.device,
          gpu,
          easterEggFrame.playback,
        );
        updateFastScatterEasterEggPositions(
          easterEggFrame.playback,
          easterEggFrame.elapsedMs,
          resources.currentX,
          resources.currentY,
        );
        updateEasterEggInstancePositions(resources);
        context.device.queue.writeBuffer(resources.buffer, 0, resources.instanceData);
        writeAggregateUniforms(context.device, resources.uniformBuffer, {
          canvasHeight: gpu.cacheHeight,
          canvasWidth: gpu.cacheWidth,
          cellHeightPx: 1,
          cellWidthPx: 1,
          mode: 'point',
          devicePixelRatio: this.devicePixelRatio,
          opacityScale: 1,
          plotHeight: rect.heightCssPx,
          plotWidth: rect.widthCssPx,
          plotX: rect.xCssPx,
          plotY: rect.yCssPx,
          theme,
          // The word fills the plot without its margins.
          xRange: expandRange({ min: 0, max: 1 }, rect.widthCssPx / displayRenderPlan[plotIndex]!.widthCssPx),
          yRange: expandRange({ min: 0, max: 1 }, rect.heightCssPx / displayRenderPlan[plotIndex]!.heightCssPx),
        });
        background.setBindGroup(0, resources.bindGroup);
        background.setPipeline(gpu.aggregatePipeline);
        background.draw(4, resources.pointCount);
        drawCalls += 1;
        continue;
      }
      if (visualizationMode !== 'points') {
        const aggregatePlot = this.aggregatePlots.find(
          (candidate) => candidate.plotId === plot.plotId && candidate.yKey === plot.yKey,
        );
        if (aggregatePlot !== undefined && aggregatePlot.instances.count > 0) {
          writeAggregateUniforms(context.device, aggregatePlot.uniformBuffer, {
            canvasHeight: gpu.cacheHeight,
            canvasWidth: gpu.cacheWidth,
            cellHeightPx: aggregatePlot.cellHeightPx,
            cellWidthPx: aggregatePlot.cellWidthPx,
            hasAllBubbles: aggregatePlot.instances.source !== undefined && isAllBubbles(aggregatePlot.instances.source),
            maxRadiusPx: aggregatePlot.maxRadiusPx,
            mode: visualizationMode,
            devicePixelRatio: this.devicePixelRatio,
            opacityScale: normalizeFastScatterOpacityScale(options.opacityScale),
            plotHeight: rect.heightCssPx,
            plotWidth: rect.widthCssPx,
            plotX: rect.xCssPx,
            plotY: rect.yCssPx,
            theme,
            xRange: {
              min: renderViewport.x.min - aggregatePlot.instances.origin.x,
              max: renderViewport.x.max - aggregatePlot.instances.origin.x,
            },
            yRange: { min: yRange.min - aggregatePlot.instances.origin.y, max: yRange.max - aggregatePlot.instances.origin.y },
          });
          const { bindGroup, instances: { count } } = aggregatePlot;
          const maxCount = visualizationMode === 'bubble' ? usualSpeed.getMaxBubbles(frame.sliceMs) : count;
          for (let first = 0; first < count; first += maxCount) {
            const size = Math.min(maxCount, count - first);
            if (count > maxCount) {
              closePass();
              yield { speed: usualSpeed, work: visualizationMode === 'bubble' ? { bubble: size } : { row: size } };
            }
            const target = openPass(rect);
            target.setBindGroup(0, bindGroup);
            target.setPipeline(gpu.aggregatePipeline);
            target.draw(4, size, 0, first);
            drawCalls += 1;
          }
        }
        continue;
      }
      if (density !== undefined) {
        gpu.densityLayer!.draw(background, density);
        drawCalls += 1;
        continue;
      }
      if (visibleCount === 0) continue;
      const largestPx = Math.max(1, gpu.styles.maxPointSize * sizeScale);
      const getLayer = () => gpu.pointLayer ??= new ScatterPointLayer(context.device, gpu.bindGroupLayout, gpu.shaderModule);
      const plan = planMarks({
        canCut: () => !isGrowing && getLayer().canCut, count: visibleCount, getShown: () => estimateVisibleScatterPoints(options.columns, plot.yKey, renderViewport.x, yRange) * visibleCount / rowsInViewCount,
        height: rect.heightCssPx, largestPx, mostFirstMarks: FIRST_PHASE_MARKS, opacity: lookOpacity, order, reachPx: largestPx * Math.SQRT2,
        rowCount: options.columns.x.length, sample, scale: sizeScale, selectedCount: gpu.selectedCount, width: rect.widthCssPx,
      });
      const { areaPx, cuts, firstMarks, share, sortedStep, usesCoverage } = plan;
      for (const selectedPass of gpu.selectedCount > 0 ? [false, true] : [false]) {
        const uniforms = selectedPass ? plot.selectedUniformBuffer : plot.uniformBuffer;
        if (!usesCoverage) {
          if (selectedPass) {
            writePlotUniforms(context.device, uniforms, createPointUniforms(plot, yRange, plotCanvas, true));
          }
          const units = getMarkUnits(selectedPass ? areaPx * Math.min(1, gpu.selectedCount / visibleCount) : areaPx);
          const maxCount = usualSpeed.getMaxMarks(frame.sliceMs, units);
          for (let first = 0; first < visibleCount; first += maxCount) {
            const count = Math.min(maxCount, visibleCount - first);
            quickWork = addWork(quickWork, { mark: count * units });
            // Plots with few rows share a pass.
            if (usualSpeed.getMs(quickWork) > frame.sliceMs / 4) {
              closePass();
              yield { speed: usualSpeed, work: quickWork };
              quickWork = NO_WORK;
            }
            const target = openPass(rect, selectedPass);
            target.setBindGroup(0, selectedPass ? plot.selectedBindGroup : plot.bindGroup);
            target.setPipeline(gpu.pointPipeline);
            target.draw(4, count, 0, first);
            drawCalls += 1;
          }
          continue;
        }
        closePass();
        // The images and uniforms of the last pass are free again after this.
        this.submitExactFrame(context, frame);
        const [x, y] = [Math.floor(rect.xCssPx), Math.floor(rect.yCssPx)];
        writePlotUniforms(context.device, uniforms, {
          ...createPointUniforms(plot, yRange, {
            canvasHeight: imageHeight, canvasWidth: imageWidth,
            plotHeight: rect.heightCssPx, plotWidth: rect.widthCssPx, plotX: rect.xCssPx - x, plotY: rect.yCssPx - y,
          }, selectedPass),
          indexedPass: true,
          pointIndexBase: 0,
        });
        const { speed } = plot;
        const maxRows = speed.getMaxRows(frame.sliceMs);
        const markShare = selectedPass ? share * gpu.selectedCount / options.columns.x.length : share;
        const { end, start } = visibleRange;
        const usesCuts = cuts !== null && !selectedPass;
        const units = usesCuts ? getCutUnits(cuts, areaPx) : getMarkUnits(areaPx * markShare);
        const maxTopRows = speed.getMaxMarks(frame.sliceMs, units);
        const passOrder = selectedPass ? 'any' : order;
        const phases: readonly CoverageWordPhase[] = isGrowing || passOrder === 'last-first'
          // Rows right before the first one are out of view, except for those that the last frame has.
          ? createCoveragePhases(isGrowing ? start : start - start % 32, end, { firstMarks, maxRows: MAX_PHASE_ROWS, order: passOrder, share: markShare })
          : passOrder === 'any' ? createScatteredPhases(start, end, { firstMarks, maxRows: MAX_PHASE_ROWS, share: markShare })
            : createSortedPhases(start, end, { firstMarks, maxRows: MAX_PHASE_ROWS, rowCount: options.columns.x.length, share: markShare });
        let isCovered = false;
        const parts = phases.flatMap((phase) => {
          isCovered ||= phase.isRefreshed;
          return [...splitCoveragePhase(phase, () => isCovered ? maxRows : maxTopRows)];
        });
        const layer = getLayer();
        const steps = layer.prepare({
          buffers: getPointBuffers(gpu, plot),
          ...(usesCuts && { cuts: { end, marks: cuts, maxSampledRows: speed.getMaxMarks(frame.sliceMs, SAMPLED_ROW_UNITS), sortedStep, start } }),
          height: imageHeight,
          maxRadiusPx: gpu.styles.maxPointSize * sizeScale * (selectedPass ? 1.65 : 1) + (selectedPass ? 3 : 0),
          parts,
          uniforms,
          width: imageWidth,
        });
        let hasLevels = false;
        for (const { encode, part, sampledRows = 0 } of steps) {
          hasLevels ||= part?.isRefreshed === true;
          yield {
            speed,
            work: part === null ? { mark: sampledRows * SAMPLED_ROW_UNITS }
              : hasLevels ? { mark: part.isLast || part.isRefreshed ? imageWidth * imageHeight * PHASE_UNITS_PER_PX : 0, row: part.count }
                : { mark: part.count * units, ...(!usesCuts && { row: part.count }) },
          };
          encode(frame.encoder);
          drawCalls += 1;
        }
        layer.draw(openPass(rect, selectedPass), context.format, x, y);
        drawCalls += 1;
      }
    }
    closePass();
    if (selected !== null && !cleared.has(selected.view)) openPass(renderPlan[0]!, true);
    closePass();
    if (!isGrowing) {
      if (this.cacheReady) this.swapCacheTextures(context.device, gpu);
      destroySelectedLayer(this.cacheSnapshot?.selected);
    }
    this.cacheSnapshot = {
      canGrow: visualizationMode === 'points' && densityPlots.length === 0 && easterEggFrame === null,
      overscan: frame.overscan, rects: renderPlan, rowCount, selected, view: options.viewport, viewport: cloneViewport(renderViewport),
    };
    this.encodeCompositePass(
      frame.encoder,
      gpu,
      displayRenderPlan,
      // The view can have moved on since the frame began.
      this.options.viewport,
      this.cacheSnapshot,
      theme,
      timingFrame === null ? undefined : { ...timingFrame.timestampWrites, beginningOfPassWriteIndex: undefined },
    );
    timingFrame?.resolve(frame.encoder);
    this.cacheReady = true;
    this.exactFrame = null;
    this.canceledFrameCount = 0;
    const work = addStep(frame.work, { speed: usualSpeed, work: quickWork });
    // New rows of a stream come on top of what the last frame did.
    this.lastFrame = { rowsInView: this.countRowsInView(frame.viewport), work: isGrowing ? addFrame(this.lastFrame.work, work) : work };
    if (frame.isBehind) {
      this.exactRequested = true;
      this.scheduleDraw();
    }
    globalThis.clearTimeout(this.restTimer);
    const isMixed = isGrowing && order === 'sorted' && getSortedStep(rowCount) > 1;
    if (isMixed || frame.overscan === MOVING_OVERSCAN) {
      // The next gesture needs larger margins, and new rows their place in the order.
      this.restTimer = globalThis.setTimeout(() => {
        if (this.disposed || this.exactFrame !== null) return;
        if (isMixed) this.stopGrowing();
        this.exactRequested = true;
        this.scheduleDraw();
      }, isMixed ? getMixingDelayMs(usualSpeed.getMs({ row: rowsInViewCount * gpu.plots.length })) : MOVING_INTERVAL_MS * 1.5);
    }
    globalThis.clearTimeout(this.releaseTimer);
    this.releaseTimer = globalThis.setTimeout(() => {
      if (this.exactFrame === null) this.gpu?.pointLayer?.release();
    }, RELEASE_DELAY_MS);
    this.submitFrame(context, frame.encoder, timingFrame, true, true, frame);
    const durationMs = performance.now() - startedAt;
    timingMetadata.cpuDurationMs = durationMs;
    timingMetadata.drawCalls = drawCalls;
    const userOpacityScale = normalizeFastScatterOpacityScale(options.opacityScale);
    const plotAreaPx = displayRenderPlan.reduce((total, rect) => total + rect.widthCssPx * rect.heightCssPx, 0);
    this.emitMetrics({
      aggregateCount: frameAggregation?.kind === 'bubble'
        ? frameAggregation.totalAggregateCount
        : undefined,
      cellCount: frameAggregation?.kind === 'heatmap'
        ? frameAggregation.totalCellCount
        : undefined,
      displayMode: visualizationMode,
      drawCalls,
      durationMs,
      gpuDurationMs: this.gpuTimer?.lastDurationMs,
      gpuTimerSupported: context.timestampQuerySupported,
      phase: 'render',
      pointCount: options.columns.x.length,
      populatedCellCount: frameAggregation?.kind === 'heatmap'
        ? frameAggregation.totalPopulatedCellCount
        : undefined,
      selectedPointCount: gpu.selectedCount,
      subplotCount: gpu.plots.length,
      visiblePointCount: rowsInViewCount,
      detail: JSON.stringify({
        aggregate: createAggregateMetricDetail(
          frameAggregation,
          this.aggregationBackend,
        ),
        backend: 'webgpu',
        cacheBytes: gpu.cacheWidth * gpu.cacheHeight * 8,
        cachedInteractionFrame: false,
        coalescedFrameCount: this.coalescedFrameCount,
        compactSelectedDraw: gpu.selectedCount > 0,
        easterEgg: {
          active: easterEggFrame !== null,
          plotId: easterEggFrame?.plotId ?? null,
          pointCount: this.easterEggResources?.pointCount ?? 0,
        },
        lodPointCount: rowsInViewCount,
        lodPointBudget: rowsInViewCount,
        lodStride: 1,
        overview: densityPlots.length > 0 ? 'density' : 'points',
        streamingPreview: this.streamingAppendPending,
        settledExact: true,
        settledPointCoverage: 1,
        progressiveExact: false,
        cpuDurationMs: durationMs,
        estimatedPeakBytes:
          calculateGpuResidentBytes(gpu) + aggregateResidentBytes + MAX_UPLOAD_STAGING_BYTES,
        firstInstance: visibleRange.start,
        renderPolicy: {
          alphaScale: 1,
          blendMode: 'src-alpha-one-minus-src-alpha',
          densityPointsPerPixel: rowsInViewCount / Math.max(1, plotAreaPx),
          effectiveOpacityScale: userOpacityScale,
          effectivePointSizeScale: userPointSizeScale,
          effectiveRenderingMode: 'points',
          mode: 'normal-alpha',
          pointSizeScale: 1,
          requestedRenderingMode: options.renderingMode ?? 'points',
          userOpacityScale,
          userPointSizeScale,
          visualizationMode,
        },
        selectedPointCount: gpu.selectedCount,
        residentBytes: calculateGpuResidentBytes(gpu) + aggregateResidentBytes,
        sharedSourceBuffers: true,
        submittedFrameCount: this.submittedFrameCount,
        visiblePointCount: rowsInViewCount,
        xRangeCulling: gpu.xSorted,
      }),
    });
    if (this.easterEggPlayback !== null) {
      this.exactRequested = true;
      this.scheduleDraw();
    }
    this.finishPicture();
  }

  /**
   * Counts again if the view or the data changed. Frames show the last counts at
   * their place in the new view until that is done. False without any counts.
   */
  private prepareAggregate(device: GPUDevice, gpu: GpuResources, complete = false): boolean {
    const mode = normalizeFastScatterVisualizationMode(this.options.visualizationMode);
    if (mode === 'points') {
      this.deleteAggregateResources();
      this.forgetCounts();
      this.aggregationBackend = 'typescript';
      this.aggregateDirty = true;
      return true;
    }
    if (this.aggregatedMode !== mode) {
      this.deleteAggregateResources();
      this.aggregateDirty = true;
    }
    const isBusy = this.aggregationRun.busy;
    if (this.aggregateDirty && (complete || !isBusy)) {
      this.aggregateDirty = false;
      this.aggregatedMode = mode;
      this.countedViewport = this.options.viewport;
      const plotRects = this.getPlotRects(this.options);
      const external = this.options.aggregation;
      if (external !== undefined) {
        this.aggregationBackend = 'external';
        this.showAggregation(device, gpu, mode, plotRects, external?.kind === mode ? external : null);
        return true;
      }
      this.aggregationBackend = 'typescript';
      const request = createAggregationRequest(this.options, mode, plotRects);
      this.processorRows = 0;
      const work = this.aggregationProvider.start(this.options.columns, request, complete ? undefined : this.#aggregationHelp);
      const aggregation = complete ? this.aggregationRun.complete(work) : this.aggregationRun.start(work, (result) => {
        if (this.disposed || this.gpu !== gpu) return;
        this.showAggregation(device, gpu, mode, plotRects, result);
        this.exactRequested = true;
        this.scheduleDraw();
      }, this.aggregationRun.isSlow ? 0 : undefined);
      if (aggregation !== null) this.showAggregation(device, gpu, mode, plotRects, aggregation);
      // Rows that replace others leave the complete picture of those until their own is complete.
      else if (this.shownRects === null && !(this.hasPicture && this.awaitsPicture)) {
        const preview = createBubblePreview(this.options.columns, request);
        if (preview !== null) {
          this.previewRun.start(preview, (bubbles) => {
            if (this.disposed || this.gpu !== gpu) return;
            this.showAggregation(device, gpu, mode, plotRects, bubbles);
            // Nothing but the picture knows about the preview.
            this.aggregation = null;
            this.showsPreview = true;
            this.exactRequested = true;
            this.scheduleDraw();
          }, 0);
        }
      }
    } else if (complete && isBusy) {
      this.showAggregation(device, gpu, mode, this.getPlotRects(this.options), this.aggregationRun.complete());
    } else if (this.aggregateVisualDirty && this.shownRects !== null && !this.showsPreview) {
      this.showAggregation(device, gpu, mode, this.shownRects, this.aggregation);
    }
    return this.shownRects !== null;
  }

  private showAggregation(
    device: GPUDevice, gpu: GpuResources, mode: 'bubble' | 'heatmap',
    plotRects: readonly FastScatterPlotRect[], aggregation: FastScatterAggregationSet | null,
  ): void {
    const rebuildStartedAt = performance.now();
    this.previewRun.cancel();
    if (this.processorRows > 0 && !this.aggregationRun.busy) {
      this.heatmapSpeed.addProcessorCount(this.processorRows, this.aggregationRun.workMs);
      this.processorRows = 0;
    }
    // A frame in work still needs the buffers that go now.
    this.cancelExactFrame();
    const previous = this.aggregatePlots;
    this.aggregation = aggregation;
    this.shownRects = plotRects;
    this.showsPreview = false;
    this.aggregateVisualDirty = false;
    if (aggregation === null) {
      this.deleteAggregatePlotResources();
      return;
    }
    const theme = this.options.theme ?? DEFAULT_THEME;
    let uploadBytes = 0;
    if (aggregation.kind === 'bubble') {
      const maxCount = getMaxBubbleCount(aggregation.subplots);
      const scale = normalizeFastScatterPointSizeScale(this.options.pointSizeScale);
      const { viewport } = this.options;
      this.aggregatePlots = aggregation.subplots.map((subplot, index) => {
        const rect = plotRects[index];
        const radii = getBubbleRadii(maxCount, rect?.widthCssPx ?? 1, rect?.heightCssPx ?? 1, scale);
        const source: BubbleSource = this.aggregationBackend === 'external' ? getAppBubbles(subplot)
          : getBubbleSource(subplot, viewport.x, viewport.yByPlot[subplot.plotId] ?? viewport.x);
        let instances = previous.find((plot) => plot.instances.source === source)?.instances;
        if (instances === undefined) {
          const { data, origin } = takeBubbleInstances(source);
          instances = createAggregateInstances(device, data, source.aggregateCount, origin, source);
          uploadBytes += data.byteLength;
        }
        return createAggregatePlot(device, gpu, subplot, instances, radii.single, radii.perRow, radii.max);
      });
    } else {
      const palette = normalizeFastScatterHeatmapPalette(this.options.heatmapPalette);
      this.aggregatePlots = aggregation.subplots.map((subplot) => {
        const origin = scatterPlotOrigin(this.options.viewport, subplot.plotId);
        const { count, data } = createHeatmapInstances(subplot, origin, theme, palette);
        uploadBytes += data.byteLength;
        return createAggregatePlot(
          device, gpu, subplot, createAggregateInstances(device, data, count, origin),
          subplot.plotWidthPx / Math.max(1, subplot.xBinCount), subplot.plotHeightPx / Math.max(1, subplot.yBinCount),
        );
      });
    }
    deleteAggregatePlots(previous, this.aggregatePlots);
    this.emitMetrics({
      aggregateCount: aggregation.kind === 'bubble'
        ? aggregation.totalAggregateCount
        : undefined,
      cellCount: aggregation.kind === 'heatmap' ? aggregation.totalCellCount : undefined,
      displayMode: mode,
      durationMs: performance.now() - rebuildStartedAt,
      phase: 'buffer-upload',
      pointCount: this.options.columns.x.length,
      populatedCellCount: aggregation.kind === 'heatmap'
        ? aggregation.totalPopulatedCellCount
        : undefined,
      uploadBytes,
    });
  }

  private createEasterEggFrame(gpu: GpuResources): EasterEggFrame | null {
    const playback = this.easterEggPlayback;
    const plot = gpu.plots[0];
    if (playback === null || plot === undefined) return null;
    const elapsedMs = performance.now() - playback.startedAt;
    if (elapsedMs >= getFastScatterEasterEggTotalDurationMs(playback)) {
      this.easterEggPlayback = null;
      this.deleteEasterEggResources();
      return null;
    }
    return { elapsedMs, playback, plotId: plot.plotId };
  }

  private ensureEasterEggResources(
    device: GPUDevice,
    gpu: GpuResources,
    playback: FastScatterEasterEggPlayback,
  ): EasterEggResources {
    const existing = this.easterEggResources;
    if (existing !== null && existing.pointCount === playback.layout.points.length) {
      return existing;
    }
    this.deleteEasterEggResources();
    const pointCount = playback.layout.points.length;
    const instanceData = new ArrayBuffer(
      Math.max(HEATMAP_INSTANCE_BYTES, pointCount * HEATMAP_INSTANCE_BYTES),
    );
    const floats = new Float32Array(instanceData);
    const words = new Uint32Array(instanceData);
    const colors = createFastScatterEasterEggColorArray(
      playback.layout,
      playback.options.color,
    );
    for (let index = 0; index < pointCount; index += 1) {
      const wordOffset = index * (HEATMAP_INSTANCE_BYTES / Uint32Array.BYTES_PER_ELEMENT);
      floats[wordOffset + 2] = playback.options.pointSizePx;
      floats[wordOffset + 3] = playback.options.pointSizePx;
      words[wordOffset + 4] = packRgba8([
        colors[index * 4] ?? 0,
        colors[index * 4 + 1] ?? 0,
        colors[index * 4 + 2] ?? 0,
        colors[index * 4 + 3] ?? 255,
      ]);
    }
    const buffer = device.createBuffer({
      label: 'm-scatter-webgpu/easter-egg/instances',
      mappedAtCreation: true,
      size: instanceData.byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
    });
    new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(instanceData));
    buffer.unmap();
    const uniformBuffer = device.createBuffer({
      label: 'm-scatter-webgpu/easter-egg/uniforms',
      size: AGGREGATE_UNIFORM_BYTES,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
    });
    const resources = {
      bindGroup: device.createBindGroup({
        label: 'm-scatter-webgpu/easter-egg/bind-group',
        layout: gpu.aggregateBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: { buffer } },
        ],
      }),
      buffer,
      currentX: new Float32Array(pointCount),
      currentY: new Float32Array(pointCount),
      instanceData,
      pointCount,
      uniformBuffer,
    };
    this.easterEggResources = resources;
    return resources;
  }

  private deleteEasterEggResources(): void {
    this.easterEggResources?.buffer.destroy();
    this.easterEggResources?.uniformBuffer.destroy();
    this.easterEggResources = null;
  }

  private deleteAggregateResources(): void {
    this.aggregationRun.cancel();
    this.previewRun.cancel();
    this.deleteAggregatePlotResources();
    this.aggregation = null;
    this.aggregatedMode = null;
    this.shownRects = null;
    this.showsPreview = false;
  }

  private deleteAggregatePlotResources(): void {
    deleteAggregatePlots(this.aggregatePlots);
    this.aggregatePlots = [];
  }

  private drawCachedFrame(): void {
    const context = this.context;
    const gpu = this.gpu;
    const snapshot = this.cacheSnapshot;
    const canvas = this.canvasSize;
    if (
      this.disposed || context === null || gpu === null || snapshot === null ||
      canvas.width <= 0 || canvas.height <= 0
    ) return;
    if (this.inFlightCachedFrameCount >= MAX_PARTS_IN_WORK) {
      this.coalescedFrameCount += 1;
      this.pendingCachedDraw = true;
      return;
    }
    this.pendingCachedDraw = false;
    this.ensureCacheTexture(context.device, context.format, gpu, canvas.width, canvas.height);
    if (!this.cacheReady) {
      this.exactRequested = true;
      this.scheduleDraw();
      return;
    }
    const startedAt = performance.now();
    const layout = createFastScatterLayout(this.options.spec, {
      focusedPlotId: this.options.focusedPlotId,
      heightCssPx: this.heightCssPx,
      navigatorCssPx: this.options.navigatorCssPx,
      widthCssPx: this.widthCssPx,
    });
    const renderPlan = layout.plotRects.map((rect) =>
      rectToDevicePixels(rect, this.devicePixelRatio)
    );
    const encoder = context.device.createCommandEncoder({
      label: 'm-scatter-webgpu/cached-frame',
    });
    const timingFrame = this.gpuTimer?.beginFrame((gpuDurationMs) => {
      this.lastCachedGpuMs = gpuDurationMs;
    }) ?? null;
    const drawCalls = this.encodeCompositePass(
      encoder,
      gpu,
      renderPlan,
      this.options.viewport,
      snapshot,
      this.options.theme ?? DEFAULT_THEME,
      timingFrame?.timestampWrites,
    );
    timingFrame?.resolve(encoder);
    this.submitFrame(context, encoder, timingFrame, true, false);
    this.emitMetrics({
      displayMode: normalizeFastScatterVisualizationMode(this.options.visualizationMode),
      drawCalls,
      durationMs: performance.now() - startedAt,
      phase: 'render',
      pointCount: this.options.columns.x.length,
      selectedPointCount: gpu.selectedCount,
      subplotCount: gpu.plots.length,
      visiblePointCount: this.lastVisibleRange.end - this.lastVisibleRange.start,
      detail: JSON.stringify({
        backend: 'webgpu',
        cacheBytes: gpu.cacheWidth * gpu.cacheHeight * 8,
        cachedInteractionFrame: true,
        coalescedFrameCount: this.coalescedFrameCount,
        estimatedPeakBytes: calculateGpuResidentBytes(gpu) + MAX_UPLOAD_STAGING_BYTES,
        residentBytes: calculateGpuResidentBytes(gpu),
        submittedFrameCount: this.submittedFrameCount,
      }),
    });
  }

  private encodeCompositePass(
    encoder: GPUCommandEncoder,
    gpu: GpuResources,
    renderPlan: readonly DeviceRect[],
    currentViewport: FastScatterViewport,
    cached: CachedFrameSnapshot,
    theme: FastScatterTheme,
    timestampWrites?: GPURenderPassTimestampWrites,
  ): number {
    const canvas = this.canvasSize;
    this.sizeCanvas();
    this.hasPicture = true;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        clearValue: toGpuColor(theme.backgroundColor),
        loadOp: 'clear',
        storeOp: 'store',
        view: this.context!.canvasContext.getCurrentTexture().createView(),
      }],
      label: 'm-scatter-webgpu/composite-pass',
      timestampWrites,
    });
    let drawCalls = 0;
    for (const [plotIndex, plot] of gpu.plots.entries()) {
      const rect = renderPlan[plotIndex];
      const currentY = currentViewport.yByPlot[plot.plotId];
      const cachedY = cached.viewport.yByPlot[plot.plotId];
      const cachedRect = cached.rects[plotIndex];
      if (rect === undefined || cachedRect === undefined || currentY === undefined || cachedY === undefined) continue;
      const uniforms: CompositeUniformInput = {
        canvasHeight: canvas.height,
        canvasWidth: canvas.width,
        cacheCanvasHeight: gpu.cacheHeight,
        cacheCanvasWidth: gpu.cacheWidth,
        cachePlotHeight: cachedRect.heightCssPx,
        cachePlotWidth: cachedRect.widthCssPx,
        cachePlotX: cachedRect.xCssPx,
        cachePlotY: cachedRect.yCssPx,
        currentX: getImageShare(currentViewport.x, cached.viewport.x, cachedRect.widthCssPx, rect.widthCssPx),
        currentY: getImageShare(currentY, cachedY, cachedRect.heightCssPx, rect.heightCssPx),
        plotHeight: rect.heightCssPx,
        plotWidth: rect.widthCssPx,
        plotX: rect.xCssPx,
        plotY: rect.yCssPx,
        subplotColor: theme.subplotBackgroundColor,
      };
      writeCompositeUniforms(this.context!.device, plot.compositeUniformBuffer, uniforms);
      setScissor(pass, rect, canvas);
      pass.setPipeline(gpu.compositePipeline);
      pass.setBindGroup(0, plot.compositeBindGroup);
      pass.draw(4);
      drawCalls += 1;
      if (cached.selected === null) continue;
      writeCompositeUniforms(this.context!.device, cached.selected.uniforms[plotIndex]!, { ...uniforms, subplotColor: [0, 0, 0, 0] });
      pass.setPipeline(gpu.layerPipeline);
      pass.setBindGroup(0, cached.selected.bindGroups[plotIndex]!);
      pass.draw(4);
      drawCalls += 1;
    }
    pass.end();
    return drawCalls;
  }

  private ensureCacheTexture(
    device: GPUDevice,
    format: GPUTextureFormat,
    gpu: GpuResources,
    width: number,
    height: number,
  ): void {
    const overscan = getMaxOverscan(device, { height, width });
    const cacheWidth = Math.max(1, Math.ceil(width * overscan));
    const cacheHeight = Math.max(1, Math.ceil(height * overscan));
    if (gpu.cacheWidth === cacheWidth && gpu.cacheHeight === cacheHeight) return;
    destroySelectedLayer(this.cacheSnapshot?.selected);
    gpu.cacheTexture.destroy();
    gpu.workTexture.destroy();
    gpu.cacheTexture = createCacheTexture(device, format, cacheWidth, cacheHeight);
    gpu.cacheView = gpu.cacheTexture.createView();
    gpu.workTexture = createCacheTexture(device, format, cacheWidth, cacheHeight);
    gpu.workView = gpu.workTexture.createView();
    gpu.cacheWidth = cacheWidth;
    gpu.cacheHeight = cacheHeight;
    for (const plot of gpu.plots) {
      plot.compositeBindGroup = createCompositeBindGroup(
        device,
        gpu.compositeBindGroupLayout,
        gpu.compositeSampler,
        gpu.cacheView,
        plot.compositeUniformBuffer,
      );
    }
    this.cacheReady = false;
    this.cacheSnapshot = null;
  }

  private swapCacheTextures(device: GPUDevice, gpu: GpuResources): void {
    [gpu.cacheTexture, gpu.workTexture] = [gpu.workTexture, gpu.cacheTexture];
    [gpu.cacheView, gpu.workView] = [gpu.workView, gpu.cacheView];
    for (const plot of gpu.plots) {
      plot.compositeBindGroup = createCompositeBindGroup(
        device,
        gpu.compositeBindGroupLayout,
        gpu.compositeSampler,
        gpu.cacheView,
        plot.compositeUniformBuffer,
      );
    }
  }

  private submitFrame(
    context: LeasedWebgpuContext,
    encoder: GPUCommandEncoder,
    timingFrame: ReturnType<WebgpuTimestampProfiler['beginFrame']>,
    resolvesFirstFrame = true,
    resolvesInteractiveFrame = false,
    exactFrame: ExactFrame | null = null,
  ): void {
    context.device.queue.submit([encoder.finish()]);
    timingFrame?.submitted();
    this.submittedFrameCount += 1;
    const completesFirstFrame = resolvesFirstFrame && !this.showsPreview;
    // The canvas shows this frame with the DOM changes of the current task.
    this.options.onViewportRender?.(this.options.viewport);
    if (exactFrame !== null) this.inFlightExactFrameCount += 1;
    else this.inFlightCachedFrameCount += 1;
    const onDone = () => {
      if (exactFrame !== null) {
        this.inFlightExactFrameCount = Math.max(0, this.inFlightExactFrameCount - 1);
        this.settledFrameCount += 1;
        if (this.lastBubbles.doneAt < this.lastBubbles.startedAt) this.lastBubbles.doneAt = performance.now();
        this.renewBubbles();
      } else {
        this.inFlightCachedFrameCount = Math.max(0, this.inFlightCachedFrameCount - 1);
      }
      if (resolvesInteractiveFrame && !this.interactiveFrameResolved) {
        this.interactiveFrameResolved = true;
        this.resolveInteractiveFrame();
      }
      if (completesFirstFrame && !this.firstFrameResolved) {
        this.firstFrameResolved = true;
        this.resolveFirstFrame();
      }
      if (this.pendingCachedDraw && this.cacheReady && this.easterEggPlayback === null) this.drawCachedFrame();
      if (this.pendingDraw) {
        this.pendingDraw = false;
        if (this.streamingAppendPending) {
          // Rows came while this frame was drawn. The pause keeps previews of
          // a fast stream from turning into a continuous GPU loop.
          this.nextStreamingPreviewAt = performance.now() + getStreamPreviewMs(this.aggregation, STREAMING_PREVIEW_INTERVAL_MS);
          this.scheduleStreamingPreview();
        } else this.scheduleDraw();
      }
    };
    if (exactFrame !== null) {
      this.watchPart(context, exactFrame, onDone);
      return;
    }
    void waitForGpuWork(context.device.queue).catch(() => undefined).then(() => {
      this.gpuIdleAt = performance.now();
      if (!this.disposed) onDone();
    });
  }

  private scheduleStreamingPreview(): void {
    if (this.streamingPreviewTimer !== null || this.disposed) return;
    const now = performance.now();
    // New rows on top of the last frame cost little at any time.
    const delayMs = this.canGrowFrame() ? 0 : Math.max(0, this.nextStreamingPreviewAt - now);
    if (delayMs === 0) {
      this.nextStreamingPreviewAt = now + getStreamPreviewMs(this.aggregation, STREAMING_PREVIEW_INTERVAL_MS);
      this.exactRequested = true;
      this.scheduleDraw();
      return;
    }
    this.streamingPreviewTimer = globalThis.setTimeout(() => {
      this.streamingPreviewTimer = null;
      if (this.disposed || !this.streamingAppendPending) return;
      this.nextStreamingPreviewAt = performance.now() + getStreamPreviewMs(this.aggregation, STREAMING_PREVIEW_INTERVAL_MS);
      this.exactRequested = true;
      this.scheduleDraw();
    }, delayMs);
  }

  private handleDeviceLost(info: GPUDeviceLostInfo): void {
    if (this.disposed) return;
    this.gpuTimer?.dispose();
    this.gpuTimer = null;
    this.deleteEasterEggResources();
    this.exactFrame = null;
    this.originRun.cancel();
    this.context = null;
    this.gpu = null;
    // A rebuild for the lost device goes nowhere, and the next device starts with the newest rows.
    this.builtVersion = ++this.rebuildVersion;
    this.awaitsPicture = false;
    if (this.waiting !== null) this.deleteAggregateResources();
    this.takeWaiting();
    this.settleRebuilds();
    this.publishWaiting?.();
    const task = this.restart(info).finally(() => { if (this.restoreTask === task) this.restoreTask = null; });
    this.restoreTask = task;
  }

  private forgetCounts(): void {
    this.aggregationProvider.reset();
    this.bubbleMemory.dispose();
  }

  private destroyResources(): void {
    this.cancelExactFrame();
    this.originRun.cancel();
    this.selectionRun.cancel();
    this.deleteAggregateResources();
    this.deleteEasterEggResources();
    this.forgetCounts();
    this.aggregationBackend = 'typescript';
    destroySelectedLayer(this.cacheSnapshot?.selected);
    if (this.gpu !== null) destroyGpuResources(this.gpu);
    this.gpu = null;
  }

  private emitMetrics(metrics: Omit<FastScatterMetricsEvent, 'at'>): void {
    this.options.onMetrics?.({ at: performance.now(), ...metrics });
  }
}

function createAggregateInstances(
  device: GPUDevice, data: Uint32Array | Float32Array, count: number,
  origin: AggregateInstances['origin'], source?: BubbleSource,
): AggregateInstances {
  const buffer = device.createBuffer({
    label: 'm-scatter-webgpu/aggregate/instances',
    mappedAtCreation: true,
    size: Math.max(HEATMAP_INSTANCE_BYTES, data.byteLength),
    usage: GPUBufferUsage.STORAGE,
  });
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  buffer.unmap();
  return { buffer, count, origin, source };
}

function createAggregatePlot(
  device: GPUDevice, gpu: GpuResources, { plotId, yKey }: { readonly plotId: string; readonly yKey: string },
  instances: AggregateInstances, cellWidthPx: number, cellHeightPx: number, maxRadiusPx = 0,
): AggregatePlotResources {
  const uniformBuffer = device.createBuffer({
    label: `m-scatter-webgpu/aggregate/${plotId}/uniforms`,
    size: AGGREGATE_UNIFORM_BYTES,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
  });
  const bindGroup = device.createBindGroup({
    layout: gpu.aggregateBindGroupLayout,
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: { buffer: instances.buffer } },
    ],
  });
  return { bindGroup, cellHeightPx, cellWidthPx, instances, maxRadiusPx, plotId, uniformBuffer, yKey };
}

function deleteAggregatePlots(plots: readonly AggregatePlotResources[], kept: readonly AggregatePlotResources[] = []): void {
  for (const { instances, uniformBuffer } of plots) {
    uniformBuffer.destroy();
    if (!kept.some((plot) => plot.instances === instances)) instances.buffer.destroy();
  }
}

function calculateAggregateGpuResidentBytes(plots: readonly AggregatePlotResources[]): number {
  const buffers = new Set(plots.map(({ instances }) => instances.buffer));
  let bytes = plots.length * AGGREGATE_UNIFORM_BYTES;
  for (const buffer of buffers) bytes += buffer.size;
  return bytes;
}

function createAggregateMetricDetail(
  aggregation: FastScatterAggregationSet | null,
  backend: 'external' | 'typescript',
) {
  if (aggregation === null) return null;
  return aggregation.kind === 'bubble'
    ? {
        aggregateBuildMs: aggregation.metrics.aggregateBuildMs,
        backend,
        displayMode: 'bubble',
        totalAggregateCount: aggregation.totalAggregateCount,
        totalCellCount: 0,
        totalPopulatedCellCount: 0,
        totalVisiblePointCount: aggregation.subplots.reduce(
          (total, subplot) => total + subplot.counts.reduce(
            (subtotal, count) => subtotal + count,
            0,
          ),
          0,
        ),
        uploadBytes: aggregation.subplots.reduce(
          (total, subplot) => total + subplot.aggregateCount * BUBBLE_INSTANCE_BYTES,
          0,
        ),
      }
    : {
        aggregateBuildMs: aggregation.metrics.aggregateBuildMs,
        backend,
        displayMode: 'heatmap',
        totalAggregateCount: 0,
        totalCellCount: aggregation.totalCellCount,
        totalPopulatedCellCount: aggregation.totalPopulatedCellCount,
        totalVisiblePointCount: aggregation.subplots.reduce(
          (total, subplot) => total + subplot.counts.reduce(
            (subtotal, count) => subtotal + count,
            0,
          ),
          0,
        ),
        uploadBytes: aggregation.totalPopulatedCellCount * HEATMAP_INSTANCE_BYTES,
      };
}

/** Eight words per cell with rows: its middle and half its size, color, share of selected rows, hovered. */
function createHeatmapInstances(
  subplot: FastScatterHeatmapSubplotAggregation,
  origin: AggregateInstances['origin'],
  theme: FastScatterTheme,
  palette: Parameters<typeof createFastScatterHeatmapColors>[3],
): { count: number; data: Uint32Array } {
  const populated: number[] = [];
  for (let cellIndex = 0; cellIndex < subplot.cellCount; cellIndex += 1) {
    if ((subplot.counts[cellIndex] ?? 0) > 0) populated.push(cellIndex);
  }
  const colors = createFastScatterHeatmapColors(subplot.counts, populated, theme, palette);
  const words = HEATMAP_INSTANCE_BYTES / Uint32Array.BYTES_PER_ELEMENT;
  const data = new Uint32Array(populated.length * words);
  const floats = new Float32Array(data.buffer);
  for (let index = 0; index < populated.length; index += 1) {
    const cellIndex = populated[index] ?? 0;
    const xBin = cellIndex % subplot.xBinCount;
    const yBin = Math.floor(cellIndex / subplot.xBinCount);
    const offset = index * words;
    floats[offset] = (subplot.xRange.min - origin.x) + (xBin + 0.5) * subplot.xBinSize;
    floats[offset + 1] = (subplot.yRange.min - origin.y) + (yBin + 0.5) * subplot.yBinSize;
    floats[offset + 2] = subplot.xBinSize * 0.5;
    floats[offset + 3] = subplot.yBinSize * 0.5;
    const colorOffset = index * 4;
    data[offset + 4] = packRgba8([
      colors[colorOffset] ?? 0,
      colors[colorOffset + 1] ?? 0,
      colors[colorOffset + 2] ?? 0,
      colors[colorOffset + 3] ?? 0,
    ]);
    floats[offset + 5] = (subplot.selectedCounts[cellIndex] ?? 0) /
      Math.max(1, subplot.counts[cellIndex] ?? 0);
    floats[offset + 6] = subplot.hovered[cellIndex] ?? 0;
  }
  return { count: populated.length, data };
}

interface AggregateUniformInput {
  canvasHeight: number;
  canvasWidth: number;
  cellHeightPx: number;
  cellWidthPx: number;
  devicePixelRatio: number;
  hasAllBubbles?: boolean;
  maxRadiusPx?: number;
  mode: 'bubble' | 'heatmap' | 'point';
  opacityScale: number;
  plotHeight: number;
  plotWidth: number;
  plotX: number;
  plotY: number;
  theme: FastScatterTheme;
  xRange: FastScatterRange;
  yRange: FastScatterRange;
}

function writeAggregateUniforms(
  device: GPUDevice,
  buffer: GPUBuffer,
  input: AggregateUniformInput,
): void {
  const values = new Float32Array(AGGREGATE_UNIFORM_BYTES / Float32Array.BYTES_PER_ELEMENT);
  values.set([input.xRange.min, input.xRange.max, input.yRange.min, input.yRange.max], 0);
  values.set([input.canvasWidth, input.canvasHeight, input.plotX, input.plotY], 4);
  values.set([
    input.plotWidth,
    input.plotHeight,
    input.devicePixelRatio,
    input.devicePixelRatio,
  ], 8);
  values.set(input.theme.selectedOverlayColor, 12);
  values.set(getHoverOverlayColor(input.theme), 16);
  values.set([
    (input.theme.colorMixColor?.[0] ?? 255) / 255,
    (input.theme.colorMixColor?.[1] ?? 255) / 255,
    (input.theme.colorMixColor?.[2] ?? 255) / 255,
    input.theme.colorMixAmount ?? 0,
  ], 20);
  values.set(
    input.mode === 'bubble'
      ? normalizeRgba8Color(input.theme.bubbleColor ?? DEFAULT_THEME.bubbleColor ?? [6, 150, 125, 220])
      : getHeatmapBorderColor(input.theme),
    24,
  );
  values.set([
    input.mode === 'bubble' ? 0 : input.mode === 'point' ? 2 : 1,
    input.mode === 'heatmap'
      ? resolveFastScatterHeatmapBorderAlpha(input.cellWidthPx, input.cellHeightPx, input.theme)
      : 0,
    input.opacityScale,
    input.theme.alphaScaleMultiplier ?? 1,
  ], 28);
  values.set([input.cellWidthPx, input.cellHeightPx, input.maxRadiusPx ?? 0, input.hasAllBubbles ? 1 : 0], 32);
  device.queue.writeBuffer(buffer, 0, values);
}

function packRgba8(color: readonly [number, number, number, number]): number {
  return (
    clampByte(color[0]) |
    (clampByte(color[1]) << 8) |
    (clampByte(color[2]) << 16) |
    (clampByte(color[3]) << 24)
  ) >>> 0;
}

function updateEasterEggInstancePositions(resources: EasterEggResources): void {
  const floats = new Float32Array(resources.instanceData);
  const instanceWordCount = HEATMAP_INSTANCE_BYTES / Float32Array.BYTES_PER_ELEMENT;
  for (let index = 0; index < resources.pointCount; index += 1) {
    const wordOffset = index * instanceWordCount;
    floats[wordOffset] = resources.currentX[index] ?? 0;
    floats[wordOffset + 1] = resources.currentY[index] ?? 0;
  }
}

function normalizeRgba8Color(
  color: readonly [number, number, number, number],
): readonly [number, number, number, number] {
  return [color[0] / 255, color[1] / 255, color[2] / 255, color[3] / 255];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function normalizeHeatmapBinSize(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value)
    ? 12
    : Math.max(1, Math.floor(value));
}

export function createFastScatterWebgpuSelectedBitset(
  pointIndices: Uint32Array,
  pointCount: number,
): Uint32Array {
  return createSelectionBits(pointIndices, pointCount).bitset;
}

export function fastScatterWebgpuUpdateRequiresDraw(
  options: Partial<FastScatterControllerOptions>,
): boolean {
  return (
    options.aggregation !== undefined ||
    options.focusedPlotId !== undefined ||
    'navigatorCssPx' in options ||
    options.heatmapBinSizePx !== undefined ||
    options.heatmapPalette !== undefined ||
    options.opacityScale !== undefined ||
    options.pointSizeScale !== undefined ||
    options.overviewMode !== undefined ||
    options.renderingMode !== undefined ||
    options.theme !== undefined ||
    options.visualizationMode !== undefined ||
    options.viewport !== undefined
  );
}

async function createGpuResources(
  context: LeasedWebgpuContext,
  columns: FastScatterPointColumns,
  spec: FastScatterPlotSpec,
  indexedStyle: boolean,
  packedStyles: FastScatterWebgpuPackedStyles | undefined,
  requestedPointCapacity = columns.x.length,
  dataDomain?: FastScatterDataDomain,
  clientViewEnabled = false,
  signal?: AbortSignal,
  shareColumns = false,
  showsStyles = true,
): Promise<GpuResources> {
  const { device } = context;
  const pointCapacity = normalizePointCapacity(requestedPointCapacity, columns.x.length);
  const lacksStyles = !showsStyles && !indexedStyle && packedStyles === undefined && (hasOwnColors(columns) || hasOwnForms(columns));
  const yKeys = [...new Set(spec.plots.map((plot) => plot.yKey))];
  const yDomainByKey = new Map<string, FastScatterRange>();
  for (const plot of spec.plots) {
    const range = dataDomain?.yByPlot[plot.id];
    if (range === undefined) continue;
    const current = yDomainByKey.get(plot.yKey);
    yDomainByKey.set(plot.yKey, current === undefined
      ? range
      : { min: Math.min(current.min, range.min), max: Math.max(current.max, range.max) });
  }
  const indexedXMode = clientViewEnabled ? 0 : await resolveIndexedXMode(columns.x);
  const columnTasks: Promise<EncodedColumn>[] = [];
  const createColumn = (values: ArrayLike<number>, label: string, range?: FastScatterRange) => {
    const create = () => createEncodedColumn(device, values, label, pointCapacity, range);
    const { shareColumn } = context;
    const task = shareColumn === undefined || !shareColumns || !ArrayBuffer.isView(values)
      ? create()
      // Float32 and compact integers are stored as they are. Others are stored
      // relative to a range, which must match as well.
      : shareColumn(values, isStoredRaw(values) ? '' : `${range?.min}:${range?.max}`, create)
          .then(({ column, created, release }) => ({ ...column, release, reused: !created }));
    columnTasks.push(task);
    return task;
  };
  let created;
  try {
    created = await Promise.all([
      indexedXMode !== 0
        ? createIdentityEncodedColumn(device, 'm-scatter-webgpu/x-identity')
        : createColumn(columns.x, 'm-scatter-webgpu/x', dataDomain?.x),
      packedStyles === undefined
        ? ScatterPointStyles.fromColumns(device, lacksStyles ? { ids: [], x: columns.x, y: {} } : columns, pointCapacity, { isIndexed: indexedStyle })
        : ScatterPointStyles.fromPacked(device, packedStyles, columns.x.length, pointCapacity, signal),
      createSourceMapping(columns),
      indexedXMode === 0 ? runInSlices(checkScatterXOrder(columns.x), () => !signal?.aborted) : null,
      Promise.all(yKeys.map(async (yKey) => {
        const values = columns.y[yKey];
        if (values === undefined) throw new Error(`Fast scatter y column "${yKey}" is missing.`);
        return [
          yKey,
          await createColumn(values, `m-scatter-webgpu/y/${yKey}`, yDomainByKey.get(yKey)),
        ] as const;
      })),
      getScatterPipelines(device, context.format),
    ]);
  } catch (error) {
    // A shared device outlives this plot, so a cancelled start must clean up.
    for (const task of columnTasks) void task.then(releaseEncodedColumn, () => undefined);
    throw error;
  }
  const [x, styles, sourceMapping, , encodedYColumns, pipelines] = created;
  const { bindGroupLayout, compositeBindGroupLayout, compositeSampler } = pipelines;
  const yByKey = new Map<string, EncodedColumn>(encodedYColumns);
  const selectedBuffer = device.createBuffer({
    label: 'm-scatter-webgpu/selected-indices',
    size: EMPTY_BUFFER_BYTES,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
  });
  const visibleWordCount = Math.max(1, Math.ceil(pointCapacity / 32));
  const visibleBuffer = device.createBuffer({
    label: 'm-scatter-webgpu/client-view-visible-mask',
    size: visibleWordCount * Uint32Array.BYTES_PER_ELEMENT,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
  });
  if (columns.activeMask) writeWords(device.queue, visibleBuffer, columns.activeMask.subarray(0, visibleWordCount));
  else markAll(device.queue, visibleBuffer);
  const cacheTexture = createCacheTexture(device, context.format, 1, 1);
  const cacheView = cacheTexture.createView();
  const workTexture = createCacheTexture(device, context.format, 1, 1);
  const workView = workTexture.createView();
  const plots = spec.plots.map((plot) => {
    const y = yByKey.get(plot.yKey);
    if (y === undefined) throw new Error(`Fast scatter y column "${plot.yKey}" is missing.`);
    const uniformBuffer = device.createBuffer({
      label: `m-scatter-webgpu/uniforms/${plot.id}`,
      size: PLOT_UNIFORM_BYTES,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
    });
    const selectedUniformBuffer = device.createBuffer({
      label: `m-scatter-webgpu/selected-uniforms/${plot.id}`,
      size: PLOT_UNIFORM_BYTES,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
    });
    const buffers = getPointBuffers({ selectedBuffer, styles, visibleBuffer, x, xIndexedMode: indexedXMode }, { y });
    const compositeUniformBuffer = device.createBuffer({
      label: `m-scatter-webgpu/composite-uniforms/${plot.id}`,
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
    });
    return {
      bindGroup: createScatterPointGroup(device, bindGroupLayout, uniformBuffer, buffers),
      compositeBindGroup: createCompositeBindGroup(
        device,
        compositeBindGroupLayout,
        compositeSampler,
        cacheView,
        compositeUniformBuffer,
      ),
      compositeUniformBuffer,
      plotId: plot.id,
      selectedBindGroup: createScatterPointGroup(device, bindGroupLayout, selectedUniformBuffer, buffers),
      selectedUniformBuffer,
      speed: new WorkSpeed(usualSpeed),
      uniformBuffer,
      y,
      sourceY: y,
      yKey: plot.yKey,
    };
  });
  const columnUploadBytes = [x, ...yByKey.values()]
    .reduce((total, value) => total + (value.reused ? 0 : value.byteLength), 0);

  return {
    ...pipelines,
    cacheHeight: 1,
    cacheTexture,
    cacheView,
    cacheWidth: 1,
    densityLayer: null,
    pointLayer: null,
    identitySourceOrder: sourceMapping.identity,
    inverseSourceIndex: sourceMapping.inverse,
    plots,
    pointCapacity,
    selectedBuffer,
    selectedCapacity: 1,
    selectedCount: 0,
    selectedDense: false,
    styles,
    sourceStyles: styles,
    lacksStyles,
    uploadBytes: columnUploadBytes + styles.byteLength,
    workTexture,
    workView,
    x,
    sourceX: x,
    xIndexedMode: indexedXMode,
    xSorted: (indexedXMode !== 0 || isScatterXSorted(columns.x)) && columns.xOrder === undefined,
    clientViewBuffers: new Set(),
    clientViewAppliedEvaluation: null,
    styledEvaluation: null,
    showsAllRows: columns.activeMask === undefined,
    visibleBuffer,
    visibleBufferBytes: visibleWordCount * Uint32Array.BYTES_PER_ELEMENT,
  };
}

const isStoredRaw = (values: ArrayLike<number>): boolean => values instanceof Float32Array || isCompact(values);

function releaseEncodedColumn(column: EncodedColumn): void {
  if (column.release) column.release();
  else column.buffer.destroy();
}

async function createEncodedColumn(
  device: GPUDevice,
  values: ArrayLike<number>,
  label: string,
  requestedCapacity = values.length,
  requestedEncodingRange?: FastScatterRange,
): Promise<EncodedColumn> {
  const pointCount = values.length;
  const pointCapacity = normalizePointCapacity(requestedCapacity, pointCount);
  const compactInteger = isCompact(values);
  const directFloat32 = values instanceof Float32Array;
  const storageMode = compactInteger ? values.BYTES_PER_ELEMENT as 1 | 2 : 0;
  const byteLength = encodedColumnAllocationBytes(storageMode, pointCapacity);
  if (byteLength > device.limits.maxStorageBufferBindingSize) {
    throw new Error(
      `${label} requires ${byteLength} bytes, exceeding maxStorageBufferBindingSize ${device.limits.maxStorageBufferBindingSize}.`,
    );
  }
  const pause = createPauses();
  let min = 0;
  let max = 1;
  if (!compactInteger && !directFloat32) {
    min = Number.POSITIVE_INFINITY;
    max = Number.NEGATIVE_INFINITY;
    const measure = isKernelColumn(values) ? createRowRunner({ arg: { op: 'all' }, op: 'measure', values }) : null;
    for (let start = 0; start < pointCount; start += UPLOAD_ROWS) {
      const end = Math.min(pointCount, start + UPLOAD_ROWS);
      const range = measure?.run(start, end).ranges[0] ?? measureValues(values, start, end);
      min = Math.min(min, range.min);
      max = Math.max(max, range.max);
      await pause();
    }
  }
  const requestedMin = requestedEncodingRange?.min;
  const requestedMax = requestedEncodingRange?.max;
  // The initial display range of a singleton may span years around an
  // epoch timestamp. Anchor at the value so later milliseconds stay distinct.
  const useRequestedRange = max > min && Number.isFinite(requestedMin) && Number.isFinite(requestedMax);
  const offset = directFloat32
    ? 0
    : useRequestedRange
      ? requestedMin!
      : Number.isFinite(min) ? min : 0;
  const scale = compactInteger || directFloat32
    ? 1
    : useRequestedRange && requestedMax! > offset
      ? requestedMax! - offset
      : Number.isFinite(max) && max > offset ? max - offset : 1;
  const encoding = compactInteger ? getCompactEncoding(values) : { offset, scale };
  const buffer = await createLargeBuffer(device, {
    label,
    size: byteLength,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE,
  });
  const write = createColumnWriter(values, encoding);
  for (let start = 0; start < pointCount; start += UPLOAD_ROWS) {
    const { at, bytes } = write(start, Math.min(pointCount, start + UPLOAD_ROWS));
    writeData(device.queue, buffer, at, bytes);
    await paceUploads(device.queue, bytes.length);
    await pause();
  }
  return {
    buffer,
    byteLength: encodedColumnAllocationBytes(storageMode, pointCount),
    encoding,
    awaitingValues: !Number.isFinite(min),
    storageMode,
    values,
  };
}

type KernelColumn = Float32Array | Float64Array | Int32Array | Uint32Array;

const isKernelColumn = (values: ArrayLike<number>): values is KernelColumn =>
  values.length >= MIN_KERNEL_ROWS &&
  (values instanceof Float64Array || values instanceof Float32Array || values instanceof Int32Array || values instanceof Uint32Array);

function measureValues(values: ArrayLike<number>, start: number, end: number): FastScatterRange {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let row = start; row < end; row += 1) {
    const value = values[row]!;
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { max, min };
}

/** Gives rows as the GPU stores them, and where they belong. The bytes can be those of the column, and are gone with the next rows. */
function createColumnWriter(
  values: ArrayLike<number>, { offset, scale }: ColumnEncoding,
): (start: number, end: number) => { at: number; bytes: Uint8Array<ArrayBuffer> } {
  if (isCompact(values)) return (start, end) => ({ at: start * values.BYTES_PER_ELEMENT, bytes: getCompactBytes(values, start, end) });
  if (values instanceof Float32Array && offset === 0 && scale === 1) {
    return (start, end) => ({ at: start * 4, bytes: new Uint8Array(values.buffer as ArrayBuffer, values.byteOffset + start * 4, (end - start) * 4) });
  }
  // Rows without a finite value become NaN.
  const painter = isKernelColumn(values) ? createRowPainter({
    base: new Uint32Array(Float32Array.of(Number.NaN).buffer)[0]!,
    paints: [{
      op: 'ramp', rows: { op: 'all' }, values,
      ramp: { isClamped: false, span: scale, start: offset, to: { max: Infinity, min: -Infinity, numbers: [0, 1] } },
    }],
  }) : null;
  const part = new Float32Array(Math.min(UPLOAD_ROWS, values.length));
  const words = new Uint32Array(part.buffer);
  return (start, end) => {
    if (painter === null) encodeRows(part, values, start, end, { offset, scale }, 0);
    else painter.paint(start, end, words, 0);
    return { at: start * 4, bytes: new Uint8Array(part.buffer, 0, (end - start) * 4) };
  };
}

/** Writes columns with other encodings, next to those that are drawn meanwhile. */
function* moveColumns(
  device: GPUDevice, moves: readonly ColumnMove[], capacity: number,
): RowWork<Map<ColumnMove, EncodedColumn>> {
  const moved = new Map<ColumnMove, EncodedColumn>();
  let isDone = false;
  try {
    for (const move of moves) {
      const { column, origin, range } = move;
      const encoding = { offset: origin, scale: Math.abs(range.max - range.min) };
      const values = column.values!;
      const buffer = device.createBuffer({
        label: column.buffer.label,
        size: encodedColumnAllocationBytes(0, Math.max(capacity, values.length)),
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE,
      });
      moved.set(move, { ...column, buffer, encoding, release: undefined, reused: false });
      const write = createColumnWriter(values, encoding);
      for (let row = 0; row < values.length; row += UPLOAD_ROWS) {
        const { at, bytes } = write(row, Math.min(values.length, row + UPLOAD_ROWS));
        writeData(device.queue, buffer, at, bytes);
        yield paceUploads(device.queue, bytes.length);
      }
    }
    isDone = true;
    return moved;
  } finally {
    if (!isDone) for (const { buffer } of moved.values()) buffer.destroy();
  }
}

function encodeRows(
  target: Float32Array, values: ArrayLike<number>, start: number, end: number, { offset, scale }: ColumnEncoding, at = start,
): void {
  for (let row = start; row < end; row += 1) {
    const value = values[row]!;
    target[at + row - start] = Number.isFinite(value) ? (value - offset) / scale : Number.NaN;
  }
}

function growGpuPointResources(
  device: GPUDevice,
  gpu: GpuResources,
  requestedCapacity: number,
  pointCount: number,
): void {
  const capacity = normalizePointCapacity(requestedCapacity, pointCount);
  if (capacity <= gpu.pointCapacity) return;
  const encoder = device.createCommandEncoder({
    label: 'm-scatter-webgpu/stream-capacity-growth',
  });
  const replacements = new Map<EncodedColumn, GPUBuffer>();
  const replaceEncoded = (column: EncodedColumn, label: string) => {
    const size = encodedColumnAllocationBytes(column.storageMode, capacity);
    if (
      size > device.limits.maxBufferSize ||
      size > device.limits.maxStorageBufferBindingSize
    ) {
      throw new Error(
        `Streamed scatter capacity ${capacity} requires a ${size}-byte ${label} buffer, exceeding this device's limits.`,
      );
    }
    const next = device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE,
    });
    encoder.copyBufferToBuffer(column.buffer, 0, next, 0, column.byteLength);
    replacements.set(column, next);
  };

  if (gpu.xIndexedMode === 0) for (const column of new Set([gpu.x, gpu.sourceX])) replaceEncoded(column, 'm-scatter-webgpu/x-stream-grown');
  // A client view can calculate positions and styles of its own.
  for (const column of new Set(gpu.plots.flatMap(({ sourceY, y }) => [sourceY, y]))) {
    replaceEncoded(column, 'm-scatter-webgpu/y-stream-grown');
  }

  const oldStyles = [...new Set([gpu.styles, gpu.sourceStyles])].flatMap((styles) => styles.grow(encoder, capacity, pointCount));

  device.queue.submit([encoder.finish()]);

  const oldColumns = [...replacements.keys()].map((column) => ({ ...column }));
  for (const [column, buffer] of replacements) {
    if (gpu.clientViewBuffers.delete(column.buffer)) gpu.clientViewBuffers.add(buffer);
    column.buffer = buffer;
    column.release = undefined;
  }
  for (const buffer of oldStyles) buffer.destroy();
  const visibleBytes = Math.max(4, Math.ceil(capacity / 32) * 4);
  if (visibleBytes > gpu.visibleBufferBytes) {
    const visible = device.createBuffer({
      label: 'm-scatter-webgpu/stream-visible-mask-grown',
      size: visibleBytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
    });
    markAll(device.queue, visible);
    gpu.visibleBuffer.destroy();
    gpu.visibleBuffer = visible;
    gpu.showsAllRows = true;
    gpu.visibleBufferBytes = visibleBytes;
  }
  gpu.pointCapacity = capacity;
  recreatePlotBindGroups(device, gpu);
  for (const column of oldColumns) releaseEncodedColumn(column);
}

function encodedColumnAllocationBytes(storageMode: 0 | 1 | 2, capacity: number): number {
  return Math.max(
    EMPTY_BUFFER_BYTES,
    storageMode === 1
      ? Math.ceil(capacity / 4) * Uint32Array.BYTES_PER_ELEMENT
      : storageMode === 2
        ? Math.ceil(capacity / 2) * Uint32Array.BYTES_PER_ELEMENT
        : capacity * Float32Array.BYTES_PER_ELEMENT,
  );
}

function uploadEncodedColumnRange(
  queue: GPUQueue,
  column: EncodedColumn,
  values: FastScatterPointColumns['x'],
  startPoint: number,
  endPoint: number,
): number {
  column.values = values;
  if (endPoint <= startPoint) return 0;
  // A missing prefix only contains NaN, so its encoding can still change
  // without rewriting any uploaded rows. A placeholder domain near zero
  // would otherwise collapse adjacent timestamps to the same float.
  if (column.awaitingValues) {
    const origin = scatterColumnOrigin(values.subarray(startPoint, endPoint));
    if (origin !== undefined) {
      column.encoding = { offset: origin, scale: 1 };
      column.awaitingValues = false;
    }
  }
  const pointsPerWord = column.storageMode === 1 ? 4 : column.storageMode === 2 ? 2 : 1;
  const alignedStart = Math.floor(startPoint / pointsPerWord) * pointsPerWord;
  let upload: Float32Array | Uint8Array;
  if (column.storageMode !== 0) {
    upload = getCompactBytes(values as ArrayLike<number> as CompactColumn, alignedStart, endPoint);
  } else if (
    values instanceof Float32Array &&
    column.encoding.offset === 0 && column.encoding.scale === 1
  ) {
    upload = values.subarray(alignedStart, endPoint);
  } else {
    const encoded = new Float32Array(endPoint - alignedStart);
    for (let index = alignedStart; index < endPoint; index += 1) {
      encoded[index - alignedStart] = encodeFastScatterWebgpuValue(
        values[index] ?? Number.NaN,
        column.encoding,
      );
    }
    upload = encoded;
  }
  const destinationOffset = encodedColumnByteOffset(column.storageMode, alignedStart);
  writeData(queue, column.buffer, destinationOffset, upload);
  column.byteLength = encodedColumnAllocationBytes(column.storageMode, endPoint);
  return upload.byteLength;
}

function encodedColumnByteOffset(storageMode: 0 | 1 | 2, pointIndex: number): number {
  return storageMode === 1
    ? Math.floor(pointIndex / 4) * Uint32Array.BYTES_PER_ELEMENT
    : storageMode === 2
      ? Math.floor(pointIndex / 2) * Uint32Array.BYTES_PER_ELEMENT
      : pointIndex * Float32Array.BYTES_PER_ELEMENT;
}

function createIdentityEncodedColumn(device: GPUDevice, label: string): EncodedColumn {
  const buffer = device.createBuffer({
    label,
    size: EMPTY_BUFFER_BYTES,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
  });
  return {
    buffer,
    byteLength: EMPTY_BUFFER_BYTES,
    encoding: { offset: 0, scale: 1 },
    storageMode: 0,
  };
}

async function resolveIndexedXMode(values: ArrayLike<number>): Promise<0 | 1 | 2> {
  if ((values as ArrayLike<number> & { generatedOverlapIndex?: boolean }).generatedOverlapIndex) {
    return 2;
  }
  if (!(values instanceof Uint32Array)) return 0;
  const pause = createPauses();
  if (await findRowNumbers(values, pause)) return 1;
  for (let index = 0; index < values.length; index += 1) {
    const offset = index % 24;
    const start = offset >= 2 && offset < 5 ? 2 : offset >= 14 && offset < 16 ? 14 : offset;
    if (values[index] !== index - offset + start) return 0;
    if (index > 0 && index % BUILD_YIELD_INTERVAL === 0) await pause();
  }
  return 2;
}

async function createSourceMapping(columns: FastScatterPointColumns): Promise<{
  identity: boolean;
  inverse?: Uint32Array;
}> {
  const source = columns.sourceIndex;
  if (source === undefined) return { identity: true };
  const pause = createPauses();
  if (await findOwnSource(source, pause)) return { identity: true };
  let maxSourceIndex = 0;
  for (let index = 0; index < source.length; index += 1) {
    maxSourceIndex = Math.max(maxSourceIndex, source[index] ?? 0);
    if (index > 0 && index % BUILD_YIELD_INTERVAL === 0) await pause();
  }
  if (maxSourceIndex > columns.x.length * 4) {
    return { identity: false };
  }
  const inverse = new Uint32Array(maxSourceIndex + 1);
  inverse.fill(INVALID_POINT_INDEX);
  for (let pointIndex = 0; pointIndex < source.length; pointIndex += 1) {
    const sourceIndex = source[pointIndex];
    if (sourceIndex !== undefined) inverse[sourceIndex] = pointIndex;
  }
  return { identity: false, inverse };
}

function recreatePlotBindGroups(device: GPUDevice, gpu: GpuResources): void {
  for (const plot of gpu.plots) {
    const buffers = getPointBuffers(gpu, plot);
    plot.bindGroup = createScatterPointGroup(device, gpu.bindGroupLayout, plot.uniformBuffer, buffers);
    plot.selectedBindGroup = createScatterPointGroup(device, gpu.bindGroupLayout, plot.selectedUniformBuffer, buffers);
  }
}

/** The buffer can change with a client view or a stream. */
const getXReadMode = ({ x, xIndexedMode }: Pick<GpuResources, 'x' | 'xIndexedMode'>): number =>
  xIndexedMode || (x.storageMode && x.storageMode + 2);

function getPointBuffers(
  gpu: Pick<GpuResources, 'selectedBuffer' | 'styles' | 'visibleBuffer' | 'x' | 'xIndexedMode'>,
  { y }: Pick<PlotResources, 'y'>,
): ScatterPointBuffers {
  return {
    modes: { x: getXReadMode(gpu), y: y.storageMode }, selected: gpu.selectedBuffer, styles: gpu.styles, visible: gpu.visibleBuffer,
    x: gpu.x.buffer, y: y.buffer,
  };
}

export function calculateFastScatterWebgpuAlignedStyleWindowBytes(
  maxStorageBufferBindingSize: number,
  minStorageBufferOffsetAlignment: number,
): number {
  const alignment = Math.max(4, minStorageBufferOffsetAlignment);
  return Math.floor(maxStorageBufferBindingSize / alignment) * alignment;
}

function createCacheTexture(
  device: GPUDevice,
  format: GPUTextureFormat,
  width: number,
  height: number,
): GPUTexture {
  return device.createTexture({
    format,
    label: 'm-scatter-webgpu/cached-frame',
    size: { height: Math.max(1, height), width: Math.max(1, width) },
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
}

function createCompositeBindGroup(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  sampler: GPUSampler,
  view: GPUTextureView,
  uniformBuffer: GPUBuffer,
): GPUBindGroup {
  return device.createBindGroup({
    entries: [
      { binding: 0, resource: sampler },
      { binding: 1, resource: view },
      { binding: 2, resource: { buffer: uniformBuffer } },
    ],
    layout,
  });
}

function createSelectedLayer(device: GPUDevice, format: GPUTextureFormat, gpu: GpuResources): SelectedLayer {
  const texture = createCacheTexture(device, format, gpu.cacheWidth, gpu.cacheHeight);
  const view = texture.createView();
  const uniforms = gpu.plots.map(({ plotId }) => device.createBuffer({
    label: `m-scatter-webgpu/layer-uniforms/${plotId}`, size: UNIFORM_BYTES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
  }));
  return {
    bindGroups: uniforms.map((buffer) => createCompositeBindGroup(device, gpu.compositeBindGroupLayout, gpu.compositeSampler, view, buffer)),
    texture, uniforms, view,
  };
}

function destroySelectedLayer(layer: SelectedLayer | null | undefined): void {
  layer?.texture.destroy();
  for (const buffer of layer?.uniforms ?? []) buffer.destroy();
}

interface CompositeUniformInput {
  cacheCanvasHeight: number;
  cacheCanvasWidth: number;
  cachePlotHeight: number;
  cachePlotWidth: number;
  cachePlotX: number;
  cachePlotY: number;
  canvasHeight: number;
  canvasWidth: number;
  /** The view as a share of the cached ranges. */
  currentX: FastScatterRange;
  currentY: FastScatterRange;
  plotHeight: number;
  plotWidth: number;
  plotX: number;
  plotY: number;
  subplotColor: readonly [number, number, number, number];
}

function writeCompositeUniforms(
  device: GPUDevice,
  buffer: GPUBuffer,
  input: CompositeUniformInput,
): void {
  const values = COMPOSITE_UNIFORM_SCRATCH;
  values.fill(0);
  values.set([input.currentX.min, input.currentX.max, input.currentY.min, input.currentY.max], 0);
  values.set([0, 1, 0, 1], 4);
  values.set([input.canvasWidth, input.canvasHeight, input.plotX, input.plotY], 8);
  values.set([input.plotWidth, input.plotHeight, 0, 0], 12);
  values.set(input.subplotColor, 16);
  values.set([
    0,
    1 / Math.max(1, input.cacheCanvasWidth),
    1 / Math.max(1, input.cacheCanvasHeight),
    0,
  ], 20);
  values.set([
    input.cacheCanvasWidth,
    input.cacheCanvasHeight,
    input.cachePlotX,
    input.cachePlotY,
  ], 24);
  values.set([input.cachePlotWidth, input.cachePlotHeight, 0, 0], 28);
  device.queue.writeBuffer(buffer, 0, values);
}

interface PlotUniformInput {
  canvasHeight: number;
  canvasWidth: number;
  devicePixelRatio: number;
  indexedPass: boolean;
  opacityScale: number;
  plotHeight: number;
  plotWidth: number;
  plotX: number;
  plotY: number;
  pointIndexBase: number;
  pointSizeScale: number;
  selectedIndexMode: 0 | 1;
  selectedPass: boolean;
  styles: ScatterPointStyles;
  theme: FastScatterTheme;
  xIndexOrigin: number;
  /** 0 = float, 1 and 2 = row number, 3 = Uint8, 4 = Uint16. */
  xReadMode: number;
  xRange: FastScatterRange;
  yRange: FastScatterRange;
  yStorageMode: 0 | 1 | 2;
}

function setScissor(pass: GPURenderPassEncoder, rect: DeviceRect, { height, width }: { height: number; width: number }): void {
  const [x, y] = [clampInteger(rect.xCssPx, 0, width), clampInteger(rect.yCssPx, 0, height)];
  pass.setScissorRect(x, y, clampInteger(rect.widthCssPx, 1, width - x), clampInteger(rect.heightCssPx, 1, height - y));
}

type PointCanvas = Pick<PlotUniformInput, 'canvasHeight' | 'canvasWidth' | 'plotHeight' | 'plotWidth' | 'plotX' | 'plotY'>;

function writePlotUniforms(
  device: GPUDevice,
  buffer: GPUBuffer,
  input: PlotUniformInput,
): void {
  const storage = PLOT_UNIFORM_SCRATCH;
  const f32 = new Float32Array(storage);
  const u32 = new Uint32Array(storage);
  f32.fill(0);
  f32.set([input.xRange.min, input.xRange.max, input.yRange.min, input.yRange.max], 0);
  f32.set([input.canvasWidth, input.canvasHeight, input.plotX, input.plotY], 4);
  f32.set([input.plotWidth, input.plotHeight, input.devicePixelRatio, input.pointSizeScale], 8);
  f32.set([
    input.opacityScale,
    0,
    input.theme.alphaScaleMultiplier ?? 1,
    input.theme.colorMixAmount ?? 0,
  ], 12);
  f32.set([
    (input.theme.colorMixColor?.[0] ?? 255) / 255,
    (input.theme.colorMixColor?.[1] ?? 255) / 255,
    (input.theme.colorMixColor?.[2] ?? 255) / 255,
    getSelectedPointSize(input.theme, 1).growth,
  ], 16);
  f32.set(input.theme.selectedOverlayColor, 20);
  u32[24] = input.pointIndexBase >>> 0;
  u32[26] = (
    (input.selectedIndexMode === 1 ? 0x0800_0000 : 0) |
    (input.yStorageMode << 28) |
    (input.indexedPass ? 0x4000_0000 : 0) |
    (input.selectedPass ? 0x8000_0000 : 0)
  ) >>> 0;
  u32[27] = input.xIndexOrigin >>> 0;
  f32.set(input.theme.subplotBackgroundColor, 28);
  f32.set(input.styles.getTint(input.theme.defaultPointColor), 32);
  u32.set(input.styles.uniform, 36);
  u32[38] = input.xReadMode;
  input.styles.writeRamps(f32, u32, 40);
  device.queue.writeBuffer(buffer, 0, storage);
}

export function encodeFastScatterWebgpuIndexedRange(
  range: FastScatterRange,
): { origin: number; range: FastScatterRange } {
  const origin = clampInteger(Math.floor(Math.min(range.min, range.max)), 0, 0xffff_ffff);
  return {
    origin,
    range: {
      max: range.max - origin,
      min: range.min - origin,
    },
  };
}

function encodeXRangeForRender(
  range: FastScatterRange,
  encoding: ColumnEncoding,
  indexedMode: 0 | 1 | 2,
): { origin: number; range: FastScatterRange } {
  return indexedMode === 0
    ? { origin: 0, range: encodeFastScatterWebgpuRange(range, encoding) }
    : encodeFastScatterWebgpuIndexedRange(range);
}

function validatePointColumns(columns: FastScatterPointColumns, spec: FastScatterPlotSpec): void {
  const pointCount = columns.x.length;
  for (const plot of spec.plots) {
    if (columns.y[plot.yKey]?.length !== pointCount) {
      throw new Error(`Fast scatter y column "${plot.yKey}" must contain ${pointCount} values.`);
    }
  }
  for (const name of ['color', 'opacity', 'rotation', 'shape', 'size', 'sourceIndex'] as const) {
    // A view writes its styles for all rows as soon as something reads them.
    if (name !== 'sourceIndex' && getStylePainting(columns, name) !== undefined) continue;
    const values = columns[name];
    if (name === 'color') {
      if (!(values instanceof Uint8Array) || values.length === pointCount * 4) continue;
      throw new Error('Fast scatter rgba8 color columns must contain four bytes per point.');
    }
    if (values !== undefined && values.length !== pointCount) {
      throw new Error(`Fast scatter ${name} column must contain ${pointCount} values.`);
    }
  }
}

function assertPackedStylesCanRebuild(
  packedStyles: FastScatterWebgpuPackedStyles | undefined,
  pointCount: number,
): void {
  if (packedStyles === undefined || !('data' in packedStyles)) return;
  const strideBytes = packedStyles.styleStrideBytes ?? (
    packedStyles.data.length === pointCount * 3
      ? 12
      : packedStyles.data.length === pointCount * 2 ? 8 : 4
  );
  const wordsPerPoint = strideBytes /
    Uint32Array.BYTES_PER_ELEMENT;
  if (packedStyles.data.length === pointCount * wordsPerPoint) return;
  throw new Error(
    'WebGPU scatter cannot rebuild or restore after streamed packed-style batches were released; recreate the stream-backed plot.',
  );
}

function isIndexedXRangeCompatible(
  values: ArrayLike<number>,
  startPoint: number,
  indexedMode: 0 | 1 | 2,
): boolean {
  if (indexedMode === 0) return true;
  for (let index = startPoint; index < values.length; index += 1) {
    if (indexedMode === 1) {
      if (values[index] !== index) return false;
      continue;
    }
    const blockStart = Math.floor(index / 24) * 24;
    const offset = index - blockStart;
    const expected = offset >= 2 && offset < 5
      ? blockStart + 2
      : offset >= 14 && offset < 16
        ? blockStart + 14
        : index;
    if (values[index] !== expected) return false;
  }
  return true;
}

function destroyGpuResources(gpu: GpuResources): void {
  gpu.densityLayer?.destroy();
  gpu.pointLayer?.destroy();
  const columns = new Set([gpu.sourceX, gpu.x]);
  const dataBuffers = new Set<GPUBuffer>([
    gpu.visibleBuffer,
    ...gpu.clientViewBuffers,
  ]);
  for (const styles of new Set([gpu.sourceStyles, gpu.styles])) styles.destroy();
  for (const plot of gpu.plots) {
    columns.add(plot.sourceY);
    columns.add(plot.y);
  }
  for (const column of columns) releaseEncodedColumn(column);
  for (const buffer of dataBuffers) buffer.destroy();
  gpu.selectedBuffer.destroy();
  gpu.cacheTexture.destroy();
  gpu.workTexture.destroy();
  for (const plot of gpu.plots) {
    plot.compositeUniformBuffer.destroy();
    plot.uniformBuffer.destroy();
    plot.selectedUniformBuffer.destroy();
  }
}

function calculateGpuResidentBytes(gpu: GpuResources): number {
  const uniformBytes = gpu.plots.length * (PLOT_UNIFORM_BYTES * 2 + UNIFORM_BYTES);
  const coordinateBytes = gpu.sourceX.storageMode === 0
    ? encodedColumnAllocationBytes(gpu.sourceX.storageMode, gpu.pointCapacity)
    : EMPTY_BUFFER_BYTES;
  const uniqueY = new Set(gpu.plots.map((plot) => plot.sourceY));
  const yBytes = [...uniqueY].reduce(
    (total, column) => total + encodedColumnAllocationBytes(
      column.storageMode,
      gpu.pointCapacity,
    ),
    0,
  );
  const clientViewBytes = [...gpu.clientViewBuffers].reduce(
    (total, buffer) => total + buffer.size,
    0,
  );
  return coordinateBytes + yBytes + gpu.sourceStyles.byteLength + clientViewBytes +
    (gpu.styles === gpu.sourceStyles ? 0 : gpu.styles.byteLength) +
    gpu.visibleBufferBytes +
    gpu.cacheWidth * gpu.cacheHeight * 8 +
    (gpu.densityLayer?.byteLength ?? 0) +
    (gpu.pointLayer?.byteLength ?? 0) +
    gpu.selectedCapacity * Uint32Array.BYTES_PER_ELEMENT + uniformBytes;
}

function cloneViewport(viewport: FastScatterViewport): FastScatterViewport {
  return {
    x: { ...viewport.x },
    yByPlot: Object.fromEntries(
      Object.entries(viewport.yByPlot).map(([plotId, range]) => [plotId, { ...range }]),
    ),
  };
}

/** Large screens leave less room for margins, as a texture ends at the limit of the device. */
const getMaxOverscan = ({ limits }: GPUDevice, { height, width }: { readonly height: number; readonly width: number }): number =>
  Math.max(1, Math.min(INTERACTION_CACHE_OVERSCAN, (limits.maxTextureDimension2D - 1) / Math.max(1, height, width)));

/** The place of a plot in the cached frame, with whole pixels around it, so that the frame fits the canvas pixel by pixel. */
function addMargins(rect: DeviceRect, overscan: number): DeviceRect {
  const grow = (size: number) => size + 2 * Math.floor(size * (overscan - 1) / 2);
  return {
    ...rect,
    heightCssPx: Math.max(1, grow(rect.heightCssPx)),
    widthCssPx: Math.max(1, grow(rect.widthCssPx)),
    // Leaves room for the margins of the plots before it.
    xCssPx: Math.ceil(rect.xCssPx * overscan),
    yCssPx: Math.ceil(rect.yCssPx * overscan),
  };
}

function addViewportMargins(
  viewport: FastScatterViewport, rects: readonly DeviceRect[], larger: readonly DeviceRect[],
): FastScatterViewport {
  // All plots have the same width.
  const width = Math.max(1, rects[0]?.widthCssPx ?? 1);
  return {
    x: expandRange(viewport.x, (larger[0]?.widthCssPx ?? width) / width),
    yByPlot: Object.fromEntries(Object.entries(viewport.yByPlot).map(([plotId, range]) => {
      const index = rects.findIndex(({ id }) => id === plotId);
      return [plotId, index < 0 ? range : expandRange(range, larger[index]!.heightCssPx / Math.max(1, rects[index]!.heightCssPx))];
    })),
  };
}

function getImageShare(range: FastScatterRange, image: FastScatterRange, imageSize: number, size: number): FastScatterRange {
  const [min, max] = locateInImage(range, image, imageSize, size);
  return { max: max / imageSize, min: min / imageSize };
}

function expandRange(range: FastScatterRange, scale: number): FastScatterRange {
  // From the ends and not from the middle, so that the same range stays exactly the same.
  const margin = (range.max - range.min) * Math.max(0, scale - 1) / 2;
  return { max: range.max + margin, min: range.min - margin };
}

function areViewportsEqual(
  first: FastScatterViewport,
  second: FastScatterViewport,
): boolean {
  if (first === second) return true;
  if (first.x.min !== second.x.min || first.x.max !== second.x.max) return false;
  const firstIds = Object.keys(first.yByPlot);
  const secondIds = Object.keys(second.yByPlot);
  if (firstIds.length !== secondIds.length) return false;
  return firstIds.every((plotId) => {
    const firstRange = first.yByPlot[plotId];
    const secondRange = second.yByPlot[plotId];
    return firstRange !== undefined && secondRange !== undefined &&
      firstRange.min === secondRange.min && firstRange.max === secondRange.max;
  });
}

/** Whether the counts are the same, as after another row under the pointer. A new size forgets them. */
function hasSameCounts(known: FastScatterControllerOptions, next: FastScatterControllerOptions): boolean {
  return known === next || (getRows(known, 'selectedSourceIndices') === getRows(next, 'selectedSourceIndices') && ([
    'aggregation', 'columns', 'focusedPlotId', 'heatmapBinSizePx', 'navigatorCssPx', 'spec', 'viewport', 'visualizationMode',
  ] as const).every((key) => known[key] === next[key]));
}

function createAggregationRequest(
  options: FastScatterControllerOptions, mode: 'bubble' | 'heatmap', plotRects: readonly FastScatterPlotRect[],
): FastScatterAggregationRequest {
  const common = {
    hoverSourceIndex: null,
    subplots: options.spec.plots.flatMap((plot, index) => {
      const rect = plotRects[index];
      const yRange = options.viewport.yByPlot[plot.id];
      return rect === undefined || yRange === undefined
        ? []
        : [{ plotHeightPx: rect.heightCssPx, plotId: plot.id, plotWidthPx: rect.widthCssPx, yKey: plot.yKey, yRange }];
    }),
    xRange: options.viewport.x,
  };
  return defineRows(mode === 'bubble' ? { ...common, mode } : {
    ...common, mode, heatBinPx: normalizeHeatmapBinSize(options.heatmapBinSizePx),
  }, 'selectedSourceIndices', getRows(options, 'selectedSourceIndices') ?? new Uint32Array(0));
}

function areThemesEqual(
  first: FastScatterTheme | undefined,
  second: FastScatterTheme | undefined,
): boolean {
  if (first === second) return true;
  const left = first ?? DEFAULT_THEME;
  const right = second ?? DEFAULT_THEME;
  return left.alphaScaleMultiplier === right.alphaScaleMultiplier &&
    left.colorMixAmount === right.colorMixAmount &&
    (left.selectedPointGrowth ?? 1) === (right.selectedPointGrowth ?? 1) &&
    areNumericArraysEqual(left.backgroundColor, right.backgroundColor) &&
    areNumericArraysEqual(left.colorMixColor, right.colorMixColor) &&
    areNumericArraysEqual(left.defaultPointColor, right.defaultPointColor) &&
    areNumericArraysEqual(left.selectedOverlayColor, right.selectedOverlayColor) &&
    areNumericArraysEqual(left.subplotBackgroundColor, right.subplotBackgroundColor);
}

function areNumericArraysEqual(
  first: ArrayLike<number> | undefined,
  second: ArrayLike<number> | undefined,
): boolean {
  if (first === second) return true;
  if (first === undefined || second === undefined || first.length !== second.length) return false;
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false;
  }
  return true;
}

function toGpuColor(color: readonly [number, number, number, number]): GPUColor {
  return { a: color[3], b: color[2], g: color[1], r: color[0] };
}

function nextPowerOfTwo(value: number): number {
  return value <= 1 ? 1 : 2 ** Math.ceil(Math.log2(value));
}

function normalizeDevicePixelRatio(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.min(4, value) : 1;
}

function normalizePointCapacity(value: number | undefined, pointCount: number): number {
  const minimum = Math.max(1, pointCount);
  if (value === undefined || !Number.isSafeInteger(value) || value < minimum) return minimum;
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.floor(clamp(value, min, Math.max(min, max)));
}
