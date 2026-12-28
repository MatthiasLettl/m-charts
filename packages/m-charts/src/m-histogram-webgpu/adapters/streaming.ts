import { appendClientViewRows, createStreamedClientView } from '../../client-data-view/core/controller.js';
import { GrowingFields, type ClientDataFields, type StreamClientView } from '../../client-data-view/core/growingFields.js';
import { createUnmaskedBinding, StreamGate } from '../../client-data-view/core/streamGate.js';
import type { ClientDataView } from '../../client-data-view/core/types.js';
import { pumpStream } from '../../plot-engine/core/streamPump.js';
import { closeIterator, nextWithAbort } from '../../plot-engine/core/streamSource.js';
import { createHistogramClientDataSet, evaluateHistogramClientView, type HistogramClientViewBinding } from '../../m-histogram/core/clientView.js';
import { appendToHistogramBinding } from '../../m-histogram/engine/clientBinding.js';
import { getHistogramLinkAccess } from '../../m-histogram/engine/linkAdapter.js';
import type { HistogramPlotInstance } from '../../m-histogram/engine/types.js';
import {
  bindStreamingViewportInteractions,
  createStreamingViewportController,
  type StreamingViewportController,
} from '../../plot-engine/core/streamingViewport.js';
import {
  type HistogramColumns,
  type HistogramPlotSpec,
  type HistogramViewport,
} from '../../m-histogram/core/index.js';
import { createHistogramWebgpuPlot } from '../engine/createHistogramWebgpuPlot.js';
import { HistogramStreamStorage } from './streamStorage.js';
import type {
  HistogramWebgpuPlotInstance,
  HistogramWebgpuPlotOptions,
  HistogramWebgpuPlotUpdateOptions,
} from '../engine/types.js';

export interface HistogramWebgpuStreamBatch {
  readonly columns: HistogramColumns;
  /** More columns for `clientView`, which every batch has to bring. The parameters are fields as well, by their keys. */
  readonly fields?: ClientDataFields;
}

export interface HistogramStreamClientView extends StreamClientView {
  /** Fields of the parameters, as for a chart without a stream. */
  readonly fieldByParameter?: Readonly<Record<string, string>>;
}

export interface HistogramWebgpuStreamSource {
  readonly batches: AsyncIterable<HistogramWebgpuStreamBatch>;
  /** Capacity/progress hint. When supplied, the final count is validated. */
  readonly expectedCount?: number;
  /** The id of a row by its number, instead of keeping the `ids` of all batches. */
  readonly idAt?: (sourceIndex: number) => string;
  /** Initial logical capacity hint retained across progressive prefixes. */
  readonly initialCapacity?: number;
  /** Stable parameter metadata and domains for the complete stream. */
  readonly spec: HistogramPlotSpec;
}

export interface HistogramWebgpuStreamProgress {
  readonly capacity: number;
  readonly complete: boolean;
  readonly expectedCount?: number;
  readonly loadedCount: number;
}

export interface HistogramWebgpuStreamingController extends StreamingViewportController<HistogramViewport> {
  readonly done: Promise<void>;
  /** The view of `clientView`, whose filters, formulas and styles can change at any time. */
  readonly view?: ClientDataView;
  abort(reason?: unknown): void;
  getColumns(): HistogramColumns;
  getProgress(): HistogramWebgpuStreamProgress;
}

export interface HistogramWebgpuStreamingPlotInstance
  extends Omit<HistogramWebgpuPlotInstance, 'update'> {
  readonly streaming: HistogramWebgpuStreamingController;
  update(
    options: Omit<HistogramWebgpuPlotUpdateOptions, 'aggregation' | 'columns' | 'spec'>,
  ): void;
}

export interface HistogramWebgpuStreamingPlotOptions
  extends Omit<HistogramWebgpuPlotOptions, 'aggregation' | 'clientView' | 'columns' | 'spec'> {
  /** Filters, formulas and styles for the rows of the stream. */
  readonly clientView?: HistogramStreamClientView;
  readonly dataSource: HistogramWebgpuStreamSource;
  readonly onStreamProgress?: (progress: HistogramWebgpuStreamProgress) => void;
  readonly signal?: AbortSignal;
  readonly viewport?: HistogramViewport;
  /** `expand` follows growing aggregate bounds until the user changes the viewport. */
  readonly viewportPolicy?: 'expand' | 'preserve';
  readonly pauseViewportFollowingOnInteraction?: boolean;
}

/** Longer ones come less often. */
const MAX_RENDER_MS = 8;

/** Creates a live WebGPU histogram after the first non-empty typed batch. */
export async function createHistogramWebgpuStreamingPlot(
  hostElement: HTMLElement,
  options: HistogramWebgpuStreamingPlotOptions,
): Promise<HistogramWebgpuStreamingPlotInstance> {
  return mountHistogramStream(hostElement, options, createHistogramWebgpuPlot);
}

