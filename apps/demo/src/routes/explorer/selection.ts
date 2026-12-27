import { countRowMask, selectRowMask, type ClientDataPredicate, type PlotLink, type RowMask } from '@matthiaslettl/m-charts';
import { drawsOnCpu } from '../../data/loadTable.ts';
import type { FindRows } from './rowFinder.ts';

/** A range of one column. */
export interface Side {
  /** Bars do not contain their upper end, except for the last one. */
  readonly isOpen?: boolean;
  readonly key: string;
  readonly max: number;
  readonly min: number;
  /** Longitudes repeat after 360, so that an area can cross the antimeridian. */
  readonly turn?: number;
}

/** What a drag covers, in values of the columns. A row is selected when all parts match. */
export interface Area {
  /** The chart it was made in. */
  readonly id: string;
  /** The outline of a free shape. `x` and `y` are its bounds. */
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  /** Rows that somebody picked one by one or in the table, instead of values. */
  readonly rows?: RowMask;
  readonly x?: Side;
  readonly y?: Side;
}

export type SelectionKind = 'append' | 'replace';

export interface SelectionState {
  readonly areas: readonly Area[];
  /** Selected rows that the filters leave visible, or null without a selection. */
  readonly count: number | null;
  /** Whether a drag is about to replace the areas. */
  readonly isReplacing: boolean;
}

/** Every chart marks the same rows. Nothing disappears, as that is what filters are for. */
export interface Selection {
  /** Ends a drag without a result. */
  cancel(): void;
  clear(): void;
  commit(area: Area, kind: SelectionKind): void;
  /** Removes what was selected in one chart, as it no longer shows these columns. */
  drop(id: string): void;
  get(): SelectionState;
  /** The visible selected rows. */
  getRows(): RowMask | null;
  /** Selects what somebody selected in charts of the first rows. */
  restore(areas: readonly Area[]): void;
  preview(area: Area, kind: SelectionKind): void;
  /** Marks the rows in a chart until the result is called. `getAll` also has the selected rows that the filters hide. */
  show(mark: Mark): () => void;
  subscribe(listener: () => void): () => void;
}

/** Marking follows a drag up to this many rows, with and without a GPU. Above it the charts wait for its end. */
const MAX_PREVIEW_ROWS = { cpu: 20_000, gpu: 25_000_000 } as const;
/** Drags would lag behind the pointer when marking takes longer than this. After several times in a row, or a few much longer ones, it stops. */
const MAX_PREVIEW_MS = 60;
const MAX_SLOW_MS = 300;
/** So many selected rows take every chart a moment, so each of them marks them in a task of its own. */
const MANY_ROWS = 500_000;
/** What clearing leaves, and it also ends a running drag. */
export const NOTHING: SelectionState = { areas: [], count: null, isReplacing: false };
/** What a chart gets for its update. */
type MarkedRows = ReturnType<typeof selectRowMask>;
const NO_ROWS: MarkedRows = { selectedSourceIndices: new Uint32Array(0) };
type Mark = (rows: MarkedRows, getAll: () => MarkedRows) => void;

/** Rows that pass one of the areas. Areas of charts with fewer rows also work here. */
export function findAreas(areas: readonly Area[], findRows: FindRows, rowCount: number): RowMask {
  return areas.map(({ rows, ...area }) => {
    if (rows === undefined) return findRows(describeArea(area));
    const all = new Uint32Array(Math.ceil(rowCount / 32));
    all.set(rows);
    return all;
  }).reduce(unite);
}

