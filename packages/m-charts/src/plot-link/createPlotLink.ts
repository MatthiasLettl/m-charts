import {
  checkClientViewRowMask, getClientViewFilterMask, releaseClientViewRowMask,
} from '../client-data-view/core/controller.js';
import {
  assertRowCount, assertRowMask, combineRowMasks, createRowMask, equalRowMasks, extendRowMask, getCombinedRowMask, getRowMaskCount, GrowingRowMask, isRowMaskEmpty,
  markLinkedRowMask, resizeRowMask, rowMaskLength, rowMaskToIndices, type RowMask,
} from '../client-data-view/core/rowMask.js';
import {
  CELL_EDGE, CELL_INSIDE, createCellSearch, createRowsTest, needsCellSearch, type CellSearch,
} from '../client-data-view/core/cellSearch.js';
import { getStreamGate, type AdmittedRows, type StreamGate } from '../client-data-view/core/streamGate.js';
import { disposeAll, toDisposable, type Disposable } from '../plot-engine/core/disposable.js';
import { createEmitter, type Unsubscribe } from '../plot-engine/core/emitter.js';
import { extendColumn } from '../plot-engine/core/growingColumn.js';
import { createLatestRafScheduler } from '../plot-engine/core/scheduler.js';
import { createFramePace, runInSlices, yieldToPage, type RowWork } from '../plot-engine/core/rowWork.js';
import { PreviewFrames } from './previewFrames.js';
import {
  getLinkAdapter, joinNewRows, objectKey, type LinkAdapter, type LinkDimension, type LinkGesture, type LinkRange, type LinkSteps, type LinkTile,
} from '../client-data-view/core/linkAdapter.js';

/**
 * - `crossfilter`: every plot shows the rows that match the selections of all
 *   other plots. A plot does not filter itself.
 * - `intersect`: every plot shows the rows that match all selections.
 * - `union`: every plot shows the rows that match at least one selection.
 * - `single`: only the latest selection counts. It clears the ones before it.
 */
export type PlotLinkResolution = 'crossfilter' | 'intersect' | 'single' | 'union';

export type PlotLinkSelectionKind = 'append' | 'intersect' | 'replace' | 'subtract';

/** Row numbers, or one bit per row as in `RowMask`. */
export type PlotLinkRows = Uint32Array | readonly number[] | { readonly mask: RowMask };

export interface CreatePlotLinkOptions {
  /** Defaults to `crossfilter`. */
  readonly resolve?: PlotLinkResolution;
  /**
   * Number of rows that all linked charts share. Without it, the link reads
   * the number from its charts and follows their streams. New rows wait until
   * every linked stream has them, so that all charts show the same rows. Brushes
   * on parallel axes and selected histogram bars also select among new rows. Any
   * other selection is a list of rows and has none of them.
   */
  readonly rowCount?: number;
  /**
   * While a gesture is running, plots that draw single rows follow it up to
   * this many rows. Above it they change when the gesture ends. Histograms
   * follow ranges on one column at any size. Without a limit, plots with more
   * than 10,000,000 rows follow as long as the browser keeps up.
   */
  readonly previewRowLimit?: number;
}

export interface PlotLinkChangeEvent {
  /** The changed selection, or null when several changed at once, for example with `single`. */
  readonly id: string | null;
}

/** Any scatter, histogram or parallel plot that was created with a `clientView`. */
export interface LinkablePlot {
  readonly hostElement: HTMLElement;
  dispose(): void;
}

export interface PlotLinkSelectionOptions {
  /**
   * Whether a result without rows still counts and hides every row, for example
   * for a search without hits. By default it removes the selection.
   */
  readonly keepEmpty?: boolean;
  /** How the rows combine with the selection of the same id. `replace` by default. */
  readonly kind?: PlotLinkSelectionKind;
}

export interface PlotLinkConnectOptions {
  /**
   * False when the selection of this plot only marks rows and should not hide
   * them in the other plots. The others still filter this one. Defaults to true.
   */
  readonly filters?: boolean;
}