/** @internal Acquire the source exactly once, including on an automatic renderer retry. */
export async function mountHistogramStream<T extends HistogramPlotInstance & { readonly interactive: Promise<void> }>(
  hostElement: HTMLElement,
  options: HistogramWebgpuStreamingPlotOptions,
  mount: (host: HTMLElement, settings: HistogramWebgpuPlotOptions) => T | Promise<T>,
): Promise<Omit<T, 'update'> & Pick<HistogramWebgpuStreamingPlotInstance, 'streaming' | 'update'>> {
  const {
    clientView,
    dataSource,
    onStreamProgress,
    signal,
    viewport: requestedViewport,
    pauseViewportFollowingOnInteraction = true,
    viewportPolicy = requestedViewport === undefined ? 'expand' : 'preserve',
    ...plotOptions
  } = options;
  validateCountHint(dataSource.expectedCount, 'expectedCount');
  validateCountHint(dataSource.initialCapacity, 'initialCapacity');
  if (dataSource.spec.mode !== 'histogram') {
    throw new Error('A streamed WebGPU histogram source requires histogram mode.');
  }
  throwIfAborted(signal);

  const abortController = new AbortController();
  const abortFromCaller = () => abortController.abort(signal?.reason);
  const iterator = dataSource.batches[Symbol.asyncIterator]();
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  let first: HistogramWebgpuStreamBatch | null;
  try {
    first = await readNextNonEmptyBatch(iterator, abortController.signal);
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    void closeIterator(iterator);
    throw error;
  }
  if (first === null) {
    signal?.removeEventListener('abort', abortFromCaller);
    closeIterator(iterator);
    throw new Error('A streamed histogram source ended before supplying a non-empty batch.');
  }
  let firstCount: number;
  let columns: HistogramColumns;
  let storage: HistogramStreamStorage;
  let fields: GrowingFields | undefined;
  let binding: HistogramClientViewBinding | undefined;
  const readFields = (next: HistogramColumns) => createHistogramClientDataSet({ columns: next, fields: fields!.view(next.ids.length) }).fields;
  try {
    firstCount = validateBatch(first.columns, dataSource.spec, null);
    storage = new HistogramStreamStorage(first.columns, dataSource, firstCount);
    storage.append(first.columns);
    columns = storage.getColumns();
    if (clientView !== undefined) {
      const { fieldByParameter, onListenerError, state } = clientView;
      fields = new GrowingFields(first.fields, { capacity: dataSource.expectedCount ?? storage.capacity, chart: 'histogram', isExpected: dataSource.expectedCount !== undefined });
      fields.check(first.fields, firstCount);
      fields.append(first.fields);
      binding = { fieldByParameter, view: createStreamedClientView({ dataset: { fields: readFields(columns), rowCount: firstCount }, onListenerError, state }) };
    }
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    closeIterator(iterator);
    throw error;
  }
  const getProgress = (complete = false) => createProgress(storage.count, storage.capacity, complete, dataSource.expectedCount);
  let progress = getProgress();

  let plot: T;
  try {
    onStreamProgress?.(progress);
    const mounting = mount(hostElement, {
      ...plotOptions,
      ...(binding && { clientView: binding }),
      columns,
      spec: dataSource.spec,
      ...(requestedViewport === undefined ? {} : { viewport: requestedViewport }),
    });
    plot = mounting instanceof Promise ? await mounting : mounting;
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    abortController.abort(error);
    void closeIterator(iterator);
    throw error;
  }

  let currentViewport = plot.commands.getStateSnapshot().viewport;
  const originalUpdate = plot.update.bind(plot);
  const viewportTracking = createStreamingViewportController({
    bounds: plot.commands.getDataViewport(),
    following: viewportPolicy === 'expand',
    equal: equalHistogramBounds,
    apply: (bounds, reason) => {
      plot.commands.setViewport(reason === 'fit' ? bounds : expandHistogramViewport(currentViewport, bounds), reason);
    },
  });
  const stopViewportTracking = plot.on('viewportchange', (event) => {
    currentViewport = event.viewport;
  });
  const stopZoomStart = pauseViewportFollowingOnInteraction
    ? plot.on('brushstart', (event) => {
        if (event.defaultAction === 'zoom') viewportTracking.pause();
      })
    : () => {};
  const stopFollowingUserViewport = pauseViewportFollowingOnInteraction
    ? bindStreamingViewportInteractions(viewportTracking.pause, (listener) => plot.on('viewportchange', listener))
    : () => {};
  const originalSetBinSizes = plot.commands.setBinSizes.bind(plot.commands);
  plot.commands.setBinSizes = (request) => {
    if (disposed) return null;
    const result = originalSetBinSizes(request);
    currentViewport = plot.commands.getStateSnapshot().viewport;
    viewportTracking.updateBounds(plot.commands.getDataViewport());
    return result;
  };
  let disposed = false;

  /** Settles when the last bounds are there, which can need the counts of many rows. */
  let bounds: Promise<void> | undefined;
  const updateBounds = () => {
    bounds = getHistogramLinkAccess(plot).readDataViewport((viewport) => { if (!disposed) viewportTracking.updateBounds(viewport); });
  };
  /** The longest time that a view of all rows took lately. */
  let renderMs = 0;
  const readUnmasked = binding && createUnmaskedBinding(binding);
  const gate = new StreamGate<HistogramColumns>({
    flush() {
      if (disposed) return;
      const { mask, rowCount } = gate.take();
      if (rowCount === columns.ids.length) return;
      const startedAt = performance.now();
      columns = storage.getColumns(rowCount);
      if (binding === undefined) originalUpdate({ columns, viewport: currentViewport });
      else {
        appendClientViewRows(binding.view, readFields(columns), rowCount, mask);
        appendToHistogramBinding(binding, columns, { viewport: currentViewport });
      }
      if (disposed) return;
      updateBounds();
      plot.commands.render();
      renderMs = performance.now() - startedAt;
    },
    getReceivedCount: () => storage.count,
    getShownCount: () => columns.ids.length,
    isDisposed: () => disposed,
    readRows(rowCount) {
      const received = storage.getColumns(rowCount);
      return evaluateHistogramClientView(readUnmasked!(readFields(received), rowCount), received).columns;
    },
  });
  if (binding !== undefined) gate.register(plot);
  // Without another batch, nothing else would notice another formula or filter.
  const stopFollowingView = binding?.view.on('change', updateBounds);
  const done = (async () => {
    try {
      await plot.interactive;
      await pumpStream({
        flush: () => gate.flush(),
        // Bins of a new size need all rows again. The page keeps most of the time then.
        getPauseMs: () => renderMs > MAX_RENDER_MS ? renderMs * 3 : 0,
        iterator,
        onStored() {
          if (disposed) return;
          progress = getProgress();
          onStreamProgress?.(progress);
        },
        signal: abortController.signal,
        store({ columns: batch, fields: added }) {
          const count = validateBatch(batch, dataSource.spec, columns);
          if (count === 0) return 0;
          fields?.check(added, count);
          storage.append(batch);
          fields?.append(added);
          return count;
        },
      });
      await gate.finish(abortController.signal);
      await bounds;
      if (dataSource.expectedCount !== undefined && storage.count !== dataSource.expectedCount) {
        throw new Error(
          `Streamed histogram source supplied ${storage.count} records; expected ${dataSource.expectedCount}.`,
        );
      }
      progress = getProgress(true);
      onStreamProgress?.(progress);
    } finally {
      signal?.removeEventListener('abort', abortFromCaller);
      gate.close();
      closeIterator(iterator);
    }
  })();
  void done.catch(() => undefined);

  const streaming: HistogramWebgpuStreamingController = {
    ...viewportTracking.controller,
    abort(reason = new DOMException('Histogram stream loading was aborted.', 'AbortError')) {
      if (!abortController.signal.aborted) abortController.abort(reason);
    },
    done,
    getColumns: () => gate.isLinked ? columns : storage.getColumns(),
    getProgress: () => progress,
    ...(binding && { view: binding.view }),
  };
  const originalDispose = plot.dispose.bind(plot);
  return Object.assign(plot, {
    dispose() {
      if (disposed) return;
      disposed = true;
      stopViewportTracking();
      stopFollowingUserViewport();
      stopZoomStart();
      stopFollowingView?.();
      viewportTracking.dispose();
      streaming.abort();
      originalDispose();
    },
    streaming,
    update(updateOptions: Parameters<typeof originalUpdate>[0]) {
      if (disposed) return;
      if (
        updateOptions.aggregation !== undefined ||
        updateOptions.columns !== undefined ||
        updateOptions.spec !== undefined
      ) {
        throw new Error(
          'A streamed histogram plot owns aggregation, columns, and spec through dataSource.',
        );
      }
      if (updateOptions.viewport !== undefined) {
        if (pauseViewportFollowingOnInteraction &&
          !equalHistogramBounds(updateOptions.viewport, currentViewport)) viewportTracking.pause();
        currentViewport = updateOptions.viewport;
      }
      originalUpdate(updateOptions);
      currentViewport = plot.commands.getStateSnapshot().viewport;
      if (updateOptions.binSizes !== undefined) {
        viewportTracking.updateBounds(plot.commands.getDataViewport());
      }
    },
  });
}

