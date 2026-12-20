import type { ResolvedAggregationBackend } from '../plot-engine/core/aggregationWasm.js';

type Computation = ResolvedAggregationBackend | 'external';

export type PlotRenderer = 'auto' | 'webgpu' | 'webgl2';
export type ResolvedPlotRenderer = Exclude<PlotRenderer, 'auto'>;

export interface RendererOptions {
  /** Defaults to WebGPU with a WebGL2 startup fallback. Explicit choices are strict. */
  renderer?: PlotRenderer;
  /** Cancels pending creation. Streaming plots continue to observe it while loading. */
  signal?: AbortSignal;
}

export interface RendererInfo {
  readonly renderer: ResolvedPlotRenderer;
  readonly fallbackReason?: string;
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  /** Read after a computation, since the backend may depend on the input. */
  getDiagnostics(): { renderer: ResolvedPlotRenderer; aggregationBackend?: Computation; fallbackReason?: string };
}

interface Plot {
  commands: {
    getRenderSnapshot(): { renderState: string; renderStateMessage?: string };
    render(): unknown;
  };
  getAggregationDiagnostics?(): { backend: Computation } | undefined;
  dispose(): void;
}

interface Ready extends Pick<RendererInfo, 'interactive' | 'ready'> {
  getWebgpuDiagnostics(): { aggregationBackend?: Computation };
}

export function validateRenderer(renderer: PlotRenderer = 'auto') {
  if (renderer !== 'auto' && renderer !== 'webgpu' && renderer !== 'webgl2') {
    throw new TypeError('Expected renderer to be auto, webgpu or webgl2.');
  }
}

async function waitForStartup(plot: Ready, signal?: AbortSignal) {
  // Both readiness promises can reject on the same device error.
  const started = Promise.all([plot.interactive, plot.ready]);
  if (!signal) return started;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([started, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function checkStartup(plot: Plot) {
  // The synchronous factories expose setup failures through the engine state.
  // Parallel schedules its first draw on the next frame, including on WebGL2.
  if (plot.commands.getRenderSnapshot().renderState === 'rendering') plot.commands.render();
  const { renderState, renderStateMessage } = plot.commands.getRenderSnapshot();
  if (renderState === 'error') throw new Error(renderStateMessage ?? 'Chart renderer startup failed.');
}

/** Decide once, before the caller can attach bindings or append a second batch. */
export async function mountPlot<T extends Plot>(
  { renderer = 'auto', signal }: RendererOptions,
  webgpu: () => T & Ready,
  webgl2: () => T | Promise<T>,
): Promise<T & RendererInfo> {
  validateRenderer(renderer);
  signal?.throwIfAborted();
  let failure: unknown;
  if (renderer !== 'webgl2') {
    if (!globalThis.navigator?.gpu) {
      failure = new Error('WebGPU is unavailable in this browser.');
      if (renderer === 'webgpu') throw failure;
    } else {
      let plot: (T & Ready) | undefined;
      try {
        plot = webgpu();
        await waitForStartup(plot, signal);
        signal?.throwIfAborted();
        checkStartup(plot);
        const gpu = plot;
        return Object.assign(gpu, {
          renderer: 'webgpu' as const,
          getDiagnostics: () => ({ renderer: 'webgpu' as const, aggregationBackend: gpu.getWebgpuDiagnostics().aggregationBackend }),
        });
      } catch (error) {
        plot?.dispose();
        signal?.throwIfAborted();
        if (renderer === 'webgpu' || (error instanceof Error && error.name === 'AbortError') ||
            (!plot && (error instanceof TypeError || error instanceof RangeError))) throw error;
        failure = error;
      }
    }
  }
  let plot: T | undefined;
  try {
    const mounted = webgl2();
    plot = mounted instanceof Promise ? await mounted : mounted;
    checkStartup(plot);
    signal?.throwIfAborted();
    const ready = Promise.resolve();
    const gl = plot;
    const fallback = renderer === 'auto' ? { fallbackReason: failure instanceof Error ? failure.message : String(failure) } : {};
    return Object.assign(gl, {
      renderer: 'webgl2' as const, interactive: ready, ready,
      ...fallback,
      getDiagnostics: () => ({ renderer: 'webgl2' as const, aggregationBackend: gl.getAggregationDiagnostics?.()?.backend, ...fallback }),
    });
  } catch (error) {
    plot?.dispose();
    signal?.throwIfAborted();
    if (renderer !== 'auto' || (!plot && (error instanceof TypeError || error instanceof RangeError))) throw error;
    throw new AggregateError([failure, error], 'Neither WebGPU nor WebGL2 could start the chart.', { cause: error });
  }
}
