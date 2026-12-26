import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { inspectParallelColumns, type ParallelInspectionQuery } from './inspection.js';
import {
  normalizeParallelBrushIntervals,
  type ParallelAxisViewports,
  type ParallelBrushIntervals,
  type ParallelBuffers,
} from './buffers.js';
import {
  normalizeParallelDensityBinResolution,
  PARALLEL_DENSITY_BASE_ALPHA,
  PARALLEL_DENSITY_SELECTED_ALPHA,
  PARALLEL_DENSITY_SPECIAL_BIN_COUNT,
  PARALLEL_DIRECT_LINE_ALPHA,
  resolveParallelDirectRecordCount,
  resolveParallelRenderMode,
  resolveParallelRepresentativeRecordCount,
  type ParallelDensityDiagnostics,
  type ParallelRenderMode,
  type ParallelResolvedRenderMode,
} from './density.js';
import { countActiveRows, gatherLines, normalizeLineRows, type LineRows } from './lineCounting.js';
import { createLineComposite, type LineComposite } from './lineDrawing.js';
import { ParallelLineField } from './lineField.js';
import { LineFieldLoop } from './lineFieldLoop.js';
import { createRowGrid } from './lineTables.js';
import { WebglLineImages, type WebglLineImage, type WebglLineTable } from './webglLineImages.js';

export interface ParallelWebgl2RendererSetupMetrics {
  blendMode: string;
  densityMode: string;
  lineAlpha: number;
  lineOpacityScale: number;
  selectedLineAlpha: number;
  segmentCount: number;
  uploadMs: number;
  vertexCount: number;
}

export interface ParallelWebgl2RendererDrawMetrics {
  drawCallCount: number;
  redrawMs: number;
}

export interface ParallelWebgl2SelectedUpdateMetrics {
  bufferCreationMs: number;
  gpuUploadMs: number;
  maskBuildMs: number;
  maskGpuUploadMs: number;
  selectedLineAlpha: number;
  selectedRecordCount: number;
  selectedSegmentCount: number;
  selectedVertexCount: number;
  updateMs: number;
}

export interface ParallelWebgl2SegmentRendererOptions {
  /** Bins along each axis in the density modes. Default: one per row of pixels. */
  binResolution?: number;
  /** Adjacent-axis segments drawn directly before `auto` switches to hybrid. */
  directSegmentLimit?: number;
  lineOpacityScale?: number;
  preserveDrawingBuffer?: boolean;
  /** `auto` (default) draws directly up to `directSegmentLimit`, hybrid above it. */
  renderMode?: ParallelRenderMode;
  /** Lines that stand for all rows where WebGL2 cannot count them. */
  representativeRecordLimit?: number;
  theme?: ParallelFastTheme;
}

export interface ParallelWebgl2DensityDiagnostics extends ParallelDensityDiagnostics {
  backend: 'webgl2';
  /** Why a requested density mode drew directly instead, such as a missing float-blend extension. */
  densityFallbackReason?: string;
  lastAggregationMs: number;
  lastAggregationPairCount: number;
}

export interface ParallelFastTheme {
  /** Background of the whole chart, as RGBA with channels from 0 to 1. */
  backgroundColor: readonly [number, number, number, number];
  /** Color of lines without their own, with channels from 0 to 1. */
  lineColor: readonly [number, number, number, number];
  /** Color of highlighted rows, with channels from 0 to 1. */
  preselectedColor: readonly [number, number, number, number];
  /** Color of selected rows, with channels from 0 to 1. */
  selectedColor: readonly [number, number, number, number];
}

const LINE_MODE = 'adaptive-alpha-source-over';
const DENSITY_MODE = 'webgl2-pairwise-screen-bin-continuous-color';
const BLEND_MODE = 'src-alpha-one-minus-src-alpha';
const HOVER_BACKGROUND_OPACITY_MULTIPLIER = 0.67;
const DEFAULT_THEME: ParallelFastTheme = {
  backgroundColor: [1, 1, 1, 1],
  lineColor: [25 / 255, 95 / 255, 170 / 255, 1],
  preselectedColor: [234 / 255, 179 / 255, 8 / 255, 0.7],
  selectedColor: [0.98, 0.72, 0.08, 0.95],
};
/** Lines per draw call where the context cannot add up lines. */
const FALLBACK_BATCH = 65_536;

