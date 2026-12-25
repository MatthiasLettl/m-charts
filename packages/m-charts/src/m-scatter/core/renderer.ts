import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { iterateCoveragePhases, getCoverageLevels, MIN_COVERAGE_ROWS } from '../../plot-engine/core/coverage.js';
import { WebglCoverage } from '../../plot-engine/core/webglCoverage.js';
import { normalizeHoverSourceIndex } from './sourceSelection.js';
import { createSelectionBits } from './selectionBits.js';
import { getVisibleRows } from './visibleRows.js';
import { isScatterXSorted } from './xOrder.js';
import { boundScatterColumns } from './columnCache.js';
import type { AggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import { ScatterAggregationProvider } from './aggregationProvider.js';
import {
  createFastScatterLayout,
  rectToDevicePixels,
  scatterPlotOrigin,
  type FastScatterPlotRect,
} from './transforms.js';
import { getSelectedPointSize } from './alphaPolicy.js';
import { buildFastScatterAggregation } from './aggregation.js';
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
import {
  createFastScatterBubbleProgram,
  createFastScatterHeatmapProgram,
  type FastScatterBubbleProgram,
  type FastScatterHeatmapProgram,
} from './webgl/programs.js';
import { ScatterWebglPoints, toGlRect, type ScatterPointLook } from './webgl/pointLayer.js';
import { estimateVisibleScatterPoints, resolveScatterDensityOverview } from './densityOverview.js';
import { ScatterWebglDensityLayer } from './webgl/densityLayer.js';
import { ScatterInteractionImages } from './webgl/interactionImages.js';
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

interface PointTarget {
  readonly framebuffer: WebGLFramebuffer | null;
  readonly height: number;
}

interface BubbleAggregateBuffers {
  origin: ReturnType<typeof scatterPlotOrigin>;
  colorBuffer: WebGLBuffer;
  hoveredBuffer: WebGLBuffer;
  instanceCount: number;
  plotId: string;
  radiusBuffer: WebGLBuffer;
  selectedFractionBuffer: WebGLBuffer;
  uploadBytes: number;
  vao: WebGLVertexArrayObject;
  xBuffer: WebGLBuffer;
  yBuffer: WebGLBuffer;
  yKey: string;
}

interface HeatmapAggregateBuffers {
  origin: ReturnType<typeof scatterPlotOrigin>;
  centerXBuffer: WebGLBuffer;
  centerYBuffer: WebGLBuffer;
  cellHeightPx: number;
  cellWidthPx: number;
  colorBuffer: WebGLBuffer;
  halfHeightAxisBuffer: WebGLBuffer;
  halfWidthAxisBuffer: WebGLBuffer;
  hoveredBuffer: WebGLBuffer;
  instanceCount: number;
  plotId: string;
  selectedFractionBuffer: WebGLBuffer;
  subtleBorderAlpha: number;
  uploadBytes: number;
  vao: WebGLVertexArrayObject;
  yKey: string;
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

const UNIT_QUAD_TRIANGLES = new Float32Array([
  -1, -1,
  1, -1,
  -1, 1,
  -1, 1,
  1, -1,
  1, 1,
]);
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
/** A gesture ends when the viewport stays the same for this long. */
const GESTURE_END_MS = 200;
/** With more rows, gestures move an image instead of drawing every frame. */
const MAX_GESTURE_ROWS = 1_000_000;
/** Wait after a complete frame before drawing an image with margins for the next gesture. */
const NEXT_IMAGE_DELAY_MS = 150;
/** A complete frame that keeps the GPU or the CPU busy for longer is slow. */
const SLOW_FRAME_MS = 20;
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
const BUBBLE_MIN_RADIUS_PX = 4;
const BUBBLE_COUNT_TWO_RADIUS_DELTA_PX = 0.75;
const BUBBLE_MAX_RADIUS_COUNT_STEP_PX = 3;
const BUBBLE_MAX_RADIUS_RATIO = 0.18;
const BUBBLE_MAX_RADIUS_CAP_PX = 56;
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

export class FastScatterWebglRenderer implements FastScatterController {
  private readonly canvas: HTMLCanvasElement;
  private readonly bubbleProgram: FastScatterBubbleProgram;
  private readonly heatmapProgram: FastScatterHeatmapProgram;
  private readonly gl: WebGL2RenderingContext;
  private readonly textureLimit: number;
  private readonly gpuTimer: WebglGpuTimer;
  /** Null when this browser cannot draw into floats. */
  private coverage?: WebglCoverage | null;
  private readonly points: ScatterWebglPoints;
  private releaseTimer?: number;
  private readonly unitQuadBuffer: WebGLBuffer;
  private aggregateBuffersDirty = true;
  private readonly aggregationPreference?: AggregationBackend;
  private aggregationBackend: 'rust-wasm' | 'typescript' | 'external' = 'typescript';
  private readonly aggregationProvider = new ScatterAggregationProvider();
  private bubbleBuffers: BubbleAggregateBuffers[] = [];
  private heatmapBuffers: HeatmapAggregateBuffers[] = [];
  private lastAggregation: FastScatterAggregationSet | null = null;
  private lastAggregateUploadMetrics: AggregateUploadMetrics | null = null;
  private plotColumns: readonly PlotColumn[] = [];
  private options: FastScatterControllerOptions;
  private animationFrame = 0;
  /** Null when this browser cannot add up floats. */
  private densityLayer?: ScatterWebglDensityLayer | null;
  private drawScheduledAt = 0;
  private disposed = false;
  private easterEggPoints: EasterEggPoints | null = null;
  private easterEggPlayback: FastScatterEasterEggPlayback | null = null;
  private firstCanvasRenderScheduleMs: number | null = null;
  private gestureActive = false;
  private gestureEndTimer?: number;
  /** Finished frames to move during a gesture. Null when the GPU cannot hold them. */
  private images?: ScatterInteractionImages | null;
  private imageShown = false;
  private lastCompleteFrame = { at: 0, durationMs: 0 };
  private nextImageFrame = 0;
  private nextImageTimer?: number;
  private shownViewport?: FastScatterViewport;
  /** Slow complete frames in a row during gestures. */
  private slowFrames = 0;
  private slowFrameProbe?: { readonly sync: WebGLSync; readonly timer: number };
  private heightCssPx = 0;
  private hoverSourceIndex: number | null = null;
  private plotRects: FastScatterPlotRect[] = [];
  private lastRenderDrawCalls: number | undefined;
  private lastRenderSubplotCount: number | undefined;
  private selectedBits: Uint32Array = new Uint32Array(0);
  private selectedPointCount = 0;
  private selectedSourceIndices?: Uint32Array;
  private streamCapacity = 0;
  private previewTimer?: number;
  private nextPreviewCount = 0;
  private widthCssPx = 0;

  constructor({
    canvas,
    preserveDrawingBuffer = false,
    aggregationBackend,
    ...options
  }: FastScatterWebglRendererOptions) {
    this.canvas = canvas;
    this.aggregationPreference = aggregationBackend;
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
    const setupStartedAt = performance.now();
    this.points = new ScatterWebglPoints(gl);
    const pointsMs = performance.now() - setupStartedAt;
    this.bubbleProgram = createFastScatterBubbleProgram(gl);
    this.heatmapProgram = createFastScatterHeatmapProgram(gl);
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
    this.unitQuadBuffer = gl.createBuffer();
    this.hoverSourceIndex = normalizeHoverSourceIndex(
      options.hoverSourceIndex,
      options.columns,
    );
    this.selectedSourceIndices = options.selectedSourceIndices;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, UNIT_QUAD_TRIANGLES, gl.STATIC_DRAW);
    this.uploadColumnsWithMetrics(options.columns, options.spec);
    this.updateSelection(options.selectedSourceIndices ?? new Uint32Array(0));
  }

  update(options: Partial<FastScatterControllerOptions>): void {
    if (this.disposed) {
      return;
    }

    const columnsChanged =
      options.columns !== undefined && options.columns !== this.options.columns;
    const specChanged = options.spec !== undefined && options.spec !== this.options.spec;
    const focusedPlotChanged =
      options.focusedPlotId !== undefined &&
      options.focusedPlotId !== this.options.focusedPlotId;
    const navigatorChanged =
      'navigatorCssPx' in options && options.navigatorCssPx !== this.options.navigatorCssPx;
    const selectionChanged =
      options.selectedSourceIndices !== undefined &&
      options.selectedSourceIndices !== this.selectedSourceIndices;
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
    const previous = this.options.columns;
    const nextColumns = options.columns ?? previous;
    const hoverChanged =
      options.hoverSourceIndex !== undefined &&
      normalizeHoverSourceIndex(options.hoverSourceIndex, nextColumns) !==
        this.hoverSourceIndex;
    this.options = {
      ...this.options,
      ...options,
    };

    // A view keeps its source identities. Edits to style or visibility can
    // reuse VAOs and coordinates. Ordinary data replacements still re-upload.
    const reuseCoordinates = !specChanged && boundScatterColumns.has(nextColumns) &&
      boundScatterColumns.has(previous) && nextColumns.x === previous.x &&
      nextColumns.xOrder === previous.xOrder && nextColumns.sourceIndex === previous.sourceIndex &&
      this.options.spec.plots.every(({ yKey }) => previous.y[yKey] === nextColumns.y[yKey]);
    if ((columnsChanged || specChanged) && !reuseCoordinates) {
      this.aggregationProvider.reset();
      this.deleteAggregateBuffers();
      this.uploadColumnsWithMetrics(this.options.columns, this.options.spec);
      this.updateSelection(this.selectedSourceIndices ?? new Uint32Array(0));
      this.hoverSourceIndex = normalizeHoverSourceIndex(
        this.options.hoverSourceIndex,
        this.options.columns,
      );
      this.aggregateBuffersDirty = true;
    }

    if (reuseCoordinates && (columnsChanged || themeChanged)) {
      if (previous.activeMask !== nextColumns.activeMask) {
        this.aggregationProvider.updateActiveMask(nextColumns.activeMask);
        this.points.setActive(nextColumns.activeMask);
        if (!selectionChanged && this.selectedSourceIndices?.length) this.updateSelection(this.selectedSourceIndices);
      }
      if (themeChanged || previous.color !== nextColumns.color || previous.shape !== nextColumns.shape ||
          previous.opacity !== nextColumns.opacity || previous.rotation !== nextColumns.rotation ||
          previous.size !== nextColumns.size) {
        this.points.setStyles(nextColumns, this.defaultPointColor);
      }
    }

    if (selectionChanged) {
      this.selectedSourceIndices = options.selectedSourceIndices;
      this.updateSelection(options.selectedSourceIndices ?? new Uint32Array(0));
      this.aggregateBuffersDirty = true;
    }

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
        heatmapPaletteChanged ||
        aggregationChanged ||
        pointSizeScaleChanged ||
        themeChanged
      ) {
        this.aggregateBuffersDirty = true;
      }
      if (
        columnsChanged ||
        specChanged ||
        focusedPlotChanged ||
        navigatorChanged ||
        selectionChanged ||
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
        this.dropImages();
      }
      this.scheduleDraw();
    }
  }

  /** Previews may move a finished image. A commit always shows every point. */
  updateViewport(
    viewport: FastScatterViewport,
    { phase }: { readonly phase: 'commit' | 'preview' },
  ): void {
    if (this.disposed) return;
    window.clearTimeout(this.gestureEndTimer);
    if (phase === 'preview') {
      this.gestureActive = true;
      this.gestureEndTimer = window.setTimeout(() => this.endGesture(), GESTURE_END_MS);
    } else {
      this.endGesture();
    }
    this.update({ viewport });
  }

  private endGesture(): void {
    this.gestureActive = false;
    if (this.imageShown) this.scheduleDraw();
  }

  /** The finished images no longer match the options. */
  private dropImages(): void {
    this.images?.invalidate();
    window.clearTimeout(this.nextImageTimer);
  }

  /** @internal Stream columns are contiguous, and packed styles are already decoded. */
  appendData({ capacity, columns, startPoint }: {
    capacity: number;
    columns: FastScatterPointColumns;
    startPoint: number;
  }): void {
    if (this.disposed) return;
    const count = columns.x.length;
    if (startPoint !== this.options.columns.x.length || count < startPoint) {
      throw new Error(`Streamed scatter append starts at ${startPoint}; expected ${this.options.columns.x.length}.`);
    }
    const startedAt = performance.now();
    const grow = count > this.streamCapacity;
    if (grow) this.streamCapacity = Math.max(count, capacity);
    const uploadBytes = this.points.append(columns, startPoint, this.streamCapacity, this.defaultPointColor);
    this.options = { ...this.options, columns };
    if (this.selectedSourceIndices?.length) {
      if (grow) {
        this.updateSelection(this.selectedSourceIndices);
      } else {
        for (let row = startPoint; row < count; row++) {
          if (((this.selectedBits[row >>> 5] ?? 0) & (1 << (row & 31))) !== 0) this.selectedPointCount++;
        }
      }
    }
    this.aggregationProvider.reset();
    this.aggregateBuffersDirty = true;
    this.dropImages();
    this.emitMetrics({
      phase: 'buffer-upload',
      pointCount: count,
      durationMs: performance.now() - startedAt,
      uploadBytes,
      detail: JSON.stringify({ backend: 'webgl2', capacity: this.streamCapacity, operation: 'stream-append', startPoint, uploadBytes }),
    });
    // Show early progress geometrically and keep slow or stalled streams
    // current. User gestures can always request an immediate draw.
    if (count >= this.nextPreviewCount) {
      this.nextPreviewCount = count * 2;
      this.scheduleDraw();
    } else if (this.animationFrame === 0 && this.previewTimer === undefined) {
      // A steady producer must not postpone an already scheduled preview.
      this.previewTimer = window.setTimeout(() => this.scheduleDraw(), 150);
    }
  }

  /** @internal Flush the final prefix on success, abort or transport failure. */
  finishDataAppend(): void {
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

    const canvasChanged = this.canvas.width !== width || this.canvas.height !== height;
    if (canvasChanged) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    // Observers also report the size a new plot already has.
    if (canvasChanged || this.widthCssPx !== previousWidthCssPx || this.heightCssPx !== previousHeightCssPx) {
      this.slowFrames = 0;
      this.dropImages();
    }

    this.updatePlotRects();
    this.aggregateBuffersDirty = true;
    this.scheduleDraw();
  }

  render(): void {
    if (this.disposed) {
      return;
    }

    this.draw(true);
  }

  /** GPU behind this renderer, as the browser reports it. */
  getGpuInfo(): GpuInfo {
    return readWebglGpuInfo(this.gl);
  }

  getAggregationDiagnostics() {
    return { backend: this.aggregationBackend, wasm: this.aggregationProvider.getWasmDiagnostics() };
  }

  private buildAggregation(request: FastScatterAggregationRequest): FastScatterAggregationSet {
    const { columns, spec } = this.options;
    // The original fixed WebGL2 factory returns complete, owned memberships
    // and representative colors. Keep that contract until callers opt in.
    if (this.aggregationPreference === undefined) {
      this.aggregationBackend = 'typescript';
      return buildFastScatterAggregation(columns, request);
    }
    const result = this.aggregationProvider.build(columns, spec, request, this.aggregationPreference);
    this.aggregationBackend = this.aggregationProvider.backend;
    return result;
  }

  getAggregation(): FastScatterAggregationSet | null {
    return this.lastAggregation;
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
    window.clearTimeout(this.previewTimer);
    window.clearTimeout(this.gestureEndTimer);
    window.clearTimeout(this.nextImageTimer);
    window.cancelAnimationFrame(this.nextImageFrame);
    if (this.animationFrame !== 0) {
      window.cancelAnimationFrame(this.animationFrame);
      this.animationFrame = 0;
    }
    this.stopSlowFrameProbe();
    this.images?.dispose();

    const gl = this.gl;
    this.gpuTimer.dispose();
    window.clearTimeout(this.releaseTimer);
    this.points.dispose();
    this.coverage?.dispose();
    this.deleteAggregateBuffers();
    this.deleteEasterEgg();
    this.aggregationProvider.reset();
    gl.deleteBuffer(this.unitQuadBuffer);
    this.densityLayer?.dispose();
    gl.deleteProgram(this.bubbleProgram.program);
    gl.deleteProgram(this.heatmapProgram.program);
    this.emitMetrics({ phase: 'dispose' });
  }

  private uploadColumnsWithMetrics(
    columns: FastScatterPointColumns,
    spec: FastScatterPlotSpec,
  ): void {
    const startedAt = performance.now();
    this.slowFrames = 0;
    this.streamCapacity = 0;
    this.plotColumns = spec.plots.map(({ id, yKey }) => ({ plotId: id, yKey }));
    const uploadBytes = this.points.setColumns(columns, spec.plots.map(({ yKey }) => yKey), this.defaultPointColor);
    this.points.setActive(columns.activeMask);
    this.emitMetrics({
      durationMs: performance.now() - startedAt,
      phase: 'buffer-upload',
      pointCount: columns.x.length,
      uploadBytes,
      detail: JSON.stringify({ uploadBytes }),
    });
  }

  private updatePlotRects(): void {
    this.plotRects =
      this.widthCssPx > 0 && this.heightCssPx > 0
        ? createFastScatterLayout(this.options.spec, {
            focusedPlotId: this.options.focusedPlotId,
            heightCssPx: this.heightCssPx,
            navigatorCssPx: this.options.navigatorCssPx,
            widthCssPx: this.widthCssPx,
          }).plotRects
        : [];
  }

  private get defaultPointColor(): readonly [number, number, number, number] {
    return this.options.theme?.defaultPointColor ?? DEFAULT_THEME.defaultPointColor;
  }

  private scheduleDraw(): void {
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
      this.animationFrame = 0;
      this.draw();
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
    return normalizeDevicePixelRatio(this.canvas.width / this.widthCssPx);
  }

  private clearCanvas(): void {
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.scissor(0, 0, this.canvas.width, this.canvas.height);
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
    const userPointSizeScale = normalizeFastScatterPointSizeScale(this.options.pointSizeScale);
    const userOpacityScale = normalizeFastScatterOpacityScale(this.options.opacityScale);
    const theme = this.options.theme ?? DEFAULT_THEME;
    const { pixelRatio } = this;
    const mix = theme.colorMixColor ?? [255, 255, 255];
    return {
      densityFullCounts: overview?.active === true && this.densityLayer ? overview.fullCounts : null,
      look: {
        alpha: userOpacityScale * (theme.alphaScaleMultiplier ?? 1),
        colorMix: [mix[0] / 255, mix[1] / 255, mix[2] / 255, Math.min(1, Math.max(0, theme.colorMixAmount ?? 0))],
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
    if (!this.gestureActive || this.easterEggPlayback !== null || !images?.matches(items)) return false;
    const displayMode = normalizeFastScatterVisualizationMode(this.options.visualizationMode);
    // Past the image only the background shows, unless one frame may draw everything.
    if (!images.overlaps(items) && !(displayMode === 'points' && this.exceedsFrameBudget)) return false;
    const { at, durationMs } = this.lastCompleteFrame;
    if (displayMode !== 'points' && startedAt - at > Math.max(AGGREGATE_GESTURE_INTERVAL_MS, 3 * durationMs)) {
      return false;
    }
    images.finishStep();
    this.clearCanvas();
    images.compose(items, (this.options.theme ?? DEFAULT_THEME).subplotBackgroundColor, (rect) =>
      applyDeviceViewport(this.gl, this.canvas.height, rect));
    this.gl.disable(this.gl.SCISSOR_TEST);
    this.imageShown = true;
    if (displayMode === 'points') {
      if (!images.building && images.isOutdated(items)) this.startNextImage(renderPlan);
      this.images?.drawStep();
      if (this.images?.building) this.scheduleDraw();
    }
    this.gl.flush();
    if (this.shownViewport === this.options.viewport) return true;
    this.shownViewport = this.options.viewport;
    this.options.onViewportRender?.(this.options.viewport);
    this.emitMetrics({
      detail: JSON.stringify({ cachedInteractionFrame: true, plotIds: items.map(({ plotId }) => plotId) }),
      displayMode,
      drawCalls: items.length,
      durationMs: performance.now() - startedAt,
      phase: 'render',
      pointCount: this.options.columns.x.length,
      subplotCount: renderPlan.subplotCount,
    });
    return true;
  }

  private startNextImage(renderPlan: FastScatterSubplotRenderPlan): void {
    const scene = this.resolvePointScene(renderPlan);
    this.withImages((images) => images.start(renderPlan.items, this.canvas.width, this.canvas.height,
      (items, target) => this.drawPointsInSteps(scene, items, target, { getMaxRows: () => images.rowsPerStep })));
  }

  /** Whether a complete frame draws more rows per subplot than a gesture may. Selected points take a second pass. */
  private get exceedsFrameBudget(): boolean {
    return this.options.columns.x.length * (this.selectedPointCount > 0 ? 2 : 1) > MAX_GESTURE_ROWS;
  }

  /** Without memory for images every frame is complete, as with few points. */
  private withImages(action: (images: ScatterInteractionImages) => void): void {
    if (this.images === null) return;
    try {
      action(this.images ??= new ScatterInteractionImages(this.gl));
    } catch {
      this.images?.dispose();
      this.images = null;
    }
  }

  /** Keeps a complete frame for the next gesture if drawing it again would be slow. */
  private keepCompleteFrame(renderPlan: FastScatterSubplotRenderPlan, points: boolean, durationMs: number): void {
    const { items } = renderPlan;
    const { height, width } = this.canvas;
    this.imageShown = false;
    this.shownViewport = this.options.viewport;
    this.lastCompleteFrame = { at: performance.now(), durationMs };
    window.clearTimeout(this.nextImageTimer);
    if (this.easterEggPlayback !== null || !ScatterInteractionImages.fits(width, height, this.textureLimit)) return;
    if (points ? !this.exceedsFrameBudget && this.slowFrames < 2 : durationMs <= SLOW_FRAME_MS) {
      // An older image would show counts of another view.
      this.images?.invalidate();
      if (points && this.gestureActive) this.startSlowFrameProbe();
      return;
    }
    this.images?.cancelBuild();
    // An image with margins beats this frame as long as it still fits and is sharp.
    if (points && this.images?.isOutdated(items, 1.001) === false) return;
    this.withImages((images) => images.capture(items, width, height));
    // Only plots that someone moves need the margins.
    if (points && this.gestureEndTimer !== undefined) {
      this.nextImageTimer = window.setTimeout(() => {
        if (this.gestureActive || this.animationFrame !== 0 || this.gl.isContextLost()) return;
        window.cancelAnimationFrame(this.nextImageFrame);
        this.startNextImage(this.createRenderPlan());
        this.continueNextImage();
      }, NEXT_IMAGE_DELAY_MS);
    }
  }

  /** Works outside the canvas. A gesture takes over an unfinished image. */
  private continueNextImage(): void {
    const { images } = this;
    if (this.gestureActive || !images?.building || this.gl.isContextLost() || images.finishStep()) return;
    images.drawStep();
    this.nextImageFrame = window.requestAnimationFrame(() => this.continueNextImage());
  }

  /** Checks whether the GPU keeps up with complete frames of fewer points. */
  private startSlowFrameProbe(): void {
    const gl = this.gl;
    const sync = this.slowFrameProbe ? null : gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (sync === null) return;
    gl.flush();
    this.slowFrameProbe = {
      sync,
      timer: window.setTimeout(() => {
        const slow = gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED;
        this.slowFrames = slow ? this.slowFrames + 1 : 0;
        this.stopSlowFrameProbe();
      }, SLOW_FRAME_MS),
    };
  }

  private stopSlowFrameProbe(): void {
    if (this.slowFrameProbe === undefined) return;
    window.clearTimeout(this.slowFrameProbe.timer);
    this.gl.deleteSync(this.slowFrameProbe.sync);
    this.slowFrameProbe = undefined;
  }

  private draw(complete = false): void {
    if (
      this.widthCssPx <= 0 ||
      this.heightCssPx <= 0 ||
      this.canvas.width <= 0 ||
      this.canvas.height <= 0 ||
      this.gl.isContextLost()
    ) {
      return;
    }

    const startedAt = performance.now();
    const gl = this.gl;
    const pointCount = this.options.columns.x.length;
    const { pixelRatio } = this;
    const renderPlan = this.createRenderPlan();
    if (!complete && this.drawImageFrame(renderPlan, startedAt)) return;
    let drawCalls = 0;
    const previousGpuTiming = this.gpuTimer.poll();

    this.gpuTimer.begin();
    this.clearCanvas();
    const easterEggFrame = this.createEasterEggFrame(renderPlan);
    const easterEggPlotId = easterEggFrame?.item.plotId ?? null;
    const visualizationMode = normalizeFastScatterVisualizationMode(
      this.options.visualizationMode,
    );
    const aggregateMode =
      visualizationMode === 'points' ? null : visualizationMode;
    const scene = this.resolvePointScene(renderPlan);
    const { densityFullCounts, theme, userOpacityScale, userPointSizeScale } = scene;
    const { end, start } = this.getVisibleRows();
    let visiblePointCount = end - start;
    let aggregateDrawCalls = 0;

    if (aggregateMode === null) {
      drawCalls = this.drawPoints(scene, renderPlan.items, easterEggPlotId);
      if (easterEggFrame !== null) {
        drawCalls += this.drawEasterEgg(easterEggFrame, pixelRatio, theme);
      }
    } else {
      this.ensureAggregateBuffers(renderPlan, aggregateMode);
      if (aggregateMode === 'bubble') {
        clearSubplotBackgrounds(this.gl, this.canvas.height, renderPlan, theme);
        aggregateDrawCalls = this.drawBubbleAggregates({
          clearBackground: false,
          pixelRatio,
          renderPlan,
          skipPlotId: easterEggPlotId,
          theme,
          userOpacityScale,
        });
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
    this.keepCompleteFrame(renderPlan, aggregateMode === null, performance.now() - startedAt);
    gl.flush();
    this.options.onViewportRender?.(this.options.viewport);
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
    const target = { framebuffer: null, height: this.canvas.height };
    let drawCalls = 0;
    const steps = this.drawPointsInSteps(scene, items, target, { getMaxRows: () => Number.POSITIVE_INFINITY, skipPlotId });
    while (steps.next().done !== true) drawCalls += 1;
    return drawCalls;
  }

  /** The rows that can be in view. Marks reach into the plot from outside. */
  private getVisibleRows(range = this.options.viewport.x): { end: number; start: number } {
    const { columns } = this.options;
    const widthCssPx = Math.max(1, ...this.plotRects.map((rect) => rect.widthCssPx));
    const reachCssPx = 2 * this.points.maxPointSize * normalizeFastScatterPointSizeScale(this.options.pointSizeScale) + 4;
    const padding = Math.abs(range.max - range.min) * reachCssPx / widthCssPx;
    return getVisibleRows(
      columns.x, { max: Math.max(range.min, range.max) + padding, min: Math.min(range.min, range.max) - padding },
      columns.xOrder === undefined && isScatterXSorted(columns.x),
    );
  }

  /** Draws all points and pauses after every part of the rows. */
  private *drawPointsInSteps(
    scene: PointScene,
    items: readonly FastScatterSubplotRenderPlanItem[],
    target: PointTarget,
    { getMaxRows, skipPlotId = null }: { getMaxRows(): number; skipPlotId?: string | null },
  ): Generator<undefined, void> {
    const { gl } = this;
    const bindPlot = (item: FastScatterSubplotRenderPlanItem) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      applyDeviceViewport(gl, target.height, item.deviceRect);
    };
    // The plots share textures, so they take turns.
    for (const [index, item] of items.entries()) {
      const { deviceRect, plotId, sharedXRange, yKey, yRange } = item;
      const { end, start } = this.getVisibleRows(sharedXRange);
      const isSkipped = plotId === skipPlotId;
      if (scene.densityFullCounts !== null && !isSkipped) {
        for (let row = start; row < end;) {
          const count = Math.min(getMaxRows(), end - row);
          this.accumulateDensityRows(scene, item, index, row, count, row === start);
          row += count;
          yield;
        }
        this.toneDensity(scene, item, index, target);
        continue;
      }
      bindPlot(item);
      gl.clearColor(...scene.theme.subplotBackgroundColor);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (isSkipped || end === start || deviceRect.widthCssPx <= 0 || deviceRect.heightCssPx <= 0) continue;
      const rect = toGlRect(deviceRect, target.height);
      const coverage = end - start > MIN_COVERAGE_ROWS ? this.getCoverage() : null;
      const share = coverage === null
        ? 1
        : estimateVisibleScatterPoints(this.options.columns, yKey, sharedXRange, yRange) / (end - start);
      for (const isSelected of this.selectedPointCount > 0 ? [false, true] : [false]) {
        const plot = { isSelected, xRange: sharedXRange, yKey, yRange };
        if (coverage === null) {
          for (let row = start; row < end;) {
            const next = Math.min(end, row + getMaxRows());
            bindPlot(item);
            this.points.draw({ ...plot, end: next, rect, start: row }, scene.look);
            row = next;
            yield;
          }
          continue;
        }
        const levelCount = getCoverageLevels(this.points.getMaxRadiusPx(scene.look, isSelected) * 2 + 2);
        coverage.begin(rect.width, rect.height, levelCount);
        const phases = iterateCoveragePhases(start, end, {
          getMaxRows, share: isSelected ? share * this.selectedPointCount / this.options.columns.x.length : share,
        });
        for (const phase of phases) {
          const { levelCount: coveredLevelCount } = coverage.beginPhase(phase, this.points.coverageUnit);
          this.points.draw({
            ...plot, coveredLevelCount, end: phase.start + phase.count, rect: { ...rect, x: 0, y: 0 }, start: phase.start,
          }, scene.look);
          coverage.endPhase();
          yield;
        }
        bindPlot(item);
        coverage.draw(rect.x, rect.y);
      }
    }
  }

  private getCoverage(): WebglCoverage | null {
    if (this.coverage === undefined) this.coverage = WebglCoverage.create(this.gl);
    window.clearTimeout(this.releaseTimer);
    this.releaseTimer = window.setTimeout(() => {
      if (this.images?.building !== true) this.coverage?.release();
    }, RELEASE_DELAY_MS);
    return this.coverage;
  }

  private accumulateDensityRows(
    scene: PointScene,
    item: FastScatterSubplotRenderPlanItem,
    index: number,
    firstRow: number,
    rowCount: number,
    isFirst: boolean,
  ): void {
    this.densityLayer!.accumulate(...this.createDensityPlot(scene, item, index), { firstRow, isFirst, rowCount });
  }

  private toneDensity(
    scene: PointScene,
    item: FastScatterSubplotRenderPlanItem,
    index: number,
    { framebuffer, height }: PointTarget,
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    applyDeviceViewport(gl, height, item.deviceRect);
    gl.clearColor(...scene.theme.subplotBackgroundColor);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.densityLayer!.tone(...this.createDensityPlot(scene, item, index));
  }

  private createDensityPlot(
    { densityFullCounts, pixelRatio, theme, userOpacityScale }: PointScene,
    item: FastScatterSubplotRenderPlanItem,
    index: number,
  ): Parameters<ScatterWebglDensityLayer['tone']> {
    return [{
      deviceRect: item.deviceRect,
      fullCount: densityFullCounts![index]!,
      xRange: item.sharedXRange,
      yKey: item.yKey,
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
    points.setColumns({ color, colorFormat: 'rgba8', ids: [], size, x: currentX, y: { y: currentY } }, ['y'], DEFAULT_THEME.defaultPointColor);
    applyDeviceViewport(this.gl, this.canvas.height, frame.item.deviceRect);
    points.draw({
      end: currentX.length, isSelected: false, rect: toGlRect(frame.item.deviceRect, this.canvas.height), start: 0,
      xRange: { max: 1, min: 0 }, yKey: 'y', yRange: { max: 1, min: 0 },
    }, { alpha: 1, colorMix: [1, 1, 1, 0], pointScale: pixelRatio, selectedColor: theme.selectedOverlayColor, selectedGrowth: 0 });
    // Other programs mix colors that are not multiplied with their opacity.
    this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
    return 1;
  }

  private clearEasterEggSubplot(
    item: FastScatterSubplotRenderPlanItem,
    theme: FastScatterTheme,
  ): void {
    this.gl.clearColor(...theme.subplotBackgroundColor);
    applyDeviceViewport(this.gl, this.canvas.height, item.deviceRect);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  private ensureAggregateBuffers(
    renderPlan: FastScatterSubplotRenderPlan,
    displayMode: 'bubble' | 'heatmap',
  ): void {
    if (
      !this.aggregateBuffersDirty &&
      this.lastAggregateUploadMetrics?.displayMode === displayMode
    ) {
      return;
    }

    this.deleteAggregateBuffers();

    if (renderPlan.items.length === 0) {
      this.aggregateBuffersDirty = false;
      this.lastAggregation = null;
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

    const externalAggregation = this.options.aggregation;
    const aggregation =
      externalAggregation === undefined
        ? this.buildAggregation(
            createFastScatterAggregationRequest({
              displayMode,
              heatmapBinSizePx: this.options.heatmapBinSizePx,
              hoverSourceIndex: null,
              renderPlan,
              selectedSourceIndices: this.selectedSourceIndices,
              viewport: this.options.viewport,
            }),
          )
        : externalAggregation?.kind === displayMode
          ? externalAggregation
          : null;
    if (externalAggregation !== undefined) this.aggregationBackend = 'external';
    this.lastAggregation = aggregation;

    if (aggregation === null) {
      this.aggregateBuffersDirty = false;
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
      this.bubbleBuffers = aggregation.subplots.map((subplot, index) =>
        this.createBubbleAggregateBuffers(
          subplot,
          renderPlan.items[index]?.cssRect ?? renderPlan.items[0]!.cssRect,
          this.options.theme ?? DEFAULT_THEME,
          normalizeFastScatterPointSizeScale(this.options.pointSizeScale),
          getMaxBubbleCount(aggregation.subplots),
        ),
      );
      this.lastAggregateUploadMetrics = {
        aggregateBuildMs: aggregation.metrics.aggregateBuildMs,
        aggregateDrawCalls: 0,
        displayMode: 'bubble',
        totalAggregateCount: aggregation.totalAggregateCount,
        totalCellCount: 0,
        totalPopulatedCellCount: 0,
        totalVisiblePointCount: sumBubbleVisiblePointCount(aggregation.subplots),
        uploadBytes: sumUploadBytes(this.bubbleBuffers),
      };
    } else {
      this.heatmapBuffers = aggregation.subplots.map((subplot) =>
        this.createHeatmapAggregateBuffers(
          subplot,
          this.options.theme ?? DEFAULT_THEME,
          normalizeFastScatterHeatmapPalette(this.options.heatmapPalette),
        ),
      );
      this.lastAggregateUploadMetrics = {
        aggregateBuildMs: aggregation.metrics.aggregateBuildMs,
        aggregateDrawCalls: 0,
        displayMode: 'heatmap',
        totalAggregateCount: 0,
        totalCellCount: aggregation.totalCellCount,
        totalPopulatedCellCount: aggregation.totalPopulatedCellCount,
        totalVisiblePointCount: sumHeatmapVisiblePointCount(aggregation.subplots),
        uploadBytes: sumUploadBytes(this.heatmapBuffers),
      };
    }

    this.aggregateBuffersDirty = false;
  }

  private drawBubbleAggregates({
    clearBackground,
    pixelRatio,
    renderPlan,
    skipPlotId,
    theme,
    userOpacityScale,
  }: {
    clearBackground: boolean;
    pixelRatio: number;
    renderPlan: FastScatterSubplotRenderPlan;
    skipPlotId?: string | null;
    theme: FastScatterTheme;
    userOpacityScale: number;
  }): number {
    const gl = this.gl;
    const hoverOverlayColor = getHoverOverlayColor(theme);
    let drawCalls = 0;

    gl.useProgram(this.bubbleProgram.program);
    gl.uniform1f(this.bubbleProgram.uniforms.devicePixelRatio, pixelRatio);
    gl.uniform4f(this.bubbleProgram.uniforms.hoverOverlayColor, ...hoverOverlayColor);
    gl.uniform1f(this.bubbleProgram.uniforms.opacityScale, userOpacityScale);
    gl.uniform4f(
      this.bubbleProgram.uniforms.selectedOverlayColor,
      ...theme.selectedOverlayColor,
    );
    gl.uniform1f(
      this.bubbleProgram.uniforms.themeAlphaScaleMultiplier,
      theme.alphaScaleMultiplier ?? 1,
    );
    gl.uniform1f(
      this.bubbleProgram.uniforms.themeColorMixAmount,
      theme.colorMixAmount ?? 0,
    );
    gl.uniform3f(
      this.bubbleProgram.uniforms.themeColorMixColor,
      (theme.colorMixColor?.[0] ?? 255) / 255,
      (theme.colorMixColor?.[1] ?? 255) / 255,
      (theme.colorMixColor?.[2] ?? 255) / 255,
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    for (const item of renderPlan.items) {
      if (item.plotId === skipPlotId) {
        continue;
      }
      const buffers = this.findBubbleBuffers(item.plotId, item.yKey);
      if (buffers === null) {
        continue;
      }

      applyDeviceViewport(gl, this.canvas.height, item.deviceRect);
      if (clearBackground) {
        gl.clearColor(...theme.subplotBackgroundColor);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.uniform2f(
        this.bubbleProgram.uniforms.xRange,
        this.options.viewport.x.min - buffers.origin.x,
        this.options.viewport.x.max - buffers.origin.x,
      );
      gl.uniform2f(
        this.bubbleProgram.uniforms.yRange,
        item.yRange.min - buffers.origin.y,
        item.yRange.max - buffers.origin.y,
      );
      gl.uniform2f(
        this.bubbleProgram.uniforms.viewportSizePx,
        item.deviceRect.widthCssPx,
        item.deviceRect.heightCssPx,
      );
      gl.bindVertexArray(buffers.vao);
      gl.drawArraysInstanced(
        gl.TRIANGLES,
        0,
        UNIT_QUAD_TRIANGLES.length / 2,
        buffers.instanceCount,
      );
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
    const hoverOverlayColor = getHoverOverlayColor(theme);
    const borderColor = getHeatmapBorderColor(theme);
    let drawCalls = 0;

    gl.useProgram(this.heatmapProgram.program);
    gl.uniform4f(this.heatmapProgram.uniforms.hoverOverlayColor, ...hoverOverlayColor);
    gl.uniform1f(this.heatmapProgram.uniforms.opacityScale, userOpacityScale);
    gl.uniform4f(
      this.heatmapProgram.uniforms.selectedOverlayColor,
      ...theme.selectedOverlayColor,
    );

    for (const item of renderPlan.items) {
      if (item.plotId === skipPlotId) {
        continue;
      }
      const buffers = this.findHeatmapBuffers(item.plotId, item.yKey);
      if (buffers === null) {
        continue;
      }

      applyDeviceViewport(gl, this.canvas.height, item.deviceRect);
      gl.clearColor(...theme.subplotBackgroundColor);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(
        this.heatmapProgram.uniforms.xRange,
        this.options.viewport.x.min - buffers.origin.x,
        this.options.viewport.x.max - buffers.origin.x,
      );
      gl.uniform2f(
        this.heatmapProgram.uniforms.yRange,
        item.yRange.min - buffers.origin.y,
        item.yRange.max - buffers.origin.y,
      );
      gl.uniform1f(this.heatmapProgram.uniforms.borderAlpha, buffers.subtleBorderAlpha);
      gl.uniform4f(this.heatmapProgram.uniforms.borderColor, ...borderColor);
      gl.uniform2f(
        this.heatmapProgram.uniforms.cellSizePx,
        buffers.cellWidthPx,
        buffers.cellHeightPx,
      );
      gl.bindVertexArray(buffers.vao);
      gl.drawArraysInstanced(
        gl.TRIANGLES,
        0,
        UNIT_QUAD_TRIANGLES.length / 2,
        buffers.instanceCount,
      );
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

  private createBubbleAggregateBuffers(
    aggregation: FastScatterBubbleAggregationSet['subplots'][number],
    plotRect: FastScatterPlotRect,
    theme: FastScatterTheme,
    pointSizeScale: number,
    maxCount: number,
  ): BubbleAggregateBuffers {
    const origin = scatterPlotOrigin(this.options.viewport, aggregation.plotId);
    const gl = this.gl;
    const xBuffer = createRequiredBuffer(gl, `bubble x buffer for ${aggregation.plotId}`);
    const yBuffer = createRequiredBuffer(gl, `bubble y buffer for ${aggregation.plotId}`);
    const colorBuffer = createRequiredBuffer(
      gl,
      `bubble color buffer for ${aggregation.plotId}`,
    );
    const radiusBuffer = createRequiredBuffer(
      gl,
      `bubble radius buffer for ${aggregation.plotId}`,
    );
    const selectedFractionBuffer = createRequiredBuffer(
      gl,
      `bubble selected fraction buffer for ${aggregation.plotId}`,
    );
    const hoveredBuffer = createRequiredBuffer(
      gl,
      `bubble hovered buffer for ${aggregation.plotId}`,
    );
    const radiusValues = createFastScatterBubbleRadiusPx(
      aggregation.counts,
      plotRect.widthCssPx,
      plotRect.heightCssPx,
      pointSizeScale,
      { maxCount },
    );
    const selectedFractions = createSelectedFractionArray(
      aggregation.selectedCounts,
      aggregation.counts,
    );
    const colors = toRgba8Array(
      undefined,
      undefined,
      aggregation.aggregateCount,
      theme.bubbleColor ?? BUBBLE_UNIFORM_COLOR_RGBA8,
    );

    gl.bindBuffer(gl.ARRAY_BUFFER, xBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, toFloat32Array(aggregation.centerX, origin.x), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, yBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, toFloat32Array(aggregation.centerY, origin.y), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, radiusBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, radiusValues, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, selectedFractionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, selectedFractions, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, hoveredBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, aggregation.hovered, gl.STATIC_DRAW);

    return {
      colorBuffer,
      hoveredBuffer,
      instanceCount: aggregation.aggregateCount,
      origin,
      plotId: aggregation.plotId,
      radiusBuffer,
      selectedFractionBuffer,
      uploadBytes:
        Float32Array.BYTES_PER_ELEMENT *
          (aggregation.centerX.length + aggregation.centerY.length + radiusValues.length + selectedFractions.length) +
        colors.byteLength +
        aggregation.hovered.byteLength,
      vao: this.createBubbleVertexArray({
        colorBuffer,
        hoveredBuffer,
        radiusBuffer,
        selectedFractionBuffer,
        xBuffer,
        yBuffer,
      }),
      xBuffer,
      yBuffer,
      yKey: aggregation.yKey,
    };
  }

  private createHeatmapAggregateBuffers(
    aggregation: FastScatterHeatmapAggregationSet['subplots'][number],
    theme: FastScatterTheme,
    palette: FastScatterHeatmapPalette,
  ): HeatmapAggregateBuffers {
    const origin = scatterPlotOrigin(this.options.viewport, aggregation.plotId);
    const populatedCellIndices = collectPopulatedHeatmapCellIndices(aggregation);
    const gl = this.gl;
    const centerXBuffer = createRequiredBuffer(
      gl,
      `heat-map centerX buffer for ${aggregation.plotId}`,
    );
    const centerYBuffer = createRequiredBuffer(
      gl,
      `heat-map centerY buffer for ${aggregation.plotId}`,
    );
    const halfWidthAxisBuffer = createRequiredBuffer(
      gl,
      `heat-map half-width buffer for ${aggregation.plotId}`,
    );
    const halfHeightAxisBuffer = createRequiredBuffer(
      gl,
      `heat-map half-height buffer for ${aggregation.plotId}`,
    );
    const colorBuffer = createRequiredBuffer(
      gl,
      `heat-map color buffer for ${aggregation.plotId}`,
    );
    const selectedFractionBuffer = createRequiredBuffer(
      gl,
      `heat-map selected fraction buffer for ${aggregation.plotId}`,
    );
    const hoveredBuffer = createRequiredBuffer(
      gl,
      `heat-map hovered buffer for ${aggregation.plotId}`,
    );
    const centerX = new Float32Array(populatedCellIndices.length);
    const centerY = new Float32Array(populatedCellIndices.length);
    const halfWidthAxis = new Float32Array(populatedCellIndices.length);
    const halfHeightAxis = new Float32Array(populatedCellIndices.length);
    const selectedFractions = new Float32Array(populatedCellIndices.length);
    const hovered = new Uint8Array(populatedCellIndices.length);

    for (let index = 0; index < populatedCellIndices.length; index += 1) {
      const cellIndex = populatedCellIndices[index] ?? 0;
      const xBin = cellIndex % aggregation.xBinCount;
      const yBin = Math.floor(cellIndex / aggregation.xBinCount);
      centerX[index] = (aggregation.xRange.min - origin.x) + (xBin + 0.5) * aggregation.xBinSize;
      centerY[index] = (aggregation.yRange.min - origin.y) + (yBin + 0.5) * aggregation.yBinSize;
      halfWidthAxis[index] = aggregation.xBinSize * 0.5;
      halfHeightAxis[index] = aggregation.yBinSize * 0.5;
      selectedFractions[index] =
        clampUnitFraction(
          (aggregation.selectedCounts[cellIndex] ?? 0) /
            Math.max(1, aggregation.counts[cellIndex] ?? 0),
        );
      hovered[index] = aggregation.hovered[cellIndex] ?? 0;
    }

    const colors = createFastScatterHeatmapColors(
      aggregation.counts,
      populatedCellIndices,
      theme,
      palette,
    );

    gl.bindBuffer(gl.ARRAY_BUFFER, centerXBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, centerX, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, centerYBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, centerY, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, halfWidthAxisBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, halfWidthAxis, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, halfHeightAxisBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, halfHeightAxis, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, selectedFractionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, selectedFractions, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, hoveredBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, hovered, gl.STATIC_DRAW);

    const cellWidthPx =
      aggregation.xBinCount <= 0
        ? aggregation.plotWidthPx
        : aggregation.plotWidthPx / aggregation.xBinCount;
    const cellHeightPx =
      aggregation.yBinCount <= 0
        ? aggregation.plotHeightPx
        : aggregation.plotHeightPx / aggregation.yBinCount;

    return {
      centerXBuffer,
      centerYBuffer,
      cellHeightPx,
      cellWidthPx,
      colorBuffer,
      halfHeightAxisBuffer,
      halfWidthAxisBuffer,
      hoveredBuffer,
      instanceCount: populatedCellIndices.length,
      origin,
      plotId: aggregation.plotId,
      selectedFractionBuffer,
      subtleBorderAlpha: resolveFastScatterHeatmapBorderAlpha(
        cellWidthPx,
        cellHeightPx,
        theme,
      ),
      uploadBytes:
        centerX.byteLength +
        centerY.byteLength +
        halfWidthAxis.byteLength +
        halfHeightAxis.byteLength +
        colors.byteLength +
        selectedFractions.byteLength +
        hovered.byteLength,
      vao: this.createHeatmapVertexArray({
        centerXBuffer,
        centerYBuffer,
        colorBuffer,
        halfHeightAxisBuffer,
        halfWidthAxisBuffer,
        hoveredBuffer,
        selectedFractionBuffer,
      }),
      yKey: aggregation.yKey,
    };
  }

  private createBubbleVertexArray({
    colorBuffer,
    hoveredBuffer,
    radiusBuffer,
    selectedFractionBuffer,
    xBuffer,
    yBuffer,
  }: {
    colorBuffer: WebGLBuffer;
    hoveredBuffer: WebGLBuffer;
    radiusBuffer: WebGLBuffer;
    selectedFractionBuffer: WebGLBuffer;
    xBuffer: WebGLBuffer;
    yBuffer: WebGLBuffer;
  }): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (vao === null) {
      throw new Error('Fast scatter WebGL2 bubble vertex array could not be allocated.');
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadBuffer);
    gl.enableVertexAttribArray(this.bubbleProgram.attributes.corner);
    gl.vertexAttribPointer(this.bubbleProgram.attributes.corner, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(this.bubbleProgram.attributes.corner, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, xBuffer);
    gl.enableVertexAttribArray(this.bubbleProgram.attributes.x);
    gl.vertexAttribPointer(this.bubbleProgram.attributes.x, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(this.bubbleProgram.attributes.x, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, yBuffer);
    gl.enableVertexAttribArray(this.bubbleProgram.attributes.y);
    gl.vertexAttribPointer(this.bubbleProgram.attributes.y, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(this.bubbleProgram.attributes.y, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.enableVertexAttribArray(this.bubbleProgram.attributes.color);
    gl.vertexAttribPointer(
      this.bubbleProgram.attributes.color,
      4,
      gl.UNSIGNED_BYTE,
      true,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.bubbleProgram.attributes.color, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, radiusBuffer);
    gl.enableVertexAttribArray(this.bubbleProgram.attributes.radiusPx);
    gl.vertexAttribPointer(
      this.bubbleProgram.attributes.radiusPx,
      1,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.bubbleProgram.attributes.radiusPx, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, selectedFractionBuffer);
    gl.enableVertexAttribArray(this.bubbleProgram.attributes.selectedFraction);
    gl.vertexAttribPointer(
      this.bubbleProgram.attributes.selectedFraction,
      1,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.bubbleProgram.attributes.selectedFraction, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, hoveredBuffer);
    gl.enableVertexAttribArray(this.bubbleProgram.attributes.hovered);
    gl.vertexAttribPointer(
      this.bubbleProgram.attributes.hovered,
      1,
      gl.UNSIGNED_BYTE,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.bubbleProgram.attributes.hovered, 1);

    return vao;
  }

  private createHeatmapVertexArray({
    centerXBuffer,
    centerYBuffer,
    colorBuffer,
    halfHeightAxisBuffer,
    halfWidthAxisBuffer,
    hoveredBuffer,
    selectedFractionBuffer,
  }: {
    centerXBuffer: WebGLBuffer;
    centerYBuffer: WebGLBuffer;
    colorBuffer: WebGLBuffer;
    halfHeightAxisBuffer: WebGLBuffer;
    halfWidthAxisBuffer: WebGLBuffer;
    hoveredBuffer: WebGLBuffer;
    selectedFractionBuffer: WebGLBuffer;
  }): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (vao === null) {
      throw new Error('Fast scatter WebGL2 heat-map vertex array could not be allocated.');
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.corner);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.corner,
      2,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.corner, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, centerXBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.centerX);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.centerX,
      1,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.centerX, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, centerYBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.centerY);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.centerY,
      1,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.centerY, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.color);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.color,
      4,
      gl.UNSIGNED_BYTE,
      true,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.color, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, halfWidthAxisBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.halfWidthAxis);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.halfWidthAxis,
      1,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.halfWidthAxis, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, halfHeightAxisBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.halfHeightAxis);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.halfHeightAxis,
      1,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.halfHeightAxis, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, selectedFractionBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.selectedFraction);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.selectedFraction,
      1,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.selectedFraction, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, hoveredBuffer);
    gl.enableVertexAttribArray(this.heatmapProgram.attributes.hovered);
    gl.vertexAttribPointer(
      this.heatmapProgram.attributes.hovered,
      1,
      gl.UNSIGNED_BYTE,
      false,
      0,
      0,
    );
    gl.vertexAttribDivisor(this.heatmapProgram.attributes.hovered, 1);

    return vao;
  }

  private findBubbleBuffers(plotId: string, yKey: string): BubbleAggregateBuffers | null {
    return this.bubbleBuffers.find((buffers) => buffers.plotId === plotId && buffers.yKey === yKey)
      ?? null;
  }

  private findHeatmapBuffers(plotId: string, yKey: string): HeatmapAggregateBuffers | null {
    return this.heatmapBuffers.find(
      (buffers) => buffers.plotId === plotId && buffers.yKey === yKey,
    ) ?? null;
  }

  private deleteAggregateBuffers(): void {
    for (const buffers of this.bubbleBuffers) {
      this.gl.deleteVertexArray(buffers.vao);
      this.gl.deleteBuffer(buffers.xBuffer);
      this.gl.deleteBuffer(buffers.yBuffer);
      this.gl.deleteBuffer(buffers.colorBuffer);
      this.gl.deleteBuffer(buffers.radiusBuffer);
      this.gl.deleteBuffer(buffers.selectedFractionBuffer);
      this.gl.deleteBuffer(buffers.hoveredBuffer);
    }

    for (const buffers of this.heatmapBuffers) {
      this.gl.deleteVertexArray(buffers.vao);
      this.gl.deleteBuffer(buffers.centerXBuffer);
      this.gl.deleteBuffer(buffers.centerYBuffer);
      this.gl.deleteBuffer(buffers.colorBuffer);
      this.gl.deleteBuffer(buffers.halfWidthAxisBuffer);
      this.gl.deleteBuffer(buffers.halfHeightAxisBuffer);
      this.gl.deleteBuffer(buffers.selectedFractionBuffer);
      this.gl.deleteBuffer(buffers.hoveredBuffer);
    }

    this.bubbleBuffers = [];
    this.heatmapBuffers = [];
    this.lastAggregation = null;
    this.lastAggregateUploadMetrics = null;
  }

  private deleteEasterEgg(): void {
    this.easterEggPoints?.points.dispose();
    this.easterEggPoints = null;
  }

  private updateSelection(selectedSourceIndices: Uint32Array): void {
    const startedAt = performance.now();
    const { activeMask, sourceIndex, x } = this.options.columns;
    const pointCount = x.length;
    // Selected rows can arrive later. The adapter of a stream keeps IDs equal to rows.
    const { bitset, count } = createSelectionBits(
      selectedSourceIndices, pointCount, selectedSourceIndices.length === 0 ? undefined : sourceIndex, undefined,
      selectedSourceIndices.length === 0 ? 0 : Math.max(pointCount, this.streamCapacity),
    );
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
    this.options.onMetrics?.({
      at: performance.now(),
      ...metrics,
    });
  }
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

function clearSubplotBackgrounds(
  gl: WebGL2RenderingContext,
  canvasHeight: number,
  renderPlan: FastScatterSubplotRenderPlan,
  theme: FastScatterTheme,
): void {
  gl.clearColor(...theme.subplotBackgroundColor);
  for (const item of renderPlan.items) {
    applyDeviceViewport(gl, canvasHeight, item.deviceRect);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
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

function getMaxBubbleCount(
  subplots: readonly FastScatterBubbleAggregationSet['subplots'][number][],
): number {
  let maxCount = 0;
  for (const subplot of subplots) {
    for (let index = 0; index < subplot.counts.length; index += 1) {
      maxCount = Math.max(maxCount, subplot.counts[index] ?? 0);
    }
  }
  return maxCount;
}

function normalizeBubbleMaxCount(
  value: number | undefined,
  counts: Uint32Array,
): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.max(1, Math.floor(value));
  }

  let maxCount = 1;
  for (let index = 0; index < counts.length; index += 1) {
    maxCount = Math.max(maxCount, counts[index] ?? 0);
  }
  return maxCount;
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

  const normalizedScale = normalizeFastScatterPointSizeScale(pointSizeScale);
  const maxCount = normalizeBubbleMaxCount(options.maxCount, counts);
  const baseMaxRadiusPx = Math.min(
    BUBBLE_MAX_RADIUS_CAP_PX,
    Math.max(0, Math.min(plotWidthPx, plotHeightPx)) * BUBBLE_MAX_RADIUS_RATIO,
  );
  const countDrivenMaxRadiusPx =
    BUBBLE_MIN_RADIUS_PX +
    (maxCount <= 1
      ? 0
      : BUBBLE_COUNT_TWO_RADIUS_DELTA_PX +
        Math.sqrt(Math.max(0, maxCount - 2)) * BUBBLE_MAX_RADIUS_COUNT_STEP_PX);
  const maxRadiusPx =
    Math.min(Math.max(0, baseMaxRadiusPx), countDrivenMaxRadiusPx) *
    normalizedScale;
  const minRadiusPx = Math.min(BUBBLE_MIN_RADIUS_PX * normalizedScale, maxRadiusPx);

  for (let index = 0; index < counts.length; index += 1) {
    const count = counts[index] ?? 0;
    if (count <= 0) {
      radii[index] = 0;
      continue;
    }
    if (maxCount <= 1 || count === 1) {
      radii[index] = minRadiusPx;
      continue;
    }

    const normalizedCount = (count - 1) / Math.max(1, maxCount - 1);
    radii[index] =
      minRadiusPx + normalizedCount * Math.max(0, maxRadiusPx - minRadiusPx);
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

function createSelectedFractionArray(
  selectedCounts: Uint32Array,
  counts: Uint32Array,
): Float32Array {
  const values = new Float32Array(counts.length);
  for (let index = 0; index < counts.length; index += 1) {
    values[index] = clampUnitFraction(
      (selectedCounts[index] ?? 0) / Math.max(1, counts[index] ?? 0),
    );
  }

  return values;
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

function createRequiredBuffer(
  gl: WebGL2RenderingContext,
  label: string,
): WebGLBuffer {
  const buffer = gl.createBuffer();
  if (buffer === null) {
    throw new Error(`Fast scatter WebGL2 ${label} could not be allocated.`);
  }

  return buffer;
}

function getHoverOverlayColor(
  theme: FastScatterTheme,
): readonly [number, number, number, number] {
  return isDarkTheme(theme) ? HOVER_OVERLAY_COLOR_DARK : HOVER_OVERLAY_COLOR_LIGHT;
}

function getHeatmapBorderColor(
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
    total += subplot.singletonCount;
    for (const count of subplot.counts) {
      total += count;
    }
  }

  return total;
}

function sumHeatmapVisiblePointCount(
  subplots: readonly FastScatterHeatmapAggregationSet['subplots'][number][],
): number {
  let total = 0;
  for (const subplot of subplots) {
    for (const count of subplot.counts) {
      total += count;
    }
  }

  return total;
}

function sumUploadBytes(
  buffers: readonly Pick<BubbleAggregateBuffers | HeatmapAggregateBuffers, 'uploadBytes'>[],
): number {
  return buffers.reduce((total, buffer) => total + buffer.uploadBytes, 0);
}

function toFloat32Array(values: ArrayLike<number>, origin = 0): Float32Array {
  if (origin === 0) return values instanceof Float32Array ? values : Float32Array.from(values);
  const local = new Float32Array(values.length);
  for (let i = 0; i < local.length; i++) local[i] = values[i]! - origin;
  return local;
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

function toRgba8Array(
  color: FastScatterPointColumns['color'],
  colorFormat: FastScatterPointColumns['colorFormat'],
  pointCount: number,
  defaultColor: readonly [number, number, number, number] =
    DEFAULT_THEME.defaultPointColor,
): Uint8Array {
  if (color === undefined) {
    const colors = new Uint8Array(pointCount * defaultColor.length);

    for (let offset = 0; offset < colors.length; offset += defaultColor.length) {
      colors.set(defaultColor, offset);
    }

    return colors;
  }

  if (color instanceof Uint8Array) {
    if (colorFormat !== undefined && colorFormat !== 'rgba8') {
      throw new Error('Fast scatter Uint8 color columns must use rgba8 format.');
    }

    return color;
  }

  if (colorFormat !== 'rgba32') {
    throw new Error('Fast scatter Uint32 color columns must use rgba32 format.');
  }

  const colors = new Uint8Array(pointCount * defaultColor.length);
  for (let index = 0; index < pointCount; index += 1) {
    const packed = color[index] ?? 0x000000ff;
    const offset = index * defaultColor.length;
    colors[offset] = (packed >>> 24) & 0xff;
    colors[offset + 1] = (packed >>> 16) & 0xff;
    colors[offset + 2] = (packed >>> 8) & 0xff;
    colors[offset + 3] = packed & 0xff;
  }

  return colors;
}
