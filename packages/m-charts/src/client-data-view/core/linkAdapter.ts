import type { ClientDataView } from './types.js';
import { RowList } from './rowList.js';
import { combineRowMasks, rowMaskToIndices, type RowMask } from './rowMask.js';
import { toDisposable, type Disposable } from '../../plot-engine/core/disposable.js';
import { ROWS_PER_STEP, type RowWork } from '../../plot-engine/core/rowWork.js';

export type LinkSelectionKind = 'append' | 'replace';

export type LinkSteps = Int16Array | Int32Array;

/** One column cut into steps, so that a dragged range is a run of steps. */
export interface LinkDimension {
  /** Equal keys mean equal steps for every row. */
  readonly key: string;
  readonly stepCount: number;
  readonly values: ArrayLike<unknown>;
  /** The step of every row, or -1 for a row that no range reaches. */
  createSteps(): RowWork<LinkSteps>;
}

export interface LinkGesture {
  /** `rows()` takes no pass over all rows. */
  readonly known?: boolean;
  /** The plot still shows the selection when it has no rows, such as a brush between two values. */
  readonly keepEmpty?: boolean;
  readonly kind: LinkSelectionKind;
  /** Every row the gesture selects, also rows that the plot currently hides. */
  rows(): RowMask;
  /** The same for later rows of a stream from `first` on, a multiple of 32. Without it, the gesture selects none of them. */
  selectNew?(first: number, rowCount: number): RowMask;
  /** Set when the gesture is a set of steps on one column. */
  readonly range?: LinkRange & {
    /** Selected steps as `[start, end)`. */
    readonly steps: readonly (readonly [number, number])[];
    /** Set when the steps and this test find the same rows as `rows()`. */
    readonly exact?: {
      /** Selected steps in which only some rows belong to the range. */
      readonly partialSteps: readonly number[];
      /** Tests a row of such a step. */
      matches(row: number): boolean;
    };
  };
}

export interface LinkRange {
  readonly dimension: LinkDimension;
  /** Further conditions that stay the same while the range moves. */
  readonly required?: { readonly key: string; rows(): RowMask };
}

export interface LinkListener {
  cancel(): void;
  commit(gesture: LinkGesture): void;
  /** The plot is going away. */
  dispose(): void;
  preview(gesture: LinkGesture): void;
  /** A gesture on this dimension begins. */
  start(dimension: string): void;
}

export interface LinkTile {
  readonly cellCount: number;
  /** Counts the rows, step by step. The tile can show ranges after it. Without it, all rows are counted. */
  readonly work?: RowWork<void>;
  show(steps: readonly (readonly [number, number])[]): void;
}

export interface LinkTileRequest {
  /** Rows counted for every range. */
  readonly always: RowMask | null;
  /** Rows that a range may count. */
  readonly base: RowMask | null;
  readonly dimension: LinkDimension;
  readonly maxCellCount: number;
}

/** A plot whose bars can follow a dragged range without a pass over the rows. */
export interface LinkTileTarget {
  clearPreview(): void;
  /** Returns null when the counts would need too much memory. */
  createTile(request: LinkTileRequest): LinkTile | null;
  /** Changes when a tile no longer matches the plot. */
  getLayoutKey(): string;
}

export interface LinkAdapter {
  readonly rowCount: number;
  readonly tiles?: LinkTileTarget;
  readonly view: ClientDataView;
  /** Remove the plot's own selection. */
  clear(): void;
  /** Ranges that a gesture on this plot can drag, by subplot id or axis. */
  getRanges?(name?: string): readonly LinkRange[];
  /** What a gesture or command selected before the link. Rows that an option only marks do not count. */
  getSelection(): LinkGesture | null;
  observe(listener: LinkListener): Disposable;
  /** Rows to mark whenever the visible rows change. */
  setHighlight(rows: RowMask | null): void;
  /** Mark rows that the application selected. */
  showSelection(rows: RowMask): void;
}

/** @internal Gestures on a formula only select rows that have a value. `shown` is null when all of them have one. */
export const limitRows = (rows: RowMask, shown: RowMask | null): RowMask => shown === null ? rows : combineRowMasks(rows, shown, 'intersect');

/** @internal The same for the steps of a dimension, which nobody else has. */
export function* limitSteps(work: RowWork<LinkSteps>, shown: RowMask | null): RowWork<LinkSteps> {
  const steps = yield* work;
  for (let start = 0; shown !== null && start < shown.length; start += ROWS_PER_STEP / 32) {
    for (let word = start, end = Math.min(shown.length, start + ROWS_PER_STEP / 32); word < end; word += 1) {
      for (let hidden = ~shown[word]!; hidden !== 0; hidden &= hidden - 1) steps[word * 32 + 31 - Math.clz32(hidden & -hidden)] = -1;
    }
    yield;
  }
  return steps;
}

