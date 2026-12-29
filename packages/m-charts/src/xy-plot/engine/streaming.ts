import { GrowingFields, type ClientDataFields } from '../../client-data-view/core/growingFields.js';
import { StreamGate, type AdmittedRows } from '../../client-data-view/core/streamGate.js';
import type { ClientDataView } from '../../client-data-view/core/types.js';
import { pumpStream } from '../../plot-engine/core/streamPump.js';
import { closeIterator, nextWithAbort } from '../../plot-engine/core/streamSource.js';
import {
  bindStreamingViewportInteractions, createStreamingViewportController, type StreamingViewportController,
} from '../../plot-engine/core/streamingViewport.js';
import type { XyEncodedAxis } from '../core/encodedAxis.js';
import { createDefaultXyViewport, type XyDataDomain } from '../core/transforms.js';
import type { XyColumns, XyPlotSpec, XyViewport } from '../core/types.js';
import { createYRanges, getYRange } from '../core/yAxes.js';
import { appendXyEngineData, finishXyEngineData } from './createXyEngine.js';
import { getOptionalColumns, XyStreamStorage } from './streamColumns.js';
import { StreamDomain } from './streamDomain.js';
import { XyStreamView, type XyStreamClientView } from './streamView.js';
import type { XyEngineOptions, XyPlotInstance } from './types.js';

/** Columns of every chart on the X/Y engine, with the ones that only some of them use. */
export type XyStreamColumns = XyColumns & {
  readonly axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
  readonly series?: Uint8Array | Uint16Array | Uint32Array;
  readonly width?: Float32Array;
};

export interface XyStreamBatch<Columns = XyColumns> {
  readonly columns: Columns;
  /** More columns for `clientView`, which every batch has to bring. The columns of the chart are fields as well, by their names. */
  readonly fields?: ClientDataFields;
  /** Compact style words of a chart that supports them. */
  readonly packedStyles?: Uint32Array;
}

export interface XyStreamSource<Batch = XyStreamBatch, Spec = XyPlotSpec> {
  /** Where the rows come from, for example an async generator. */
  readonly batches: AsyncIterable<Batch>;
  /** Allocation hint only; streams may exceed it and grow geometrically. */
  readonly expectedCount?: number;
  /** Number of rows to reserve memory for at the start. */
  readonly initialCapacity?: number;
  /** Prepared full-stream domain. Supplying it keeps the viewport stable. */
  readonly domain?: XyDataDomain;
  /** Optional lazy global ID resolver, avoiding materialized ID strings. */
  readonly idAt?: (sourceIndex: number) => string;
  /** Largest size in `packedStyles`. */
  readonly maxPointSize?: number;
  /** What to draw, as for a chart without a stream. */
  readonly spec: Spec;
}

export interface XyStreamProgress {
  readonly capacity: number;
  readonly complete: boolean;
  readonly expectedCount?: number;
  readonly loadedCount: number;
}

export interface XyStreamingController<Columns = XyColumns> extends StreamingViewportController<XyDataDomain> {
  /** Resolves with the last batch. Rejects when the source fails or loading is stopped. */
  readonly done: Promise<void>;
  /** Stops loading and keeps the rows so far. */
  abort(reason?: unknown): void;
  /** All rows so far. */
  getColumns(): Columns;
  /** Number of rows so far, the expected number, and whether loading is complete. */
  getProgress(): XyStreamProgress;
  /** The view of `clientView`. New rows come without a `change` event, and a row mask hides them. */
  readonly view?: ClientDataView;
}

