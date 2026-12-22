import type { ClientDataView } from './types.js';
import { combineRowMasks, rowMaskToIndices, type RowMask } from './rowMask.js';
import type { Disposable } from '../../plot-engine/core/disposable.js';

export type LinkSelectionKind = 'append' | 'replace';

/** One column cut into steps, so that a dragged range is a run of steps. */
export interface LinkDimension {
  /** Equal keys mean equal steps for every row. */
  readonly key: string;
  readonly stepCount: number;
  /** The step of every row, or -1 for a row that no range reaches. */
  createSteps(): Int16Array | Int32Array;
}

export interface LinkGesture {
  /** The plot still shows the selection when it has no rows, such as a brush between two values. */
  readonly keepEmpty?: boolean;
  readonly kind: LinkSelectionKind;
  /** Every row the gesture selects, also rows that the plot currently hides. */
  rows(): RowMask;
  /** Set when the gesture is a set of steps on one column. */
  readonly range?: LinkRange & {
    /** Selected steps as `[start, end)`. */
    readonly steps: readonly (readonly [number, number])[];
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
  showSelection(rows: Uint32Array): void;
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

/** @internal */
export function isVisibleLinkedRows(rows: Uint32Array | readonly number[] | undefined): rows is Uint32Array {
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