export interface PlotLink {
  /**
   * Link a plot under an id. Its selections become the link's selections, and
   * the link sets the row mask of its client view. Every plot needs its own
   * view. Dispose the result to unlink the plot.
   */
  connect(id: string, plot: LinkablePlot, options?: PlotLinkConnectOptions): Disposable;
  /** Remove one selection, or all of them. */
  clear(id?: string): void;
  /** Drop a running preview. Committed selections stay as they are. */
  cancelPreview(): void;
  /** Disconnects all charts and clears the link. */
  dispose(): void;
  /** Number of rows that match, see `getRowMask`. */
  getCount(id?: string): number;
  /** The rows of one selection, or null when there is none. `hasSelection` does not list them. */
  getSelection(id: string): Uint32Array | null;
  /** Whether there is a selection with this id. */
  hasSelection(id: string): boolean;
  /**
   * The rows a plot shows because of the link, or null without a restriction.
   * Without an id this combines all selections.
   */
  getRowMask(id?: string): RowMask | null;
  /** Calls the listener after every change. Returns a function that stops listening. */
  on(type: 'change', listener: (event: PlotLinkChangeEvent) => void): Unsubscribe;
  /**
   * Prepare instant previews before a gesture starts, for example when a view
   * becomes visible. A gesture prepares them itself otherwise. `dimension` is a
   * histogram subplot id or a parallel axis and defaults to all of the plot.
   */
  prepare(id: string, dimension?: string): void;
  /** Show rows as if they were selected, until a selection with this id or `cancelPreview()`. */
  preview(id: string, rows: PlotLinkRows, options?: PlotLinkSelectionOptions): void;
  /**
   * Select rows from application code. The id can name a linked plot or any
   * other source, such as a table or a form. An empty result removes the
   * selection, unless `keepEmpty` is set.
   */
  setSelection(
    id: string,
    rows: PlotLinkRows | null,
    options?: PlotLinkSelectionOptions,
  ): void;
}

interface Connection {
  readonly adapter: LinkAdapter;
  /** The row mask that the view currently has from this link. */
  applied: RowMask | null;
  /** For the rows of a stream that the plot does not show yet. */
  readonly gate: StreamGate<unknown> | undefined;
  readonly id: string;
  /** Scrolled out of view, so that nobody sees whether it follows. */
  hidden: boolean;
  /** Whether `applied` is a preview and not the committed rows. */
  previewed: boolean;
  /** The running gesture that the plot shows by now. */
  shown: PreviewGesture | null;
  readonly subscription: Disposable;
}

interface PreviewGesture extends Omit<LinkGesture, 'kind'> {
  readonly kind: PlotLinkSelectionKind;
}

interface Selection {
  readonly rows: RowMask;
  /** Rows of its plot that were looked up. */
  readonly known: number;
  readonly selectNew?: LinkGesture['selectNew'];
}

type Selections = ReadonlyMap<string, Pick<Selection, 'rows'>>;

/** The steps of the rows on one column. */
interface StepColumn {
  readonly key: string;
  /** Null while `work` looks them up. */
  rows: LinkSteps | null;
  /** Finds the rows of a few steps. Undefined until a gesture asks for it, and null while it waits for the steps. */
  search?: CellSearch | null;
  readonly work: RowWork<LinkSteps>;
}

/** Plots with fewer rows follow every gesture, unless the limit is lower. */
const ALWAYS_PREVIEW_ROWS = 10_000_000;
/** While a gesture runs, new rows come this often, as its previews have to start again with them. */
const GROW_MS = 1_000;
/** Four bytes each. One tile may use half of it. */
const MAX_TILE_CELLS = 16_000_000;

