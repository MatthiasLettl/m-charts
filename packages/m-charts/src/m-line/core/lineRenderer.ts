import { extendWithRows } from '../../client-data-view/core/rowList.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import type { XyControllerOptions, XyRendererAppendOptions, XyRendererLike } from '../../xy-plot/engine/types.js';
import { POINTS_PER_COLUMN } from './linePicture.js';
import { resolveLineSpec } from './spec.js';
import { DEFAULT_LINE_THEME, LineScene, type LineFrame, type LineSceneOptions } from './lineScene.js';
import type {
  LineColor, LineColumns, LineHoverEvent, LineLegendItem, LineLooks, LineMetricsEvent, LinePlotSpec, LineTheme, LineViewport,
} from './types.js';

/** A gesture ends when the viewport stays the same for this long. */
const GESTURE_END_MS = 160;
/** A steady stream still shows new rows this often, and more often when that takes a small part of the time. */
const STREAM_PREVIEW_MS = 150;
const STREAM_PREVIEW_SHARE = 0.1;
/** Share of a frame for preparing lines, so that gestures, streams and the page stay smooth. */
const MOVING_BUDGET = 0.6;
/** Nobody sees a frame less when nothing moves. */
const RESTING_BUDGET_MS = 14;
/** Changes that follow each other this quickly are a movement too, such as those of a slider. */
const CHANGE_END_MS = 160;
/** A GPU that takes longer for a frame of a gesture gets fewer of the lines behind the others. */
const SLOW_FRAME_MS = 24;
const MIN_DRAW_SHARE = 0.05;
/** Leaving out more saves next to nothing, but would cut off the lines of a chart that only has a few. */
const MIN_DRAWN_LINES = 8;
/** How often to ask whether the GPU is done with a frame of a gesture. */
const GPU_CHECK_MS = 4;
/** Without anything to show, more lines at once are better than more frames. */
const FIRST_BUDGET_MS = 30;

/** Frames that the GPU may still have to draw when the next one starts. */
const MAX_PENDING_FRAMES = 2;

export interface LineRendererOptions extends LineLooks,
  Pick<XyControllerOptions, 'focusedPlotId' | 'hoverSourceIndex' | 'navigatorCssPx' | 'onMetrics' | 'onViewportRender' | 'selectedSourceIndices'> {
  readonly canvas: HTMLCanvasElement;
  readonly columns: LineColumns;
  readonly spec: LinePlotSpec;
  readonly viewport: LineViewport;
}

export interface LineDrawMetrics {
  readonly drawCalls: number;
  readonly gpuDurationMs?: number;
  readonly gpuTimerSupported?: boolean;
  readonly uploadBytes: number;
}

export interface DrawnFrame extends LineFrame {
  readonly background: LineColor;
  readonly size: string;
  readonly versions: readonly number[];
}

/** Fewer points are drawn again as quickly as a picture of them. */
const MIN_KEPT_POINTS = 50_000;

/** @internal Whether it is worth keeping a picture of these lines while only the pointer moves. */
export const isWorthKeeping = (draws: LineFrame['draws']): boolean => draws.reduce((sum, { count }) => sum + count, 0) >= MIN_KEPT_POINTS;

/** @internal Whether a frame shows the same behind the hovered points. */
export function isSameLines({ background, draws, size, versions }: DrawnFrame, last: DrawnFrame | null): boolean {
  return last !== null && last.background === background && last.size === size && last.draws.length === draws.length && draws.every((draw, index) => {
    const { baselinePx, count, points, scissor, transform } = last.draws[index]!;
    return points === draw.points && count === draw.count && last.versions[index] === versions[index] && baselinePx === draw.baselinePx &&
      scissor.x === draw.scissor.x && scissor.width === draw.scissor.width && scissor.y === draw.scissor.y && scissor.height === draw.scissor.height &&
      transform.x === draw.transform.x && transform.y === draw.transform.y &&
      transform.scaleX === draw.transform.scaleX && transform.scaleY === draw.transform.scaleY;
  });
}

/** What a renderer has to know about a frame. */
export interface LineDrawTask {
  /** Only the hover has changed. */
  readonly hasSameLines: boolean;
  /** The frame has to be complete, however long it takes. */
  readonly isAll: boolean;
  /** A better one follows. */
  readonly isCoarse: boolean;
  /** The next one comes soon. */
  readonly isMoving: boolean;
}

