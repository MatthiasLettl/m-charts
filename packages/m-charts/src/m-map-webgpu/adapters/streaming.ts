import { GrowingFields } from '../../client-data-view/core/growingFields.js';
import { StreamGate, type AdmittedRows } from '../../client-data-view/core/streamGate.js';
import { pumpStream } from '../../plot-engine/core/streamPump.js';
import { closeIterator } from '../../plot-engine/core/streamSource.js';
import {
  bindStreamingViewportInteractions, createStreamingViewportController, type StreamingViewportController,
} from '../../plot-engine/core/streamingViewport.js';
import { getMapLayerKeys } from '../../m-map/core/spec.js';
import type { MapBounds, MapColumns, MapPlotSpec } from '../../m-map/core/types.js';
import { extendMapDomain } from '../../m-map/core/viewport.js';
import { getMapInternals } from '../../m-map/engine/createMapEngine.js';
import type { MapPlotInstance } from '../../m-map/engine/types.js';
import { getSeriesField } from '../../xy-plot/core/clientView.js';
import type { XyColumns, XyPlotSpec } from '../../xy-plot/core/types.js';
import { XyStreamStorage } from '../../xy-plot/engine/streamColumns.js';
import { skipRows } from '../../xy-plot/engine/streamDomain.js';
import {
  normalizeStreamCapacity, readNextNonEmptyBatch, throwIfAborted, validateStreamBatch, validateStreamCountHint,
  type XyStreamBatch, type XyStreamChart, type XyStreamOptions, type XyStreamProgress, type XyStreamSource, type XyStreamingController,
} from '../../xy-plot/engine/streaming.js';
import { XyStreamView } from '../../xy-plot/engine/streamView.js';
import { createMapWebgpuPlot } from '../engine/createMapWebgpuPlot.js';
import type { MapWebgpuPlotInstance, MapWebgpuPlotOptions } from '../engine/types.js';

/** Leave rows out or filter them with `clientView` instead of hiding them with `activeMask`. */
export interface MapStreamBatch extends Pick<XyStreamBatch, 'fields'> {
  readonly columns: Omit<MapColumns, 'activeMask'>;
}

/** `domain` keeps the area stable that a stream shows from the start. */
export interface MapStreamSource extends Pick<XyStreamSource, 'expectedCount' | 'idAt' | 'initialCapacity'> {
  readonly batches: AsyncIterable<MapStreamBatch>;
  readonly domain?: MapBounds;
  readonly spec: MapPlotSpec;
}

export type MapStreamProgress = XyStreamProgress;

export interface MapStreamingController extends StreamingViewportController<MapBounds | null>, Pick<XyStreamingController, 'view'> {
  readonly done: Promise<void>;
  abort(reason?: unknown): void;
  getColumns(): MapColumns;
  getProgress(): MapStreamProgress;
}

export interface MapWebgpuStreamingPlotOptions extends Omit<MapWebgpuPlotOptions, 'clientView' | 'columns' | 'spec'>, Pick<XyStreamOptions, 'clientView'> {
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
    clientView, dataSource, onStreamProgress, pauseViewportFollowingOnInteraction = true, signal,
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
    if (dataSource.domain === undefined) bounds = extendMapDomain(bounds, columns, spec);
  };
  let plot: T;
  let storage: XyStreamStorage;
  let fields: GrowingFields | undefined;
  let view: XyStreamView | undefined;
  const getColumns = (start?: number, end?: number) => storage.getColumns(start, end) as MapColumns;
  const getProgress = (complete = false): MapStreamProgress => ({
    capacity: storage.capacity, complete, ...(expectedCount !== undefined && { expectedCount }), loadedCount: storage.count,
  });
  let progress: MapStreamProgress;
  try {
    const start = await readNextNonEmptyBatch(iterator, abortController.signal);
    if (start === null) throw new Error('A streamed map source ended before supplying a non-empty batch.');
    const first = readRotation(start);
    const count = validate(first, 0);
    const size = { capacity: normalizeStreamCapacity(expectedCount ?? initialCapacity, count), isExpected: expectedCount !== undefined };
    storage = new XyStreamStorage(first, { ...size, chart, idAt: dataSource.idAt });
    storage.append(first);
    const columns = getColumns();
    if (clientView !== undefined) {
      fields = new GrowingFields(first.fields, { ...size, chart: chart.name });
      fields.check(first.fields, count);
      fields.append(first.fields);
      view = new XyStreamView(clientView, columns as XyColumns, fields, getSeriesField);
    }
    extendBounds(view?.hasOwnPositions === true ? skipRows(view.evaluation.interactionColumns, 0) as MapColumns : columns);
    progress = getProgress();
    onStreamProgress?.(progress);
    plot = await mount(hostElement, {
      ...plotOptions, ...(view && { clientView: view.binding }), columns, spec,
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

  /** Rows that the map has. */
  let shownCount = storage.count;
  let shownColumns = getColumns();
  let hadOwnPositions = view?.hasOwnPositions === true;
  const measureView = ({ evaluation, hasOwnPositions }: XyStreamView, keepsPositions: boolean, startPoint: number) => {
    const isKnown = hasOwnPositions === hadOwnPositions && keepsPositions;
    if (!isKnown) bounds = dataSource.domain ?? null;
    hadOwnPositions = hasOwnPositions;
    extendBounds(skipRows(evaluation.interactionColumns, isKnown ? startPoint : 0) as MapColumns);
  };
  /** Adds the new rows to the client view. */
  const appendToView = (current: XyStreamView, startPoint: number, { mask, rowCount }: AdmittedRows): MapColumns => {
    shownColumns = getColumns(0, rowCount);
    const { evaluation, keepsPositions } = current.append(shownColumns as XyColumns, mask);
    measureView(current, keepsPositions, startPoint);
    return evaluation.interactionColumns as MapColumns;
  };
  const gate = new StreamGate({
    flush() {
      if (isDisposed) return;
      const rows = gate.take();
      const startPoint = shownCount;
      if (rows.rowCount === startPoint) return;
      shownCount = rows.rowCount;
      if (view === undefined) extendBounds(getColumns(startPoint));
      getMapInternals(plot).append({ columns: view === undefined ? getColumns() : appendToView(view, startPoint, rows), startPoint });
      if (!isDisposed) tracking.updateBounds(bounds);
    },
    getReceivedCount: () => storage.count,
    getShownCount: () => shownCount,
    isDisposed: () => isDisposed,
  });
  if (view !== undefined) {
    const watched = view;
    gate.register(plot);
    // Without another batch, nothing else would notice.
    watched.watch({
      follow() {
        if (!isDisposed) tracking.updateBounds(bounds);
      },
      getOptions(hasMoved) {
        if (hasMoved && dataSource.domain === undefined) measureView(watched, false, 0);
        return {};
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
          if (isDisposed) return;
          progress = getProgress();
          onStreamProgress?.(progress);
        },
        signal: abortController.signal,
        store(next) {
          const batch = readRotation(next);
          const count = validate(batch, storage.count);
          if (count === 0) return 0;
          fields?.check(batch.fields, count);
          storage.append(batch);
          fields?.append(batch.fields);
          return count;
        },
      });
      await gate.finish(abortController.signal);
      progress = getProgress(true);
      onStreamProgress?.(progress);
    } finally {
      // A partial map stays useful after a failure or an abort.
      gate.close();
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
    getColumns: () => gate.isLinked ? shownColumns : getColumns(),
    getProgress: () => progress,
    ...(view && { view: view.view }),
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
