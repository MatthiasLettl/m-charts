import { yieldToPage } from '../../plot-engine/core/rowWork.js';
import type { XyRendererAppendOptions, XyRendererLike } from '../../xy-plot/engine/types.js';
import { visitParts, type MapRowValues } from './buffers.js';
import type { MapCameraState } from './camera.js';
import { PointImages, type PointImageBackend, type PointImageStep } from './pointImages.js';
import { MapScene, type MapFrame, type MapImage, type MapPart, type MapSceneOptions } from './scene.js';
import { resolveMapSpec } from './spec.js';
import type { MapColumns, MapLooks, MapMetricsEvent, MapPlotSpec } from './types.js';

/** A gesture ends when the view stays the same for this long. */
const GESTURE_END_MS = 160;
/** A steady stream still shows new rows this often. */
const STREAM_PREVIEW_MS = 150;
/** Between the last frame and work for the next ones. */
const IDLE_MS = 120;
/** Between two parts of this work there is time for input and frames. */
const PREPARE_MS = 5;
/** The same for the order of the rows, which the image waits for. */
const ORDER_MS = 8;
const GESTURE_ORDER_MS = 4;
/** @internal Frames that the GPU may still have to draw when the next one starts. */
export const MAX_PENDING_FRAMES = 2;

export interface MapRendererOptions extends MapLooks {
  readonly camera: MapCameraState;
  readonly canvas: HTMLCanvasElement;
  readonly columns: MapColumns;
  readonly hoverSourceIndex?: number | null;
  readonly onMetrics?: (metrics: MapMetricsEvent) => void;
  /** After every frame. */
  readonly onRender?: () => void;
  readonly selectedSourceIndices?: Uint32Array;
  readonly spec: MapPlotSpec;
}

export interface MapDrawMetrics {
  readonly drawCalls: number;
  readonly gpuDurationMs?: number;
  readonly gpuTimerSupported?: boolean;
  readonly uploadBytes: number;
}

/** What both renderers do around a draw call: options, size, scheduling and metrics. */
export abstract class MapRenderer implements PointImageBackend, Pick<XyRendererLike, 'dispose' | 'render' | 'resize'> {
  /** @internal */
  readonly scene: MapScene;
  protected readonly canvas: HTMLCanvasElement;
  protected isDisposed = false;
  private animationFrame = 0;
  private gestureTimer: ReturnType<typeof setTimeout> | undefined;
  private hasSize = false;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly images = new PointImages(this, () => this.scheduleDraw());
  private isGesture = false;
  private isOrdering = false;
  private onMetrics: MapRendererOptions['onMetrics'];
  private onRender: MapRendererOptions['onRender'];
  private streamTimer: ReturnType<typeof setTimeout> | undefined;

  protected constructor({ camera, canvas, onMetrics, onRender, spec, ...options }: MapRendererOptions) {
    this.canvas = canvas;
    this.onMetrics = onMetrics;
    this.onRender = onRender;
    this.scene = new MapScene({ ...options, spec: resolveMapSpec(spec) }, camera);
  }

  /** Whether there is a GPU to draw with. */
  protected abstract canDraw(): boolean;
  /** Draws and returns null when the renderer is not ready. */
  protected abstract drawFrame(frame: MapFrame): MapDrawMetrics | null;
  protected abstract release(): void;
  /** @internal Brings a part of the rows to the GPU before a frame needs it, see `PART_ROWS`. */
  abstract uploadRows(source: MapRowValues, part: number): void;
  /** @internal See `PointImageBackend`. */
  abstract beginImage(frame: MapFrame, options: { readonly levelCount: number; readonly maxReachPx: number }): void;
  /** @internal */
  abstract drawImageStep(frame: MapFrame, step: PointImageStep): void;
  /** @internal */
  abstract endImage(): MapImage;
  /** @internal */
  abstract releaseImageWork(): void;
  /** @internal */
  abstract waitForGpu(): Promise<unknown>;
  /** Whether the GPU still has frames to draw. Another one would only show up later. */
  protected isGpuBehind(): boolean {
    return false;
  }

  update(options: Partial<Omit<MapSceneOptions, 'spec'>> & Pick<Partial<MapRendererOptions>, 'spec'>): void {
    if (this.isDisposed) return;
    const { spec, ...changes } = options as Partial<MapRendererOptions>;
    this.scene.update({ ...changes, ...(spec && { spec: resolveMapSpec(spec) }) } as Partial<MapSceneOptions>);
    this.scheduleDraw();
  }

  /**
   * Previews of large data can leave out details. A commit shows all of them.
   * `isImmediate` draws in this frame, together with the basemap.
   */
  setCamera(camera: MapCameraState, { isImmediate = false, isPreview }: { readonly isImmediate?: boolean; readonly isPreview: boolean }): void {
    if (this.isDisposed) return;
    this.scene.setCamera(camera);
    clearTimeout(this.gestureTimer);
    this.isGesture = isPreview;
    if (isPreview) {
      this.gestureTimer = setTimeout(() => {
        this.isGesture = false;
        if (this.scene.isCoarse) this.scheduleDraw();
      }, GESTURE_END_MS);
    }
    if (!isImmediate) {
      this.scheduleDraw();
      return;
    }
    if (this.isGpuBehind()) this.scene.reducePreview();
    this.draw(isPreview);
  }