/** What both renderers do around a draw call: options, size, scheduling and metrics. */
export abstract class LineRenderer implements XyRendererLike {
  protected readonly canvas: HTMLCanvasElement;
  protected isDisposed = false;
  protected theme: Required<LineTheme>;
  /** Of the last frame, with those that it left out. */
  private allPoints = 0;
  private animationFrame = 0;
  private appendedAt = -Infinity;
  private changedAt = -Infinity;
  private drawShare = 1;
  /** How long the last frame took, and when it was done. */
  private drawMs = 0;
  private finishedAt = 0;
  private drawnAt = 0;
  private gestureTimer: ReturnType<typeof setTimeout> | undefined;
  /** Since when the GPU is done with the frame before, and when it last was not done yet. */
  private gpuFreeAt = 0;
  private gpuBusyAt = 0;
  private gpuMs: number | undefined;
  private gpuCheck: ReturnType<typeof setTimeout> | undefined;
  private hasGpuTimer = false;
  private hasSize = false;
  private heightPx = 0;
  /** The last change came soon after the one before. */
  private isChanging = false;
  private isGesture = false;
  private lastFrame: DrawnFrame | null = null;
  private lastFrameAt = 0;
  /** When frames last got fewer lines. */
  private sharedAt = 0;
  /** Shortest time between two frames, which is the one of the display. */
  private frameMs = 1000 / 60;
  private prepareMs = 0;
  /** Something has changed since the last frame. */
  private needsDraw = false;
  /** When the frames were drawn that the GPU may not have finished. */
  private readonly pendingSince: number[] = [];
  private onMetrics: LineRendererOptions['onMetrics'];
  private onViewportRender: LineRendererOptions['onViewportRender'];
  protected readonly scene: LineScene;
  /** Only without a GPU. Its frames never take long, but some need more of them. */
  protected steps: { readonly isWorking: boolean } | null = null;
  private streamTimer: ReturnType<typeof setTimeout> | undefined;
  private viewport: LineViewport;
  /** The size that the canvas gets with the next picture. */
  private widthPx = 0;

  protected constructor({ canvas, onMetrics, onViewportRender, spec, ...options }: LineRendererOptions) {
    this.canvas = canvas;
    this.onMetrics = onMetrics;
    this.onViewportRender = onViewportRender;
    this.theme = { ...DEFAULT_LINE_THEME, ...options.theme };
    this.viewport = options.viewport;
    this.scene = new LineScene({ ...options, spec: resolveLineSpec(spec) }, () => { this.scheduleDraw(); });
  }

  /** Draws and returns null when the renderer is not ready. */
  protected abstract drawFrame(frame: DrawnFrame, task: LineDrawTask): LineDrawMetrics | null;
  protected abstract release(): void;
  /** Frames that the GPU has not finished. */
  protected abstract countPendingFrames(): number;
  /** Whether another frame would only show up later. */
  private isGpuBehind(): boolean {
    this.watchGpu();
    return this.pendingSince.length >= MAX_PENDING_FRAMES;
  }

  update(options: Partial<LineRendererOptions> | Partial<XyControllerOptions>): void {
    if (this.isDisposed) return;
    const now = performance.now();
    this.isChanging = now - this.changedAt < CHANGE_END_MS;
    this.changedAt = now;
    const { onMetrics, onViewportRender, spec, theme, viewport } = options as Partial<LineRendererOptions>;
    this.onMetrics = onMetrics ?? this.onMetrics;
    this.onViewportRender = onViewportRender ?? this.onViewportRender;
    if (theme !== undefined) this.theme = { ...DEFAULT_LINE_THEME, ...theme };
    this.viewport = viewport ?? this.viewport;
    this.scene.update(extendWithRows(options, spec === undefined ? {} : { spec: resolveLineSpec(spec) }) as Partial<LineSceneOptions>);
    this.scheduleDraw();
  }

  /** The next frames after a gesture show every detail. */
  updateViewport(viewport: LineViewport, { phase }: { readonly phase: 'commit' | 'preview' }): void {
    this.isGesture = phase === 'preview';
    if (this.isGesture) this.waitForGestureEnd();
    else clearTimeout(this.gestureTimer);
    this.update({ viewport });
  }

  private waitForGestureEnd(): void {
    clearTimeout(this.gestureTimer);
    this.gestureTimer = setTimeout(() => {
      // A slow GPU also delays the next movement.
      if (this.isGpuBehind()) {
        this.waitForGestureEnd();
        return;
      }
      this.isGesture = false;
      if (this.isIncomplete || this.drawShare < 1) this.scheduleDraw();
    }, GESTURE_END_MS);
  }