const adapters = new WeakMap<object, LinkAdapter>();

/** @internal */
export function registerLinkAdapter(plot: object, adapter: LinkAdapter): void {
  adapters.set(plot, adapter);
}

/** @internal */
export function getLinkAdapter(plot: object): LinkAdapter | undefined {
  return adapters.get(plot);
}

/**
 * @internal The gestures and commands behind a plot's selection, as a plot can
 * be linked after them. They keep what they selected when bins or hidden rows
 * change later.
 */
export function createLinkHistory() {
  let gestures: readonly LinkGesture[] = [];
  const listeners = new Set<LinkListener>();
  return {
    /** `continues` is false when an option replaced the selection in between. */
    add(gesture: LinkGesture, continues: boolean): void {
      const before = continues && gesture.kind === 'append' ? gestures : [];
      const known = gesture.known ? before.find((other) => other.known) : undefined;
      if (known === undefined) gestures = [...before, gesture];
      else {
        // Lists of rows would pile up.
        const rows = joinRows([known.rows(), gesture.rows()]);
        gestures = [...before.filter((other) => other !== known), { kind: 'append', known: true, rows: () => rows }];
      }
      for (const listener of listeners) listener.commit(gesture);
    },
    get(): LinkGesture | null {
      const all = gestures;
      return all.length === 0 ? null : {
        keepEmpty: all.some((gesture) => gesture.keepEmpty),
        kind: 'replace',
        rows: () => joinRows(all.map((gesture) => gesture.rows())),
        selectNew: joinNewRows(all),
      };
    },
    /** A gesture ended without a change. */
    cancel(): void {
      for (const listener of listeners) listener.cancel();
    },
    /** An option made the current selection. */
    reset(): void {
      gestures = [];
    },
    /** Reports every later gesture as a commit. */
    listen(listener: LinkListener): Disposable {
      listeners.add(listener);
      return toDisposable(() => { listeners.delete(listener); });
    },
  };
}

/** Selections in a stream can know different numbers of rows. */
function joinRows(masks: readonly RowMask[]): RowMask {
  return masks.reduce((left, right) => left.length < right.length ? combineRowMasks(right, left, 'union') : combineRowMasks(left, right, 'union'));
}

/** @internal What several gestures together select among new rows. */
export function joinNewRows(gestures: readonly Pick<LinkGesture, 'selectNew'>[]): LinkGesture['selectNew'] {
  const tests = gestures.flatMap(({ selectNew }) => selectNew ?? []);
  return tests.length === 0 ? undefined : (first, rowCount) => joinRows(tests.map((selectNew) => selectNew(first, rowCount)));
}

const visibleRows = new WeakSet<object>();

/**
 * @internal The rows of a linked selection that a plot shows at the moment. A
 * plot that receives them keeps the filters of the selection, as the
 * selection itself did not change.
 */
export function getVisibleLinkedRows(selection: RowMask, activeMask: RowMask): Uint32Array {
  const rows = rowMaskToIndices(combineRowMasks(selection, activeMask, 'intersect'));
  visibleRows.add(rows);
  return rows;
}

/** @internal The same rows without a list of them. */
export function getVisibleLinkedRowList(selection: RowMask, activeMask: RowMask, rowCount: number): RowList {
  const rows = new RowList(combineRowMasks(selection, activeMask, 'intersect'), rowCount);
  visibleRows.add(rows);
  return rows;
}

/** @internal */
export function isVisibleLinkedRows(rows: Uint32Array | readonly number[] | RowList | undefined): rows is Uint32Array {
  return rows !== undefined && visibleRows.has(rows);
}

const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;

/** @internal A key part that differs for every object. */
export function objectKey(value: object | null | undefined): number {
  if (value == null) return 0;
  let id = objectIds.get(value);
  if (id === undefined) objectIds.set(value, id = nextObjectId++);
  return id;
}

/** @internal */
export function equalRows(rows: Uint32Array, other: Uint32Array | undefined): boolean {
  return rows === other || (rows.length === other?.length && rows.every((row, index) => row === other[index]));
}

/** @internal Plots identify rows by position, so the source index must be the position. */
export function hasPositionalRows(sourceIndex: ArrayLike<number> | undefined): boolean {
  if (sourceIndex === undefined) return true;
  for (let row = 0; row < sourceIndex.length; row += 1) if (sourceIndex[row] !== row) return false;
  return true;
}
