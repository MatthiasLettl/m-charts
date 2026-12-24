import { nextWithAbort, closeIterator } from '../../plot-engine/core/streamSource.js';
import {
  bindStreamingViewportInteractions, createStreamingViewportController, type StreamingViewportController,
} from '../../plot-engine/core/streamingViewport.js';
import { getMapLayerKeys } from '../../m-map/core/spec.js';
import type { MapBounds, MapColumns, MapPlotSpec } from '../../m-map/core/types.js';
import { calculateMapDomain } from '../../m-map/core/viewport.js';
import { getMapInternals } from '../../m-map/engine/createMapEngine.js';
import type { MapPlotInstance } from '../../m-map/engine/types.js';
import type { XyPlotSpec } from '../../xy-plot/core/types.js';
import {
  appendStreamColumns, createStreamColumnStorage, createVisibleStreamColumns, ensureStreamColumnCapacity, normalizeStreamCapacity,
  readNextNonEmptyBatch, throwIfAborted, validateStreamBatch, validateStreamCountHint, yieldToBrowser,
  type XyStreamBatch, type XyStreamChart, type XyStreamProgress, type XyStreamSource,
} from '../../xy-plot/engine/streaming.js';
import { createMapWebgpuPlot } from '../engine/createMapWebgpuPlot.js';
import type { MapWebgpuPlotInstance, MapWebgpuPlotOptions } from '../engine/types.js';

/** Leave rows out instead of hiding them with `activeMask`. */
export interface MapStreamBatch {
  readonly columns: Omit<MapColumns, 'activeMask'>;
}

/** `domain` keeps the area stable that a stream shows from the start. */
export interface MapStreamSource extends Pick<XyStreamSource, 'expectedCount' | 'idAt' | 'initialCapacity'> {
  readonly batches: AsyncIterable<MapStreamBatch>;
  readonly domain?: MapBounds;
  readonly spec: MapPlotSpec;
}

export type MapStreamProgress = XyStreamProgress;

export interface MapStreamingController extends StreamingViewportController<MapBounds | null> {
  readonly done: Promise<void>;
  abort(reason?: unknown): void;
  getColumns(): MapColumns;
  getProgress(): MapStreamProgress;
}

export interface MapWebgpuStreamingPlotOptions extends Omit<MapWebgpuPlotOptions, 'clientView' | 'columns' | 'spec'> {
  readonly dataSource: MapStreamSource;
  readonly onStreamProgress?: (progress: MapStreamProgress) => void;
  /** Disable the default pause binding when the application owns interaction policy. */
  readonly pauseViewportFollowingOnInteraction?: boolean;
  readonly signal?: AbortSignal;
  /** `expand` follows the data. The default without a viewport and a basemap. */
  readonly viewportPolicy?: 'expand' | 'preserve';
}

export type MapStream<T> = Omit<T, 'update'> & {
  readonly streaming: MapStreamingController;
  update(options: Partial<Omit<MapWebgpuPlotOptions, 'basemap' | 'clientView' | 'columns' | 'spec'>>): void;
};
export type MapWebgpuStreamingPlotInstance = MapStream<MapWebgpuPlotInstance>;

/** Shows a map after the first batch and appends the later ones. */
export function createMapWebgpuStreamingPlot(
  hostElement: HTMLElement, options: MapWebgpuStreamingPlotOptions,
): Promise<MapWebgpuStreamingPlotInstance> {
  return mountMapStream(hostElement, options, createMapWebgpuPlot);
}