  resize(widthCssPx: number, heightCssPx: number, devicePixelRatio: number): void {
    if (this.isDisposed) return;
    const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
    this.hasSize = widthCssPx > 0 && heightCssPx > 0;
    this.widthPx = this.hasSize ? Math.max(1, Math.floor(widthCssPx * ratio)) : 0;
    this.heightPx = this.hasSize ? Math.max(1, Math.floor(heightCssPx * ratio)) : 0;
    // A canvas that changes its size is empty, so it keeps its picture until the next one.
    if (!this.hasSize || this.lastFrame === null) this.sizeCanvas();
    this.scene.resize(widthCssPx, heightCssPx, this.widthPx);
    this.scheduleDraw();
  }

  private sizeCanvas(): void {
    if (this.canvas.width !== this.widthPx) this.canvas.width = this.widthPx;
    if (this.canvas.height !== this.heightPx) this.canvas.height = this.heightPx;
  }

  /** @internal Rows of a stream. The rows before `startPoint` stay as they are. */
  appendData({ clientView, columns, startPoint }: XyRendererAppendOptions): void {
    if (this.isDisposed) return;
    if (startPoint !== this.scene.rowCount || columns.x.length < startPoint) {
      throw new Error(`Streamed line append starts at ${startPoint}; expected ${this.scene.rowCount}.`);
    }
    // The rows so far can have other positions, for example after the difference to a row that is new.
    if (clientView === undefined || continues(columns, this.scene.columns)) this.scene.append(columns);
    else this.scene.update({ columns });
    this.appendedAt = performance.now();
    // Preparing a frame for every batch would slow down a fast stream.
    this.streamTimer ??= setTimeout(() => {
      this.streamTimer = undefined;
      this.scheduleDraw();
    }, Math.min(STREAM_PREVIEW_MS, this.prepareMs / STREAM_PREVIEW_SHARE));
  }

  /** @internal */
  finishDataAppend(): void {
    this.scheduleDraw();
  }

  /** Draws everything at once, however long it takes. Only the first picture of a large table gets its details with the next frames. */
  render(): void {
    this.draw(this.lastFrame === null && this.scene.isLarge ? performance.now() + FIRST_BUDGET_MS : Infinity);
    if (this.hasSize && this.isIncomplete) this.scheduleFrame();
  }

  /** @internal */
  getLines(): LineLegendItem[] {
    return this.scene.getLines();
  }

  /** @internal */
  lookup(request: Parameters<LineScene['lookup']>[0]): LineHoverEvent | null {
    return this.hasSize ? this.scene.lookup(request) : null;
  }

  /** @internal */
  waitForRows(): Promise<void> | null {
    return this.scene.waitForRows();
  }

  /** @internal */
  getRowHover(row: number, plotId: string): LineHoverEvent | null {
    return this.hasSize ? this.scene.getRowHover(row, plotId) : null;
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    if (this.animationFrame !== 0) cancelAnimationFrame(this.animationFrame);
    clearTimeout(this.gestureTimer);
    clearTimeout(this.gpuCheck);
    clearTimeout(this.streamTimer);
    this.scene.dispose();
    this.release();
    this.emitMetrics({ phase: 'dispose' });
  }

  protected emitMetrics(metrics: Omit<LineMetricsEvent, 'at'>): void {
    this.onMetrics?.({ at: performance.now(), ...metrics });
  }

  protected scheduleDraw(): void {
    this.needsDraw = true;
    this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (this.animationFrame !== 0 || this.isDisposed) return;
    this.animationFrame = requestAnimationFrame((frameAt) => {
      this.animationFrame = 0;
      this.frameMs = Math.max(4, Math.min(this.frameMs, frameAt - this.lastFrameAt));
      this.lastFrameAt = frameAt;
      if (!this.hasSize) return;
      const startedAt = performance.now();
      const isMoving = this.isGesture || startedAt - this.appendedAt < 2 * STREAM_PREVIEW_MS;
      const isBusy = isMoving || (this.isChanging && startedAt - this.changedAt < CHANGE_END_MS);
      const deadline = startedAt + (this.lastFrame === null ? FIRST_BUDGET_MS : isBusy ? MOVING_BUDGET * this.frameMs : RESTING_BUDGET_MS);
      const isGpuBehind = this.isGpuBehind();
      this.setDrawShare(frameAt, isGpuBehind);
      const { steps } = this;
      if (this.needsDraw || this.isIncomplete) {
        // Another frame would only show up later, but it can be prepared. A better picture may take as long as the last one,
        // and waits until the GPU is done with that.
        if (steps === null && (isGpuBehind || (!this.needsDraw && (this.pendingSince.length > 0 || startedAt - this.finishedAt < this.drawMs)))) {
          this.scene.getFrame(deadline, this.isGesture);
          this.needsDraw ||= isGpuBehind || !this.scene.isCoarse;
        } else {
          this.drawnAt = frameAt;
          this.draw(deadline, isMoving);
        }
      }
      const isReady = !this.needsDraw && !this.isIncomplete;
      // The rest of the time goes to what the next frames may show.
      if (!isReady || !this.scene.prepareMargins(deadline)) this.scheduleFrame();
    });
  }