/** Options that the stream adds to the ones of a plot. */
export interface XyStreamOptions<Source = XyStreamSource> {
  /** Filters, formulas and styles for the rows. Change them with `streaming.view`. */
  readonly clientView?: XyStreamClientView;
  /** The rows and what to draw. */
  readonly dataSource: Source;
  /** Called after every batch. */
  readonly onStreamProgress?: (progress: XyStreamProgress) => void;
  /** Stops loading when it is aborted. */
  readonly signal?: AbortSignal;
  /** The visible range at the start. The full range of the first batch without it. */
  readonly viewport?: XyViewport;
  /** Whether the view grows with the data. By default it does, unless you set a `viewport`. */
  readonly viewportPolicy?: 'expand' | 'preserve';
  /** Default true: following stops when someone zooms or pans. False leaves it to your application. */
  readonly pauseViewportFollowingOnInteraction?: boolean;
}

type StyleColumns = Pick<XyColumns, 'color' | 'colorFormat' | 'opacity' | 'rotation' | 'shape' | 'size'>;

/** What one chart type adds to a stream. */
export interface XyStreamChart {
  /** Used in error messages, for example `scatter`. */
  readonly name: string;
  decodePackedStyles?(words: Uint32Array): StyleColumns;
  /** Fields of a client view that only the columns of this chart have. */
  getFields?(columns: XyColumns): ClientDataFields;
  /** Creation options for the packed styles of the first batch. */
  getPackedOptions?(words: Uint32Array, count: number, maxPointSize: number | undefined): object;
  getYKeys(plot: XyPlotSpec['plots'][number]): readonly string[];
  /** Rows without a finite X do not count for the range of Y. */
  readonly needsX?: boolean;
}

/** @internal Acquire the source exactly once, including on an automatic renderer retry. */
export async function mountXyStream<
  Options extends XyEngineOptions,
  T extends XyPlotInstance & { readonly interactive: Promise<void> },