  resize(widthCssPx: number, heightCssPx: number, devicePixelRatio: number): void {
    if (this.isDisposed) return;
    const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
    this.hasSize = widthCssPx > 0 && heightCssPx > 0;
    const width = this.hasSize ? Math.max(1, Math.round(widthCssPx * ratio)) : 0;
    const height = this.hasSize ? Math.max(1, Math.round(heightCssPx * ratio)) : 0;
    const isChanged = this.canvas.width !== width || this.canvas.height !== height;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.scene.resize(widthCssPx, heightCssPx, ratio);
    // A new size clears the canvas. Waiting for the next frame would show it empty.
    if (isChanged) this.draw(this.isGesture);
    else this.scheduleDraw();
  }

  /** @internal Rows of a stream. The rows before `startPoint` stay as they are. */
  appendData({ columns, startPoint }: Pick<XyRendererAppendOptions, 'startPoint'> & { readonly columns: MapColumns }): void {
    if (this.isDisposed) return;
    if (startPoint !== this.scene.rowCount || columns.x.length < startPoint) {
      throw new Error(`Streamed map append starts at ${startPoint}; expected ${this.scene.rowCount}.`);
    }
    this.scene.append(columns);
    // Preparing a frame for every batch would slow down a fast stream.
    this.streamTimer ??= setTimeout(() => {
      this.streamTimer = undefined;
      this.scheduleDraw();
    }, STREAM_PREVIEW_MS);
  }

  /** @internal */
  finishDataAppend(): void {
    this.scheduleDraw();
  }

  /** Draws at once, and never only a sample of the points. */
  render(): void {
    if (this.isDisposed) return;
    this.scene.finishOrders();
    this.draw(false, true);
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    if (this.animationFrame !== 0) cancelAnimationFrame(this.animationFrame);
    clearTimeout(this.gestureTimer);
    clearTimeout(this.streamTimer);
    clearTimeout(this.idleTimer);
    this.images.dispose();
    this.release();
    this.emitMetrics({ phase: 'dispose' });
  }

  protected emitMetrics(metrics: Omit<MapMetricsEvent, 'at'>): void {
    this.onMetrics?.({ at: performance.now(), ...metrics });
  }

  protected scheduleDraw(): void {
    if (this.animationFrame !== 0 || this.isDisposed) return;
    this.animationFrame = requestAnimationFrame(() => {
      this.animationFrame = 0;
      if (this.isGpuBehind()) {
        this.scene.reducePreview();
        this.scheduleDraw();
        return;
      }
      this.draw(this.isGesture);
    });
  }

  /** After the GPU was lost with everything on it. */
  protected resetImages(): void {
    this.images.reset();
  }

  protected draw(isPreview: boolean, isComplete = false): void {
    if (this.isDisposed || !this.hasSize) return;
    if (this.animationFrame !== 0) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = 0;
    }
    const startedAt = performance.now();
    const sceneFrame = this.scene.getFrame(isPreview);
    void this.prepareOrders();
    const prepareMs = performance.now() - startedAt;
    const { frame, hasSamples } = this.canDraw() ? this.images.apply(sceneFrame, { isComplete, isPreview }) : { frame: sceneFrame, hasSamples: false };
    const metrics = this.drawFrame(frame);
    if (metrics === null) return;
    this.emitMetrics({
      ...metrics,
      detail: JSON.stringify({
        coarse: hasSamples || this.scene.isCoarse,
        drawnPoints: frame.parts.flatMap((part): readonly MapPart[] => part.kind === 'image' ? part.parts : [part])
          .reduce((sum, part) => sum + (part.kind === 'point' ? countRows(part.runs) : part.count), 0),
        prepareMs,
      }),
      durationMs: performance.now() - startedAt,
      phase: 'render',
      pointCount: this.scene.rowCount,
    });
    clearTimeout(this.idleTimer);
    if (!isPreview && this.streamTimer === undefined) this.prepareLater();
    this.onRender?.();
  }

  /** Large tables show a sample until their order is ready. The page can work in between. */
  private async prepareOrders(): Promise<void> {
    if (this.isOrdering || this.scene.areOrdersSettled()) return;
    this.isOrdering = true;
    do await yieldToPage();
    while (!this.isDisposed && !this.scene.prepareOrders(this.isGesture ? GESTURE_ORDER_MS : ORDER_MS));
    if (!this.isDisposed) await this.uploadFrame(this.scene.getFrame(this.isGesture));
    this.isOrdering = false;
    this.scheduleDraw();
  }

  /** All rows of a frame at once would take longer than the time between two frames. */
  private async uploadFrame({ parts }: { readonly parts: readonly MapPart[] }): Promise<void> {
    let endsAt = performance.now() + GESTURE_ORDER_MS;
    for (const part of parts) {
      if (part.kind === 'stroke') continue;
      const indices = new Set<number>();
      visitParts(part.runs, (index) => indices.add(index));
      for (const index of indices) {
        for (const values of [part.positions, part.looks, part.altitudes]) {
          if (values !== null && 'write' in values) this.uploadRows(values, index);
        }
        if (performance.now() < endsAt) continue;
        await yieldToPage();
        if (this.isDisposed) return;
        endsAt = performance.now() + GESTURE_ORDER_MS;
      }
    }
  }

  private prepareLater(delayMs = IDLE_MS): void {
    this.idleTimer = setTimeout(() => {
      if (this.isDisposed || this.isGesture || this.streamTimer !== undefined || !this.scene.prepareLevel(PREPARE_MS)) return;
      // The frame waited for this scale, and the one that follows goes on with the next scale.
      if (this.scene.isCoarse && this.scene.isScaleReady()) this.scheduleDraw();
      else this.prepareLater(0);
    }, delayMs);
  }
}

function countRows(runs: readonly number[]): number {
  let count = 0;
  for (let index = 1; index < runs.length; index += 2) count += runs[index]!;
  return count;
}