  /** Finds how long the GPU takes for the frames of a gesture. Not every browser knows it, but all of them whether it is done. */
  private watchGpu(): void {
    const now = performance.now();
    const pendingCount = this.countPendingFrames();
    while (this.pendingSince.length > pendingCount) {
      const startedAt = Math.max(this.gpuFreeAt, this.pendingSince.shift()!);
      // It was surely busy until the check before, also when the page had no time for this one.
      if (!this.hasGpuTimer && startedAt > this.sharedAt) this.gpuMs = Math.max(this.gpuMs ?? 0, this.gpuBusyAt - startedAt);
      this.gpuFreeAt = now;
    }
    if (pendingCount === 0) return;
    this.gpuBusyAt = now;
    clearTimeout(this.gpuCheck);
    if (this.isGesture && !this.hasGpuTimer) this.gpuCheck = setTimeout(() => { this.watchGpu(); }, GPU_CHECK_MS);
  }

  /** Drops lines quickly and brings them back slowly. */
  private setDrawShare(frameAt: number, isGpuBehind: boolean): void {
    const frameMs = frameAt - this.drawnAt;
    const { drawShare, gpuMs = 0 } = this;
    const minShare = Math.min(drawShare, Math.max(MIN_DRAW_SHARE, MIN_DRAWN_LINES * POINTS_PER_COLUMN * this.widthPx / this.allPoints));
    this.gpuMs = undefined;
    if (!this.isGesture || this.steps !== null) this.drawShare = 1;
    else if (gpuMs > SLOW_FRAME_MS) this.drawShare = Math.max(minShare, drawShare * Math.max(0.3, SLOW_FRAME_MS * 0.75 / gpuMs));
    else if (isGpuBehind && frameMs > SLOW_FRAME_MS) this.drawShare = Math.max(minShare, drawShare * 0.8);
    else if (!isGpuBehind && frameMs < SLOW_FRAME_MS * 0.75) this.drawShare = Math.min(1, drawShare * 1.02);
    // Frames from before still take as long as they did.
    if (this.drawShare < drawShare) this.sharedAt = performance.now();
    this.scene.setDrawShare(this.drawShare);
  }

  /** Whether better frames follow. */
  private get isIncomplete(): boolean {
    return this.scene.isCoarse || this.steps?.isWorking === true;
  }

  private draw(deadline: number, isMoving = false): void {
    if (this.isDisposed || !this.hasSize) return;
    const startedAt = performance.now();
    const { viewport } = this;
    const frame = this.scene.getFrame(deadline, this.isGesture, isMoving && !this.isGesture);
    const prepareMs = performance.now() - startedAt;
    this.prepareMs = prepareMs;
    const { lastFrame, theme: { backgroundColor: background } } = this;
    const drawn: DrawnFrame = {
      ...frame, background, size: `${this.widthPx} ${this.heightPx}`, versions: frame.draws.map(({ points }) => points.version),
    };
    const hasSameLines = isSameLines(drawn, lastFrame);
    const isAll = deadline === Infinity;
    // The old picture stays until the new one is ready.
    if (!this.needsDraw && !isAll && this.steps?.isWorking !== true && hasSameLines && lastFrame?.hoverDraws === frame.hoverDraws) return;
    this.sizeCanvas();
    const metrics = this.drawFrame(drawn, { hasSameLines, isAll, isCoarse: this.scene.isCoarse, isMoving });
    if (metrics === null) return;
    if (metrics.gpuDurationMs !== undefined) {
      this.gpuMs = metrics.gpuDurationMs;
      this.hasGpuTimer = true;
    }
    this.pendingSince.push(performance.now());
    if (this.isGesture) this.watchGpu();
    this.lastFrame = drawn;
    this.allPoints = this.scene.pointCount / this.drawShare;
    this.needsDraw = false;
    this.finishedAt = performance.now();
    this.drawMs = this.finishedAt - startedAt;
    // The page could not hear about the next movement meanwhile.
    if (this.isGesture && this.drawMs > SLOW_FRAME_MS) this.waitForGestureEnd();
    this.emitMetrics({
      ...metrics,
      detail: JSON.stringify({ coarse: this.isIncomplete, drawnPoints: this.scene.pointCount, prepareMs }),
      durationMs: this.drawMs,
      phase: 'render',
      pointCount: this.scene.rowCount,
    });
    this.onViewportRender?.(viewport);
  }
}