>(
  hostElement: HTMLElement,
  options: XyStreamOptions & Omit<Options, 'clientView' | 'columns' | 'dataDomain' | 'spec' | 'viewport'>,
  mount: (host: HTMLElement, settings: Options, styledColumns: () => XyColumns) => T | Promise<T>,
  chart: XyStreamChart,
): Promise<Omit<T, 'update'> & {
  readonly streaming: XyStreamingController;
  update(options: Partial<Omit<Options, 'columns' | 'dataDomain' | 'spec'>>): void;
}> {
  const {
    clientView,
    dataSource,
    onStreamProgress,
    signal,
    viewport: requestedViewport,
    pauseViewportFollowingOnInteraction = true,
    viewportPolicy = requestedViewport === undefined
      ? 'expand'
      : 'preserve',
    ...plotOptions
  } = options;
  validateStreamCountHint(chart.name, dataSource.expectedCount, 'expectedCount');
  validateStreamCountHint(chart.name, dataSource.initialCapacity, 'initialCapacity');
  throwIfAborted(signal);

  const abortController = new AbortController();
  const abortFromCaller = () => abortController.abort(signal?.reason);
  const iterator = dataSource.batches[Symbol.asyncIterator]();
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  let iteratorClosed = false;
  const close = () => {
    if (iteratorClosed) return;
    iteratorClosed = true;
    closeIterator(iterator);
  };
  let first: XyStreamBatch | null;
  try {
    first = await readNextNonEmptyBatch(iterator, abortController.signal);
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    close();
    throw error;
  }
  if (first === null) {
    signal?.removeEventListener('abort', abortFromCaller);
    close();
    throw new Error(`A streamed ${chart.name} source ended before supplying a non-empty batch.`);
  }
  let loadedCount: number;
  let pointCapacity: number;
  let storage: XyStreamStorage;
  const { name } = chart;
  let domain: StreamDomain;
  let columns: XyStreamColumns;
  let fields: GrowingFields | undefined;
  let view: XyStreamView | undefined;
  try {
    loadedCount = validateStreamBatch(first, dataSource.spec, 0, chart);
    const storageCapacity = normalizeStreamCapacity(
      dataSource.expectedCount ?? dataSource.initialCapacity,
      loadedCount,
    );
    pointCapacity = normalizeStreamCapacity(
      dataSource.initialCapacity ?? dataSource.expectedCount,
      loadedCount,
    );
    storage = new XyStreamStorage(first, {
      capacity: storageCapacity, chart, idAt: dataSource.idAt, isExpected: dataSource.expectedCount !== undefined,
    });
    storage.append(first);
    domain = new StreamDomain({ chart, given: dataSource.domain, spec: dataSource.spec, storage });
    if (clientView !== undefined) {
      storage.unpackStyles();
      fields = new GrowingFields(first.fields, { capacity: storageCapacity, chart: chart.name, isExpected: dataSource.expectedCount !== undefined });
      fields.check(first.fields, loadedCount);
      fields.append(first.fields);
    }
    columns = storage.getColumns();
    view = clientView && new XyStreamView(clientView, columns, fields!, chart.getFields);
    if (view !== undefined) domain.showView(view, false);
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    close();
    throw error;
  }
  let progress: XyStreamProgress = {
    capacity: pointCapacity,
    complete: false,
    ...(dataSource.expectedCount === undefined
      ? {}
      : { expectedCount: dataSource.expectedCount }),
    loadedCount,
  };
  let plot: T;
  try {
    onStreamProgress?.(progress);
    const mounting = mount(hostElement, {
      ...plotOptions,
      ...(view && { clientView: view.binding }),
      columns,
      dataDomain: domain.shown,
      pointCapacity,
      ...(first.packedStyles && view === undefined && chart.getPackedOptions?.(first.packedStyles, loadedCount, dataSource.maxPointSize)),
      spec: dataSource.spec,
      viewport: requestedViewport ?? createDefaultXyViewport(domain.shown),
    } as unknown as Options, () => {
      if (view !== undefined) return columns;
      // Only a WebGL2 mount expands the styles. Keep the existing source and
      // coordinate storage even when the automatic WebGPU attempt failed.
      storage.unpackStyles();
      return storage.getColumns();
    });
    plot = mounting instanceof Promise ? await mounting : mounting;
    // The chart has the ones of the first batch.
    storage.takePackedStyles();
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    if (!abortController.signal.aborted) abortController.abort(error);
    close();
    throw error;
  }
  let disposed = false;
  const originalUpdate = plot.update.bind(plot);
  let previousBounds = requestedViewport === undefined ? domain.shown : undefined;
  const viewportTracking = createStreamingViewportController({
    bounds: domain.shown,
    following: viewportPolicy === 'expand',
    equal: equalXyBounds,
    apply: (bounds, reason) => {
      const fitted = createDefaultXyViewport(bounds);
      const current = plot.commands.getStateSnapshot().viewport;
      // A fitted placeholder must give way to the first observed domain.
      // Keep any wider viewport the host supplied while following.
      const fit = reason === 'fit' || (previousBounds !== undefined && equalXyBounds(current, previousBounds));
      previousBounds = fit ? bounds : undefined;
      plot.commands.setViewport(fit ? fitted : {
        x: domain.expandRange(null, current.x, fitted.x),
        ...createYRanges(dataSource.spec.plots, (plot, axis) => {
          const range = getYRange(fitted, plot.id, axis?.id)!;
          return domain.expandRange(axis ?? plot.id, getYRange(current, plot.id, axis?.id) ?? range, range);
        }),
      }, reason);
    },
  });
  const stopZoomStart = pauseViewportFollowingOnInteraction
    ? plot.on('brushstart', (event) => {
        if (event.defaultAction === 'zoom') viewportTracking.pause();
      })
    : () => {};
  const stopFollowingUserViewport = pauseViewportFollowingOnInteraction
    ? bindStreamingViewportInteractions(viewportTracking.pause, (listener) => plot.on('viewportchange', listener))
    : () => {};

  /** Rows that the chart has. */
  let shownCount = loadedCount;
  /** Adds new rows to the client view. */
  const appendToView = (current: XyStreamView, { mask, rowCount }: AdmittedRows) => {
    columns = storage.getColumns(0, rowCount);
    const { evaluation, keepsPositions } = current.append(columns, mask);
    domain.showView(current, keepsPositions);
    return { clientView: evaluation, columns: evaluation.interactionColumns, sourceColumns: columns };
  };
  const gate = new StreamGate({
    async flush() {
      if (disposed) return;
      let sentDomain = domain.shown;
      await appendXyEngineData(plot, () => {
        const rows = gate.take();
        if (rows.rowCount === shownCount) return null;
        domain.admit(rows.rowCount);
        const packedStyles = storage.takePackedStyles();
        const startPoint = shownCount;
        shownCount = rows.rowCount;
        const appended = view === undefined ? { columns: storage.getColumns() } : appendToView(view, rows);
        sentDomain = domain.shown;
        return {
          capacity: pointCapacity,
          ...appended,
          dataDomain: sentDomain,
          ...(packedStyles && { packedStyles }),
          ...(dataSource.maxPointSize !== undefined && { maxPointSize: dataSource.maxPointSize }),
          startPoint,
        };
      });
      if (disposed) return;
      // The view changed while the chart took the rows.
      if (sentDomain !== domain.shown) originalUpdate({ dataDomain: domain.shown });
      viewportTracking.updateBounds(domain.shown);
    },
    getReceivedCount: () => loadedCount,
    getShownCount: () => shownCount,
    isDisposed: () => disposed,
  });
  if (view !== undefined) {
    const watched = view;
    gate.register(plot);
    // Without another batch, nothing else would notice.
    watched.watch({
      follow() {
        if (!disposed) viewportTracking.updateBounds(domain.shown);
      },
      getOptions(hasMoved) {
        if (hasMoved) domain.showView(watched, false);
        return { dataDomain: domain.shown };
      },
    });
  }
  const done = (async () => {
    try {
      await plot.interactive;
      await pumpStream({
        flush: () => gate.flush(),
        iterator,
        onStored() {
          if (disposed) return;
          progress = { ...progress, capacity: pointCapacity, loadedCount };
          onStreamProgress?.(progress);
        },
        signal: abortController.signal,
        store(batch) {
          const batchCount = validateStreamBatch(batch, dataSource.spec, loadedCount, chart);
          if (batchCount === 0) return 0;
          fields?.check(batch.fields, batchCount);
          storage.append(batch);
          fields?.append(batch.fields);
          domain.add(batchCount, (batch.columns as XyStreamColumns).axisByColumn);
          loadedCount += batchCount;
          pointCapacity = growStreamPointCapacity(pointCapacity, loadedCount, dataSource.expectedCount);
          return batchCount;
        },
      });
      await gate.finish(abortController.signal);
      await finishXyEngineData(plot);
      progress = { ...progress, complete: true };
      onStreamProgress?.(progress);
    } catch (error) {
      // A partial plot remains useful after a transport failure or explicit
      // abort. Leave preview mode and schedule its normal settled frame.
      // Nothing here replaces the first error.
      if (!disposed) await finishXyEngineData(plot).catch(() => undefined);
      throw error;
    } finally {
      signal?.removeEventListener('abort', abortFromCaller);
      close();
      gate.close();
    }
  })();
  void done.catch(() => undefined);

  const originalDispose = plot.dispose.bind(plot);
  const streaming: XyStreamingController = {
    ...viewportTracking.controller,
    abort(reason = new DOMException('Stream loading was aborted.', 'AbortError')) {
      if (!abortController.signal.aborted) abortController.abort(reason);
      close();
    },
    done,
    getColumns: () => gate.isLinked ? columns : storage.getColumns(),
    getProgress: () => progress,
    ...(view && { view: view.view }),
  };
  return Object.assign(plot, {
    dispose() {
      if (disposed) return;
      disposed = true;
      stopFollowingUserViewport();
      stopZoomStart();
      viewportTracking.dispose();
      streaming.abort();
      originalDispose();
    },
    streaming,
    update(updateOptions: Parameters<typeof originalUpdate>[0]) {
      if (disposed) return;
      if (
        updateOptions.columns !== undefined ||
        updateOptions.dataDomain !== undefined ||
        updateOptions.spec !== undefined
      ) {
        throw new Error(
          `A streamed ${name} plot owns columns, dataDomain, and spec through dataSource.`,
        );
      }
      if (updateOptions.viewport !== undefined && pauseViewportFollowingOnInteraction &&
        !equalXyBounds(updateOptions.viewport, plot.commands.getStateSnapshot().viewport)) viewportTracking.pause();
      originalUpdate(updateOptions);
    },
  });
}

