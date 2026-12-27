import type { Rows } from '../../client-data-view/core/rowList.js';
import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { createFramePace, nextFrame } from '../../plot-engine/core/rowWork.js';
import type { XyRendererAppendOptions, XyRendererLike } from '../../xy-plot/engine/types.js';
import type { MapCameraState } from './camera.js';
import { MovingImages, type MovingImageBackend, type MovingImagePurpose, type MovingImageStep } from './movingImages.js';
import { PointImages, splitRuns, type PointImageBackend, type PointImageStep, type SceneFrame } from './pointImages.js';
import { MapScene, type MapFrame, type MapImage, type MapPart, type MapPointPart, type MapSceneOptions } from './scene.js';
import { resolveMapSpec } from './spec.js';
import { StrokeImages } from './strokeImages.js';
import type { MapColumns, MapLooks, MapMetricsEvent, MapPlotSpec } from './types.js';

/** A gesture ends when the view stays the same for this long. */
const GESTURE_END_MS = 160;
/** New rows show this often when there are too many of them, or when a frame takes long. */
const STREAM_PREVIEW_MS = 150;
/** Between two frames of a stream there is this many times as much time for other work as the last one took. */
const STREAM_REST = 2;
/** With so many new rows between two frames of a stream, an image of all of them would come too late. */
const RUSH_ROWS = 262_144;
/** New rows get their places between the others when a stream has paused for this long, and for as long as so many rows take. */
const JOIN_PAUSE_MS = 2_000;
const JOINED_ROWS_PER_MS = 5000;
/** Sorting rows waits so long after each part of its work while something else is more urgent. */
const ORDER_PAUSE_MS = 16;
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
  readonly selectedRows?: Rows;
  readonly spec: MapPlotSpec;
}

export interface MapDrawMetrics {
  readonly drawCalls: number;
  readonly gpuDurationMs?: number;
  readonly gpuTimerSupported?: boolean;
  readonly uploadBytes: number;
}

/** What both renderers do around a draw call: options, size, scheduling and metrics. */
export abstract class MapRenderer implements MovingImageBackend, PointImageBackend, Pick<XyRendererLike, 'dispose' | 'render' | 'resize'> {
  /** @internal */
  readonly scene: MapScene;
  protected readonly canvas: HTMLCanvasElement;
  protected isDisposed = false;
  private animationFrame = 0;
  private gestureTimer: ReturnType<typeof setTimeout> | undefined;
  /** Rows of a stream that no frame shows. */
  private hasNewRows = false;
  /** Whether images of all points are still on their way. */
  private hasSamples = false;
  private hasSize = false;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly images = new PointImages(this, () => this.scheduleDraw());
  private readonly strokeImages = new StrokeImages(this, () => this.scheduleDraw());
  private isGesture = false;
  /** Whether a stream has paused, but its paths are still in parts. */
  private isJoining = false;
  /** Whether the last frame moved an image. */
  private isMoved = false;
  private isOrdering = false;
  /** Whether a stream adds rows faster than images can follow. */
  private isRushing = false;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly moving = new MovingImages(this, () => this.prepareLater(), (share) => this.scene.reducePreview(share));
  private readonly yieldToFrame = createFramePace();
  /** Rows of a stream since its timer started. */
  private newRows = 0;
  /** From when on new rows can show at once. */
  private nextPreviewAt = 0;
  private onMetrics: MapRendererOptions['onMetrics'];
  private onRender: MapRendererOptions['onRender'];
  private streamTimer: ReturnType<typeof setTimeout> | undefined;

  protected constructor({ camera, canvas, onMetrics, onRender, spec, ...options }: MapRendererOptions) {
    this.canvas = canvas;
    this.onMetrics = onMetrics;
    this.onRender = onRender;
    this.scene = new MapScene({ ...options, spec: resolveMapSpec(spec) }, camera);
  }

  /** Without a graphics card frames have fewer marks, and the steps of an image are smaller. */
  protected useSoftware({ software }: GpuInfo): void {
    if (software !== true) return;
    for (const own of [this.scene, this.images, this.moving, this.strokeImages]) own.useSoftware();
  }

