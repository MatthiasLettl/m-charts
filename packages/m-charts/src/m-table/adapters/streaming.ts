import { appendClientViewRows, createStreamedClientView } from '../../client-data-view/core/controller.js';
import { findChangedCodes, hasSomeCode, LargestCode } from '../../client-data-view/core/fieldAccess.js';
import type { CategoryList } from '../../client-data-view/core/fieldDecoding.js';
import { GrowingFields, type ClientDataFields, type StreamClientView } from '../../client-data-view/core/growingFields.js';
import { StreamGate } from '../../client-data-view/core/streamGate.js';
import type { ClientDataFieldKind, ClientDataView } from '../../client-data-view/core/types.js';
import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { GrowingColumn, type NumberColumn } from '../../plot-engine/core/growingColumn.js';
import { pumpStream } from '../../plot-engine/core/streamPump.js';
import { closeIterator, nextWithAbort } from '../../plot-engine/core/streamSource.js';
import { createStreamingViewportController, type StreamingViewportController } from '../../plot-engine/core/streamingViewport.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import { throwIfAborted, validateStreamCountHint, type XyStreamProgress } from '../../xy-plot/engine/streaming.js';
import { createStreamedTableFields, type TableClientViewBinding } from '../core/clientView.js';
import { getTableRowCount } from '../core/columns.js';
import { equalTableViewports } from '../core/layout.js';
import type { TableColumns, TableColumnValues, TablePlotSpec } from '../core/types.js';
import { appendToTableBinding } from '../engine/clientBinding.js';
import { getTableInternals } from '../engine/createTableEngine.js';
import { createTablePlot } from '../engine/createTablePlot.js';
import type { TablePlotInstance, TablePlotOptions, TablePlotUpdateOptions } from '../engine/types.js';

/** Leave rows out instead of hiding them with `activeMask`. */
export interface TableStreamBatch {
  readonly columns: Omit<TableColumns, 'activeMask'>;
  /** More columns for `clientView`, which every batch has to bring. The values of `columns` are fields as well, by their keys. */
  readonly fields?: ClientDataFields;
}

export interface TableStreamClientView extends StreamClientView {
  /** Fields of the columns, as for a table without a stream. */
  readonly fieldByKey?: TableClientViewBinding['fieldByKey'];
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
  /** The view of `clientView`, whose filters, formulas and styles can change at any time. */
  readonly view?: ClientDataView;
  abort(reason?: unknown): void;
  getColumns(): TableColumns;
  getProgress(): TableStreamProgress;
}

export interface TableStreamingOptions extends Omit<TablePlotOptions, 'clientView' | 'columns' | 'spec'> {
  /** Filters, formulas and styles for the rows of the stream. */
  readonly clientView?: TableStreamClientView;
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
  const { clientView, dataSource, onStreamProgress, pauseViewportFollowingOnInteraction = true, signal, viewportPolicy = 'preserve', ...plotOptions } = options;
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
  let fields: GrowingFields | undefined;
  let binding: TableClientViewBinding | undefined;
  const kinds = new Map<string, ClientDataFieldKind>();
  const readFields = (columns: TableColumns) => createStreamedTableFields(columns, kinds, fields!.view(getTableRowCount(columns)));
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
    const rowCount = getTableRowCount(first.columns);
    storage = new TableStreamStorage(first, Math.max(rowCount, expectedCount ?? initialCapacity ?? 0), expectedCount !== undefined);
    storage.append(first);
    const columns = storage.getColumns();
    if (clientView !== undefined) {
      const { fieldByKey, onListenerError, state } = clientView;
      fields = new GrowingFields(first.fields, { capacity: storage.capacity, chart: 'table', isExpected: expectedCount !== undefined });
      fields.check(first.fields, rowCount);
      fields.append(first.fields);
      binding = { fieldByKey, view: createStreamedClientView({ dataset: { fields: readFields(columns), rowCount }, onListenerError, state }) };
    }
    progress = getProgress();
    onStreamProgress?.(progress);
    plot = await mount(hostElement, { ...plotOptions, ...(binding && { clientView: binding }), columns, ...(spec && { spec }) });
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