/** @internal Acquire the source exactly once, including on an automatic renderer retry. */
export async function mountMapStream<T extends MapPlotInstance & { readonly interactive: Promise<void> }>(
  hostElement: HTMLElement,
  options: MapWebgpuStreamingPlotOptions,
  mount: (host: HTMLElement, settings: MapWebgpuPlotOptions) => T | Promise<T>,
): Promise<MapStream<T>> {
  const {
    dataSource, onStreamProgress, pauseViewportFollowingOnInteraction = true, signal,
    viewportPolicy = options.viewport === undefined && options.basemap === undefined ? 'expand' : 'preserve', ...plotOptions
  } = options;
  const { expectedCount, initialCapacity, spec } = dataSource;
  validateStreamCountHint('map', expectedCount, 'expectedCount');
  validateStreamCountHint('map', initialCapacity, 'initialCapacity');
  throwIfAborted(signal);

  const keys = [...new Set(spec.layers.flatMap(getMapLayerKeys))];
  const chart: XyStreamChart = { getYKeys: () => keys, name: 'map' };
  // The shared checks look for the columns of each subplot. A map has one.
  const columnSpec = { plots: [{ id: 'map' }] } as unknown as XyPlotSpec;
  const validate = (batch: XyStreamBatch, startPoint: number) => {
    if (batch.columns.activeMask !== undefined) throw new Error('Streamed map batches cannot hide rows with activeMask.');
    return validateStreamBatch(batch, columnSpec, startPoint, chart);
  };

  const abortController = new AbortController();
  const abortFromCaller = () => abortController.abort(signal?.reason);
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  const iterator = dataSource.batches[Symbol.asyncIterator]() as AsyncIterator<XyStreamBatch>;
  let isClosed = false;
  const close = () => {
    signal?.removeEventListener('abort', abortFromCaller);
    if (isClosed) return;
    isClosed = true;
    closeIterator(iterator);
  };

  let bounds: MapBounds | null = dataSource.domain ?? null;
  const extendBounds = (columns: MapColumns) => {
    if (dataSource.domain === undefined) bounds = mergeMapBounds(bounds, calculateMapDomain(columns, spec));
  };
  let loadedCount = 0;
  let plot: T;
  let storage: ReturnType<typeof createStreamColumnStorage>;
  const getColumns = () => createVisibleStreamColumns(storage, loadedCount) as MapColumns;
  const getProgress = (complete = false): MapStreamProgress => ({
    capacity: storage.capacity, complete, ...(expectedCount !== undefined && { expectedCount }), loadedCount,
  });
  let progress: MapStreamProgress;
  try {
    const start = await readNextNonEmptyBatch(iterator, abortController.signal);
    if (start === null) throw new Error('A streamed map source ended before supplying a non-empty batch.');
    const first = readRotation(start);
    const count = validate(first, 0);
    storage = createStreamColumnStorage(first.columns, normalizeStreamCapacity(expectedCount ?? initialCapacity, count), dataSource.idAt, undefined);
    appendStreamColumns(storage, first, 0, chart);
    loadedCount = count;
    const columns = getColumns();
    extendBounds(columns);
    progress = getProgress();
    onStreamProgress?.(progress);
    plot = await mount(hostElement, {
      ...plotOptions, columns, spec,
      ...(plotOptions.viewport === undefined && viewportPolicy === 'expand' && bounds !== null && { viewport: bounds }),
    });
  } catch (error) {
    close();
    throw error;
  }

  let isDisposed = false;
  const tracking = createStreamingViewportController<MapBounds | null>({
    apply(next, reason) {
      if (next !== null) plot.commands.setViewport(next, reason);
    },
    bounds,
    equal: (left, right) => left === right || (left !== null && right !== null && equalMapBounds(left, right)),
    following: viewportPolicy === 'expand',
  });
  const stops = pauseViewportFollowingOnInteraction ? [
    plot.on('brushstart', ({ defaultAction }) => {
      if (defaultAction === 'zoom') tracking.pause();
    }),
    bindStreamingViewportInteractions(tracking.pause, (listener) => plot.on('viewportchange', listener)),
  ] : [];

  const done = (async () => {
    try {
      await plot.interactive;
      while (!abortController.signal.aborted) {
        const result = await nextWithAbort(iterator, abortController.signal);
        if (result.done) break;
        const batch = readRotation(result.value);
        const count = validate(batch, loadedCount);
        if (count === 0) continue;
        ensureStreamColumnCapacity(storage, loadedCount + count);
        appendStreamColumns(storage, batch, loadedCount, chart);
        const startPoint = loadedCount;
        loadedCount += count;
        extendBounds(batch.columns as MapColumns);
        getMapInternals(plot).append({ columns: getColumns(), startPoint });
        if (isDisposed) break;
        tracking.updateBounds(bounds);
        progress = getProgress();
        onStreamProgress?.(progress);
        // Batches that are ready at once must not keep the page from painting.
        await yieldToBrowser();
      }
      throwIfAborted(abortController.signal);
      progress = getProgress(true);
      onStreamProgress?.(progress);
    } finally {
      // A partial map stays useful after a failure or an abort.
      if (!isDisposed) getMapInternals(plot).finish();
      close();
    }
  })();
  void done.catch(() => undefined);

  const dispose = plot.dispose.bind(plot);
  const update = plot.update.bind(plot);
  const streaming: MapStreamingController = {
    ...tracking.controller,
    abort(reason = new DOMException('Stream loading was aborted.', 'AbortError')) {
      if (!abortController.signal.aborted) abortController.abort(reason);
      close();
    },
    done,
    getColumns,
    getProgress: () => progress,
  };
  return Object.assign(plot, {
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      for (const stop of stops) stop();
      tracking.dispose();
      streaming.abort();
      dispose();
    },
    streaming,
    update(changes: Parameters<MapPlotInstance['update']>[0]) {
      if (isDisposed) return;
      if (changes.columns !== undefined || changes.spec !== undefined) {
        throw new Error('A streamed map owns columns and spec through dataSource.');
      }
      if (changes.viewport !== undefined && pauseViewportFollowingOnInteraction) tracking.pause();
      update(changes);
    },
  });
}

/** The shared storage only knows radians. */
function readRotation(batch: XyStreamBatch): XyStreamBatch {
  const { columns } = batch;
  if (columns.rotationDegrees === undefined || columns.rotationRadians !== undefined) return batch;
  return { ...batch, columns: { ...columns, rotation: columns.rotationDegrees.map((degrees) => degrees * Math.PI / 180) } };
}

const equalMapBounds = (left: MapBounds, right: MapBounds) =>
  left.altitude === right.altitude && left.x.min === right.x.min && left.x.max === right.x.max && left.y.min === right.y.min && left.y.max === right.y.max;

/** Longitudes form a circle, so the second area moves to where both together stay smallest. */
function mergeMapBounds(left: MapBounds | null, right: MapBounds | null): MapBounds | null {
  if (left === null || right === null) return left ?? right;
  const altitude = Math.max(left.altitude ?? 0, right.altitude ?? 0);
  const shared = { ...(altitude > 0 && { altitude }), y: mergeRange(left.y, right.y) };
  const [x] = [0, -360, 360]
    .map((shift) => ({ max: Math.max(left.x.max, right.x.max + shift), min: Math.min(left.x.min, right.x.min + shift) }))
    .sort((first, second) => first.max - first.min - (second.max - second.min));
  if (x!.max - x!.min >= 360) return { ...shared, x: { max: 180, min: -180 } };
  const offset = x!.min < -180 ? 360 : x!.min >= 180 ? -360 : 0;
  return { ...shared, x: { max: x!.max + offset, min: x!.min + offset } };
}

const mergeRange = (left: MapBounds['y'], right: MapBounds['y']) => ({ max: Math.max(left.max, right.max), min: Math.min(left.min, right.min) });