function validateBatch(
  columns: HistogramColumns,
  spec: HistogramPlotSpec,
  previous: HistogramColumns | null,
): number {
  const count = columns.ids.length;
  for (const parameter of spec.parameters) {
    if (columns.valuesByParameter[parameter.key]?.length !== count) {
      throw new Error(
        `Streamed histogram parameter "${parameter.key}" does not match the batch count.`,
      );
    }
  }
  if (columns.sourceIndex !== undefined && columns.sourceIndex.length !== count) {
    throw new Error('Streamed histogram source indices do not match the batch count.');
  }
  if (
    columns.recordIdentityBySourceIndex !== undefined &&
    columns.recordIdentityBySourceIndex.length !== count
  ) {
    throw new Error('Streamed histogram record identities do not match the batch count.');
  }
  if (
    columns.tableBySourceIndex !== undefined &&
    columns.tableBySourceIndex.length !== count
  ) {
    throw new Error('Streamed histogram table metadata does not match the batch count.');
  }
  const colorStride = columns.colorFormat === 'rgba8' ||
      (columns.colorFormat === undefined && columns.color?.length === count * 4)
    ? 4
    : 1;
  if (columns.color !== undefined && columns.color.length !== count * colorStride) {
    throw new Error('Streamed histogram color does not match the batch count.');
  }
  if (
    columns.color !== undefined &&
    ((columns.colorFormat === 'rgba8' && !(columns.color instanceof Uint8Array)) ||
      (columns.colorFormat === 'rgba32' && !(columns.color instanceof Uint32Array)))
  ) {
    throw new Error('Streamed histogram color storage does not match its color format.');
  }
  if (
    previous?.colorFormat !== undefined &&
    columns.colorFormat !== undefined &&
    previous.colorFormat !== columns.colorFormat
  ) {
    throw new Error('Every streamed histogram batch must use the same color format.');
  }
  if (
    previous !== null &&
    (previous.color === undefined) !== (columns.color === undefined)
  ) {
    throw new Error('Every streamed histogram batch must consistently supply color.');
  }
  if (
    previous !== null &&
    (previous.sourceIndex === undefined) !== (columns.sourceIndex === undefined)
  ) {
    throw new Error('Every streamed histogram batch must consistently supply source indices.');
  }
  if (
    previous !== null &&
    (previous.recordIdentityBySourceIndex === undefined) !==
      (columns.recordIdentityBySourceIndex === undefined)
  ) {
    throw new Error('Every streamed histogram batch must consistently supply record identities.');
  }
  if (
    previous !== null &&
    (previous.tableBySourceIndex === undefined) !==
      (columns.tableBySourceIndex === undefined)
  ) {
    throw new Error('Every streamed histogram batch must consistently supply table metadata.');
  }
  return count;
}

