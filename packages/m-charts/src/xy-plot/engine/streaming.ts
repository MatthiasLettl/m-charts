import { closeIterator, nextWithAbort } from '../../plot-engine/core/streamSource.js';
import {
  bindStreamingViewportInteractions, createStreamingViewportController, type StreamingViewportController,
} from '../../plot-engine/core/streamingViewport.js';
import type { XyEncodedAxis } from '../core/encodedAxis.js';
import {
  createDefaultXyViewport, createPaddedXyDomainRange, encodedRange, observedRange, type XyDataDomain,
} from '../core/transforms.js';
import type { XyColorArray, XyColumns, XyPlotSpec, XyRange, XyRecordIdentity, XyTypedNumericArray, XyViewport } from '../core/types.js';
import { appendXyEngineData, finishXyEngineData } from './createXyEngine.js';
import type { XyEngineOptions, XyPlotInstance } from './types.js';

/** Columns of every chart on the X/Y engine, with the ones that only some of them use. */
export type XyStreamColumns = XyColumns & {
  readonly axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
  readonly series?: Uint8Array | Uint16Array | Uint32Array;
  readonly width?: Float32Array;
};

export interface XyStreamBatch<Columns = XyColumns> {
  readonly columns: Columns;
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
}

/** Options that the stream adds to the ones of a plot. */
export interface XyStreamOptions<Source = XyStreamSource> {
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
  createStyleColumns?(capacity: number): StyleColumns;
  decodePackedStyles?(words: Uint32Array, count: number, target: StyleColumns, offset: number): void;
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
  options: XyStreamOptions & Omit<Options, 'columns' | 'dataDomain' | 'spec' | 'viewport'>,
  mount: (host: HTMLElement, settings: Options, styledColumns: () => XyColumns) => T | Promise<T>,
  chart: XyStreamChart,
): Promise<Omit<T, 'update'> & {
  readonly streaming: XyStreamingController;
  update(options: Partial<Omit<Options, 'columns' | 'dataDomain' | 'spec'>>): void;
}> {
  const {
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
  let storage: StreamColumnStorage;
  const { name } = chart;
  let dataDomain: XyDataDomain;
  const { extendDomain, expandRange } = createStreamDomainTracker(dataSource.spec, chart);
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
    storage = createStreamColumnStorage(
      first.columns,
      storageCapacity,
      dataSource.idAt,
      first.packedStyles,
    );
    appendStreamColumns(storage, first, 0, chart);
    dataDomain = dataSource.domain ?? extendDomain(createVisibleStreamColumns(storage, loadedCount));
    updateStreamAxisDomains(storage, dataDomain, dataSource.spec, chart);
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
      columns: createVisibleStreamColumns(storage, loadedCount),
      dataDomain,
      pointCapacity,
      ...(first.packedStyles && chart.getPackedOptions?.(first.packedStyles, loadedCount, dataSource.maxPointSize)),
      spec: dataSource.spec,
      viewport: requestedViewport ?? createDefaultXyViewport(dataDomain),
    } as unknown as Options, () => {
      // Only a WebGL2 mount expands the styles. Keep the existing source and
      // coordinate storage even when the automatic WebGPU attempt failed.
      if (first.packedStyles && chart.createStyleColumns && chart.decodePackedStyles) {
        const { color, colorFormat, ...columns } = chart.createStyleColumns(storage.capacity);
        chart.decodePackedStyles(first.packedStyles, loadedCount, { color, colorFormat, ...columns }, 0);
        Object.assign(storage, { color, colorFormat, columns: { ...storage.columns, ...columns }, decodePacked: true });
      }
      return createVisibleStreamColumns(storage, loadedCount);
    });
    plot = mounting instanceof Promise ? await mounting : mounting;
  } catch (error) {
    signal?.removeEventListener('abort', abortFromCaller);
    if (!abortController.signal.aborted) abortController.abort(error);
    close();
    throw error;
  }
  let disposed = false;
  const originalUpdate = plot.update.bind(plot);
  let previousBounds = requestedViewport === undefined ? dataDomain : undefined;
  const viewportTracking = createStreamingViewportController({
    bounds: dataDomain,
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
        x: expandRange(null, current.x, fitted.x),
        yByPlot: Object.fromEntries(Object.entries(fitted.yByPlot).map(([id, range]) => [
          id, expandRange(id, current.yByPlot[id] ?? range, range),
        ])),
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

  const done = (async () => {
    let finishedAppend = false;
    try {
      await plot.interactive;
      while (!abortController.signal.aborted) {
        throwIfAborted(signal);
        const result = await nextWithAbort(iterator, abortController.signal);
        if (result.done) break;
        const batch = result.value;
        const batchCount = validateStreamBatch(batch, dataSource.spec, loadedCount, chart);
        if (batchCount === 0) continue;
        ensureStreamColumnCapacity(storage, loadedCount + batchCount);
        appendStreamColumns(storage, batch, loadedCount, chart);
        const startPoint = loadedCount;
        loadedCount += batchCount;
        pointCapacity = growStreamPointCapacity(
          pointCapacity,
          loadedCount,
          dataSource.expectedCount,
        );
        if (dataSource.domain === undefined) {
          dataDomain = extendDomain(batch.columns);
        }
        updateStreamAxisDomains(storage, dataDomain, dataSource.spec, chart);
        const columns = createVisibleStreamColumns(storage, loadedCount);
        await appendXyEngineData(plot, {
          capacity: pointCapacity,
          columns,
          dataDomain,
          ...(batch.packedStyles === undefined
            ? {}
            : { packedStyles: batch.packedStyles }),
          ...(dataSource.maxPointSize === undefined
            ? {}
            : { maxPointSize: dataSource.maxPointSize }),
          startPoint,
        });
        if (disposed) break;
        viewportTracking.updateBounds(dataDomain);
        progress = {
          capacity: pointCapacity,
          complete: false,
          ...(dataSource.expectedCount === undefined
            ? {}
            : { expectedCount: dataSource.expectedCount }),
          loadedCount,
        };
        onStreamProgress?.(progress);
        // A source can resolve its next batch entirely through microtasks (for
        // example, decoded local pages). Explicitly yield once per append so
        // pointer, wheel, paint, and React progress work are never starved by a
        // long run of otherwise back-to-back CPU copies and GPU queue writes.
        await yieldToBrowser();
      }
      if (abortController.signal.aborted) {
        throw abortController.signal.reason ??
          new DOMException('Stream loading was aborted.', 'AbortError');
      }
      await finishXyEngineData(plot);
      finishedAppend = true;
      progress = { ...progress, complete: true };
      onStreamProgress?.(progress);
    } finally {
      // A partial plot remains useful after a transport failure or explicit
      // abort. Leave preview mode and schedule its normal settled frame.
      if (!finishedAppend && !disposed) {
        try {
          await finishXyEngineData(plot);
        } catch {
          // Preserve the original stream/startup error.
        }
      }
      signal?.removeEventListener('abort', abortFromCaller);
      close();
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
    getColumns: () => createVisibleStreamColumns(storage, loadedCount),
    getProgress: () => progress,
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
export interface StreamColumnStorage {
  axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
  capacity: number;
  color?: XyColorArray;
  colorFormat?: 'rgba8' | 'rgba32';
  /** Every optional column with one number per row. */
  columns: Record<string, XyTypedNumericArray>;
  decodePacked?: boolean;
  hasPackedStyles: boolean;
  ids: string[];
  idAt?: (sourceIndex: number) => string;
  recordIdentityBySourceIndex?: XyRecordIdentity[];
  tableBySourceIndex?: string[];
  x: XyTypedNumericArray;
  xKey?: string;
  y: Record<string, XyTypedNumericArray>;
}

const OPTIONAL_COLUMNS = ['opacity', 'series', 'shape', 'size', 'sourceIndex', 'width'] as const;

function getOptionalColumns(columns: XyStreamColumns): Record<string, XyTypedNumericArray> {
  const rotation = columns.rotation ?? columns.rotationRadians;
  return {
    ...Object.fromEntries(OPTIONAL_COLUMNS.flatMap((key) => {
      const values = columns[key];
      return values === undefined ? [] : [[key, values]];
    })),
    ...(rotation && { rotation }),
  };
}

/** @internal */
export function createStreamColumnStorage(
  template: XyStreamColumns, capacity: number, idAt: ((sourceIndex: number) => string) | undefined,
  packedStyles: Uint32Array | undefined,
): StreamColumnStorage {
  const { color, recordIdentityBySourceIndex, tableBySourceIndex, x, xKey, y } = template;
  return {
    capacity,
    columns: allocateColumns(getOptionalColumns(template), capacity),
    hasPackedStyles: packedStyles !== undefined,
    ids: idAt === undefined ? new Array<string>(capacity) : [],
    ...(idAt && { idAt }),
    x: allocateNumericLike(x, capacity),
    y: allocateColumns(y, capacity),
    ...(xKey !== undefined && { xKey }),
    ...(color instanceof Uint8Array
      ? { color: new Uint8Array(capacity * 4), colorFormat: 'rgba8' as const }
      : color instanceof Uint32Array ? { color: new Uint32Array(capacity), colorFormat: 'rgba32' as const } : {}),
    ...(recordIdentityBySourceIndex && { recordIdentityBySourceIndex: new Array(capacity) }),
    ...(tableBySourceIndex && { tableBySourceIndex: new Array<string>(capacity) }),
  };
}

function allocateColumns(columns: Readonly<Record<string, XyTypedNumericArray>>, capacity: number) {
  return Object.fromEntries(Object.entries(columns).map(([key, values]) => [key, allocateNumericLike(values, capacity)]));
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
  for (const [key, values] of Object.entries(getOptionalColumns(columns))) checkLength(values.length, key);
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
export function ensureStreamColumnCapacity(storage: StreamColumnStorage, required: number): void {
  if (required <= storage.capacity) return;
  let capacity = storage.capacity;
  while (capacity < required) capacity *= 2;
  const growAll = (columns: Record<string, XyTypedNumericArray>) =>
    Object.fromEntries(Object.entries(columns).map(([key, values]) => [key, growNumericArray(values, capacity)]));
  storage.x = growNumericArray(storage.x, capacity);
  storage.y = growAll(storage.y);
  storage.columns = growAll(storage.columns);
  if (storage.color !== undefined) {
    const length = storage.color instanceof Uint8Array ? capacity * 4 : capacity;
    storage.color = growNumericArray(storage.color, length) as XyColorArray;
  }
  if (storage.idAt === undefined) storage.ids.length = capacity;
  if (storage.recordIdentityBySourceIndex !== undefined) storage.recordIdentityBySourceIndex.length = capacity;
  if (storage.tableBySourceIndex !== undefined) storage.tableBySourceIndex.length = capacity;
  storage.capacity = capacity;
}

/** @internal */
export function appendStreamColumns(
  storage: StreamColumnStorage, { columns: batch, packedStyles }: XyStreamBatch, offset: number,
  { decodePackedStyles, name }: XyStreamChart,
): void {
  const copy = (target: XyTypedNumericArray | undefined, source: XyTypedNumericArray | undefined, column: string, at = offset) => {
    if (target === undefined && source === undefined) return;
    if (target === undefined || source?.constructor !== target.constructor) {
      throw new Error(`Streamed ${name} column "${column}" changed its storage between batches.`);
    }
    target.set(source, at);
  };
  if (storage.hasPackedStyles !== (packedStyles !== undefined)) {
    throw new Error(`Streamed ${name} packed-style storage changed between batches.`);
  }
  copy(storage.x, batch.x, 'x');
  for (const [key, target] of Object.entries(storage.y)) copy(target, batch.y[key], key);
  if (storage.idAt === undefined) {
    for (let index = 0; index < batch.ids.length; index += 1) storage.ids[offset + index] = batch.ids[index]!;
  }
  const columns = getOptionalColumns(batch);
  if (packedStyles !== undefined && storage.decodePacked === true) {
    decodePackedStyles!(packedStyles, batch.x.length, {
      ...storage.columns, color: storage.color, colorFormat: storage.colorFormat,
    }, offset);
    copy(storage.columns.sourceIndex, columns.sourceIndex, 'sourceIndex');
  } else {
    copy(storage.color, batch.color, 'color', storage.color instanceof Uint8Array ? offset * 4 : offset);
    for (const key of new Set([...Object.keys(storage.columns), ...Object.keys(columns)])) copy(storage.columns[key], columns[key], key);
  }
  copyMetadata(storage.tableBySourceIndex, batch.tableBySourceIndex, offset, `${name} table`);
  copyMetadata(storage.recordIdentityBySourceIndex, batch.recordIdentityBySourceIndex, offset, `${name} record identity`);
  // The record encoder can discover more categories or the first timestamp
  // on a later page. Publish that metadata along with the appended values.
  const { axisByColumn } = batch as XyStreamColumns;
  if (axisByColumn) storage.axisByColumn = axisByColumn;
}

function copyMetadata<T>(target: T[] | undefined, source: readonly T[] | undefined, offset: number, name: string): void {
  if (target === undefined && source === undefined) return;
  if (target === undefined || source === undefined) {
    throw new Error(`Streamed ${name} metadata changed between batches.`);
  }
  for (let index = 0; index < source.length; index += 1) target[offset + index] = source[index]!;
}

/** @internal */
export function createVisibleStreamColumns(storage: StreamColumnStorage, count: number): XyStreamColumns {
  const show = (columns: Record<string, XyTypedNumericArray>) =>
    Object.fromEntries(Object.entries(columns).map(([key, values]) => [key, values.subarray(0, count) as XyTypedNumericArray]));
  const { color, colorFormat, idAt, ids, recordIdentityBySourceIndex, tableBySourceIndex, xKey } = storage;
  const x = storage.x.subarray(0, count) as XyTypedNumericArray;
  const y = show(storage.y);
  const columns = show(storage.columns);
  const axisByColumn = storage.axisByColumn && Object.fromEntries(Object.entries(storage.axisByColumn).map(([key, axis]) => {
    const values = key === xKey ? x : y[key];
    return [key, values === undefined || axis.kind !== 'datetime-ns' ? axis : {
      ...axis, epochNsValues: createLazyEpochNsValues(axis.datetimeOriginNsBigInt, values, axis.encodedScaleMs ?? 1),
    }];
  }));
  return {
    ids: idAt === undefined ? createArrayPrefixView(ids, count) : createLazyStringArray(count, idAt),
    x,
    y,
    ...columns,
    ...(columns.rotation && { rotationRadians: columns.rotation }),
    ...(axisByColumn && { axisByColumn }),
    ...(xKey !== undefined && { xKey }),
    ...(color && { color: color.subarray(0, color instanceof Uint8Array ? count * 4 : count), colorFormat }),
    ...(recordIdentityBySourceIndex && {
      recordIdentityBySourceIndex: createArrayPrefixView(recordIdentityBySourceIndex, count),
    }),
    ...(tableBySourceIndex && { tableBySourceIndex: createArrayPrefixView(tableBySourceIndex, count) }),
  } as XyStreamColumns;
}

function updateStreamAxisDomains(
  storage: StreamColumnStorage,
  domain: XyDataDomain,
  spec: XyPlotSpec,
  { getYKeys }: XyStreamChart,
): void {
  if (storage.axisByColumn === undefined) return;
  const axisByColumn = { ...storage.axisByColumn };
  if (storage.xKey !== undefined && axisByColumn[storage.xKey] !== undefined) {
    axisByColumn[storage.xKey] = {
      ...axisByColumn[storage.xKey],
      domain: domain.x,
    } as XyEncodedAxis;
  }
  for (const plot of spec.plots) {
    const range = domain.yByPlot[plot.id];
    for (const yKey of getYKeys(plot)) {
      const axis = axisByColumn[yKey];
      if (axis !== undefined && range !== undefined) axisByColumn[yKey] = { ...axis, domain: range } as XyEncodedAxis;
    }
  }
  storage.axisByColumn = axisByColumn;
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

function allocateNumericLike(
  values: XyTypedNumericArray,
  length: number,
): XyTypedNumericArray {
  if (values instanceof Float64Array) return new Float64Array(length);
  if (values instanceof Float32Array) return new Float32Array(length);
  if (values instanceof Uint32Array) return new Uint32Array(length);
  if (values instanceof Uint16Array) return new Uint16Array(length);
  return new Uint8Array(length);
}

function growNumericArray(
  values: XyTypedNumericArray,
  length: number,
): XyTypedNumericArray {
  const next = allocateNumericLike(values, length);
  next.set(values);
  return next;
}

function createArrayPrefixView<T>(values: readonly T[], length: number): readonly T[] {
  return createReadonlyArrayView(length, (index) => values[index]);
}

function createReadonlyArrayView<T>(
  length: number,
  getValue: (index: number) => T | undefined,
): readonly T[] {
  return new Proxy({ length }, {
    get(target, property, receiver) {
      if (property === 'length') return target.length;
      if (property === 'toJSON') return () => Array.from(receiver as ArrayLike<T>);
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/u.test(property)) {
        const index = Number(property);
        return index < target.length ? getValue(index) : undefined;
      }
      return Reflect.get(Array.prototype, property, receiver);
    },
    has(target, property) {
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/u.test(property)) {
        return Number(property) < target.length;
      }
      return property === 'length' || property in Array.prototype;
    },
  }) as unknown as readonly T[];
}

// Merge raw extrema before padding. A single timestamp can have a large
// temporary display range, which must not become part of the observed data.
function createStreamDomainTracker(spec: XyPlotSpec, { getYKeys, needsX = false }: XyStreamChart) {
  const ranges = new Map<string | null, XyRange>();
  function extend(id: string | null, columns: readonly (readonly [XyTypedNumericArray, XyEncodedAxis | undefined])[], x?: XyTypedNumericArray) {
    const axis = columns[0]?.[1];
    // The encoded range also counts rows without a finite X.
    const readRange = (own: XyEncodedAxis | undefined) =>
      x !== undefined && own?.kind !== 'categorical' && own?.kind !== 'boolean' ? undefined : encodedRange(own);
    const encoded = readRange(axis);
    const found = columns.map(([values, own]) => {
      const ownRange = readRange(own);
      return ownRange === undefined ? observedRange(values, undefined, x) : values.some(Number.isFinite) ? ownRange : undefined;
    }).filter((range) => range !== undefined);
    const next = found.length === 0 ? undefined : found.reduce(mergeStreamRange);
    let extent = ranges.get(id);
    if (next) {
      extent = extent ? mergeStreamRange(extent, next) : next;
      ranges.set(id, extent);
    }
    if (extent && extent.min === extent.max) {
      // A stream may stay at one timestamp. Use a local display range until
      // the first distinct value arrives, as the schema encoder does.
      const unit = Math.max(1, Math.abs(extent.min) * Number.EPSILON);
      return createPaddedXyDomainRange({ min: extent.min - unit, max: extent.max + unit }, axis);
    }
    return createPaddedXyDomainRange(extent ?? encoded ?? { min: 0, max: 1 }, axis);
  }
  function extendDomain(columns: XyStreamColumns): XyDataDomain {
    const { axisByColumn: axes, x, xKey, y } = columns;
    return {
      x: extend(null, [[x, xKey === undefined ? undefined : axes?.[xKey]]]),
      yByPlot: Object.fromEntries(spec.plots.map((plot) => [
        plot.id, extend(plot.id, getYKeys(plot).map((yKey) => [y[yKey]!, axes?.[yKey]] as const), needsX ? x : undefined),
      ])),
    };
  }
  function expandRange(id: string | null, current: XyRange, fitted: XyRange) {
    const extent = ranges.get(id);
    if (!extent) return current;
    // Don't expand a supplied viewport to include provisional singleton padding.
    return mergeStreamRange(current, extent.min === extent.max ? extent : fitted);
  }
  return { extendDomain, expandRange };
}

function mergeStreamRange(current: XyRange, next: XyRange): XyRange {
  return { min: Math.min(current.min, next.min), max: Math.max(current.max, next.max) };
}

function equalXyBounds(a: XyViewport, b: XyViewport): boolean {
  return a.x.min === b.x.min && a.x.max === b.x.max &&
    Object.keys(a.yByPlot).length === Object.keys(b.yByPlot).length &&
    Object.entries(a.yByPlot).every(([id, range]) =>
      range.min === b.yByPlot[id]?.min && range.max === b.yByPlot[id]?.max);
}

/** @internal */
export function createLazyStringArray(
  length: number,
  getValue: (index: number) => string,
): readonly string[] {
  return createReadonlyArrayView(length, getValue);
}

/** @internal */
export function createLazyEpochNsValues(
  originNs: bigint,
  values: XyTypedNumericArray,
  encodedScaleMs = 1,
): readonly string[] {
  return createReadonlyArrayView(values.length, (index) => {
    const value = values[index]!;
    if (!Number.isFinite(value)) return '';
    return (originNs + BigInt(Math.round(value * encodedScaleMs * 1_000_000))).toString();
  });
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
