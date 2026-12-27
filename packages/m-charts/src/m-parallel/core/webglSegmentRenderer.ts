import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { yieldToPage } from '../../plot-engine/core/rowWork.js';
import { getRowMaskIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { BrushSelection, getMarkedRows } from './brushSelection.js';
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
import { countVisibleRows, createMarkedLayer, gatherLines, hasSameLines, hasSameMarks, keepMarkedLines, lineRowTotal, markLongerLayer, sampleLineRows, type LineRows } from './lineCounting.js';
import { createLineComposite, type LineComposite } from './lineDrawing.js';
import { ParallelLineField } from './lineField.js';
import { LineFieldLoop } from './lineFieldLoop.js';
import { createRowGrid, hasSameDomains } from './lineTables.js';
import { hasSameRows, MarkedRows } from './markedRows.js';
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
/** Time for the rows of a brush per task. */
const SELECTION_MS = 8;
/** Lines per draw call where the context cannot add up lines. */
const FALLBACK_BATCH = 65_536;

export class ParallelWebgl2SegmentRenderer {
  readonly setupMetrics: ParallelWebgl2RendererSetupMetrics;
  /** Resolves with the first complete picture. */
  readonly interactive: Promise<void>;
  renderMode: ParallelResolvedRenderMode;

  private readonly gl: WebGL2RenderingContext;
  private readonly images: WebglLineImages;
  private readonly field: ParallelLineField<WebglLineTable, WebglLineImage> | null = null;
  private readonly loop: LineFieldLoop<WebglLineImage> | null = null;
  private fallbackReason?: string;
  private readonly binResolution?: number;
  private readonly marked: (MarkedRows | null)[] = [null, null, null];
  private readonly rows: (LineRows | null)[] = [null, null, null];
  /** Rows the prebuilt segments of a caller connect, when they leave some out. */
  private readonly segmentMasks?: ReadonlyMap<string, Uint32Array>;
  private viewports: ParallelAxisViewports = {};
  /** Changes with the view or the values, but not when a stream adds rows. */
  private version = 0;
  private rowsVersion = 0;
  private disposed = false;
  private hoverFocusActive = false;
  private lineOpacityScale: number;
  private theme: ParallelFastTheme;
  private brushIntervals: ParallelBrushIntervals = {};
  /** Brushes that are still being dragged, and their rows, shown instead of the selected ones. */
  private previewed: ParallelBrushIntervals | null = null;
  private previewedRows: MarkedRows | null = null;
  private isFollowing = false;
  private isStream = false;
  /** The visible rows when each layer was marked. */
  private readonly filters: (RowMask | undefined)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private buffers: ParallelBuffers,
    private readonly options: ParallelWebgl2SegmentRendererOptions = {},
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
    if (WebglLineImages.unavailable(gl) === null) {
      this.field = new ParallelLineField(this.images);
      this.loop = new LineFieldLoop<WebglLineImage>(this.field, (pictures) => {
        const draws = this.images.composite(pictures, this.look(), canvas.width, canvas.height);
        this.images.endFrame();
        return draws;
      });
    }
    this.renderMode = this.updateMode();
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
      directRecordCount: this.directRecordCount,
      lastAggregationMs: field?.countMs ?? 0,
      lastAggregationPairCount: field?.countedPairs ?? 0,
      renderMode: this.renderMode,
      representativeRecordCount: this.representativeLimit,
    };
  }

  /** @internal Shows rows that a stream has added at the end of the same axes. Returns false if they need a call of `draw`. */
  appendRows(buffers: ParallelBuffers): boolean {
    const previous = this.buffers;
    this.buffers = buffers;
    this.isStream = true;
    this.renderMode = this.updateMode();
    this.setRows(0, { buffers, count: countVisibleRows(buffers), styled: buffers.styleBuffers !== undefined, version: 0 });
    if (!hasSameDomains(previous, buffers)) {
      this.version++;
      this.field?.setAxes(buffers, this.viewports);
    }
    for (const layer of [1, 2]) if ((this.marked[layer]?.listEnd ?? 0) > previous.recordCount) this.markLayer(layer, true);
    this.loop?.refresh();
    return this.loop !== null;
  }

  /** @internal Resolves when the picture shows all rows. */
  async settle(): Promise<void> {
    const { height, width } = this.canvas.getBoundingClientRect();
    if (width > 0 && height > 0) await this.loop?.settle();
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
    this.brushIntervals = brushIntervals;
  }

  /** @internal */
  previewBrushes(brushIntervals: ParallelBrushIntervals | null): void {
    this.previewed = brushIntervals;
    if (brushIntervals !== null) {
      if (!this.isFollowing) void this.followBrushes();
      return;
    }
    const { previewedRows } = this;
    if (previewedRows === null) return;
    this.previewedRows = null;
    const selected = this.marked[2];
    if (selected == null || !hasSameRows(previewedRows, selected)) this.markLayer(2);
    this.loop?.refresh();
  }

  async updateClientViewBuffers(next: ParallelBuffers, selected?: MarkedRows) {
    const previous = this.buffers;
    this.version++;
    this.buffers = next;
    const isSelected = selected === undefined || hasSameRows(this.marked[2], selected);
    if (!isSelected) this.marked[2] = selected;
    if (this.previewed !== null) this.previewBrushes({ ...this.previewed });
    if (!hasSameLines(previous, next) || (previous.axisOrder !== next.axisOrder && this.usesSegments())) return this.updateRows();
    if (!isSelected) this.markLayer(2);
    this.field?.setAxes(next, this.viewports);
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
    this.disposed = true;
    this.version++;
    this.loop?.dispose();
    this.field?.dispose();
    this.images.dispose();
  }

  updatePreselectedSourceIndices(_buffers: ParallelBuffers, indices: Uint32Array) {
    this.setMarkedRows(1, MarkedRows.list(indices));
  }

  updateSelectedSourceIndices(_buffers: ParallelBuffers, indices: Uint32Array): ParallelWebgl2SelectedUpdateMetrics {
    return this.updateSelectedRows(MarkedRows.list(indices));
  }

  /** @internal The same for rows that nobody has to list. */
  updateSelectedRows(marked: MarkedRows): ParallelWebgl2SelectedUpdateMetrics {
    const start = performance.now();
    this.setMarkedRows(2, marked);
    const count = this.rows[2]?.count ?? 0;
    const segments = count * Math.max(0, this.buffers.axisCount - 1);
    const updateMs = performance.now() - start;
    return {
      bufferCreationMs: 0, gpuUploadMs: 0, maskBuildMs: updateMs, maskGpuUploadMs: 0,
      selectedLineAlpha: PARALLEL_DENSITY_SELECTED_ALPHA, selectedRecordCount: count, selectedSegmentCount: segments,
      selectedVertexCount: segments * 2, updateMs,
    };
  }

  private async followBrushes(): Promise<void> {
    this.isFollowing = true;
    for (let shown: ParallelBrushIntervals | null = null; this.previewed !== null && this.previewed !== shown;) {
      shown = this.previewed;
      // No brush marks no rows.
      const selection = this.brushActive ? new BrushSelection(this.buffers, shown) : null;
      while (selection?.run(performance.now() + SELECTION_MS) === false) await yieldToPage();
      if (this.previewed === null || this.disposed) break;
      // Also rows of a brush that has moved on, so that a drag without a pause has pictures.
      this.previewedRows = selection === null ? MarkedRows.list(new Uint32Array(0)) : getMarkedRows(selection.result);
      this.markLayer(2);
      this.loop?.refresh();
      await yieldToPage();
    }
    this.isFollowing = false;
  }

  private get brushActive(): boolean {
    return normalizeParallelBrushIntervals(this.previewed ?? this.brushIntervals, this.buffers.axisOrder).length > 0;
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

  private get directRecordCount(): number {
    const { buffers: { axisCount, recordCount }, options } = this;
    return resolveParallelDirectRecordCount(recordCount, axisCount, options.directSegmentLimit);
  }

  private get representativeLimit(): number {
    return resolveParallelRepresentativeRecordCount(this.buffers.recordCount, this.options.representativeRecordLimit);
  }

  private updateMode(): ParallelResolvedRenderMode {
    const { buffers: { axisCount, recordCount }, field, options } = this;
    const mode = resolveParallelRenderMode(recordCount, axisCount, options);
    if (field === null) {
      this.fallbackReason = mode === 'direct' ? undefined : WebglLineImages.unavailable(this.gl)!;
      return 'direct';
    }
    field.setBins(mode === 'direct' ? undefined : this.binResolution);
    return mode;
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
      buffers, count: countVisibleRows(buffers),
      ...(this.usesSegments() ? { masks: this.segmentMasks! } : {}),
      styled: buffers.styleBuffers !== undefined, version: 0,
    });
    for (const layer of [1, 2]) this.markLayer(layer, false, true);
    this.field?.setAxes(buffers, this.viewports);
  }

  private setMarkedRows(layer: number, marked: MarkedRows): void {
    const previous = this.marked[layer]!;
    if (hasSameRows(previous, marked)) return;
    this.marked[layer] = marked;
    if (layer !== 1 && this.previewedRows !== null) return;
    this.markLayer(layer, continues(marked, previous));
  }

  /** `isLonger` says that a stream has only added rows, and `isNew` that they belong to other data. */
  private markLayer(layer: number, isLonger = false, isNew = false): void {
    const { buffers, filters: { [layer]: filter }, rows: { [layer]: previous } } = this;
    this.filters[layer] = buffers.activeMask;
    const marked = (layer === 2 ? this.previewedRows : null) ?? this.marked[layer];
    if (marked == null) {
      if (this.rows[layer] !== null) this.setRows(layer, null);
      return;
    }
    const rows = createMarkedLayer(buffers, marked);
    if (!isNew && hasSameMarks(previous!, rows)) return;
    if (rows !== null && this.usesSegments()) {
      const listed = rows.rows ?? getRowMaskIndices(rows.buffers.activeMask!);
      this.setRows(layer, { ...rows, buffers, masks: keepMarkedLines(this.segmentMasks!, listed), rows: listed, version: 0 });
    } else {
      if (isLonger) markLongerLayer(rows, previous!, buffers.activeMask, filter);
      this.setRows(layer, rows && { ...rows, version: 0 });
    }
  }

  private setRows(layer: number, rows: LineRows | null): void {
    this.rows[layer] = rows === null ? null : { ...rows, grows: this.isStream, layer, version: ++this.rowsVersion };
    this.field?.setLayer(layer, this.rows[layer]!);
  }

  /** Blends lines straight into the canvas. Above the limit for direct lines, a sample of the rows stands for all. */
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
      const limit = Math.max(this.representativeLimit, this.directRecordCount);
      const sample = layer.count <= limit ? layer : sampleLineRows(layer, limit);
      if (sample.count === 0) return;
      const total = lineRowTotal(sample);
      const color = look.colors[index]!;
      for (const { a, area, b } of field.pairs()) {
        gl.viewport(area.left, 0, area.right - area.left, height);
        for (let next = 0; next < total;) {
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