async function readNextNonEmptyBatch(
  iterator: AsyncIterator<HistogramWebgpuStreamBatch>,
  signal: AbortSignal,
): Promise<HistogramWebgpuStreamBatch | null> {
  while (true) {
    const result = await nextWithAbort(iterator, signal);
    if (result.done) return null;
    if (result.value.columns.ids.length > 0) return result.value;
  }
}

function validateCountHint(value: number | undefined, label: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error(`Histogram stream ${label} must be a non-negative safe integer.`);
  }
}

function createProgress(
  loadedCount: number,
  capacity: number,
  complete: boolean,
  expectedCount: number | undefined,
): HistogramWebgpuStreamProgress {
  return {
    capacity,
    complete,
    ...(expectedCount === undefined ? {} : { expectedCount }),
    loadedCount,
  };
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Histogram stream loading was aborted.', 'AbortError');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}

function expandHistogramViewport(current: HistogramViewport, bounds: HistogramViewport): HistogramViewport {
  return {
    subplotById: Object.fromEntries(Object.entries(bounds.subplotById).map(([id, next]) => {
      const previous = current.subplotById[id] ?? next;
      return [id, {
        x: { min: Math.min(previous.x.min, next.x.min), max: Math.max(previous.x.max, next.x.max) },
        y: { min: Math.min(previous.y.min, next.y.min), max: Math.max(previous.y.max, next.y.max) },
      }];
    })),
  };
}

function equalHistogramBounds(a: HistogramViewport, b: HistogramViewport): boolean {
  return Object.keys(a.subplotById).length === Object.keys(b.subplotById).length &&
    Object.entries(a.subplotById).every(([id, range]) => {
      const other = b.subplotById[id];
      return other !== undefined && range.x.min === other.x.min && range.x.max === other.x.max &&
        range.y.min === other.y.min && range.y.max === other.y.max;
    });
}