export class ParallelWebgl2SegmentRenderer {
  readonly setupMetrics: ParallelWebgl2RendererSetupMetrics;
  /** Resolves with the first complete picture. */
  readonly interactive: Promise<void>;
  readonly renderMode: ParallelResolvedRenderMode;

  private readonly gl: WebGL2RenderingContext;
  private readonly images: WebglLineImages;
  private readonly field: ParallelLineField<WebglLineTable, WebglLineImage> | null = null;
  private readonly loop: LineFieldLoop<WebglLineImage> | null = null;
  private readonly fallbackReason?: string;
  private readonly binResolution?: number;
  private readonly directSegmentLimit?: number;
  private readonly representativeLimit: number;
  private readonly rows: (LineRows | null)[] = [null, null, null];
  /** Rows the prebuilt segments of a caller connect, when they leave some out. */
  private readonly segmentMasks?: ReadonlyMap<string, Uint32Array>;
  private viewports: ParallelAxisViewports = {};
  private version = 0;
  private hoverFocusActive = false;
  private lineOpacityScale: number;
  private theme: ParallelFastTheme;
  private brushActive = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private buffers: ParallelBuffers,
    options: ParallelWebgl2SegmentRendererOptions = {},
  ) {
    const startedAt = performance.now();
    this.theme = options.theme ?? DEFAULT_THEME;
    this.lineOpacityScale = normalizeLineOpacityScale(options.lineOpacityScale);
    const gl = acquireWebgl2(canvas, {
      alpha: false, antialias: false, powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer === true,
    });
    if (!gl) throw new Error('WebGL2 is unavailable in this browser.');
    this.gl = gl;
    this.images = new WebglLineImages(gl);
    this.binResolution = options.binResolution === undefined ? undefined : normalizeParallelDensityBinResolution(options.binResolution);
    this.directSegmentLimit = options.directSegmentLimit;
    this.representativeLimit = resolveParallelRepresentativeRecordCount(buffers.recordCount, options.representativeRecordLimit);
    const mode = resolveParallelRenderMode(buffers.recordCount, buffers.axisCount, options);
    const unavailable = WebglLineImages.unavailable(gl);
    if (unavailable === null) {
      this.field = new ParallelLineField(this.images, mode === 'direct' ? undefined : this.binResolution);
      this.loop = new LineFieldLoop<WebglLineImage>(this.field, (pictures) => {
        const draws = this.images.composite(pictures, this.look(), canvas.width, canvas.height);
        this.images.endFrame();
        return draws;
      });
      this.renderMode = mode;
    } else {
      if (mode !== 'direct') this.fallbackReason = unavailable;
      this.renderMode = 'direct';
    }
    this.interactive = this.loop?.interactive ?? Promise.resolve();
    const segments = this.renderMode === 'direct' ? buffers.webglSegmentBuffers : undefined;
    this.segmentMasks = createSegmentMasks(buffers);
    this.updateRows();
    const segmentCount = segments?.segmentCount ?? buffers.recordCount * Math.max(0, buffers.axisCount - 1);
    this.setupMetrics = {
      blendMode: BLEND_MODE, densityMode: this.renderMode === 'direct' ? LINE_MODE : DENSITY_MODE,
      lineAlpha: this.lineAlpha, lineOpacityScale: this.lineOpacityScale, selectedLineAlpha: PARALLEL_DENSITY_SELECTED_ALPHA,
      segmentCount, vertexCount: segmentCount * 2, uploadMs: performance.now() - startedAt,
    };
  }

  /** GPU behind this renderer, as the browser reports it. */
  getGpuInfo(): GpuInfo {
    return readWebglGpuInfo(this.gl);
  }

  getDensityDiagnostics(): ParallelWebgl2DensityDiagnostics {
    const { buffers, field } = this;
    const binResolution = this.binResolution ?? field?.resolution ?? 0;
    return {
      backend: 'webgl2',
      binCount: Math.max(0, buffers.axisCount - 1) * (binResolution + PARALLEL_DENSITY_SPECIAL_BIN_COUNT) ** 2,
      binResolution,
      ...(this.fallbackReason === undefined ? {} : { densityFallbackReason: this.fallbackReason }),
      densityVisible: this.renderMode !== 'direct' && this.loop?.complete === true,
      directRecordCount: resolveParallelDirectRecordCount(buffers.recordCount, buffers.axisCount, this.directSegmentLimit),
      lastAggregationMs: field?.countMs ?? 0,
      lastAggregationPairCount: field?.countedPairs ?? 0,
      renderMode: this.renderMode,
      representativeRecordCount: this.representativeLimit,
    };
  }

  updateAxisViewports(next: ParallelAxisViewports, options?: { phase: 'commit' | 'preview' }) {
    if (this.buffers.axisOrder.some((axis) => this.viewports[axis]?.min !== next[axis]?.min ||
        this.viewports[axis]?.max !== next[axis]?.max)) this.version++;
    const segmentsBefore = this.usesSegments();
    this.viewports = next;
    if (this.usesSegments() !== segmentsBefore) this.updateRows();
    this.field?.setAxes(this.buffers, next, options?.phase === 'preview');
  }

  updateBrushIntervals(brushIntervals: ParallelBrushIntervals) {
    this.brushActive = normalizeParallelBrushIntervals(brushIntervals, this.buffers.axisOrder).length > 0;
  }

  async updateClientViewBuffers(next: ParallelBuffers) {
    const previous = this.buffers;
    this.version++;
    this.buffers = next;
    if (previous.rawValuesByAxis !== next.rawValuesByAxis || previous.styleBuffers !== next.styleBuffers ||
        previous.activeMask !== next.activeMask || previous.recordCount !== next.recordCount) this.updateRows();
  }

  resolveInspection(query: ParallelInspectionQuery) {
    const version = this.version;
    return inspectParallelColumns(this.buffers, query, this.viewports, () => this.version === version);
  }

  updateTheme(theme: ParallelFastTheme | undefined) {
    this.theme = theme ?? DEFAULT_THEME;
  }

  updateLineOpacityScale(scale: number) {
    this.lineOpacityScale = normalizeLineOpacityScale(scale);
  }

  setHoverFocusActive(active: boolean): boolean {
    // The engine dims the whole canvas of a density instead.
    if (this.renderMode !== 'direct') return false;
    const changed = this.hoverFocusActive !== active;
    this.hoverFocusActive = active;
    return changed;
  }

  dispose() {
    this.version++;
    this.loop?.dispose();
    this.field?.dispose();
    this.images.dispose();
  }

  updatePreselectedSourceIndices(buffers: ParallelBuffers, indices: Uint32Array) {
    this.setMarkedRows(1, buffers, indices);
  }

  updateSelectedSourceIndices(buffers: ParallelBuffers, indices: Uint32Array): ParallelWebgl2SelectedUpdateMetrics {
    const start = performance.now();
    const count = this.setMarkedRows(2, buffers, indices);
    const segments = count * Math.max(0, buffers.axisCount - 1);
    const updateMs = performance.now() - start;
    return {
      bufferCreationMs: 0, gpuUploadMs: 0, maskBuildMs: updateMs, maskGpuUploadMs: 0,
      selectedLineAlpha: PARALLEL_DENSITY_SELECTED_ALPHA, selectedRecordCount: count, selectedSegmentCount: segments,
      selectedVertexCount: segments * 2, updateMs,
    };
  }

  /** Draws the current state, or returns null until there is a first complete picture. */
  draw(): ParallelWebgl2RendererDrawMetrics | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      this.loop?.skip();
      return null;
    }
    const started = performance.now();
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(rect.width * pixelRatio));
    const height = Math.max(1, Math.floor(rect.height * pixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    if (this.loop === null) return { drawCallCount: this.drawFallback(width, height), redrawMs: performance.now() - started };
    this.field!.resize(width, height);
    const drawCallCount = this.loop.draw();
    return drawCallCount === null ? null : { drawCallCount, redrawMs: performance.now() - started };
  }

  private get lineAlpha(): number {
    return this.renderMode === 'direct' ? PARALLEL_DIRECT_LINE_ALPHA : PARALLEL_DENSITY_BASE_ALPHA;
  }

  private look(): LineComposite {
    const selected = this.rows[2] !== null;
    return createLineComposite(this.theme, this.lineAlpha * (this.hoverFocusActive ? HOVER_BACKGROUND_OPACITY_MULTIPLIER : 1),
      this.lineOpacityScale, selected || (this.brushActive && this.renderMode !== 'direct'), this.buffers.styleBuffers !== undefined);
  }

  private usesSegments(): boolean {
    return this.segmentMasks !== undefined && this.renderMode === 'direct' && this.buffers.activeMask === undefined &&
      Object.values(this.viewports).every((viewport) => viewport == null);
  }

  private updateRows(): void {
    const { buffers } = this;
    this.setRows(0, {
      buffers, count: countActiveRows(buffers.activeMask, buffers.recordCount),
      ...(this.usesSegments() ? { masks: this.segmentMasks! } : {}),
      styled: buffers.styleBuffers !== undefined, version: 0,
    });
    for (const layer of [1, 2]) {
      const rows = this.rows[layer];
      if (rows?.rows !== undefined) this.setMarkedRows(layer, buffers, rows.rows);
    }
    this.field?.setAxes(buffers, this.viewports);
  }

  private setMarkedRows(layer: number, buffers: ParallelBuffers, indices: Uint32Array): number {
    const rows = normalizeLineRows(buffers, indices);
    let masks: Map<string, Uint32Array> | undefined;
    if (this.usesSegments()) {
      masks = new Map();
      for (const [axis, mask] of this.segmentMasks!) {
        const marked = new Uint32Array(mask.length);
        for (const row of rows) marked[row >>> 5]! |= mask[row >>> 5]! & (1 << (row & 31));
        masks.set(axis, marked);
      }
    }
    this.setRows(layer, rows.length === 0 ? null : { buffers, count: rows.length, ...(masks ? { masks } : {}), rows, styled: false, version: 0 });
    return rows.length;
  }

  private setRows(layer: number, rows: LineRows | null): void {
    this.rows[layer] = rows === null ? null : { ...rows, version: ++this.version };
    this.field?.setLayer(layer, this.rows[layer]!);
  }

  /** Blends lines straight into the canvas. Above the limit for direct lines, evenly spaced rows stand for all. */
  private drawFallback(width: number, height: number): number {
    const { gl, images } = this;
    const look = this.look();
    const field = new ParallelLineField(images);
    field.setAxes(this.buffers, this.viewports);
    field.resize(width, height);
    const grid = createRowGrid(height);
    images.composite([], look, width, height);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    let draws = 0;
    this.rows.forEach((layer, index) => {
      if (layer === null || layer.count === 0) return;
      const limit = Math.max(this.representativeLimit, resolveParallelDirectRecordCount(
        this.buffers.recordCount, this.buffers.axisCount, this.directSegmentLimit));
      const sample = layer.count <= limit ? layer : sampleRows(layer, limit);
      const color = look.colors[index]!;
      for (const { a, area, b } of field.pairs()) {
        gl.viewport(area.left, 0, area.right - area.left, height);
        for (let next = 0; next < (sample.rows?.length ?? this.buffers.recordCount);) {
          const lines = gatherLines(sample, a.name, b.name, a.range, b.range, grid, next, FALLBACK_BATCH);
          images.drawLineBatch(lines, { alpha: color[3]! * look.strength[index]!, color: [color[0]!, color[1]!, color[2]!, 1], premultiply: false });
          next = lines.next;
          draws++;
        }
      }
    });
    gl.disable(gl.BLEND);
    return draws;
  }
}

