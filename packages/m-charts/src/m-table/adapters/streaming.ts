import { closeIterator, nextWithAbort } from '../../plot-engine/core/streamSource.js';
import { createStreamingViewportController, type StreamingViewportController } from '../../plot-engine/core/streamingViewport.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import { throwIfAborted, validateStreamCountHint, yieldToBrowser, type XyStreamProgress } from '../../xy-plot/engine/streaming.js';
import { getTableRowCount } from '../core/columns.js';
import { equalTableViewports } from '../core/layout.js';
import type { TableColumns, TableColumnValues, TablePlotSpec } from '../core/types.js';
import { getTableInternals } from '../engine/createTableEngine.js';
import { createTablePlot } from '../engine/createTablePlot.js';
import type { TablePlotInstance, TablePlotOptions, TablePlotUpdateOptions } from '../engine/types.js';

/** Leave rows out instead of hiding them with `activeMask`. */
export interface TableStreamBatch {
  readonly columns: Omit<TableColumns, 'activeMask'>;
}

export interface TableStreamSource {
  readonly batches: AsyncIterable<TableStreamBatch>;
  /** Allocation hint only. Streams may exceed it. */
  readonly expectedCount?: number;
  readonly initialCapacity?: number;
  /** Every column of the first batch by default. */
  readonly spec?: TablePlotSpec;
}

export type TableStreamProgress = XyStreamProgress;

/** The bounds are the number of rows. Following keeps the newest ones in view. */
export interface TableStreamingController extends StreamingViewportController<number> {
  readonly done: Promise<void>;
  abort(reason?: unknown): void;
  getColumns(): TableColumns;
  getProgress(): TableStreamProgress;
}

export interface TableStreamingOptions extends Omit<TablePlotOptions, 'clientView' | 'columns' | 'spec'> {
  readonly dataSource: TableStreamSource;
  readonly onStreamProgress?: (progress: TableStreamProgress) => void;
  /** Disable the default pause binding when the application owns interaction policy. */
  readonly pauseViewportFollowingOnInteraction?: boolean;
  readonly signal?: AbortSignal;
  /** `expand` follows the newest rows while the table has no sort. Default `preserve`. */
  readonly viewportPolicy?: 'expand' | 'preserve';
}

export type TableStream<T> = Omit<T, 'update'> & {
  readonly streaming: TableStreamingController;
  update(options: Omit<TablePlotUpdateOptions, 'columns' | 'spec'>): void;
};

/** Shows a table after the first batch and appends the later ones. */
export function createTableStreamingPlot(hostElement: HTMLElement, options: TableStreamingOptions): Promise<TableStream<TablePlotInstance>> {
  return mountTableStream(hostElement, options, createTablePlot);
}