export function createPlotLink(options: CreatePlotLinkOptions = {}): PlotLink {
  const { rowCount: fixedCount, resolve = 'crossfilter', previewRowLimit = Infinity } = options;
  /** Rows that the selections are made of. A plot of a stream can have fewer of them for a moment. */
  let rowCount = fixedCount ?? 0;
  assertRowCount(rowCount);
  if (!['crossfilter', 'intersect', 'single', 'union'].includes(resolve)) {
    throw new TypeError('resolve must be crossfilter, intersect, single or union.');
  }
  const emitter = createEmitter<{ change: PlotLinkChangeEvent }>();
  const connections = new Map<string, Connection>();
  /** In selection order. Masks only get longer in place. */
  const selections = new Map<string, Selection>();
  /** Rows of several selections together, by the IDs of these. Charts that show the same rows also share what they find out about them. */
  const combined = new Map<string, GrowingRowMask>();
  const tiles = new Map<string, LinkTile | null>();
  const countingTiles = new Set<LinkTile>();
  const scheduler = createLatestRafScheduler<{ id: string; gesture: PreviewGesture }>(
    ({ id, gesture }, timestamp) => {
      frames.begin(timestamp);
      try { showPreview(id, gesture); } catch (error) {
        reportError(error, 'previewed');
        try { cancelPreview(); } catch (cancelError) { reportError(cancelError, 'previewed'); }
      }
    },
  );
  const frames = new PreviewFrames(() => rowCount);
  let previewing = false;
  /** The gesture as all plots get it, before the next look at it. */
  let round: { readonly gesture: PreviewGesture; readonly id: string } | null = null;
  /** The selections with the running gesture. */
  let preview: { readonly gesture: PreviewGesture; readonly selections: Selections } | null = null;
  /** The column that the running gesture moves on. */
  let steps: StepColumn | null = null;
  /** Rows that the running gesture needs besides its range. */
  let required: { readonly key: string; readonly rows: RowMask } | null = null;
  /** The running preview. */
  let current: { id: string; gesture: PreviewGesture } | null = null;
  const hosts = new Map<Element, Connection>();
  // Plots out of view follow when they come back or when the gesture ends.
  const visibility = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    for (const { boundingClientRect: { height, width }, isIntersecting, target } of entries) {
      const connection = hosts.get(target);
      // An element without an own box can still show a plot.
      if (connection !== undefined) connection.hidden = !isIntersecting && width * height > 0;
    }
    if (current !== null && !scheduler.pending) scheduler.schedule(current);
  });
  let revision = 0;
  let growTimer: ReturnType<typeof setTimeout> | undefined;
  let grownAt = -Infinity;
  let isShowing = false;
  // Set while the link itself changes a plot's selection.
  let syncing = false;
  let disposed = false;

  function reportError(error: unknown, action: 'connected' | 'disposed' | 'previewed' | 'updated'): void {
    console.error(`A linked view or listener failed while a plot was ${action}.`, error);
  }

  function assertActive(): void {
    if (disposed) throw new Error('The plot link is disposed.');
  }

  function toMask(rows: PlotLinkRows): RowMask {
    if (!('mask' in rows)) return createRowMask(rows, rowCount);
    const { mask } = rows;
    // A stream can have added rows since the application made its mask.
    if (fixedCount === undefined && mask.length < rowMaskLength(rowCount)) return resizeRowMask(mask, rowCount);
    assertRowMask(mask, rowCount);
    return mask;
  }

  /** The selection after a gesture, or after a call of the application, which has no `selectNew`. */
  function applyKind(id: string, selected: RowMask, kind: PlotLinkSelectionKind, selectNew?: LinkGesture['selectNew']): Selection {
    const rows = resizeRowMask(selected, rowCount);
    const known = connections.get(id)?.adapter.rowCount ?? rowCount;
    const before = selections.get(id);
    if (kind === 'replace' || (before === undefined && kind === 'append')) return { known, rows, selectNew };
    if (before === undefined) return { known, rows: new Uint32Array(rows.length) };
    return {
      known: selectNew === undefined ? before.known : Math.min(before.known, known),
      rows: combineRowMasks(before.rows, rows, kind === 'append' ? 'union' : kind),
      selectNew: kind === 'intersect' ? undefined : joinNewRows([before, { selectNew }]),
    };
  }

  /** The rows a plot shows. `without` leaves out one selection. */
  function resolveMask(
    target: string | undefined,
    source: Selections = selections,
    without?: string,
  ): RowMask | null {
    const shown = [...source].filter(([id]) => id !== without && !(resolve === 'crossfilter' && id === target));
    const masks = shown.map(([, { rows }]) => rows);
    if (masks.length === 0) return null;
    const operation = resolve === 'union' ? 'union' : 'intersect';
    if (masks.length === 1 || source !== selections || fixedCount !== undefined) {
      return masks.reduce((left, right) => getCombinedRowMask(left, right, operation));
    }
    const key = JSON.stringify(shown.map(([id]) => id));
    let rows = combined.get(key);
    if (rows === undefined) combined.set(key, rows = new GrowingRowMask(operation));
    return rows.combine(masks, rowCount);
  }

  function applyMask(connection: Connection, all: RowMask | null, isPreview = false): void {
    const { adapter, applied } = connection;
    const mask = all && resizeRowMask(all, adapter.rowCount);
    if (mask !== null) markLinkedRowMask(mask, isPreview);
    if (mask === applied || (mask !== null && applied !== null && equalRowMasks(mask, applied))) return;
    // Listeners of the view can change the link again before this returns.
    connection.applied = mask;
    try { adapter.view.setRowMask(mask); } catch (error) {
      if (connection.applied === mask) connection.applied = applied;
      throw error;
    }
  }

  function applyMasks(): void {
    const errors: unknown[] = [];
    for (const connection of connections.values()) {
      // One failing view must not leave the other plots on old rows.
      connection.previewed = false;
      connection.shown = null;
      try { applyMask(connection, resolveMask(connection.id)); } catch (error) { errors.push(error); }
      connection.adapter.tiles?.clearPreview();
    }
    if (errors.length > 0) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Several linked views failed.');
  }

  function withoutEcho(action: () => void): void {
    const previous = syncing;
    syncing = true;
    try { action(); } finally { syncing = previous; }
  }

  function setHighlight({ adapter }: Connection, selection: Selection | null | undefined, plotRows = adapter.rowCount): void {
    adapter.setHighlight(selection ? resizeRowMask(selection.rows, plotRows) : null);
  }

  /** Looks up the rows that the plots of the selections have received since. Returns whether other plots show some of them already. */
  function growSelections(shownCount: number): boolean {
    let isLate = false;
    for (const [id, selection] of selections) {
      const { known, rows, selectNew } = selection;
      const gate = selectNew && connections.get(id)?.gate;
      const end = gate ? Math.min(gate.receivedCount, rowCount) : known;
      const length = rowMaskLength(rowCount);
      if (end <= known) {
        if (rows.length < length) selections.set(id, { ...selection, rows: extendColumn(rows, length) });
        continue;
      }
      // Plots keep masks and what they found out about them, so only rows that nobody has seen are written in place.
      const isSeen = known < shownCount;
      let next: RowMask;
      if (isSeen) {
        next = new Uint32Array(length);
        next.set(rows);
      } else next = extendRowMask(rows, known, rowCount);
      const first = Math.floor(known / 32);
      const added = selectNew!(first * 32, end);
      // The application can have changed the rows before.
      const isNew = 0xffff_ffff << known % 32;
      for (let word = 0; word < added.length; word += 1) next[first + word]! |= word === 0 ? added[0]! & isNew : added[word]!;
      selections.set(id, { ...selection, known: end, rows: next });
      isLate ||= isSeen;
    }
    return isLate;
  }

  /** Lets rows through that all linked streams have by now. */
  function grow(): void {
    if (fixedCount !== undefined || disposed) return;
    const waitMs = current === null ? 0 : grownAt + GROW_MS - performance.now();
    if (waitMs > 0) {
      growTimer ??= setTimeout(growLater, waitMs);
      return;
    }
    clearTimeout(growTimer);
    growTimer = undefined;
    const all = [...connections.values()];
    const open = all.filter(({ gate }) => gate?.isOpen);
    const counts = (open.length > 0 ? open : all).map(({ adapter, gate }) => gate?.receivedCount ?? adapter.rowCount);
    const before = rowCount;
    if (counts.length > 0) rowCount = Math.max(before, open.length > 0 ? Math.min(...counts) : Math.max(...counts));
    const isLate = growSelections(before);
    if (rowCount > before || isLate) {
      grownAt = performance.now();
      revision += 1;
      tiles.clear();
      const running = current;
      if (isLate) {
        endPreview();
        applyMasks();
      } else forgetPreview();
      // Its range belongs to the rows before.
      if (running !== null) schedulePreview(running.id, { ...running.gesture, range: undefined });
    }
    void showNewRows();
  }

  function growLater(): void {
    growTimer = undefined;
    try { grow(); } catch (error) { reportError(error, 'updated'); }
  }

  const waits = ({ adapter, gate }: Connection) => gate !== undefined && adapter.rowCount < Math.min(gate.receivedCount, rowCount);

  /** For plots whose own stream has nothing new. One after the other, so that the page can paint in between. */
  async function showNewRows(): Promise<void> {
    if (isShowing || ![...connections.values()].some(waits)) return;
    isShowing = true;
    const yieldToFrame = createFramePace();
    let shownCount: number;
    do {
      shownCount = rowCount;
      for (const connection of [...connections.values()]) {
        await yieldToFrame();
        if (connections.get(connection.id) === connection && waits(connection)) await connection.gate!.showLater();
      }
    } while (rowCount > shownCount);
    isShowing = false;
  }

  /** The rows that a plot of a stream shows from now on. */
  function admit(connection: Connection): AdmittedRows {
    const { adapter, applied, gate, id, previewed } = connection;
    if (!waits(connection)) return { rowCount: adapter.rowCount };
    const plotRows = Math.min(gate!.receivedCount, rowCount);
    const all = previewed ? applied : resolveMask(id);
    const mask = all && resizeRowMask(all, plotRows);
    if (mask !== null) markLinkedRowMask(mask, previewed);
    connection.applied = mask;
    setHighlight(connection, selections.get(id), plotRows);
    // The running gesture has not looked at new rows yet.
    connection.shown = null;
    if (current !== null && !scheduler.pending) scheduler.schedule(current);
    return { mask, rowCount: plotRows };
  }

  /** Store a selection and update every plot. */
  function commit(id: string, selection: Selection | null, keepEmpty = false): void {
    // A gesture can still run in another plot.
    let running = current?.id === id ? null : current;
    endPreview();
    revision += 1;
    tiles.clear();
    combined.clear();
    const connection = connections.get(id);
    const next = selection === null || (!keepEmpty && isRowMaskEmpty(selection.rows)) ? null : selection;
    selections.delete(id);
    let changed: string | null = id;
    let failure: { readonly error: unknown } | undefined;
    if (next !== null && resolve === 'single') {
      for (const other of [...selections.keys()]) {
        selections.delete(other);
        changed = null;
        // Clearing a plot also ends its gesture.
        if (running?.id === other) running = null;
        const adapter = connections.get(other)?.adapter;
        adapter?.setHighlight(null);
        // A failing listener of that plot must not stop the commit halfway.
        try { withoutEcho(() => adapter?.clear()); } catch (error) { failure ??= { error }; }
      }
    }
    if (next !== null) selections.set(id, next);
    if (connection !== undefined) setHighlight(connection, next);
    try { applyMasks(); } finally {
      if (running !== null) schedulePreview(running.id, running.gesture);
      emitter.emit('change', { id: changed });
      grow();
    }
    if (failure !== undefined) throw failure.error;
  }

  function endPreview(): void {
    scheduler.cancel();
    if (previewing) for (const connection of connections.values()) frames.retry(connection);
    previewing = false;
    current = null;
    forgetPreview();
  }

  /** What was found out for the running gesture. */
  function forgetPreview(): void {
    preview = null;
    round = null;
    required = null;
    steps?.search?.dispose();
    steps = null;
  }

  function schedulePreview(id: string, gesture: PreviewGesture): void {
    current = { gesture, id };
    scheduler.schedule(current);
  }

  function cancelPreview(): void {
    const active = previewing;
    endPreview();
    if (active) {
      try { applyMasks(); } catch (error) {
        // Another call can try again.
        previewing = true;
        throw error;
      }
    }
    if (growTimer !== undefined) grow();
  }

  function getTile(
    target: Connection, sourceId: string, { dimension, required }: LinkRange, append = false,
  ): LinkTile | null {
    const { adapter } = target;
    const own = append ? selections.get(sourceId)?.rows ?? null : null;
    const filter = getClientViewFilterMask(adapter.view) ?? null;
    const key = JSON.stringify([
      target.id, sourceId, dimension.key, adapter.tiles!.getLayoutKey(), revision, objectKey(filter),
      required?.key ?? '', own !== null,
    ]);
    const existing = tiles.get(key);
    if (existing !== undefined) return existing;
    const others = resolve === 'single' ? null : resolveMask(target.id, selections, sourceId);
    const intersect = (masks: readonly (RowMask | null | undefined)[]) => masks.reduce<RowMask | null>(
      (left, right) => left === null ? right ?? null : right == null ? left : combineRowMasks(left, right, 'intersect'),
      null,
    );
    let always: RowMask | null;
    let base: RowMask | null;
    if (resolve === 'union') {
      always = own !== null && others !== null ? combineRowMasks(own, others, 'union') : own ?? others;
      base = filter;
    } else {
      always = own && intersect([own, others]);
      base = intersect([filter, others]);
    }
    const column = openSteps(dimension);
    const tile = adapter.tiles!.createTile({
      always: always && intersect([always, filter]),
      base: intersect([base, required?.rows()]),
      dimension: { ...dimension, createSteps: () => readSteps(column) },
      maxCellCount: MAX_TILE_CELLS / 2,
    });
    let cells = tile?.cellCount ?? 0;
    for (const cached of tiles.values()) cells += cached?.cellCount ?? 0;
    for (const [oldKey, cached] of tiles) {
      if (cells <= MAX_TILE_CELLS) break;
      tiles.delete(oldKey);
      cells -= cached?.cellCount ?? 0;
    }
    tiles.set(key, tile);
    if (tile?.work !== undefined) void finishTile(key, tile);
    return tile;
  }

  /** Counts the rows of a large tile while the page keeps working. */
  async function finishTile(key: string, tile: LinkTile): Promise<void> {
    countingTiles.add(tile);
    try {
      do await yieldToPage(); while (tiles.get(key) === tile && !tile.work!.next().done);
    } catch (error) {
      if (tiles.get(key) === tile) tiles.set(key, null);
      reportError(error, 'previewed');
    }
    countingTiles.delete(tile);
    if (current !== null && !scheduler.pending) scheduler.schedule(current);
  }

  function openSteps(dimension: LinkDimension): StepColumn {
    if (steps?.key !== dimension.key) {
      steps?.search?.dispose();
      steps = { key: dimension.key, rows: null, work: dimension.createSteps() };
    }
    return steps;
  }

  /** Several plots can wait for the same steps. Each of them moves the work on. */
  function* readSteps(column: StepColumn): RowWork<LinkSteps> {
    while (column.rows === null) {
      const { done, value } = column.work.next();
      if (done) column.rows = value;
      else yield;
    }
    return column.rows;
  }

  /** Groups the rows by their step while the page keeps working. */
  async function openSearch(column: StepColumn, stepCount: number): Promise<void> {
    column.search = null;
    try {
      const rows = await runInSlices(readSteps(column), () => steps === column);
      if (rows === null || steps !== column) return;
      column.search = createCellSearch(rowCount, {
        cellCount: stepCount,
        readCells(start, count, out) {
          for (let index = 0; index < count; index += 1) {
            const step = rows[start + index]!;
            out[index] = step < 0 ? stepCount : step;
          }
        },
      });
    } catch (error) { reportError(error, 'previewed'); }
  }

  function readRows(gesture: PreviewGesture): RowMask {
    const { range } = gesture;
    const known = range?.exact !== undefined && needsCellSearch(rowCount, [range.dimension.values]) ? readRange(range, range.exact) : null;
    return known ?? gesture.rows();
  }

  /** Only touches the rows of steps that changed. Null while the rows are not grouped yet. */
  function readRange(
    { dimension, required: condition, steps: runs }: NonNullable<LinkGesture['range']>,
    { matches, partialSteps }: NonNullable<NonNullable<LinkGesture['range']>['exact']>,
  ): RowMask | null {
    const column = openSteps(dimension);
    if (column.search === undefined) void openSearch(column, dimension.stepCount);
    if (column.search == null) return null;
    const cells = new Uint8Array(dimension.stepCount);
    for (const [start, end] of runs) cells.fill(CELL_INSIDE, start, end);
    for (const step of partialSteps) cells[step] = CELL_EDGE;
    const rows = column.search.find({ cells, testRows: createRowsTest(matches) });
    if (rows === null) return null;
    if (condition === undefined) return rows;
    if (required?.key !== condition.key) required = { key: condition.key, rows: condition.rows() };
    return combineRowMasks(rows, required.rows, 'intersect');
  }

  function resolvePreview(id: string, gesture: PreviewGesture): Selections {
    if (preview?.gesture === gesture) return preview.selections;
    const { rows } = applyKind(id, readRows(gesture), gesture.kind);
    // As in `commit`: without rows there is no selection.
    const isEmpty = !gesture.keepEmpty && isRowMaskEmpty(rows);
    const next = new Map<string, Pick<Selection, 'rows'>>(resolve === 'single' && !isEmpty ? [] : selections);
    if (isEmpty) next.delete(id);
    else next.set(id, { rows });
    preview = { gesture, selections: next };
    return next;
  }

  function showPreview(id: string, gesture: PreviewGesture): void {
    if (disposed) return;
    previewing = true;
    const { kind, range } = gesture;
    const followers: Connection[] = [];
    for (const target of connections.values()) {
      if (target.shown === gesture || target.hidden) continue;
      const usesTile = target.id !== id && range !== undefined && target.adapter.tiles !== undefined && isComplete(target) &&
        (kind === 'append' || kind === 'replace');
      const usesMask = target.id !== id && rowCount <= previewRowLimit &&
        (rowCount <= ALWAYS_PREVIEW_ROWS || !frames.isTooSlow(target));
      // The frame before can come from another plot or show single rows.
      if (target.previewed && (usesTile || !usesMask)) {
        target.previewed = false;
        applyMask(target, resolveMask(target.id));
        if (!previewing) return;
      }
      const tile = usesTile ? getTile(target, id, range, kind === 'append') : null;
      if (tile !== null && countingTiles.has(tile)) continue;
      if (tile === null && usesMask) {
        followers.push(target);
        continue;
      }
      target.shown = gesture;
      if (tile === null) target.adapter.tiles?.clearPreview();
      else tile.show(range!.steps);
    }
    if (showRows(id, gesture, followers) || !previewing) return;
    // Plots that ask for a frame in a microtask draw before the next look at the time.
    queueMicrotask(() => { if (current !== null && !scheduler.pending) scheduler.schedule(current); });
  }

  /** Whether a plot shows all rows of the link. */
  const isComplete = ({ adapter }: Connection) => adapter.rowCount === rowCount;

  /**
   * Gives all plots the rows of one moment before the next one is looked up.
   * So they agree with each other and share the work for it. Returns whether
   * all of them show the latest rows.
   */
  function showRows(id: string, gesture: PreviewGesture, followers: readonly Connection[]): boolean {
    for (;;) {
      if (followers.every(({ shown }) => shown === gesture)) return true;
      let { gesture: next } = round?.id === id ? round : { gesture };
      let waiting = followers.filter(({ shown }) => shown !== next);
      if (waiting.length === 0 || round?.id !== id) {
        if (!frames.hasTime(connections)) return false;
        next = gesture;
        round = { gesture, id };
        waiting = followers.filter(({ shown }) => shown !== next);
        frames.run(connections, () => resolvePreview(id, gesture), false);
      }
      let isDone = true;
      for (const target of waiting) {
        if (!frames.hasTime(target)) {
          isDone = false;
          continue;
        }
        target.shown = next;
        target.previewed = true;
        target.adapter.tiles?.clearPreview();
        frames.run(target, () => applyMask(target, resolveMask(target.id, resolvePreview(id, next)), true));
        // A listener of the view ended this preview, here and above.
        if (!previewing) return true;
      }
      if (!isDone) return false;
    }
  }

  function connect(id: string, plot: LinkablePlot, { filters = true }: PlotLinkConnectOptions = {}): Disposable {
    assertActive();
    if (connections.has(id)) throw new TypeError(`A plot is already linked as "${id}".`);
    const adapter = getLinkAdapter(plot);
    if (adapter === undefined) {
      throw new TypeError('Only plots created with a clientView, and with rows in source order, can be linked.');
    }
    const gate = fixedCount === undefined ? getStreamGate(plot) : undefined;
    if (fixedCount === undefined && connections.size === 0 && selections.size === 0) rowCount = 0;
    const isFixed = fixedCount !== undefined || ((connections.size > 0 || rowCount > 0) && ![{ gate }, ...connections.values()].some((other) => other.gate?.isOpen));
    if (isFixed && adapter.rowCount !== rowCount) {
      throw new TypeError(`The plot has ${adapter.rowCount} rows, but the link has ${rowCount}.`);
    }
    for (const other of connections.values()) {
      if (other.adapter.view === adapter.view) {
        throw new TypeError(`"${other.id}" already uses this client view. Create one view per linked plot.`);
      }
    }
    const before = { rowCount, selections: [...selections] };
    let isLate = false;
    if (adapter.rowCount > rowCount) {
      rowCount = adapter.rowCount;
      revision += 1;
      tiles.clear();
      isLate = growSelections(before.rowCount);
    }
    const existing = !filters || selections.has(id) ? null : adapter.getSelection();
    const rows = existing && resizeRowMask(existing.rows(), rowCount);
    const selects = rows !== null && (existing!.keepEmpty === true || !isRowMaskEmpty(rows));
    // Views can refuse rows. Ask them before anything changes.
    const next: Selections = !selects ? selections : new Map<string, Pick<Selection, 'rows'>>(resolve === 'single' ? [] : selections).set(id, { rows });
    const check = (target: string, { rowCount: plotRows, view }: LinkAdapter) => {
      const mask = resolveMask(target, next);
      checkClientViewRowMask(view, mask && resizeRowMask(mask, plotRows));
    };
    try {
      check(id, adapter);
      if (selects || isLate) for (const other of connections.values()) check(other.id, other.adapter);
    } catch (error) {
      rowCount = before.rowCount;
      for (const [key, selection] of before.selections) selections.set(key, selection);
      combined.clear();
      throw error;
    }
    const events = adapter.observe({
      cancel() {
        // A search that ends late must not stop the drag in another plot.
        if (current?.id === id) cancelPreview();
      },
      commit(gesture) {
        if (filters && !syncing) commit(id, applyKind(id, gesture.rows(), gesture.kind, gesture.selectNew), gesture.keepEmpty);
      },
      preview(gesture) {
        // Steps are of use only when all of these plots show the same rows.
        if (filters && !syncing) schedulePreview(id, isComplete(connection) ? gesture : { ...gesture, range: undefined });
      },
      dispose: () => disconnect(connection, true),
      start(dimension) {
        if (filters) prepare(id, dimension);
      },
    });
    const subscription = toDisposable(() => {
      hosts.delete(plot.hostElement);
      visibility?.unobserve(plot.hostElement);
      events.dispose();
    });
    const connection: Connection = { adapter, applied: null, gate, hidden: false, id, previewed: false, shown: null, subscription };
    connections.set(id, connection);
    if (visibility !== null && plot.hostElement instanceof Element) {
      hosts.set(plot.hostElement, connection);
      visibility.observe(plot.hostElement);
    }
    gate?.setHost({ admit: () => admit(connection), grow });
    try {
      if (selects) {
        // The views accepted the rows, so only a listener can fail. The link is complete by then.
        try { commit(id, applyKind(id, rows, 'replace', existing!.selectNew), true); } catch (error) { reportError(error, 'connected'); }
        // The application selected rows for this id before.
      } else if (selections.has(id)) withoutEcho(() => adapter.showSelection(resizeRowMask(selections.get(id)!.rows, adapter.rowCount)));
      setHighlight(connection, selections.get(id));
      applyMask(connection, resolveMask(id));
      if (isLate) {
        endPreview();
        applyMasks();
      }
      grow();
    } catch (error) {
      // Take back what this call did. A selection of the application stays.
      connections.delete(id);
      tiles.clear();
      try {
        disposeAll([() => release(connection), () => { if (selects) commit(id, null); }]);
      } catch (cleanupError) { reportError(cleanupError, 'connected'); }
      throw error;
    }
    return toDisposable(() => disconnect(connection));
  }

  function disconnect(connection: Connection, plotDisposed = false): void {
    const { id } = connection;
    // Another plot can use the id by now.
    if (connections.get(id) !== connection) return;
    connections.delete(id);
    // They keep the plot in memory.
    tiles.clear();
    if (plotDisposed) {
      connection.gate?.setHost(null);
      connection.subscription.dispose();
      const { adapter: { view }, applied } = connection;
      // The view may live on. Wait until the plot no longer listens to it.
      queueMicrotask(() => {
        const next = [...connections.values()].find((other) => other.adapter.view === view);
        if (next !== undefined && next.applied === applied) return;
        try { releaseClientViewRowMask(view, applied); } catch (error) { reportError(error, 'disposed'); }
      });
    }
    const cleanUp = () => disposeAll([
      () => { if (!plotDisposed) release(connection); },
      () => {
        if (selections.has(id)) commit(id, null);
        else if (current?.id === id) cancelPreview();
      },
      // Nobody waits for its stream any more.
      grow,
    ]);
    if (!plotDisposed) return cleanUp();
    try { cleanUp(); } catch (error) {
      // It must not keep the plot from being disposed.
      reportError(error, 'disposed');
    }
  }

  function release({ adapter, applied, gate, subscription }: Connection): void {
    disposeAll([
      () => { subscription.dispose(); },
      () => { adapter.setHighlight(null); },
      () => { adapter.tiles?.clearPreview(); },
      // Views can refuse this. The rows of a stream must not wait for the link then.
      () => { releaseClientViewRowMask(adapter.view, applied); },
      () => { gate?.setHost(null); },
    ]);
  }

  function prepare(id: string, name?: string): void {
    assertActive();
    const source = connections.get(id);
    if (source === undefined || !isComplete(source)) return;
    for (const range of source.adapter.getRanges?.(name) ?? []) {
      for (const target of connections.values()) {
        if (target.id !== id && target.adapter.tiles && isComplete(target)) getTile(target, id, range);
      }
    }
  }

  return {
    cancelPreview,
    clear(id) {
      assertActive();
      const ids = id === undefined ? [...selections.keys()] : selections.has(id) ? [id] : [];
      // Also plots without a selection in the link: they can have a brush
      // without rows, or still search for the rows of a gesture.
      for (const current of id === undefined ? connections.keys() : [id]) {
        const adapter = connections.get(current)?.adapter;
        adapter?.setHighlight(null);
        withoutEcho(() => adapter?.clear());
      }
      if (ids.length === 0) {
        // Another plot can go on with its gesture.
        if (id === undefined || current?.id === id) cancelPreview();
        return;
      }
      if (id === undefined) endPreview();
      if (ids.length === 1) {
        commit(ids[0]!, null);
        return;
      }
      revision += 1;
      tiles.clear();
      selections.clear();
      combined.clear();
      try { applyMasks(); } finally { emitter.emit('change', { id: null }); }
    },
    connect,
    dispose() {
      if (disposed) return;
      disposed = true;
      endPreview();
      clearTimeout(growTimer);
      const open = [...connections.values()];
      connections.clear();
      selections.clear();
      combined.clear();
      tiles.clear();
      emitter.clear();
      visibility?.disconnect();
      disposeAll(open.map((connection) => () => release(connection)));
    },
    getCount(id) {
      const mask = resolveMask(id);
      return mask === null ? rowCount : getRowMaskCount(mask);
    },
    getRowMask: (id) => resolveMask(id)?.slice() ?? null,
    getSelection(id) {
      const rows = selections.get(id);
      return rows === undefined ? null : rowMaskToIndices(rows.rows);
    },
    hasSelection: (id) => selections.has(id),
    on: (type, listener) => emitter.on(type, listener),
    prepare,
    preview(id, rows, { keepEmpty = false, kind = 'replace' } = {}) {
      assertActive();
      // Applications can use one array for every step.
      const mask = toMask(rows).slice();
      schedulePreview(id, { keepEmpty, kind, rows: () => mask });
    },
    setSelection(id, rows, { keepEmpty = false, kind = 'replace' } = {}) {
      assertActive();
      const combined = rows === null ? null : applyKind(id, toMask(rows).slice(), kind);
      const next = combined === null || isRowMaskEmpty(combined.rows) ? null : combined;
      const adapter = connections.get(id)?.adapter;
      if (adapter !== undefined) {
        withoutEcho(() => {
          if (next === null) adapter.clear();
          else adapter.showSelection(resizeRowMask(next.rows, adapter.rowCount));
        });
      }
      commit(id, keepEmpty ? combined : next, keepEmpty);
    },
  };
}
