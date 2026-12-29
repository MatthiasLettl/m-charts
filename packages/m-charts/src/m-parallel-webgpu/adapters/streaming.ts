import { closeIterator, nextWithAbort } from '../../plot-engine/core/streamSource.js';
import { pumpStream } from '../../plot-engine/core/streamPump.js';
import { getParallelStreamTarget } from '../../m-parallel/engine/createParallelEngine.js';
import type { ParallelFastPlotInstance } from '../../m-parallel/engine/types.js';
import {
  bindStreamingViewportInteractions,
  createStreamingViewportController,
  type StreamingViewportController,
} from '../../plot-engine/core/streamingViewport.js';
import type {
  ParallelAxisDomains,
  ParallelAxisViewports,
  ParallelBuffers,
  ParallelFastColumns,
  ParallelWebgpuPackedPage,
} from '../../m-parallel/core/index.js';
import { appendClientViewRows, createStreamedClientView } from '../../client-data-view/core/controller.js';
import { GrowingFields, type ClientDataFields, type StreamClientView } from '../../client-data-view/core/growingFields.js';
import { createUnmaskedBinding, StreamGate } from '../../client-data-view/core/streamGate.js';
import type { ClientDataView } from '../../client-data-view/index.js';
import { createParallelClientDataSet, evaluateParallelClientView, type ParallelClientViewBinding } from '../../m-parallel/core/clientView.js';
import { appendToParallelBinding } from '../../m-parallel/engine/clientBinding.js';
import { createParallelWebgpuPlot } from '../engine/createParallelWebgpuPlot.js';
import type {
  ParallelWebgpuPlotInstance,
  ParallelWebgpuPlotOptions,
  ParallelWebgpuPlotUpdateOptions,
} from '../engine/types.js';
import { ParallelStreamStorage } from './streamStorage.js';

export interface ParallelWebgpuStreamBatch {
  readonly columns: ParallelFastColumns;
  /** Fields for `clientView` that no axis shows, with a value for every row. */
  readonly fields?: ClientDataFields;
  /** Optional decoder-prepared GPU page that avoids repacking this batch. */
  readonly packedPage?: ParallelWebgpuPackedPage;
}

export interface ParallelWebgpuStreamSource {
  readonly batches: AsyncIterable<ParallelWebgpuStreamBatch>;
  /** Capacity/progress hint. When supplied, the final count is validated. */
  readonly expectedCount?: number;
  /** The id of a row by its number, instead of keeping the `ids` of all batches. */
  readonly idAt?: (sourceIndex: number) => string;
  /** Initial logical capacity hint retained across progressive prefixes. */
  readonly initialCapacity?: number;
  /** Stable full-stream domains used for every progressively built prefix. */
  readonly domainsByAxis: ParallelAxisDomains;
  readonly missingValueCountByAxis?: Readonly<Record<string, number>>;
}

export interface ParallelWebgpuStreamProgress {
  readonly capacity: number;
  readonly complete: boolean;
  readonly expectedCount?: number;
  readonly loadedCount: number;
}

/** Filters, formulas and styles for the rows of a stream. The stream creates the view and adds its rows to it. */
export interface ParallelStreamClientView extends StreamClientView {
  /** Fields for the axes, such as the result of a formula. An axis without one shows its own values. */
  readonly fieldByAxis?: Readonly<Record<string, string>>;
}

export interface ParallelWebgpuStreamingController extends StreamingViewportController<ParallelAxisDomains> {
  readonly done: Promise<void>;
  /** The view of `clientView`, whose filters, formulas and styles can change at any time. */
  readonly view?: ClientDataView;
  abort(reason?: unknown): void;
  getBuffers(): ParallelBuffers;
  getProgress(): ParallelWebgpuStreamProgress;
}

export interface ParallelWebgpuStreamingPlotInstance
  extends Omit<ParallelWebgpuPlotInstance, 'update'> {
  readonly streaming: ParallelWebgpuStreamingController;
  update(options: Omit<ParallelWebgpuPlotUpdateOptions, 'buffers'>): void;
}

export interface ParallelWebgpuStreamingPlotOptions
  extends Omit<ParallelWebgpuPlotOptions, 'buffers' | 'clientView'> {
  /** Filters, formulas and styles for the rows of the stream. */
  readonly clientView?: ParallelStreamClientView;
  readonly dataSource: ParallelWebgpuStreamSource;
  readonly onStreamProgress?: (progress: ParallelWebgpuStreamProgress) => void;
  readonly signal?: AbortSignal;
  readonly viewportPolicy?: 'expand' | 'preserve';
  readonly pauseViewportFollowingOnInteraction?: boolean;
}

