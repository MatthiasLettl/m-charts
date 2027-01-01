import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { hasRowKernels } from '../../plot-engine/core/rowKernels.js';
import { yieldToPage } from '../../plot-engine/core/rowWork.js';
import { BrushSelection, createCountedResult, getMarkedRows, selectParallelRecordIdsByBrushes } from '../../m-parallel/core/brushSelection.js';
import {
  normalizeParallelBrushIntervals,
  type ParallelAxisViewports,
  type ParallelBrushIntervals,
  type ParallelBrushSelectionResult,
  type ParallelBuffers,
  type ParallelFastTheme,
  type ParallelNearestRecordResult,
  type ParallelWebgpuPackedPage,
  type ParallelWebgl2RendererDrawMetrics,
  type ParallelWebgl2RendererSetupMetrics,
  type ParallelWebgl2SelectedUpdateMetrics,
} from '../../m-parallel/core/index.js';
import {
  normalizeParallelDensityBinResolution,
  PARALLEL_DENSITY_BASE_ALPHA,
  PARALLEL_DENSITY_SELECTED_ALPHA,
  PARALLEL_DENSITY_SPECIAL_BIN_COUNT,
  PARALLEL_DENSITY_VALUE_STEPS,
  PARALLEL_DIRECT_LINE_ALPHA,
  resolveParallelDirectRecordCount,
  resolveParallelRenderMode,
  resolveParallelRepresentativeRecordCount,
} from '../../m-parallel/core/density.js';
import { addInspectedRows, inspectParallelColumns, type ParallelInspectionQuery } from '../../m-parallel/core/inspection.js';
import { countVisibleRows, createMarkedLayer, hasSameLines, hasSameMarks, markLongerLayer, type LineRows } from '../../m-parallel/core/lineCounting.js';
import { createLineComposite } from '../../m-parallel/core/lineDrawing.js';
import { ParallelLineField } from '../../m-parallel/core/lineField.js';
import { LineFieldLoop } from '../../m-parallel/core/lineFieldLoop.js';
import { hasSameDomains } from '../../m-parallel/core/lineTables.js';
import { boundParallelBuffers } from '../../m-parallel/core/keptLineCounts.js';
import { hasSameBrushes, hasSameRows, MarkedRows } from '../../m-parallel/core/markedRows.js';
import type { ParallelFastRendererLike } from '../../m-parallel/engine/index.js';
import { readWebgpuGpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { leaseWebgpuContext, type LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { OwnArrays } from '../../plot-engine/core/ownArrays.js';
import { createDeviceRestart } from '../../plot-engine-webgpu/core/deviceRestart.js';
import { waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { ParallelGpuInspection } from './gpuInspection.js';
import { GpuLineImages, type GpuLineImage, type GpuLineTable } from './gpuLineImages.js';
import { ParallelGpuPages } from './gpuPages.js';
import {
  createParallelWebgpuInspectionResult,
  resolveParallelWebgpuHoverPairRange,
  resolveParallelWebgpuInspectionGeometry,
} from './inspection.js';
import type { ParallelWebgpuDiagnostics, ParallelWebgpuRendererOptions } from './types.js';

const DEFAULT_THEME: ParallelFastTheme = {
  backgroundColor: [1, 1, 1, 1],
  lineColor: [25 / 255, 95 / 255, 170 / 255, 1],
  preselectedColor: [234 / 255, 179 / 255, 8 / 255, 0.7],
  selectedColor: [0.98, 0.72, 0.08, 0.95],
};
const AXIS_CONFIG_WORDS = 8;
/** Selection work per task on the main thread. */
const SELECTION_MS = 8;
/** Stored steps per pixel that finding rows under the pointer needs. Deeper zooms read the exact values. */
const HOVER_STEPS = 1;
/** Places along an axis that 32-bit floats tell apart, with room for the arithmetic. */
const FLOAT_STEPS = 2 ** 22;
/** Fewer rows are searched on the CPU at once. */
const GPU_HOVER_ROWS = 100_000;
/** The CPU finds the rows of a brush in fewer rows within a millisecond. */
const GPU_BRUSH_ROWS = 1_000_000;

/** The device and the canvas, which go from one renderer of a chart to the next. */
interface Lease {
  readonly context: LeasedWebgpuContext;
  /** Who has to know when the device is lost. */
  readonly holder: { current: ParallelWebgpuRenderer };
}

interface Gpu {
  axes: GPUBuffer;
  context: LeasedWebgpuContext;
  field: ParallelLineField<GpuLineTable, GpuLineImage>;
  images: GpuLineImages;
  inspection: ParallelGpuInspection;
  lease: Lease;
  loop: LineFieldLoop<GpuLineImage>;
  pages: ParallelGpuPages;
}

export class ParallelWebgpuRenderer implements ParallelFastRendererLike {
  /** Resolves with the first complete picture. */
  readonly interactive: Promise<void>;
  /** Resolves when all rows are in graphics memory and the picture is exact. */
  readonly ready: Promise<void>;
  readonly setupMetrics: ParallelWebgl2RendererSetupMetrics;

  private brushIntervals: ParallelBrushIntervals = {};
  private brushActive = false;
  private clientUpdate: Promise<void> | null = null;
  private clientViewUploadBytes = 0;
  private disposed = false;
  /** Whether the first picture is on the screen, or it is clear that there will be none. */
  private isDone = false;
  /** Those who wait for that. */
  private waiters: (() => void)[] = [];
  /** Whether the canvas still has the picture of other rows, which only a complete one replaces. */
  private keepsPicture = false;
  private isLost = false;
  /** Whether other rows wait for the picture of these. */
  private isRetired = false;
  /** Whether the arrays can have other values by now, as an application may fill them again. */
  private isRefilled = false;
  private readonly ownArrays: OwnArrays<ParallelBuffers>;
  /** The buffers that the application passed, if this renderer has its own copy of them. */
  private copied: { readonly buffers: ParallelBuffers; readonly given: ParallelBuffers } | null = null;
  /** The renderer that still has the canvas. */
  private previous: ParallelWebgpuRenderer | null = null;
  private resolveInteractive!: () => void;
  /** Whether the rows inside of the brushes are still unknown. */
  private isSelecting = false;
  /** Zero as long as the chart was never visible. */
  private size = { height: 0, width: 0 };
  /** The visible rows when each layer was marked. */
  private readonly filters: (RowMask | undefined)[] = [];
  private gpu: Gpu | null = null;
  private isStream = false;
  private readonly hits = new WeakMap<MarkedRows, { gpu: Gpu; preparedVersion?: number; version: number }>();
  private lineOpacityScale: number;
  private readonly marked: (MarkedRows | null)[] = [null, null, null];
  /** Brushes that are still being dragged, shown instead of the selected rows. */
  private previewed: ParallelBrushIntervals | null = null;
  private previewWaits = false;
  /** Tells that a newer view has come. */
  private interrupt: (() => void) | null = null;
  private requested: { buffers: ParallelBuffers; readonly selected?: MarkedRows } | null = null;
  private readonly restart: ReturnType<typeof createDeviceRestart>;
  private readonly rows: (LineRows | null)[] = [null, null, null];
  private rowsVersion = 0;
  private selection = 0;
  private sourceBuilds = 0;
  private sourceUploadBytes = 0;
  private theme: ParallelFastTheme;
  /** Changes with the view or the values, but not when a stream adds rows. */
  private version = 0;
  private viewports: ParallelAxisViewports = {};
  private diagnostics: Omit<ParallelWebgpuDiagnostics, 'binCount' | 'binResolution' | 'densityVisible' | 'lastAggregationMs' | 'lastAggregationPairCount' |
    'pageCount' | 'residentBytes' | 'uploadBytes'>;

  /** The picture of `replaced`, the last renderer of the same canvas, stays until this one has its first. Nothing may hold on to it after that. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private buffers: ParallelBuffers,
    private readonly options: ParallelWebgpuRendererOptions = {},
    replaced: ParallelWebgpuRenderer | null = null,
  ) {
    this.restart = createDeviceRestart(() => this.initialize(), options.lifecycle);
    this.theme = options.theme ?? DEFAULT_THEME;
    this.lineOpacityScale = normalizeOpacityScale(options.lineOpacityScale);
    this.setupMetrics = {
      blendMode: 'src-alpha-one-minus-src-alpha',
      densityMode: 'webgpu-pairwise-screen-bin-continuous-color',
      lineAlpha: 0,
      lineOpacityScale: this.lineOpacityScale,
      selectedLineAlpha: PARALLEL_DENSITY_SELECTED_ALPHA,
      segmentCount: 0, uploadMs: 0, vertexCount: 0,
    };
    this.diagnostics = {
      aggregationBackend: options.aggregationBackend === 'rust-wasm' && hasRowKernels() ? 'rust-wasm' : 'typescript',
      aggregationBackendPreference: options.aggregationBackend ?? 'auto',
      backend: 'webgpu',
      coordinateQuantizationBits: 16,
      directRecordCount: 0,
      hoverFallbackCount: 0,
      hoverSearchRecordCount: 0,
      initialized: false,
      lastHoverResolveMs: 0,
      lastHoverUsedFullPopulation: false,
      lastRenderMs: 0,
      refinedCoordinatePrecisionBits: 32,
      refinedRecordCount: 0,
      refinementQualifiedRecordCount: 0,
      refinementStride: 1,
      renderMode: 'direct',
      representativeRecordCount: 0,
      selectedCount: 0,
      styleMode: styleModeOf(buffers),
      timestampQuerySupported: false,
    };
    this.updateRowCount();
    this.updateRows();
    let rejectInteractive!: (error: unknown) => void;
    this.interactive = new Promise((resolve, reject) => {
      this.resolveInteractive = resolve;
      rejectInteractive = reject;
    });
    const previous = this.previous = replaced?.passOn() ?? null;
    // Once rows have their picture, the next ones need no copies.
    const isWaiting = previous !== null && (!previous.isDone || previous.isRefilled);
    this.ownArrays = isWaiting ? previous.ownArrays : new OwnArrays();
    if (previous !== null && previous.buffers !== buffers && !boundParallelBuffers.has(buffers) &&
      this.ownArrays.check(previous.buffers, buffers, isWaiting)) previous.stop();
    this.ready = this.initialize();
    this.ready.catch((error: unknown) => {
      this.finish();
      if (this.disposed) return;
      rejectInteractive(error);
      options.lifecycle?.onError?.(error);
    });
  }

  getDiagnostics(): ParallelWebgpuDiagnostics {
    const { buffers, gpu } = this;
    const pairCount = Math.max(0, buffers.axisCount - 1);
    const binResolution = this.binResolution ?? gpu?.field.resolution ?? 0;
    return {
      ...this.diagnostics,
      binCount: pairCount * (binResolution + PARALLEL_DENSITY_SPECIAL_BIN_COUNT) ** 2,
      binResolution,
      densityVisible: this.diagnostics.renderMode !== 'direct' && gpu?.loop.complete === true,
      lastAggregationMs: gpu?.field.countMs ?? 0,
      lastAggregationPairCount: gpu?.field.countedPairs ?? 0,
      pageCount: gpu?.pages.pages.length ?? 0,
      residentBytes: gpu === null ? this.previous?.getDiagnostics().residentBytes ?? 0 : gpu.pages.bytes + gpu.images.gpuBytes,
      uploadBytes: gpu?.pages.uploadBytes ?? 0,
      ...readWebgpuGpuInfo(gpu?.context.adapter),
    };
  }

  /** @internal Shows rows that a stream has added at the end of the same axes. A decoder may have packed them already. */
  appendRows(buffers: ParallelBuffers, packedPages: readonly ParallelWebgpuPackedPage[]): boolean {
    const previous = this.buffers;
    this.buffers = buffers;
    this.isStream = true;
    // A view that still waits for its turn has all rows by then.
    if (this.requested !== null) this.requested.buffers = buffers;
    this.updateRowCount();
    this.setRows(0, { buffers, count: countVisibleRows(buffers), styled: buffers.styleBuffers !== undefined, version: 0 });
    if (!hasSameDomains(previous, buffers)) {
      this.version++;
      this.gpu?.field.setAxes(buffers, this.viewports);
    }
    for (const layer of [1, 2]) if ((this.marked[layer]?.listEnd ?? 0) > previous.recordCount) this.markLayer(layer, true);
    this.gpu?.pages.extend(buffers, packedPages);
    this.gpu?.loop.refresh();
    return true;
  }

  /** @internal Resolves when the picture shows all rows. */
  async settle(): Promise<void> {
    await this.interactive;
    await this.gpu?.pages.loading;
    await this.settlePicture(false);
  }

  private async settlePicture(isFirst: boolean): Promise<void> {
    if (this.gpu !== null && this.isVisible()) await this.gpu.loop.settle(isFirst);
  }

  getClientViewStatus() {
    return {
      pending: this.requested !== null, sourceBufferBuildCount: this.sourceBuilds, sourceUploadBytes: 0,
      totalSourceUploadBytes: this.sourceUploadBytes, viewUploadBytes: this.clientViewUploadBytes,
    };
  }

  /** Shows other values, colors or visible rows of the same data. */
  updateClientViewBuffers(buffers: ParallelBuffers, selected?: MarkedRows): Promise<void> {
    const { axisOrder, recordCount } = this.buffers;
    if (buffers.recordCount !== recordCount || buffers.axisOrder.length !== axisOrder.length || !buffers.axisOrder.every((axis) => axisOrder.includes(axis))) {
      return Promise.reject(new TypeError('Client views must retain the source row count and axes.'));
    }
    this.requested = { buffers, selected };
    // Rows that are still looked up could be hidden ones now.
    this.version++;
    this.interrupt?.();
    this.clientUpdate ??= this.applyClientViews().finally(() => {
      this.clientUpdate = null;
      this.requested = null;
    });
    return this.clientUpdate;
  }

  /** Wait for work already submitted to this plot's GPU queue. */
  async waitForGpuIdle(): Promise<void> {
    await this.ready;
    await this.settle();
    if (this.gpu !== null) await waitForGpuWork(this.gpu.context.device.queue);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.version++;
    this.releaseGpu();
    this.previous?.dispose();
    this.previous = null;
    this.resolveInteractive();
    this.finish();
  }

  /** @internal The next renderer gets this one as `previous`. */
  retire(): void {
    this.isRetired = true;
    // Rows that are still looked up would be earlier ones.
    this.version++;
  }

  private finish(): void {
    this.isDone = true;
    this.wake();
  }

  private wake(): void {
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  private waitUntilDone(): Promise<void> {
    return this.isDone ? Promise.resolve() : new Promise((resolve) => { this.waiters.push(resolve); });
  }

  /** The renderer that the next one has to wait for. Rows that only waited themselves get no picture any more. */
  private passOn(): ParallelWebgpuRenderer | null {
    if (this.disposed) return null;
    const { previous } = this;
    if (previous === null && !this.isLost) return this;
    this.previous = null;
    this.dispose();
    // Nothing may keep these rows in memory as long as the picture of the ones before takes.
    previous?.wake();
    return previous;
  }

  /** Leaves the last picture as it is, since others could mix old values with new ones. */
  private stop(): void {
    this.isRefilled = true;
    // Without a device, the next renderer gets the one that is on its way.
    if (this.gpu === null) return;
    this.gpu.loop.dispose();
    this.finish();
  }

  /** Frees everything but the device and the canvas, which keeps its picture. */
  private handOver(): Lease | null {
    const lease = this.gpu?.lease ?? null;
    this.releaseGpu(true);
    this.dispose();
    return lease;
  }

  /** Draws the current state, or returns null until there is a first complete picture. */
  draw(): ParallelWebgl2RendererDrawMetrics | null {
    const { gpu } = this;
    // Meanwhile, the picture of the rows before follows the size of the chart.
    if (gpu === null) this.previous?.draw();
    if (this.disposed || gpu === null || this.isRefilled) return null;
    if (!this.isVisible()) {
      gpu.loop.skip();
      return null;
    }
    const startedAt = performance.now();
    this.size = this.measure();
    gpu.field.resize(this.size.width, this.size.height);
    const drawCallCount = gpu.loop.draw();
    if (drawCallCount === null) return null;
    const redrawMs = performance.now() - startedAt;
    this.reportDraw(drawCallCount, redrawMs);
    return { drawCallCount, redrawMs };
  }

  setHoverFocusActive(): boolean {
    return false;
  }

  updateLineOpacityScale(lineOpacityScale: number): void {
    this.lineOpacityScale = normalizeOpacityScale(lineOpacityScale);
    this.gpu?.loop.refresh();
  }

  updatePreselectedSourceIndices(_buffers: ParallelBuffers, indices: Uint32Array): void {
    this.setMarkedRows(1, MarkedRows.list(indices));
  }

  updateSelectedSourceIndices(_buffers: ParallelBuffers, indices: Uint32Array): ParallelWebgl2SelectedUpdateMetrics {
    return this.updateSelectedRows(MarkedRows.list(indices));
  }

  /** @internal The same for rows that nobody has to list. */
  updateSelectedRows(marked: MarkedRows): ParallelWebgl2SelectedUpdateMetrics {
    const startedAt = performance.now();
    this.selection++;
    this.isSelecting = false;
    this.updateBrushState();
    this.setMarkedRows(2, marked);
    this.diagnostics = { ...this.diagnostics, selectedCount: marked.count };
    const updateMs = performance.now() - startedAt;
    const segments = marked.count * Math.max(0, this.buffers.axisCount - 1);
    return {
      bufferCreationMs: 0, gpuUploadMs: 0, maskBuildMs: updateMs, maskGpuUploadMs: 0,
      selectedLineAlpha: PARALLEL_DENSITY_SELECTED_ALPHA, selectedRecordCount: marked.count,
      selectedSegmentCount: segments, selectedVertexCount: segments * 2, updateMs,
    };
  }

  updateTheme(theme: ParallelFastTheme | undefined): void {
    this.theme = theme ?? DEFAULT_THEME;
    this.gpu?.loop.refresh();
  }

  updateAxisViewports(viewports: ParallelAxisViewports, options?: { phase: 'commit' | 'preview' }): void {
    if (this.buffers.axisOrder.some((axis) => this.viewports[axis]?.min !== viewports[axis]?.min ||
        this.viewports[axis]?.max !== viewports[axis]?.max)) this.version++;
    this.viewports = viewports;
    this.gpu?.field.setAxes(this.buffers, viewports, options?.phase === 'preview');
    this.gpu?.loop.refresh();
  }

  updateBrushIntervals(brushIntervals: ParallelBrushIntervals): void {
    // A selection that is still being computed belongs to earlier brushes.
    this.selection++;
    this.isSelecting = false;
    this.brushIntervals = brushIntervals;
    this.updateBrushState();
    this.gpu?.loop.refresh();
  }

  /** @internal */
  previewBrushes(brushIntervals: ParallelBrushIntervals | null): void {
    if (this.previewed === brushIntervals) return;
    this.previewed = brushIntervals;
    this.showPreview();
  }

  private showPreview(): void {
    const { gpu } = this;
    if (gpu === null || this.previewed === null || !this.previewWaits && !gpu.images.isBehind()) {
      this.updateBrushState();
      this.markLayer(2);
      gpu?.loop.refresh();
      return;
    }
    // Pictures that wait for each other would follow the pointer later and later.
    if (this.previewWaits) return;
    this.previewWaits = true;
    void waitForGpuWork(gpu.context.device.queue).finally(() => {
      this.previewWaits = false;
      if (this.previewed !== null && !this.disposed) this.showPreview();
    });
  }

  /** @internal Rows inside of brushes that the graphics card finds by itself, with a guess for their number. Null if it has no exact values. */
  findBrushedRows(buffers: ParallelBuffers, brushIntervals: ParallelBrushIntervals): MarkedRows | null {
    const { gpu, rows } = this;
    if (gpu === null || buffers.recordCount < GPU_BRUSH_ROWS || !boundParallelBuffers.has(buffers) ||
      buffers.rawValuesByAxis !== this.buffers.rawValuesByAxis || !gpu.images.findsRows(buffers, brushIntervals)) return null;
    const found = getMarkedRows(createCountedResult(buffers, brushIntervals, rows[0]!.count));
    const marked = this.marked[2];
    // Moved axes leave the rows as they are, and their number is known already.
    return marked?.brushes !== undefined && hasSameBrushes(marked, found) ? marked : found;
  }

  async selectByBrushes(buffers: ParallelBuffers, brushIntervals: ParallelBrushIntervals): Promise<ParallelBrushSelectionResult> {
    const request = ++this.selection;
    const isLatest = () => request === this.selection && !this.disposed;
    // Right away, as the brush stays when the app selects other rows before this selection is ready.
    this.brushIntervals = brushIntervals;
    this.updateBrushState();
    this.isSelecting = true;
    try {
      return await this.findSelection(buffers, brushIntervals, isLatest);
    } finally {
      if (request === this.selection) {
        this.isSelecting = false;
        this.gpu?.loop.refresh();
      }
    }
  }

  private async findSelection(
    given: ParallelBuffers, brushIntervals: ParallelBrushIntervals, isLatest: () => boolean,
  ): Promise<ParallelBrushSelectionResult> {
    // Most of the rows that only wait never get a picture.
    while (this.previous !== null) await this.previous.waitUntilDone();
    if (this.disposed) return createCountedResult(given, brushIntervals, 0);
    const buffers = given === this.copied?.given ? this.copied.buffers : given;
    // Another view comes after the first picture, which waits for this selection if it replaces one.
    const isFirst = this.keepsPicture && this.gpu?.loop.complete === false;
    if (!isFirst) await this.clientUpdate;
    let result: ParallelBrushSelectionResult | undefined;
    const found = this.disposed ? null : this.findBrushedRows(buffers, brushIntervals);
    if (found !== null) {
      // The picture does not wait for the number of rows.
      if (isLatest()) this.setMarkedRows(2, found);
      const layer = { brushes: brushIntervals, buffers, count: found.count, styled: false, version: 0 };
      result = await this.gpu!.images.countRows(layer).then((count) => createCountedResult(buffers, brushIntervals, count), () => undefined);
    }
    if (result === undefined) {
      const selection = new BrushSelection(buffers, brushIntervals);
      while (!selection.run(performance.now() + SELECTION_MS)) {
        await yieldToPage();
        // Nobody wants to know any more.
        if (this.disposed) return createCountedResult(buffers, brushIntervals, 0);
      }
      result = selection.result;
    }
    if (isLatest()) {
      this.setMarkedRows(2, getMarkedRows(result));
      this.diagnostics = { ...this.diagnostics, selectedCount: result.selectedCount };
    }
    return result;
  }

  async resolveInspection(query: ParallelInspectionQuery): Promise<ParallelNearestRecordResult | null> {
    if (query.isCurrent?.() === false) return null;
    const startedAt = performance.now();
    const { version } = this;
    // A small radius in CSS pixels finds all lines at a point without
    // reaching across empty space.
    const near = { ...query, maxDistancePx: Math.min(3, Math.max(0, query.maxDistancePx)) };
    const isCurrent = () => this.version === version && !this.disposed;
    // The graphics card gets a view that waits for its turn later.
    const buffers = this.requested?.buffers ?? this.buffers;
    const inspectOnProcessor = () => inspectParallelColumns(buffers, near, this.viewports, isCurrent);
    const result = await (buffers === this.buffers && this.inspectsOnGpu(near)
      ? this.inspectOnGpu(this.gpu!, near, version).catch(inspectOnProcessor)
      : inspectOnProcessor());
    this.diagnostics = {
      ...this.diagnostics, hoverSearchRecordCount: this.buffers.recordCount,
      lastHoverResolveMs: performance.now() - startedAt, lastHoverUsedFullPopulation: true,
    };
    return isCurrent() ? result : null;
  }

  /** @internal Draws rows that were found under the pointer from the values in graphics memory. */
  drawHoverGroup(canvas: HTMLCanvasElement, rows: MarkedRows, color: readonly number[]): boolean {
    const hit = this.hits.get(rows);
    const { gpu } = this;
    if (hit === undefined || gpu === null || hit.gpu !== gpu || hit.version !== this.version || !gpu.images.fitsRows(this.buffers.recordCount)) return false;
    gpu.inspection.drawGroup(
      canvas, gpu.pages.pages, gpu.images.rowMask(this.rows[0]!), this.buffers.recordCount, this.buffers.axisCount, rows, hit.preparedVersion, color);
    return true;
  }

  private get binResolution(): number | undefined {
    const { binResolution } = this.options;
    return binResolution === undefined ? undefined : normalizeParallelDensityBinResolution(binResolution);
  }

  private async initialize(): Promise<void> {
    const { previous } = this;
    let taken: Lease | null = null;
    if (previous !== null) {
      await previous.waitUntilDone();
      // Newer rows can wait for it instead.
      if (this.disposed) return;
      this.previous = null;
      taken = previous.handOver();
    }
    this.copyRefilledArrays();
    const lease = taken ?? await this.leaseContext().catch((error: unknown) => {
      if (this.disposed) return null;
      throw error;
    });
    if (lease === null) return;
    const { context } = lease;
    if (this.disposed) {
      context.release();
      return;
    }
    lease.holder.current = this;
    this.isLost = false;
    this.keepsPicture = taken !== null;
    // The device before this one can be lost since before the chart had it.
    this.releaseGpu();
    const gpu = this.gpu = this.createGpuOrRelease(lease);
    void gpu.loop.interactive.then(() => waitForGpuWork(context.device.queue)).catch(() => undefined).then(() => { this.finish(); });
    void gpu.loop.interactive.then(this.resolveInteractive);
    if (this.isRefilled) {
      gpu.loop.dispose();
      return;
    }
    void gpu.pages.load();
    this.draw();
    await gpu.pages.loading;
    if (this.gpu !== gpu) return;
    this.sourceBuilds++;
    this.sourceUploadBytes += gpu.pages.uploadBytes;
    gpu.loop.refresh();
    await gpu.loop.interactive;
    await this.settle();
    await waitForGpuWork(context.device.queue);
    if (this.gpu !== gpu) return;
    this.diagnostics = {
      ...this.diagnostics, deviceLimits: context.limits, initialized: true, timestampQuerySupported: context.timestampQuerySupported,
    };
  }

  private async leaseContext(): Promise<Lease> {
    const holder = { current: this as ParallelWebgpuRenderer };
    const context = await leaseWebgpuContext({
      alphaMode: 'opaque', canvas: this.canvas, onDeviceLost: (info) => holder.current.handleDeviceLost(info),
      requestTimestampQuery: this.options.requestTimestampQuery, sharedGpu: this.options.sharedGpu,
      // Everything here lives as long as the device, so that it must not hold on to this renderer.
    }, () => !holder.current.disposed);
    return { context, holder };
  }

  /** Rows that wait for their picture must not change, see `OwnArrays`. */
  private copyRefilledArrays(): void {
    const { buffers: given } = this;
    if (boundParallelBuffers.has(given)) return;
    const buffers = this.ownArrays.take(given);
    if (buffers === given) return;
    this.buffers = buffers;
    this.copied = { buffers, given };
    this.updateRows();
  }

  private createGpuOrRelease(lease: Lease): Gpu {
    try {
      return this.createGpu(lease);
    } catch (error) {
      lease.context.release();
      throw error;
    }
  }

  private createGpu(lease: Lease): Gpu {
    const { context } = lease;
    const { device, format } = context;
    const images = new GpuLineImages(device, format);
    const field = new ParallelLineField(images, this.diagnostics.renderMode === 'direct' ? undefined : this.binResolution);
    const loop = new LineFieldLoop<GpuLineImage>(field, (pictures) => {
      // This clears the canvas, so that it has to come with a picture.
      if (this.canvas.width !== this.size.width) this.canvas.width = this.size.width;
      if (this.canvas.height !== this.size.height) this.canvas.height = this.size.height;
      return images.composite(
        context.canvasContext.getCurrentTexture(), pictures,
        createLineComposite(this.theme, this.setupMetrics.lineAlpha, this.lineOpacityScale,
          this.brushActive || this.rows[2] !== null, this.buffers.styleBuffers !== undefined),
      );
    }, (isComplete) => this.size.width > 0 && (!this.keepsPicture || (isComplete && !this.isSelecting)));
    const pages = new ParallelGpuPages(device, this.buffers, async () => {
      await yieldToPage();
      while (field.hurries()) await new Promise((resolve) => setTimeout(resolve, 30));
    });
    images.pages = pages;
    const axes = device.createBuffer({
      label: 'parallel axes', size: Math.max(1, this.buffers.axisCount) * AXIS_CONFIG_WORDS * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
    });
    this.rows.forEach((rows, layer) => field.setLayer(layer, rows));
    field.setAxes(this.buffers, this.viewports);
    return { axes, context, field, images, inspection: new ParallelGpuInspection(device, format, axes), lease, loop, pages };
  }

  private releaseGpu(keepsContext = false): void {
    const { gpu } = this;
    if (gpu === null) return;
    this.gpu = null;
    gpu.loop.dispose();
    gpu.field.dispose();
    gpu.inspection.dispose();
    gpu.pages.dispose();
    gpu.images.dispose();
    gpu.axes.destroy();
    if (!keepsContext) gpu.context.release();
  }

  private handleDeviceLost(info: GPUDeviceLostInfo): void {
    if (this.disposed) return;
    this.version++;
    this.releaseGpu();
    if (this.isRetired) {
      // The next renderer starts with a new device.
      this.dispose();
      return;
    }
    this.isLost = true;
    this.diagnostics = { ...this.diagnostics, initialized: false };
    void this.restart(info);
  }

  private async applyClientViews(): Promise<void> {
    await this.interactive;
    // Only the latest view matters when they come faster than pictures.
    while (!this.disposed && this.requested !== null) {
      const { requested } = this;
      const { buffers: next, selected } = requested;
      const { gpu } = this;
      const before = gpu?.pages.uploadBytes ?? 0;
      const isSame = hasSameLines(this.buffers, next);
      const isSelected = selected === undefined || hasSameRows(this.marked[2], selected);
      this.buffers = next;
      gpu?.pages.update(next);
      if (!isSelected) this.marked[2] = selected;
      if (!isSame) this.updateRows();
      else {
        if (!isSelected) this.markLayer(2);
        gpu?.field.setAxes(next, this.viewports);
      }
      this.diagnostics = { ...this.diagnostics, styleMode: styleModeOf(next) };
      gpu?.loop.refresh();
      // The next rows of a stream can come before the picture is exact.
      if (this.isStream) await gpu?.pages.loading;
      else {
        // A newer view waits for the first picture of this one, and not until all rows are counted.
        await this.settlePicture(true);
        if (this.requested === requested) await Promise.race([this.settle(), new Promise<void>((resolve) => { this.interrupt = resolve; })]);
        this.interrupt = null;
      }
      this.clientViewUploadBytes = (gpu?.pages.uploadBytes ?? 0) - before;
      if (this.requested === requested) return;
    }
  }

  /** What depends on the number of rows, also on those that a stream has announced. */
  private updateRowCount(): void {
    const { buffers: { axisCount, recordCount }, options, setupMetrics } = this;
    const capacity = capacityOf(this.buffers);
    const renderMode = resolveParallelRenderMode(capacity, axisCount, options);
    this.diagnostics = {
      ...this.diagnostics,
      directRecordCount: resolveParallelDirectRecordCount(recordCount, axisCount, options.directSegmentLimit),
      hoverSearchRecordCount: recordCount, renderMode,
      representativeRecordCount: resolveParallelRepresentativeRecordCount(capacity, options.representativeRecordLimit),
    };
    setupMetrics.lineAlpha = renderMode === 'direct' ? PARALLEL_DIRECT_LINE_ALPHA : PARALLEL_DENSITY_BASE_ALPHA;
    setupMetrics.segmentCount = Math.max(0, axisCount - 1) * recordCount;
    setupMetrics.vertexCount = setupMetrics.segmentCount * 2;
    this.gpu?.field.setBins(renderMode === 'direct' ? undefined : this.binResolution);
  }

  private updateRows(): void {
    const { buffers } = this;
    this.setRows(0, {
      buffers, count: countVisibleRows(buffers), styled: buffers.styleBuffers !== undefined, version: 0,
    });
    for (const layer of [1, 2]) if (this.marked[layer] !== null || this.previewed !== null) this.markLayer(layer, false, true);
    this.gpu?.field.setAxes(buffers, this.viewports);
  }

  private setMarkedRows(layer: number, marked: MarkedRows): void {
    const previous = this.marked[layer]!;
    if (!hasSameRows(previous, marked)) {
      this.marked[layer] = marked;
      if (layer === 1 || this.previewed === null) this.markLayer(layer, continues(marked, previous));
    }
    this.gpu?.loop.refresh();
  }

  /** `isLonger` says that a stream has only added rows, and `isNew` that they belong to other data. */
  private markLayer(layer: number, isLonger = false, isNew = false): void {
    const { buffers: { activeMask }, filters: { [layer]: filter }, rows: { [layer]: previous } } = this;
    this.filters[layer] = activeMask;
    const marked = this.marked[layer];
    const brushes = layer === 2 ? this.previewed ?? marked?.brushes : undefined;
    const rows = brushes !== undefined ? this.createBrushedLayer(brushes) : marked == null ? null : createMarkedLayer(this.buffers, marked);
    // The end of a drag changes nothing.
    if (brushes !== undefined && rows?.brushes !== undefined && this.showsBrushes(brushes)) return;
    if (!isNew && hasSameMarks(previous!, rows)) return;
    if (isLonger) markLongerLayer(rows, previous!, activeMask, filter);
    this.setRows(layer, rows && { ...rows, version: 0 });
  }

  private createBrushedLayer(brushes: ParallelBrushIntervals): Omit<LineRows, 'version'> | null {
    const { buffers } = this;
    // No brush marks no rows.
    if (normalizeParallelBrushIntervals(brushes, buffers.axisOrder).length === 0) return null;
    if (buffers.recordCount < GPU_BRUSH_ROWS) return createMarkedLayer(buffers, getMarkedRows(selectParallelRecordIdsByBrushes(buffers, brushes)));
    return { brushes, buffers, count: this.rows[0]!.count, styled: false };
  }

  private showsBrushes(brushes: ParallelBrushIntervals): boolean {
    const { buffers, rows: [, , shown] } = this;
    const key = (intervals: ParallelBrushIntervals) => JSON.stringify(normalizeParallelBrushIntervals(intervals, buffers.axisOrder));
    return shown?.brushes !== undefined && shown.buffers === buffers && key(shown.brushes) === key(brushes);
  }

  private setRows(layer: number, rows: LineRows | null): void {
    this.rows[layer] = rows === null ? null : { ...rows, grows: this.isStream, layer, version: ++this.rowsVersion };
    this.gpu?.field.setLayer(layer, this.rows[layer]!);
  }

  private updateBrushState(): void {
    this.brushActive = normalizeParallelBrushIntervals(this.previewed ?? this.brushIntervals, this.buffers.axisOrder).length > 0;
  }

  /** Whether 16 bits per value place each line within half a pixel. */
  private inspectsOnGpu({ axisPosition, maxDistancePx, plotHeightPx, plotWidthPx }: ParallelInspectionQuery): boolean {
    const { buffers, gpu, viewports } = this;
    if (gpu === null || !gpu.pages.ready || gpu.pages.clamped || buffers.recordCount < GPU_HOVER_ROWS || !gpu.images.fitsRows(buffers.recordCount)) return false;
    const { count, start } = resolveParallelWebgpuHoverPairRange(buffers.axisCount, axisPosition, maxDistancePx, plotWidthPx);
    return buffers.axisOrder.slice(start, start + count + 1).every((axis) => {
      const viewport = viewports[axis];
      const domain = buffers.domainsByAxis[axis]!;
      const steps = gpu.pages.column(axis).exact ? FLOAT_STEPS : PARALLEL_DENSITY_VALUE_STEPS;
      return viewport == null || domain.span <= 0 ||
        steps * (viewport.max - viewport.min) / domain.span >= HOVER_STEPS * plotHeightPx;
    });
  }

  private async inspectOnGpu(gpu: Gpu, query: ParallelInspectionQuery, version: number): Promise<ParallelNearestRecordResult | null> {
    const { buffers, viewports } = this;
    if (buffers.axisCount < 2 || query.plotWidthPx <= 0 || query.plotHeightPx <= 0) return null;
    const pairRange = resolveParallelWebgpuHoverPairRange(buffers.axisCount, query.axisPosition, query.maxDistancePx, query.plotWidthPx);
    this.writeAxes(gpu);
    const hit = await gpu.inspection.find(
      gpu.pages.pages, gpu.images.rowMask(this.rows[0]!), buffers.recordCount, buffers.axisCount, query, pairRange, this.canvas);
    if (hit === null || this.version !== version) return null;
    const geometry = resolveParallelWebgpuInspectionGeometry(buffers, hit.sourceIndex, query, viewports, pairRange);
    if (geometry === null || geometry.distancePx > query.maxDistancePx) return null;
    this.hits.set(hit.rows, { gpu, preparedVersion: hit.preparedVersion, version });
    return addInspectedRows({
      ...createParallelWebgpuInspectionResult(buffers, hit.sourceIndex, geometry.pair, query.axisPosition, geometry.distancePx, viewports),
      hitRadiusPx: query.maxDistancePx,
    }, hit.rows);
  }

  private writeAxes({ axes, context, pages }: Gpu): void {
    const { axisOrder, domainsByAxis } = this.buffers;
    const data = new ArrayBuffer(axes.size);
    axisOrder.forEach((axis, index) => {
      const domain = domainsByAxis[axis]!;
      const viewport = this.viewports[axis];
      const share = (value: number) => (value - domain.min) / domain.span;
      // Rows of a constant axis are stored as 0.5; the full range centers them.
      const range = viewport != null && domain.span > 0 ? [share(viewport.min), share(viewport.max)] : [0, 1];
      const { before, bits, exact, first, step } = pages.column(axis);
      const steps = domain.span > 0 ? [step / domain.span, (first - domain.min) / domain.span] : [0, 0.5];
      new Float32Array(data).set([...range, ...steps], index * AXIS_CONFIG_WORDS);
      new Uint32Array(data).set([before, bits, exact ? 65_536 : 65_535], index * AXIS_CONFIG_WORDS + 4);
    });
    context.device.queue.writeBuffer(axes, 0, data);
  }

  private reportDraw(drawCallCount: number, redrawMs: number): void {
    this.diagnostics = { ...this.diagnostics, lastRenderMs: redrawMs };
    if (this.options.onMetrics === undefined) return;
    const { binCount, binResolution, directRecordCount, residentBytes, uploadBytes } = this.getDiagnostics();
    this.options.onMetrics({
      aggregationResolution: binResolution, densityBinCount: binCount, directRecordCount, drawCallCount,
      rendererKind: 'webgpu-parallel-density', rendererRedrawMs: redrawMs, rendererState: 'ready',
      webgpuResidentBytes: residentBytes, webgpuUploadBytes: uploadBytes,
    });
  }

  private isVisible(): boolean {
    const { height, width } = this.canvas.getBoundingClientRect();
    return width > 0 && height > 0;
  }

  private measure(): { height: number; width: number } {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = globalThis.devicePixelRatio || 1;
    return { height: Math.max(1, Math.floor(rect.height * dpr)), width: Math.max(1, Math.floor(rect.width * dpr)) };
  }
}

/** Compatibility helper for callers estimating a viewport population; zoom no longer resamples. */
export function calculateParallelWebgpuRefinementStride(
  buffers: Pick<ParallelBuffers, 'axisOrder' | 'domainsByAxis' | 'recordCount'>,
  axisViewports: ParallelAxisViewports,
  requestedLimit: number,
): number {
  const limit = Math.max(1, Math.floor(requestedLimit));
  let estimatedFraction = 1;
  for (const axis of buffers.axisOrder) {
    const viewport = axisViewports[axis];
    const domain = buffers.domainsByAxis[axis];
    if (viewport == null || domain === undefined) continue;
    if (domain.span <= 0) {
      estimatedFraction *=
        viewport.min <= domain.min && viewport.max >= domain.max ? 1 : 0;
      continue;
    }
    const overlap = Math.max(
      0,
      Math.min(domain.max, viewport.max) - Math.max(domain.min, viewport.min),
    );
    estimatedFraction *= Math.min(1, overlap / domain.span);
  }
  const estimatedQualifiedCount = buffers.recordCount * estimatedFraction;
  const safetyBudget = Math.max(1, Math.floor(limit * 0.9));
  return Math.max(1, Math.ceil(estimatedQualifiedCount / safetyBudget));
}

function capacityOf({ recordCount, webgpuPackedData }: ParallelBuffers): number {
  return Math.max(recordCount, webgpuPackedData?.streamingCapacity ?? 0);
}

function styleModeOf({ styleBuffers }: ParallelBuffers): ParallelWebgpuDiagnostics['styleMode'] {
  return styleBuffers === undefined ? 'uniform' : 'continuous-aggregate-plus-representatives';
}

function normalizeOpacityScale(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, value) : 1;
}