  /** Whether there is a GPU to draw with. */
  protected abstract canDraw(): boolean;
  /** Draws and returns null when the renderer is not ready. */
  protected abstract drawFrame(frame: MapFrame): MapDrawMetrics | null;
  protected abstract release(): void;
  /** @internal Brings some rows of a part to the GPU before a frame needs them, see `PART_ROWS`. */
  abstract uploadRows(source: MapPointPart, part: number, first: number, count: number): void;
  /** @internal See `PointImageBackend`. */
  prepareImage?(parts: readonly MapPointPart[]): Promise<void>;
  /** @internal */
  abstract beginImage(frame: MapFrame, options: { readonly levelCount: number; readonly maxReachPx: number }): void;
  /** @internal */
  abstract drawImageStep(frame: MapFrame, step: PointImageStep): void;
  /** @internal */
  abstract endImage(): MapImage;
  /** @internal */
  abstract releaseImageWork(): void;
  /** @internal See `MovingImageBackend`. */
  abstract beginMovingImage(frame: MapFrame, purpose: MovingImagePurpose): boolean;
  /** @internal */
  abstract drawMovingImageStep(frame: MapFrame, step: MovingImageStep, purpose: MovingImagePurpose): void;
  /** @internal */
  abstract endMovingImage(purpose: MovingImagePurpose): MapImage;
  /** @internal */
  abstract releaseMovingImageWork(purpose: MovingImagePurpose): void;
  /** @internal */
  abstract waitForGpu(): Promise<unknown>;
  /** Whether the GPU still has frames to draw. Another one would only show up later. */
  protected isGpuBehind(): boolean {
    return false;
  }