/**
 * Creates an interactive WebGPU parallel plot from the first non-empty batch,
 * then adds the later ones to it. Interactions go on in the meantime.
 */
export async function createParallelWebgpuStreamingPlot(
  hostElement: HTMLElement,
  options: ParallelWebgpuStreamingPlotOptions,
): Promise<ParallelWebgpuStreamingPlotInstance> {
  return mountParallelStream(hostElement, options, createParallelWebgpuPlot);
}

/** @internal Acquire the source exactly once, including on an automatic renderer retry. */
export async function mountParallelStream<T extends ParallelFastPlotInstance & { readonly interactive: Promise<void> }>(
  hostElement: HTMLElement,
  options: ParallelWebgpuStreamingPlotOptions,
  mount: (host: HTMLElement, settings: ParallelWebgpuPlotOptions) => T | Promise<T>,
): Promise<Omit<T, 'update'> & Pick<ParallelWebgpuStreamingPlotInstance, 'streaming' | 'update'>> {
  const {
    clientView, dataSource, onStreamProgress, signal,
    viewportPolicy = Object.values(options.axisViewports ?? {}).some((range) => range != null) ? 'preserve' : 'expand',
    pauseViewportFollowingOnInteraction = true,
    ...plotOptions
  } = options;
  validateCountHint(dataSource.expectedCount, 'expectedCount');
  validateCountHint(dataSource.initialCapacity, 'initialCapacity');
  throwIfAborted(signal);

  const abortController = new AbortController();
  const abortFromCaller = () => abortController.abort(signal?.reason);
  const iterator = dataSource.batches[Symbol.asyncIterator]();
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  let storage: ParallelStreamStorage;
  let buffers: ParallelBuffers;
  let fields: GrowingFields | undefined;
  let binding: ParallelClientViewBinding | undefined;
  const readFields = (next: ParallelBuffers) => createParallelClientDataSet({ buffers: next, fields: fields!.view(next.recordCount) }).fields;
  let progress: ParallelWebgpuStreamProgress;
  let plot: T;
  const report = (complete: boolean) => {
    progress = {
      capacity: storage.capacity,
      complete,
      ...(dataSource.expectedCount === undefined ? {} : { expectedCount: dataSource.expectedCount }),
      loadedCount: storage.count,
    };
    onStreamProgress?.(progress);
  };
  try {
    const first = await readNextNonEmptyBatch(iterator, abortController.signal);
    if (first === null) throw new Error('A streamed parallel source ended before supplying a non-empty batch.');
    storage = new ParallelStreamStorage(first, dataSource);
    buffers = storage.getBuffers();
    storage.takePackedPages();
    if (clientView !== undefined) {
      const { fieldByAxis, onListenerError, state } = clientView;
      const { fields: values } = first;
      fields = new GrowingFields(values, { capacity: storage.capacity, chart: 'parallel', isExpected: dataSource.expectedCount !== undefined });
      fields.check(values, storage.count);
      fields.append(values);
      binding = { fieldByAxis, view: createStreamedClientView({ dataset: { fields: readFields(buffers), rowCount: storage.count }, onListenerError, state }) };
    }
    report(false);
    const mounting = mount(hostElement, { ...plotOptions, ...(binding && { clientView: binding }), buffers });
    plot = mounting instanceof Promise ? await mounting : mounting;
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    abortController.abort(error);
    void closeIterator(iterator);
    throw error;
  }

  const target = getParallelStreamTarget(plot);
  let currentAxisViewports: ParallelAxisViewports = plotOptions.axisViewports ?? {};
  const originalUpdate = plot.update.bind(plot);
  const viewportTracking = createStreamingViewportController({
    bounds: dataSource.domainsByAxis,
    following: viewportPolicy === 'expand',
    equal: (a, b) => a === b,
    apply: (_bounds, reason) => plot.commands.setAxisViewports({}, { reason }),
  });
  const stopFollowingUserViewport = pauseViewportFollowingOnInteraction
    ? bindStreamingViewportInteractions(viewportTracking.pause, (listener) => {
        const stopCommit = plot.on('axisviewportchange', listener);
        const stopPreview = plot.on('axisviewportpreview', listener);
        return () => { stopCommit(); stopPreview(); };
      })
    : () => {};
  const stopViewportPreview = plot.on('axisviewportpreview', (event) => {
    currentAxisViewports = event.axisViewports;
  });
  const stopViewportTracking = plot.on('axisviewportchange', (event) => {
    currentAxisViewports = event.axisViewports;
  });
  let disposed = false;
  let pauseMs = 0;

  const readUnmasked = binding && createUnmaskedBinding(binding);
  const gate = new StreamGate<ParallelBuffers>({
    flush() {
      if (disposed) return;
      const { mask, rowCount } = gate.take();
      if (rowCount === buffers.recordCount) return;
      const startedAt = performance.now();
      buffers = storage.getBuffers(rowCount);
      const packedPages = storage.takePackedPages();
      if (binding !== undefined) appendClientViewRows(binding.view, readFields(buffers), rowCount, mask);
      const isAppended = binding === undefined ? target.append(buffers, packedPages) : appendToParallelBinding(binding, buffers);
      // A renderer that starts over every time leaves the page some time in between.
      pauseMs = isAppended ? 0 : (performance.now() - startedAt) * 3;
    },
    getReceivedCount: () => storage.count,
    getShownCount: () => buffers.recordCount,
    isDisposed: () => disposed,
    readRows(rowCount) {
      const received = storage.getBuffers(rowCount);
      return evaluateParallelClientView(readUnmasked!(readFields(received), rowCount), received).buffers;
    },
  });
  if (binding !== undefined) gate.register(plot);

  const done = (async () => {
    try {
      await pumpStream({
        flush: () => gate.flush(),
        getPauseMs: () => pauseMs,
        iterator,
        onStored: () => report(false),
        signal: abortController.signal,
        store(batch) {
          const { columns, fields: added } = batch;
          if (columns.ids.length > 0) fields?.check(added, columns.ids.length);
          const count = storage.append(batch);
          if (count > 0) fields?.append(added);
          return count;
        },
      });
      await gate.finish(abortController.signal);
      await target.settle();
      if (dataSource.expectedCount !== undefined && storage.count !== dataSource.expectedCount) {
        throw new Error(
          `Streamed parallel source supplied ${storage.count} records; expected ${dataSource.expectedCount}.`,
        );
      }
      report(true);
    } finally {
      signal?.removeEventListener('abort', abortFromCaller);
      gate.close();
      void closeIterator(iterator);
    }
  })();
  void done.catch(() => undefined);

  const streaming: ParallelWebgpuStreamingController = {
    ...viewportTracking.controller,
    abort(reason = new DOMException('Parallel stream loading was aborted.', 'AbortError')) {
      if (!abortController.signal.aborted) abortController.abort(reason);
    },
    done,
    getBuffers: () => gate.isLinked ? buffers : storage.getBuffers(),
    getProgress: () => progress,
    ...(binding && { view: binding.view }),
  };
  const originalDispose = plot.dispose.bind(plot);
  return Object.assign(plot, {
    dispose() {
      if (disposed) return;
      disposed = true;
      stopViewportTracking();
      stopViewportPreview();
      stopFollowingUserViewport();
      viewportTracking.dispose();
      streaming.abort();
      originalDispose();
    },
    streaming,
    update(updateOptions: ParallelWebgpuPlotUpdateOptions) {
      if (disposed) return;
      if (updateOptions.buffers !== undefined) {
        throw new Error('A streamed parallel plot owns buffers through dataSource.');
      }
      if (updateOptions.axisViewports !== undefined) {
        if (pauseViewportFollowingOnInteraction &&
          !equalAxisViewports(updateOptions.axisViewports, currentAxisViewports)) viewportTracking.pause();
        currentAxisViewports = updateOptions.axisViewports;
      }
      originalUpdate(updateOptions);
    },
  });
}

export const createParallelFastWebgpuStreamingPlot =
  createParallelWebgpuStreamingPlot;

async function readNextNonEmptyBatch(
  iterator: AsyncIterator<ParallelWebgpuStreamBatch>,
  signal: AbortSignal,
): Promise<ParallelWebgpuStreamBatch | null> {
  while (true) {
    const result = await nextWithAbort(iterator, signal);
    if (result.done) return null;
    if (result.value.columns.ids.length > 0) return result.value;
  }
}

function validateCountHint(value: number | undefined, label: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error(`Parallel stream ${label} must be a non-negative safe integer.`);
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Parallel stream loading was aborted.', 'AbortError');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}

function equalAxisViewports(a: ParallelAxisViewports, b: ParallelAxisViewports): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((axis) =>
    a[axis]?.min === b[axis]?.min && a[axis]?.max === b[axis]?.max);
}