/** @internal */
export function validateStreamBatch(
  { columns, packedStyles }: XyStreamBatch, spec: XyPlotSpec, startPoint: number, { getYKeys, name }: XyStreamChart,
): number {
  const count = columns.x.length;
  const checkLength = (length: number | undefined, column: string, expected = count) => {
    if (length !== expected) throw new Error(`Streamed ${name} column "${column}" must contain ${expected} values.`);
  };
  checkLength(columns.ids.length, 'ids');
  if (columns.xOrder !== undefined) {
    throw new Error(`Streamed ${name} batches must arrive in display order; xOrder is unsupported.`);
  }
  for (const plot of spec.plots) {
    for (const yKey of getYKeys(plot)) checkLength(columns.y[yKey]?.length, yKey);
  }
  for (const [key, values] of getOptionalColumns(columns)) checkLength(values.length, key);
  if (packedStyles !== undefined) checkLength(packedStyles.length, 'packedStyles');
  if (columns.color !== undefined) {
    checkLength(columns.color.length, 'color', columns.color instanceof Uint8Array ? count * 4 : count);
  }
  for (let index = 0; index < (columns.sourceIndex?.length ?? 0); index += 1) {
    if (columns.sourceIndex![index] !== startPoint + index) {
      throw new Error(`Streamed ${name} sourceIndex values must be contiguous source order.`);
    }
  }
  return count;
}