  update(options: Partial<Omit<MapSceneOptions, 'spec'>> & Pick<Partial<MapRendererOptions>, 'spec'>): void {
    if (this.isDisposed) return;
    const { spec, ...changes } = options as Partial<MapRendererOptions>;
    // The hovered row is drawn above an image.
    if (Object.keys(options).some((name) => name !== 'hoverSourceIndex')) this.moving.reset();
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
        if (this.scene.isCoarse || this.isMoved) this.scheduleDraw();
      }, GESTURE_END_MS);
    }
    if (!isImmediate) {
      this.scheduleDraw();
      return;
    }
    if (this.isGpuBehind()) this.reducePreview();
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
    if (isChanged || ratio !== this.scene.getSize().pixelRatio) this.moving.reset();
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
    this.moving.reset();
    this.scene.append(columns);
    this.hasNewRows = true;
    this.newRows += columns.x.length - startPoint;
    if (this.newRows >= RUSH_ROWS) this.isRushing = true;
    if (!this.isRushing && performance.now() >= this.nextPreviewAt) this.scheduleDraw();
    this.previewStream();
    this.isJoining = false;
    this.joinRows(JOIN_PAUSE_MS + this.scene.rowCount / JOINED_ROWS_PER_MS);
  }

  /** @internal */
  finishDataAppend(): void {
    clearTimeout(this.streamTimer);
    this.streamTimer = undefined;
    this.isRushing = false;
    this.joinRows(0);
    this.scheduleDraw();
  }

  /** Until then the rows of a stream are in front of the ones before. */
  private joinRows(delayMs: number): void {
    clearTimeout(this.joinTimer);
    this.joinTimer = setTimeout(() => {
      this.isJoining = this.scene.joinRows();
      if (this.isJoining) void this.prepareOrders();
    }, delayMs);
  }

  /** Preparing a frame for every batch would slow down a fast stream. */
  private previewStream(): void {
    this.streamTimer ??= setTimeout(() => {
      this.streamTimer = undefined;
      const wasRushing = this.isRushing;
      this.isRushing = this.newRows >= RUSH_ROWS;
      this.newRows = 0;
      // A stream that pauses gets its image without another batch.
      if (this.isRushing) this.previewStream();
      if (this.hasNewRows || wasRushing) this.scheduleDraw();
      else this.prepareLater();
    }, STREAM_PREVIEW_MS);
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
    clearTimeout(this.joinTimer);
    this.images.dispose();
    this.strokeImages.dispose();
    this.moving.dispose();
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
        this.reducePreview();
        this.scheduleDraw();
        return;
      }
      this.draw(this.isGesture);
    });
  }

  /** After the GPU was lost with everything on it. */
  protected resetImages(): void {
    this.images.reset();
    this.strokeImages.reset();
    this.moving.reset();
  }

  private reducePreview(): void {
    // The steps of the next image never hold up a frame for long.
    if (!this.isMoved) this.scene.reducePreview();
  }

  protected draw(isPreview: boolean, isComplete = false): void {
    if (this.isDisposed || !this.hasSize) return;
    if (this.animationFrame !== 0) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = 0;
    }
    const startedAt = performance.now();
    const moved = isPreview && this.canDraw() && this.streamTimer === undefined ? this.moving.getFrame(this.scene) : null;
    this.isMoved = moved !== null;
    const sceneFrame = moved ?? this.scene.getFrame(isPreview);
    void this.prepareOrders();
    const prepareMs = performance.now() - startedAt;
    let frame: MapFrame = sceneFrame;
    let hasSamples = false;
    if (moved === null && this.canDraw()) {
      const isMoving = isPreview || (this.isRushing && !isComplete);
      const points = this.images.apply(sceneFrame as SceneFrame, { isComplete, isPreview: isMoving });
      // Images of a sample would only be for a moment.
      const strokes = this.strokeImages.apply(points.frame, { isComplete, isPreview: isMoving || this.scene.isCoarse });
      ({ frame } = strokes);
      hasSamples = points.hasSamples || strokes.hasSamples;
      // The last image of a gesture has more marks than a sample.
      const last = hasSamples && !isMoving ? this.moving.getFrame(this.scene, sceneFrame.parts as readonly MapPart[]) : null;
      if (last !== null) [frame, this.isMoved] = [last, true];
    } else for (const images of [this.images, this.strokeImages]) images.stop();
    const metrics = this.drawFrame(frame);
    if (metrics === null) return;
    this.emitMetrics({
      ...metrics,
      detail: JSON.stringify({
        coarse: hasSamples || this.isMoved || this.isRushing || this.scene.isCoarse,
        drawnPoints: frame.parts.flatMap((part): readonly MapPart[] => part.kind === 'image' ? part.parts : [part])
          .reduce((sum, part) => sum + (part.kind === 'point' ? countRows(part.runs) : part.count), 0),
        prepareMs,
      }),
      durationMs: performance.now() - startedAt,
      phase: 'render',
      pointCount: this.scene.rowCount,
    });
    this.hasNewRows = false;
    this.hasSamples = hasSamples;
    this.nextPreviewAt = performance.now() + (performance.now() - startedAt) * STREAM_REST;
    if (moved === null) this.moving.measure(this.scene, isPreview);
    if (isPreview || this.streamTimer !== undefined) clearTimeout(this.idleTimer);
    else this.prepareLater();
    if (this.isJoining) this.joinRows(0);
    this.onRender?.();
  }

  /** Large tables show a sample until their order is ready. The page can work in between. */
  private async prepareOrders(): Promise<void> {
    if (this.isOrdering || this.scene.areOrdersIdle()) return;
    this.isOrdering = true;
    let isUrgent: boolean;
    do {
      // Points of a stream already show without their order.
      isUrgent = this.scene.isBehind() || (!this.isRushing && !this.images.isWorking && !this.scene.areOrdersSettled());
      // The frames of a gesture need the rest of the time.
      if (isUrgent && this.isGesture) await nextFrame();
      await (isUrgent ? this.yieldToFrame() : new Promise((resolve) => { setTimeout(resolve, ORDER_PAUSE_MS); }));
    } while (!this.isDisposed && !this.scene.prepareOrders(isUrgent && !this.isGesture ? ORDER_MS : GESTURE_ORDER_MS));
    if (!this.isDisposed) await this.uploadFrame(this.scene.getFrame(this.isGesture));
    this.isOrdering = false;
    this.scheduleDraw();
  }

  /** All rows of a frame at once would take longer than the time between two frames. */
  private async uploadFrame({ parts }: { readonly parts: readonly MapPart[] }): Promise<void> {
    let endsAt = performance.now() + GESTURE_ORDER_MS;
    for (const part of parts) {
      if (part.kind === 'stroke') continue;
      for (const [index, first, count] of splitRuns(part.runs)) {
        this.uploadRows(part, index, first, count);
        if (performance.now() < endsAt) continue;
        await this.yieldToFrame();
        if (this.isDisposed) return;
        endsAt = performance.now() + GESTURE_ORDER_MS;
      }
    }
  }

  private prepareLater(delayMs = IDLE_MS): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.isDisposed || this.isGesture || this.streamTimer !== undefined) return;
      if (this.scene.prepareLevel(PREPARE_MS) || (!this.images.isWorking && this.scene.prepareLooks(PREPARE_MS))) this.prepareLater(0);
      else if (!this.hasSamples) this.moving.prepare(this.scene);
    }, delayMs);
  }
}

function countRows(runs: readonly number[]): number {
  let count = 0;
  for (let index = 1; index < runs.length; index += 2) count += runs[index]!;
  return count;
}