/** @internal */
export async function mountTableStream<T extends TablePlotInstance>(
  hostElement: HTMLElement, options: TableStreamingOptions, mount: (host: HTMLElement, settings: TablePlotOptions) => Promise<T> | T,
): Promise<TableStream<T>> {
  const { dataSource, onStreamProgress, pauseViewportFollowingOnInteraction = true, signal, viewportPolicy = 'preserve', ...plotOptions } = options;
  const { expectedCount, initialCapacity, spec } = dataSource;
  validateStreamCountHint('table', expectedCount, 'expectedCount');
  validateStreamCountHint('table', initialCapacity, 'initialCapacity');
  throwIfAborted(signal);

  const abortController = new AbortController();
  const abortFromCaller = () => abortController.abort(signal?.reason);
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  const iterator = dataSource.batches[Symbol.asyncIterator]();
  let isClosed = false;
  const close = () => {
    signal?.removeEventListener('abort', abortFromCaller);
    if (isClosed) return;
    isClosed = true;
    closeIterator(iterator);
  };

  let plot: T;
  let progress: TableStreamProgress;
  let storage: TableStreamStorage;
  const getProgress = (complete = false): TableStreamProgress => ({
    capacity: storage.capacity, complete, ...(expectedCount !== undefined && { expectedCount }), loadedCount: storage.rowCount,
  });
  /** The next batch with rows, or null at the end. */
  const readBatch = async () => {
    for (;;) {
      const { done, value } = await nextWithAbort(iterator, abortController.signal);
      if (done) return null;
      if (getTableRowCount(value.columns) > 0) return value;
    }
  };
  try {
    const first = await readBatch();
    if (first === null) throw new Error('A streamed table source ended before supplying a non-empty batch.');
    storage = new TableStreamStorage(first, Math.max(getTableRowCount(first.columns), expectedCount ?? initialCapacity ?? 0));
    storage.append(first);
    progress = getProgress();
    onStreamProgress?.(progress);
    plot = await mount(hostElement, { ...plotOptions, columns: storage.getColumns(), ...(spec && { spec }) });
  } catch (error) {
    close();
    throw error;
  }

  let isDisposed = false;
  // Sorted rows arrive anywhere, so there is no newest end to follow.
  const hasNewestEnd = () => plot.commands.getStateSnapshot().sort.length === 0;
  const tracking = createStreamingViewportController<number>({
    apply(rowCount, reason) {
      const newest = hasNewestEnd() && { top: rowCount };
      // Resuming also ends a zoom, whose rows never get new ones, and makes the rows as high as usual.
      if (reason === 'fit') plot.commands.setViewport({ rowHeight: Number.MAX_VALUE, rows: null, ...newest }, reason);
      else if (newest) plot.commands.setViewport(newest, reason);
    },
    bounds: storage.rowCount,
    equal: (left, right) => left === right,
    following: viewportPolicy === 'expand',
  });
  // With less room the newest rows would wait below until the next batch.
  const keepNewest = plot.on('layoutchange', ({ layout: { bodyHeightCssPx, rowCount, viewport } }) => {
    const isBelow = viewport.top + bodyHeightCssPx / viewport.rowHeight < rowCount - 0.01;
    if (isBelow && tracking.controller.getViewportFollowing() && hasNewestEnd()) plot.commands.setViewport({ top: storage.rowCount }, 'stream');
  });
  const stops = pauseViewportFollowingOnInteraction ? [
    keepNewest,
    plot.on('brushstart', ({ defaultAction }) => {
      if (defaultAction === 'zoom') tracking.pause();
    }),
    plot.on('viewportchange', ({ reason }) => {
      if (!['fit', 'resize', 'rows', 'stream'].includes(reason)) tracking.pause();
    }),
  ] : [keepNewest];
  if (viewportPolicy === 'expand' && hasNewestEnd()) plot.commands.setViewport({ top: storage.rowCount }, 'stream');

  const done = (async () => {
    try {
      while (!abortController.signal.aborted) {
        const batch = await readBatch();
        if (batch === null) break;
        storage.append(batch);
        getTableInternals(plot).append(storage.getColumns());
        if (isDisposed) break;
        tracking.updateBounds(storage.rowCount);
        progress = getProgress();
        onStreamProgress?.(progress);
        // Batches that are ready at once must not keep the page from painting.
        await yieldToBrowser();
      }
      throwIfAborted(abortController.signal);
      progress = getProgress(true);
      onStreamProgress?.(progress);
    } finally {
      // A partial table stays useful after a failure or an abort.
      if (!isDisposed) getTableInternals(plot).finishAppend();
      close();
    }
  })();
  void done.catch(() => undefined);

  const dispose = plot.dispose.bind(plot);
  const update = plot.update.bind(plot);
  const streaming: TableStreamingController = {
    ...tracking.controller,
    abort(reason = new DOMException('Stream loading was aborted.', 'AbortError')) {
      if (!abortController.signal.aborted) abortController.abort(reason);
      close();
    },
    done,
    getColumns: () => storage.getColumns(),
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
    update(changes: TablePlotUpdateOptions) {
      if (isDisposed) return;
      if (changes.columns !== undefined || changes.spec !== undefined) {
        throw new Error('A streamed table owns columns and spec through dataSource.');
      }
      const { viewport } = plot.commands.getStateSnapshot();
      if (pauseViewportFollowingOnInteraction && !equalTableViewports({ ...viewport, ...changes.viewport }, viewport)) tracking.pause();
      update(changes);
    },
  });
}

type StreamArray = Extract<TableColumnValues, ArrayBufferView>;
type StreamValues = StreamArray | unknown[];

const isTyped = (values: unknown): values is StreamArray => ArrayBuffer.isView(values);

/** Typed arrays with room for more rows. Other values are in arrays that grow by themselves. */
class TableStreamStorage {
  capacity: number;
  rowCount = 0;
  private axisByColumn: TableColumns['axisByColumn'];
  /** Values that every row has, by the name of the column and with the numbers per row. */
  private readonly columns = new Map<string, { perRow: number; values: StreamValues }>();
  /** Exact times by the name of the column, with empty texts for batches that only have encoded ones. */
  private readonly exactTimes = new Map<string, string[]>();
  private readonly colorFormat: TableColumns['colorFormat'];

  constructor({ columns }: TableStreamBatch, capacity: number) {
    this.capacity = capacity;
    this.colorFormat = columns.colorFormat;
    for (const [name, { perRow, values }] of listColumns(columns)) {
      this.columns.set(name, { perRow, values: isTyped(values) ? allocate(values, capacity * perRow) : [] });
    }
  }