/** @internal */
export async function readNextNonEmptyBatch(
  iterator: AsyncIterator<XyStreamBatch>,
  signal: AbortSignal,
): Promise<XyStreamBatch | null> {
  while (true) {
    throwIfAborted(signal);
    const result = await nextWithAbort(iterator, signal);
    if (result.done) return null;
    if (result.value.columns.x.length > 0) return result.value;
  }
}

/** @internal */
export function validateStreamCountHint(chart: string, value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
    throw new Error(`Streamed ${chart} ${name} must be a positive safe integer.`);
  }
}

/** @internal */
export function normalizeStreamCapacity(requested: number | undefined, required: number): number {
  if (requested !== undefined && requested >= required) return requested;
  let capacity = 65_536;
  while (capacity < required) capacity *= 2;
  return capacity;
}

function growStreamPointCapacity(
  current: number,
  required: number,
  expectedCount: number | undefined,
): number {
  if (required <= current) return current;
  let capacity = current;
  while (capacity < required) capacity *= 2;
  return expectedCount === undefined || expectedCount < required
    ? capacity
    : Math.min(capacity, expectedCount);
}

function equalXyBounds(a: XyViewport, b: XyViewport): boolean {
  const equalRanges = (first: XyViewport['yByPlot'], second: XyViewport['yByPlot']) =>
    Object.keys(first).length === Object.keys(second).length && Object.entries(first).every(([id, range]) =>
      range.min === second[id]?.min && range.max === second[id]?.max);
  return a.x.min === b.x.min && a.x.max === b.x.max &&
    equalRanges(a.yByPlot, b.yByPlot) &&
    (a.yByAxis === b.yByAxis || (Object.keys(a.yByAxis ?? {}).length === Object.keys(b.yByAxis ?? {}).length &&
      Object.entries(a.yByAxis ?? {}).every(([id, ranges]) => equalRanges(ranges, b.yByAxis?.[id] ?? {}))));
}

/** @internal */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw signal.reason ?? new DOMException('Stream loading was aborted.', 'AbortError');
  }
}

/** @internal */
export function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0));
}
