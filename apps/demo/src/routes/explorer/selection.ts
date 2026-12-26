import { rowMaskToIndices, type PlotLink, type RowMask } from '@matthiaslettl/m-charts';
import type { TableColumn } from '../../data/explorerTable.ts';
import { drawsOnCpu } from '../../data/loadTable.ts';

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
  preview(area: Area, kind: SelectionKind): void;
  /** Marks the rows in a chart until the result is called. `getAll` also has the selected rows that the filters hide. */
  show(mark: Mark): () => void;
  subscribe(listener: () => void): () => void;
}

/** Marking follows a drag up to this many rows, with and without a GPU. Above it the charts wait for its end. */
const MAX_PREVIEW_ROWS = { cpu: 20_000, gpu: 5_000_000 } as const;
/** When marking takes longer than this several times in a row, drags would lag behind the pointer. */
const MAX_PREVIEW_MS = 60;
const MAX_SLOW_PREVIEWS = 5;
/** What clearing leaves, and it also ends a running drag. */
export const NOTHING: SelectionState = { areas: [], count: null, isReplacing: false };
const NO_ROWS = new Uint32Array(0);
type Mark = (rows: Uint32Array, getAll: () => Uint32Array) => void;

export function createSelection({ columns, link, rowCount }: {
  columns: readonly TableColumn[];
  link: PlotLink;
  rowCount: number;
}): Selection {
  const byKey = new Map(columns.map((column) => [column.key, column.values]));
  const maxPreviewRows = MAX_PREVIEW_ROWS[drawsOnCpu() ? 'cpu' : 'gpu'];
  const listeners = new Set<() => void>();
  const marks = new Set<Mark>();
  let state = NOTHING;
  /** Rows of the areas, no matter what is visible. */
  let selected: RowMask | null = null;
  /** What the charts mark: the selected rows, or the ones of a running drag. */
  let marked: RowMask | null = null;
  let shown: { mask: RowMask; rows: Uint32Array } | null = null;
  let frame = 0;
  let slowPreviews = 0;

  const getAll = () => marked === null ? NO_ROWS : link.getRowMask() === null ? shown!.rows : rowMaskToIndices(marked);
  const set = (next: SelectionState, mask: RowMask | null | undefined) => {
    if (mask !== undefined) {
      marked = mask;
      shown = mask === null ? null : hideFiltered(mask, link.getRowMask());
      for (const mark of marks) mark(shown?.rows ?? NO_ROWS, getAll);
      state = next === NOTHING ? next : { ...next, count: shown === null ? null : shown.rows.length };
    } else state = next;
    for (const listener of listeners) listener();
  };
  const find = (area: Area) => findRows(area, byKey, rowCount);
  const add = (area: Area, kind: SelectionKind) =>
    (kind === 'append' && selected !== null ? unite(selected, find(area)) : find(area));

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
      if (areas.length === 0) {
        selection.clear();
        return;
      }
      selected = areas.map(find).reduce(unite);
      set({ ...state, areas }, selected);
    },
    get: () => state,
    getRows: () => shown?.mask ?? null,
    preview(area, kind) {
      cancelAnimationFrame(frame);
      const isReplacing = kind === 'replace' && state.areas.length > 0;
      if (rowCount > maxPreviewRows || slowPreviews >= MAX_SLOW_PREVIEWS) {
        if (isReplacing !== state.isReplacing || marked !== selected) set({ ...state, isReplacing }, marked === selected ? undefined : selected);
        return;
      }
      frame = requestAnimationFrame(() => {
        const startedAt = performance.now();
        set({ ...state, isReplacing }, add(area, kind));
        slowPreviews = performance.now() - startedAt > MAX_PREVIEW_MS ? slowPreviews + 1 : 0;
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

function unite(a: RowMask, b: RowMask): RowMask {
  return a.map((word, index) => word | b[index]!);
}

function hideFiltered(mask: RowMask, visible: RowMask | null) {
  const both = visible === null ? mask : mask.map((word, index) => word & visible[index]!);
  return { mask: both, rows: rowMaskToIndices(both) };
}

function findRows({ points, rows, x, y }: Area, columns: ReadonlyMap<string, TableColumn['values']>, rowCount: number): RowMask {
  if (rows !== undefined) return rows;
  const mask = new Uint32Array(Math.ceil(rowCount / 32)).fill(-1);
  if (rowCount % 32 > 0) mask[mask.length - 1] = 2 ** (rowCount % 32) - 1;
  const xValues = x && columns.get(x.key)!;
  const yValues = y && columns.get(y.key)!;
  const turn = x?.turn;
  if (y !== undefined) keepRange(mask, yValues!, y);
  if (x !== undefined && turn === undefined) keepRange(mask, xValues!, x);
  if (points === undefined && turn === undefined) return mask;
  // Only the rows that are left need a closer look.
  for (let index = 0; index < mask.length; index += 1) {
    for (let bits = mask[index]!; bits !== 0; bits &= bits - 1) {
      const row = index * 32 + 31 - Math.clz32(bits & -bits);
      let value = xValues![row]!;
      if (turn !== undefined) value += Math.ceil((x!.min - value) / turn) * turn;
      let isFound = false;
      // An area of more than a whole turn has some places twice.
      for (; !isFound && isIn(value, x!); value += turn) {
        isFound = points === undefined || isInside(points, value, yValues![row]!);
        if (turn === undefined) break;
      }
      if (!isFound) mask[index]! ^= bits & -bits;
    }
  }
  return mask;
}

/** A gap in the data compares as false. */
const isIn = (value: number, { isOpen = false, max, min }: Side) => value >= min && (value < max || (value === max && !isOpen));

/** Runs for millions of rows while someone drags, so it reads one column after the other. */
function keepRange(mask: Uint32Array, values: TableColumn['values'], { isOpen = false, max, min }: Side) {
  const isClosed = Number(!isOpen);
  for (let index = 0; index < mask.length; index += 1) {
    const word = mask[index]!;
    if (word === 0) continue;
    const first = index * 32;
    let bits = 0;
    for (let bit = 0; bit < 32; bit += 1) {
      const value = values[first + bit]!;
      // A branch per row would cost several times as much, as nobody can guess the next value.
      bits |= (Number(value >= min) & (Number(value < max) | Number(value === max) & isClosed)) << bit;
    }
    mask[index] = word & bits;
  }
}

/** Counts how often a line to the right crosses the outline. */
function isInside(points: NonNullable<Area['points']>, x: number, y: number): boolean {
  let inside = false;
  let before = points.at(-1)!;
  for (const point of points) {
    if (point.y > y !== before.y > y && x < (before.x - point.x) * (y - point.y) / (before.y - point.y) + point.x) inside = !inside;
    before = point;
  }
  return inside;
}