/** Evenly spaced rows of a layer. */
function sampleRows(layer: LineRows, limit: number): LineRows {
  const total = layer.rows?.length ?? layer.buffers.recordCount;
  const rows = new Uint32Array(limit);
  for (let index = 0; index < limit; index++) {
    const position = Math.floor((index + 0.5) / limit * total);
    rows[index] = layer.rows?.[position] ?? position;
  }
  return { ...layer, count: limit, rows: normalizeLineRows(layer.buffers, rows) };
}

/** Rows per axis whose prebuilt segment starts there, or undefined if every row has all of them. */
function createSegmentMasks({ axisCount, axisOrder, recordCount, webglSegmentBuffers: segments }: ParallelBuffers): ReadonlyMap<string, Uint32Array> | undefined {
  if (segments === undefined || segments.segmentCount >= recordCount * Math.max(0, axisCount - 1)) return undefined;
  const masks = axisOrder.map((axis) => [axis, new Uint32Array(Math.ceil(recordCount / 32))] as const);
  for (let segment = 0; segment < segments.segmentCount; segment++) {
    const row = segments.sourceIndices[segment]!;
    const mask = masks[Math.min(segments.positions[segment * 4]!, segments.positions[segment * 4 + 2]!)]![1];
    mask[row >>> 5]! |= 1 << (row & 31);
  }
  return new Map(masks);
}

function normalizeLineOpacityScale(lineOpacityScale: number | undefined): number {
  return Number.isFinite(lineOpacityScale) && lineOpacityScale !== undefined ? Math.max(0, lineOpacityScale) : 1;
}
