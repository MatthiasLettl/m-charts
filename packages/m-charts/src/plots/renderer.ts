import type { ResolvedAggregationBackend } from '../plot-engine/core/aggregationWasm.js';
import { hasHardwareWebgl2, readWebgpuGpuInfo, type GpuInfo } from '../plot-engine/core/gpuInfo.js';
import { prepareRowKernels } from '../plot-engine/core/rowKernels.js';
import { WEBGPU_UNAVAILABLE_MESSAGE } from '../plot-engine-webgpu/core/context.js';

type Computation = ResolvedAggregationBackend | 'external';

export type PlotRenderer = 'auto' | 'webgpu' | 'webgl2';
export type ResolvedPlotRenderer = Exclude<PlotRenderer, 'auto'>;

export interface RendererOptions {
  /**
   * Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only
   * WebGL2 runs on a GPU. Explicit choices are strict.
   */
  renderer?: PlotRenderer;
  /** Cancels pending creation. Streaming plots continue to observe it while loading. */
  signal?: AbortSignal;
}

export interface RendererInfo {
  /** The renderer in use. */
  readonly renderer: ResolvedPlotRenderer;
  /** Why WebGL2 is used although WebGPU was preferred. */
  readonly fallbackReason?: string;
  /** Resolves once the chart shows data and reacts to input. */
  readonly interactive: Promise<void>;
  /** Resolves once the final renderer has drawn. */
  readonly ready: Promise<void>;
  /**
   * Read after a computation, since the backend may depend on the input. `gpu`
   * names the GPU and `software` tells whether the CPU draws instead.
   */
  getDiagnostics(): {
    renderer: ResolvedPlotRenderer; aggregationBackend?: Computation; fallbackReason?: string;
  } & GpuInfo;
}

interface Plot {
  commands: {
    getRenderSnapshot(): { renderState: string; renderStateMessage?: string };
    render(): unknown;
  };
  getAggregationDiagnostics?(): { backend: Computation } | undefined;
  getGpuInfo?(): GpuInfo;
  dispose(): void;
}

interface Ready extends Pick<RendererInfo, 'interactive' | 'ready'> {
  getWebgpuDiagnostics(): { aggregationBackend?: Computation } & GpuInfo;
}

export function validateRenderer(renderer: PlotRenderer = 'auto') {
  if (renderer !== 'auto' && renderer !== 'webgpu' && renderer !== 'webgl2') {
    throw new TypeError('Expected renderer to be auto, webgpu or webgl2.');
  }
}

/** Settles like `work`, or rejects as soon as creation is cancelled. */
async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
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

/** Why `auto` should skip WebGPU, before anything mounts. */
async function findWebgpuObstacle(gpu: GPU): Promise<Error | undefined> {
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (adapter === null) return new Error(`${WEBGPU_UNAVAILABLE_MESSAGE} No GPU adapter was returned.`);
  if (readWebgpuGpuInfo(adapter).software && hasHardwareWebgl2()) {
    return new Error('WebGPU runs in software in this browser, while WebGL2 uses the GPU.');
  }
  return undefined;
}

/** With fewer rows, one core has read a column before the other ones are awake. */
const MIN_ROWS_TO_WAIT = 2 ** 23;

/** Without the ones of getters, which would fill columns that nobody needs yet. */
const getOwnValues = (source: object): unknown[] => Object.values(Object.getOwnPropertyDescriptors(source)).map(({ value }): unknown => value);

/** All cores help with the first look at the columns, if they are in shared memory. */
async function prepareColumns(source: object | undefined, minRowsToWait: number): Promise<void> {
  const columns = getOwnValues(source ?? {}).flatMap((value) =>
    ArrayBuffer.isView(value) ? [value] : typeof value === 'object' && value !== null && !Array.isArray(value) ? getOwnValues(value) : [])
    .filter((value) => ArrayBuffer.isView(value)) as Uint8Array[];
  const isPrepared = prepareRowKernels(columns);
  if (columns.some(({ length }) => length >= minRowsToWait)) await isPrepared;
}

// These functions stay as long as their plot. Inside of an async function, Safari and Firefox would also keep what that one got, here the first columns.

function describeWebgpu<T extends Plot & Ready>(plot: T) {
  return Object.assign(plot, {
    renderer: 'webgpu' as const,
    getDiagnostics: () => {
      const { aggregationBackend, gpu, software } = plot.getWebgpuDiagnostics();
      return { renderer: 'webgpu' as const, aggregationBackend, gpu, software };
    },
  });
}

function describeWebgl2<T extends Plot>(plot: T, fallback: { fallbackReason?: string }) {
  const ready = Promise.resolve();
  return Object.assign(plot, {
    renderer: 'webgl2' as const, interactive: ready, ready,
    ...fallback,
    getDiagnostics: () => ({
      renderer: 'webgl2' as const, aggregationBackend: plot.getAggregationDiagnostics?.()?.backend,
      ...plot.getGpuInfo?.(), ...fallback,
    }),
  });
}

/** Decide once, before the caller can attach bindings or append a second batch. */
export async function mountPlot<T extends Plot>(
  { minRowsToWait = MIN_ROWS_TO_WAIT, renderer = 'auto', signal }: RendererOptions & { readonly minRowsToWait?: number }, columns: object | undefined,
  webgpu: () => T & Ready,
  webgl2: () => T | Promise<T>,
): Promise<T & RendererInfo> {
  validateRenderer(renderer);
  signal?.throwIfAborted();
  const isPrepared = prepareColumns(columns, minRowsToWait);
  // Looking for a graphics card takes as long as the kernels do.
  if (renderer !== 'auto' || !globalThis.navigator?.gpu) await untilAborted(isPrepared, signal);
  let failure: unknown;
  if (renderer !== 'webgl2') {
    if (!globalThis.navigator?.gpu) {
      failure = new Error('WebGPU is unavailable in this browser.');
      if (renderer === 'webgpu') throw failure;
    } else {
      let plot: (T & Ready) | undefined;
      try {
        if (renderer === 'auto') {
          const [obstacle] = await untilAborted(Promise.all([
            findWebgpuObstacle(navigator.gpu).catch((error: unknown) => new Error(WEBGPU_UNAVAILABLE_MESSAGE, { cause: error })), isPrepared,
          ]), signal);
          if (obstacle) throw obstacle;
        }
        plot = webgpu();
        // Both readiness promises can reject on the same device error.
        await untilAborted(Promise.all([plot.interactive, plot.ready]), signal);
        signal?.throwIfAborted();
        checkStartup(plot);
        return describeWebgpu(plot);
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
    return describeWebgl2(plot, renderer === 'auto' ? { fallbackReason: failure instanceof Error ? failure.message : String(failure) } : {});
  } catch (error) {
    plot?.dispose();
    signal?.throwIfAborted();
    if (renderer !== 'auto' || (!plot && (error instanceof TypeError || error instanceof RangeError))) throw error;
    throw new AggregateError([failure, error], 'Neither WebGPU nor WebGL2 could start the chart.', { cause: error });
  }
}