  let shownColumns = storage.getColumns();
  const gate = new StreamGate({
    flush() {
      if (isDisposed) return;
      const { mask, rowCount } = gate.take();
      if (rowCount === getTableRowCount(shownColumns)) return;
      shownColumns = storage.getColumns(rowCount);
      if (binding === undefined) getTableInternals(plot).append(shownColumns);
      else {
        appendClientViewRows(binding.view, readFields(shownColumns), rowCount, mask);
        appendToTableBinding(binding, shownColumns);
      }
      if (!isDisposed) tracking.updateBounds(rowCount);
    },
    getReceivedCount: () => storage.rowCount,
    getShownCount: () => getTableRowCount(shownColumns),
    isDisposed: () => isDisposed,
  });
  if (binding !== undefined) gate.register(plot);
  const done = (async () => {
    try {
      await pumpStream({
        flush: () => gate.flush(),
        iterator,
        onStored() {
          if (isDisposed) return;
          progress = getProgress();
          onStreamProgress?.(progress);
        },
        signal: abortController.signal,
        store(batch) {
          const count = getTableRowCount(batch.columns);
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
      // A partial table stays useful after a failure or an abort.
      gate.close();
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
    getColumns: () => gate.isLinked ? shownColumns : storage.getColumns(),
    getProgress: () => progress,
    ...(binding && { view: binding.view }),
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

type StreamValues = NumberColumn | unknown[];

const isTyped = (values: StreamValues): values is NumberColumn => ArrayBuffer.isView(values);

/** Typed arrays with room for more rows. Other values are in arrays that grow by themselves. */
class TableStreamStorage {
  capacity: number;
  rowCount = 0;
  private axisByColumn: TableColumns['axisByColumn'];
  /** By the name of the column. An application can add categories to the same list. */
  private readonly categories = new Map<string, { readonly known: CategoryList<{ readonly encoded: number; readonly label: string }>; readonly largest: LargestCode }>();
  /** Values that every row has, by the name of the column. */
  private readonly columns = new Map<string, GrowingColumn | unknown[]>();
  /** Exact times by the name of the column, with empty texts for batches that only have encoded ones. */
  private readonly exactTimes = new Map<string, string[]>();
  private readonly colorFormat: TableColumns['colorFormat'];

  constructor({ columns }: TableStreamBatch, capacity: number, isExpected: boolean) {
    this.capacity = capacity;
    this.colorFormat = columns.colorFormat;
    for (const [name, { perRow, values }] of listColumns(columns)) {
      this.columns.set(name, isTyped(values) ? new GrowingColumn(values, capacity, { isExpected, width: perRow }) : []);
    }
  }

  /** Checks a batch first, so that a wrong one leaves nothing behind. */
  append({ columns }: TableStreamBatch): void {
    const count = getTableRowCount(columns);
    if ((columns as TableColumns).activeMask !== undefined) throw new Error('Streamed table batches cannot hide rows with activeMask.');
    const batch = listColumns(columns);
    for (const name of new Set([...this.columns.keys(), ...batch.keys()])) {
      const [own, next] = [this.columns.get(name), batch.get(name)];
      if (next === undefined || !(own instanceof GrowingColumn ? own.accepts(next.values) && own.width === next.perRow : own && !isTyped(next.values))) {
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
    const sameEncodings = new Set<string>();
    for (const [key, axis] of Object.entries(columns.axisByColumn ?? {})) {
      if (isSameEncoding(this.axisByColumn?.[key], axis)) sameEncodings.add(key);
      // Its values belong to the rows of one batch.
      if (axis.kind === 'numeric' && axis.indexDisplay !== undefined) throw new Error(`Streamed table column "${key}" cannot use indexDisplay.`);
      const column = this.columns.get(VALUE + key);
      if (column === undefined || sameEncodings.has(key)) continue;
      const values = column instanceof GrowingColumn ? column.view() : column;
      // The first time of a column can come late. Only numbers use an encoding.
      for (let row = 0; row < this.rowCount; row += 1) {
        if (typeof values[row] === 'number' && !Number.isNaN(values[row])) throw new Error(`Streamed table column "${key}" changed its encoding between batches.`);
      }
    }
    for (const [name, { values }] of batch) {
      const target = this.columns.get(name)!;
      if (target instanceof GrowingColumn) target.append(values as NumberColumn);
      else for (let row = 0; row < count; row += 1) target.push(values[row]);
    }
    for (const [key, axis] of Object.entries(columns.axisByColumn ?? {})) {
      const before = this.axisByColumn?.[key];
      let next = axis;
      if (axis.kind === 'datetime-ns') {
        const times = this.exactTimes.get(key) ?? [];
        if (axis.epochNsValues?.length > 0) {
          while (times.length < this.rowCount) times.push('');
          for (let row = 0; row < count; row += 1) times.push(axis.epochNsValues[row] ?? '');
          this.exactTimes.set(key, times);
        }
        next = { ...axis, epochNsValues: times };
      }
      // A later batch can know more categories, and the first exact time.
      const isRelabeled = this.relabels(key, next);
      if (before !== undefined && sameEncodings.has(key) && !isRelabeled) markAppended(next, before);
      else if (next === before) next = { ...axis };
      this.axisByColumn = { ...this.axisByColumn, [key]: next };
    }
    this.rowCount += count;
    while (this.capacity < this.rowCount) this.capacity *= 2;
  }

  /** Whether rows that are there already get another label, which can move them in a sorted table. */
  private relabels(key: string, axis: XyEncodedAxis): boolean {
    if (axis.kind !== 'categorical') return false;
    const before = this.categories.get(key);
    const known = { count: axis.categories.length, list: axis.categories };
    const largest = before?.largest ?? new LargestCode();
    this.categories.set(key, { known, largest });
    if (before === undefined) return false;
    const column = this.columns.get(VALUE + key);
    return hasSomeCode(column instanceof GrowingColumn ? column.view(0, this.rowCount) : column ?? [], this.rowCount, findChangedCodes(known, before.known, ({ label }) => label), largest);
  }

  getColumns(rowCount = this.rowCount): TableColumns {
    const named: Record<string, unknown> = {};
    const values: Record<string, TableColumnValues> = {};
    for (const [name, column] of this.columns) {
      const shown = column instanceof GrowingColumn ? column.view(0, rowCount) : column;
      if (name.startsWith(VALUE)) values[name.slice(VALUE.length)] = shown as TableColumnValues;
      else named[name] = shown;
    }
    const { axisByColumn } = this;
    return { ...named, ...(axisByColumn && { axisByColumn }), colorFormat: this.colorFormat, rowCount, values } as TableColumns;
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
  const { categories } = next;
  if (before.categories === categories) return true;
  let largest = -Infinity;
  const isContinued = before.categories.every((category, place) => {
    largest = Math.max(largest, category.encoded);
    return category === categories[place] || category.encoded === categories[place]?.encoded && category.value === categories[place]!.value;
  });
  // New ones usually come behind all others.
  if (isContinued && categories.slice(before.categories.length).every(({ encoded }) => encoded > largest)) return true;
  const values = new Map(categories.map(({ encoded, value }) => [encoded, value]));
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
