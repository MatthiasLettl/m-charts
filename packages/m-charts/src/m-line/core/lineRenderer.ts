import type { XyControllerOptions, XyRendererAppendOptions, XyRendererLike } from '../../xy-plot/engine/types.js';
import { resolveLineSpec } from './spec.js';
import { DEFAULT_LINE_THEME, LineScene, type LineFrame } from './lineScene.js';
import type {
  LineColumns, LineHoverEvent, LineLegendItem, LineLooks, LineMetricsEvent, LinePlotSpec, LineTheme, LineViewport,
} from './types.js';

/** A gesture ends when the viewport stays the same for this long. */
const GESTURE_END_MS = 160;
/** A steady stream still shows new rows this often. */
const STREAM_PREVIEW_MS = 150;

/** @internal Frames that the GPU may still have to draw when the next one starts. */
export const MAX_PENDING_FRAMES = 2;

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

/** What both renderers do around a draw call: options, size, scheduling and metrics. */
export abstract class LineRenderer implements XyRendererLike {
  protected readonly canvas: HTMLCanvasElement;
  protected isDisposed = false;
  protected theme: Required<LineTheme>;
  private animationFrame = 0;
  private gestureTimer: ReturnType<typeof setTimeout> | undefined;
  private hasSize = false;
  private isGesture = false;
  private onMetrics: LineRendererOptions['onMetrics'];
  private onViewportRender: LineRendererOptions['onViewportRender'];
  private readonly scene: LineScene;
  private streamTimer: ReturnType<typeof setTimeout> | undefined;
  private viewport: LineViewport;

  protected constructor({ canvas, onMetrics, onViewportRender, spec, ...options }: LineRendererOptions) {
    this.canvas = canvas;
    this.onMetrics = onMetrics;
    this.onViewportRender = onViewportRender;
    this.theme = { ...DEFAULT_LINE_THEME, ...options.theme };
    this.viewport = options.viewport;
    this.scene = new LineScene({ ...options, spec: resolveLineSpec(spec) });
  }

  /** Draws and returns null when the renderer is not ready. */
  protected abstract drawFrame(frame: LineFrame): LineDrawMetrics | null;
  protected abstract release(): void;
  /** Whether the GPU still has frames to draw. Another one would only show up later. */
  protected isGpuBehind(): boolean {
    return false;
  }

  update(options: Partial<LineRendererOptions> | Partial<XyControllerOptions>): void {
    if (this.isDisposed) return;
    const { onMetrics, onViewportRender, spec, ...changes } = options as Partial<LineRendererOptions>;
    this.onMetrics = onMetrics ?? this.onMetrics;
    this.onViewportRender = onViewportRender ?? this.onViewportRender;
    if (changes.theme !== undefined) this.theme = { ...DEFAULT_LINE_THEME, ...changes.theme };
    this.viewport = changes.viewport ?? this.viewport;
    this.scene.update({ ...changes, ...(spec && { spec: resolveLineSpec(spec) }) });
    this.scheduleDraw();
  }

  /** Previews of large data can leave out details. A commit shows all of them. */
  updateViewport(viewport: LineViewport, { phase }: { readonly phase: 'commit' | 'preview' }): void {
    clearTimeout(this.gestureTimer);
    this.isGesture = phase === 'preview';
    if (this.isGesture) {
      this.gestureTimer = setTimeout(() => {
        this.isGesture = false;
        if (this.scene.isCoarse) this.scheduleDraw();
      }, GESTURE_END_MS);
    }
    this.update({ viewport });
  }

  resize(widthCssPx: number, heightCssPx: number, devicePixelRatio: number): void {
    if (this.isDisposed) return;
    const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
    this.hasSize = widthCssPx > 0 && heightCssPx > 0;
    const width = this.hasSize ? Math.max(1, Math.floor(widthCssPx * ratio)) : 0;
    const height = this.hasSize ? Math.max(1, Math.floor(heightCssPx * ratio)) : 0;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.scene.resize(widthCssPx, heightCssPx, width);
    this.scheduleDraw();
  }

  /** @internal Rows of a stream. The rows before `startPoint` stay as they are. */
  appendData({ columns, startPoint }: XyRendererAppendOptions): void {
    if (this.isDisposed) return;
    if (startPoint !== this.scene.rowCount || columns.x.length < startPoint) {
      throw new Error(`Streamed line append starts at ${startPoint}; expected ${this.scene.rowCount}.`);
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

  render(): void {
    this.draw(false);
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
  getRowHover(row: number, plotId: string): LineHoverEvent | null {
    return this.hasSize ? this.scene.getRowHover(row, plotId) : null;
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    if (this.animationFrame !== 0) cancelAnimationFrame(this.animationFrame);
    clearTimeout(this.gestureTimer);
    clearTimeout(this.streamTimer);
    this.release();
    this.emitMetrics({ phase: 'dispose' });
  }

  protected emitMetrics(metrics: Omit<LineMetricsEvent, 'at'>): void {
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

  private draw(isPreview: boolean): void {
    if (this.isDisposed || !this.hasSize) return;
    const startedAt = performance.now();
    const { viewport } = this;
    const frame = this.scene.getFrame(isPreview);
    const prepareMs = performance.now() - startedAt;
    const metrics = this.drawFrame(frame);
    if (metrics === null) return;
    this.emitMetrics({
      ...metrics,
      detail: JSON.stringify({ coarse: this.scene.isCoarse, drawnPoints: frame.points.count, prepareMs }),
      durationMs: performance.now() - startedAt,
      phase: 'render',
      pointCount: this.scene.rowCount,
    });
    this.onViewportRender?.(viewport);
  }
}