  /** Checks a batch first, so that a wrong one leaves nothing behind. */
  append({ columns }: TableStreamBatch): void {
    const count = getTableRowCount(columns);
    if ((columns as TableColumns).activeMask !== undefined) throw new Error('Streamed table batches cannot hide rows with activeMask.');
    const batch = listColumns(columns);
    for (const name of new Set([...this.columns.keys(), ...batch.keys()])) {
      const [own, next] = [this.columns.get(name), batch.get(name)];
      if (own === undefined || next === undefined || isTyped(own.values) !== isTyped(next.values) || own.perRow !== next.perRow ||
        (isTyped(own.values) && own.values.constructor !== next.values.constructor)) {
        throw new Error(`Streamed table column "${name}" changed its storage between batches.`);
      }
      if (next.values.length !== count * next.perRow) {
        throw new Error(`Streamed table column "${name}" must contain ${count * next.perRow} values.`);
      }
    }
    const { sourceIndex } = columns;
    for (let row = 0; row < (sourceIndex?.length ?? 0); row += 1) {
      if (sourceIndex![row] !== this.rowCount + row) throw new Error('Streamed table sourceIndex values must be contiguous source order.');
    }
    for (const [key, axis] of Object.entries(columns.axisByColumn ?? {})) {
      // Its values belong to the rows of one batch.
      if (axis.kind === 'numeric' && axis.indexDisplay !== undefined) throw new Error(`Streamed table column "${key}" cannot use indexDisplay.`);
      const values = this.columns.get(VALUE + key)?.values;
      if (values === undefined || isSameEncoding(this.axisByColumn?.[key], axis)) continue;
      // The first time of a column can come late. Only numbers use an encoding.
      for (let row = 0; row < this.rowCount; row += 1) {
        if (typeof values[row] === 'number' && !Number.isNaN(values[row])) throw new Error(`Streamed table column "${key}" changed its encoding between batches.`);
      }
    }
    this.reserve(this.rowCount + count);
    for (const [name, { perRow, values }] of batch) {
      const target = this.columns.get(name)!.values;
      if (isTyped(target)) (target as Float64Array).set(values as Float64Array, this.rowCount * perRow);
      else for (let row = 0; row < count; row += 1) target.push(values[row]);
    }
    // A later batch can know more categories.
    if (columns.axisByColumn !== undefined) this.axisByColumn = { ...this.axisByColumn, ...columns.axisByColumn };
    for (const [key, axis] of Object.entries(columns.axisByColumn ?? {})) {
      if (axis.kind !== 'datetime-ns' || !(axis.epochNsValues?.length > 0)) continue;
      const times = this.exactTimes.get(key) ?? [];
      this.exactTimes.set(key, times);
      while (times.length < this.rowCount) times.push('');
      for (let row = 0; row < count; row += 1) times.push(axis.epochNsValues[row] ?? '');
    }
    this.rowCount += count;
  }

  getColumns(): TableColumns {
    const named: Record<string, unknown> = {};
    const values: Record<string, TableColumnValues> = {};
    for (const [name, column] of this.columns) {
      const shown = isTyped(column.values) ? column.values.subarray(0, this.rowCount * column.perRow) : column.values;
      if (name.startsWith(VALUE)) values[name.slice(VALUE.length)] = shown as TableColumnValues;
      else named[name] = shown;
    }
    const axisByColumn = this.axisByColumn && Object.fromEntries(Object.entries(this.axisByColumn).map(([key, axis]) =>
      [key, axis.kind === 'datetime-ns' ? { ...axis, epochNsValues: this.exactTimes.get(key) ?? [] } : axis]));
    return { ...named, ...(axisByColumn && { axisByColumn }), colorFormat: this.colorFormat, rowCount: this.rowCount, values } as TableColumns;
  }

  private reserve(rowCount: number): void {
    if (rowCount <= this.capacity) return;
    while (this.capacity < rowCount) this.capacity *= 2;
    for (const column of this.columns.values()) {
      if (!isTyped(column.values)) continue;
      const grown = allocate(column.values, this.capacity * column.perRow);
      (grown as Float64Array).set(column.values as Float64Array);
      column.values = grown;
    }
  }
}

/** Whether the values before still mean the same. A later batch can know more categories. */
function isSameEncoding(before: XyEncodedAxis | undefined, next: XyEncodedAxis): boolean {
  if (next.kind === 'numeric' && (before === undefined || before.kind === 'numeric')) {
    return (before?.encodedScale ?? 1) === (next.encodedScale ?? 1) && (before?.encodedOffset ?? 0) === (next.encodedOffset ?? 0);
  }
  if (before === undefined) return false;
  if (before.kind === 'datetime-ns' && next.kind === 'datetime-ns') {
    return before.datetimeOriginNsBigInt === next.datetimeOriginNsBigInt && (before.encodedScaleMs ?? 1) === (next.encodedScaleMs ?? 1);
  }
  if (before.kind !== next.kind || !('categories' in before && 'categories' in next)) return false;
  const values = new Map(next.categories.map(({ encoded, value }) => [encoded, value]));
  return before.categories.every(({ encoded, value }) => values.get(encoded) === value);
}

/** Tells the columns of an application from the styles. */
const VALUE = 'values.';

function listColumns({ color, ids, opacity, recordIdentityBySourceIndex, values }: TableColumns) {
  const columns = new Map<string, { perRow: number; values: StreamValues }>();
  const add = (name: string, data: unknown, perRow = 1) => {
    if (data !== undefined) columns.set(name, { perRow, values: data as StreamValues });
  };
  for (const [key, data] of Object.entries(values)) add(VALUE + key, data);
  add('color', color, color instanceof Uint8Array ? 4 : 1);
  add('ids', ids);
  add('opacity', opacity);
  add('recordIdentityBySourceIndex', recordIdentityBySourceIndex);
  return columns;
}

const allocate = (like: StreamArray, length: number): StreamArray => new (like.constructor as new (length: number) => StreamArray)(length);