export function createSelection({ findRows, link, rowCount }: {
  findRows: FindRows;
  link: PlotLink;
  rowCount: number;
}): Selection {
  const maxPreviewRows = MAX_PREVIEW_ROWS[drawsOnCpu() ? 'cpu' : 'gpu'];
  const listeners = new Set<() => void>();
  const marks = new Set<Mark>();
  let state = NOTHING;
  /** Rows of the areas, no matter what is visible. */
  let selected: RowMask | null = null;
  /** What the charts mark: the selected rows, or the ones of a running drag. */
  let marked: RowMask | null = null;
  let shown: { count: number; mask: RowMask; rows: MarkedRows } | null = null;
  let frame = 0;
  let slowMs = 0;
  /** Marks the rows in the next charts. */
  let timer: ReturnType<typeof setTimeout> | undefined;

  const getAll = () => marked === null ? NO_ROWS : marked === shown!.mask ? shown!.rows : selectRowMask(marked, rowCount);
  const markAll = (inOneTask: boolean) => {
    clearTimeout(timer);
    const rows = shown?.rows ?? NO_ROWS;
    const waiting = [...marks];
    const markNext = () => {
      while (waiting.length > 0) {
        const mark = waiting.shift()!;
        if (!marks.has(mark)) continue;
        mark(rows, getAll);
        if (!inOneTask && shown !== null && shown.count > MANY_ROWS) break;
      }
      if (waiting.length > 0) timer = setTimeout(markNext);
    };
    markNext();
  };
  const set = (next: SelectionState, mask: RowMask | null | undefined, isPreview = false) => {
    if (mask !== undefined) {
      marked = mask;
      shown = mask === null ? null : hideFiltered(mask, link.getRowMask(), rowCount);
      markAll(isPreview);
      state = next === NOTHING ? next : { ...next, count: shown === null ? null : shown.count };
    } else state = next;
    for (const listener of listeners) listener();
  };
  const add = (area: Area, kind: SelectionKind) => {
    const found = findAreas([area], findRows, rowCount);
    return kind === 'append' && selected !== null ? unite(selected, found) : found;
  };

  link.on('change', () => { if (selected !== null) set(state, selected); });

  const selection: Selection = {
    // Marking takes long without a GPU, so both leave marks alone that are right. Every drag starts out too short.
    cancel() {
      cancelAnimationFrame(frame);
      set({ ...state, isReplacing: false }, marked === selected ? undefined : selected);
    },
    clear() {
      cancelAnimationFrame(frame);
      selected = null;
      set(NOTHING, marked === null ? undefined : null);
    },
    commit(area, kind) {
      cancelAnimationFrame(frame);
      const next = add(area, kind);
      // A drag over nothing starts over.
      if (next.every((word) => word === 0)) {
        selection.clear();
        return;
      }
      selected = next;
      set({ ...state, areas: kind === 'append' ? [...state.areas, area] : [area], isReplacing: false }, selected);
    },
    drop(id) {
      const areas = state.areas.filter((area) => area.id !== id);
      if (areas.length === state.areas.length) return;
      selection.restore(areas);
    },
    get: () => state,
    getRows: () => shown?.mask ?? null,
    restore(areas) {
      if (areas.length === 0) {
        selection.clear();
        return;
      }
      selected = findAreas(areas, findRows, rowCount);
      set({ ...state, areas }, selected);
    },
    preview(area, kind) {
      cancelAnimationFrame(frame);
      const isReplacing = kind === 'replace' && state.areas.length > 0;
      if (rowCount > maxPreviewRows || slowMs >= MAX_SLOW_MS) {
        if (isReplacing !== state.isReplacing || marked !== selected) set({ ...state, isReplacing }, marked === selected ? undefined : selected);
        return;
      }
      frame = requestAnimationFrame(() => {
        const startedAt = performance.now();
        set({ ...state, isReplacing }, add(area, kind), true);
        const tookMs = performance.now() - startedAt;
        slowMs = tookMs > MAX_PREVIEW_MS ? slowMs + tookMs : 0;
      });
    },
    show(mark) {
      marks.add(mark);
      if (shown !== null) mark(shown.rows, getAll);
      return () => marks.delete(mark);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return selection;
}

// Loops, as `map` with a function for every word takes several milliseconds for each step of a drag.
function unite(a: RowMask, b: RowMask): RowMask {
  const all = a.slice();
  for (let word = 0; word < all.length; word += 1) all[word]! |= b[word]!;
  return all;
}

function intersect(a: RowMask, b: RowMask): RowMask {
  const both = a.slice();
  for (let word = 0; word < both.length; word += 1) both[word]! &= b[word]!;
  return both;
}

function hideFiltered(mask: RowMask, visible: RowMask | null, rowCount: number) {
  const both = visible === null ? mask : intersect(mask, visible);
  return { count: countRowMask(both), mask: both, rows: selectRowMask(both, rowCount) };
}

const isInRange = ({ isOpen = false, key, max, min }: Side): ClientDataPredicate => (isOpen
  ? { args: [{ field: key, op: 'gte', value: min }, { field: key, op: 'lt', value: max }], op: 'and' }
  : { field: key, max, min, op: 'between' });

function describeArea({ points, x, y }: Omit<Area, 'rows'>): ClientDataPredicate {
  const parts = y === undefined ? [] : [isInRange(y)];
  if (x !== undefined) {
    const { turn } = x;
    // The column has every longitude once, and an area can lie next to that or reach over its end.
    const first = turn === undefined ? 0 : Math.ceil(x.min / turn - 0.5);
    const last = turn === undefined ? 0 : Math.floor(x.max / turn + 0.5);
    const places = Array.from({ length: last - first + 1 }, (_, index): ClientDataPredicate => {
      const shift = (first + index) * (turn ?? 0);
      if (points === undefined) return isInRange({ ...x, max: x.max - shift, min: x.min - shift });
      return { op: 'pointInPolygon', points: points.map((point) => ({ x: point.x - shift, y: point.y })), xField: x.key, yField: y!.key };
    });
    parts.push(places.length === 1 ? places[0]! : { args: places, op: 'or' });
  }
  return parts.length === 1 ? parts[0]! : { args: parts, op: 'and' };
}
