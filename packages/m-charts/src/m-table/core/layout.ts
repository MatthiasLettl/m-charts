import type { ResolvedTableColumn } from './columns.js';
import type { TableColumnState, TableRowSet, TableViewport } from './types.js';

export const TABLE_PLOT_ID = 'table';
export const DEFAULT_ROW_HEIGHT = 28;
/** Flatter rows show bars instead of text. */
export const MIN_TEXT_ROW_HEIGHT = 14;
export const SCROLLBAR_SIZE = 14;
/** Wide enough for a finger. */
export const CHECKBOX_WIDTH = 40;
/** Pinned columns scroll with the others when they would take more of a narrow table. */
const MAX_PINNED_SHARE = 0.6;

/** A column on the screen. `x` already contains the scroll position. */
export interface TableColumnBox {
  readonly column: ResolvedTableColumn;
  readonly isPinned: boolean;
  /** Distance from the first column that scrolls, or from the edge for a pinned one. */
  readonly offset: number;
  readonly width: number;
}

export interface TableGeometry {
  readonly bodyHeight: number;
  readonly bodyWidth: number;
  readonly boxes: readonly TableColumnBox[];
  /** Room for the checkboxes before the first column, or 0 without them. */
  readonly checkboxWidth: number;
  /** Width of all columns that are not pinned. */
  readonly contentWidth: number;
  readonly hasHorizontalScrollbar: boolean;
  readonly headerHeight: number;
  readonly pinnedWidth: number;
}

export function createTableGeometry({ checkboxes, columns, headerHeight, height, scrollbars, states, width }: {
  readonly checkboxes: boolean;
  readonly columns: readonly ResolvedTableColumn[];
  readonly headerHeight: number;
  readonly height: number;
  readonly scrollbars: boolean;
  /** With the width of every column. */
  readonly states: readonly (TableColumnState & { readonly width: number })[];
  readonly width: number;
}): TableGeometry {
  const bodyWidth = Math.max(0, width - (scrollbars ? SCROLLBAR_SIZE : 0));
  const byId = new Map(columns.map((column) => [column.id, column]));
  const visible = states.filter(({ hidden, id }) => !hidden && byId.has(id));
  const sumWidths = (list: typeof visible) => list.reduce((sum, state) => sum + state.width, 0);
  const pinned = visible.filter((state) => state.pinned);
  const staysPinned = sumWidths(pinned) <= bodyWidth * MAX_PINNED_SHARE;
  const boxes: TableColumnBox[] = [];
  const checkboxWidth = checkboxes ? CHECKBOX_WIDTH : 0;
  const offsets = { pinned: checkboxWidth, scrolled: 0 };
  for (const state of [...pinned, ...visible.filter((other) => !other.pinned)]) {
    const isPinned = state.pinned === true && staysPinned;
    const group = isPinned ? 'pinned' : 'scrolled';
    boxes.push({ column: byId.get(state.id)!, isPinned, offset: offsets[group], width: state.width });
    offsets[group] += state.width;
  }
  const hasHorizontalScrollbar = scrollbars && offsets.pinned + offsets.scrolled > bodyWidth;
  return {
    bodyHeight: Math.max(0, height - headerHeight - (hasHorizontalScrollbar ? SCROLLBAR_SIZE : 0)), bodyWidth, boxes, checkboxWidth,
    contentWidth: offsets.scrolled, hasHorizontalScrollbar, headerHeight, pinnedWidth: offsets.pinned,
  };
}

export function getBoxX({ isPinned, offset }: TableColumnBox, { pinnedWidth }: TableGeometry, left: number): number {
  return isPinned ? offset : pinnedWidth + offset - left;
}

/** The visible part of a column, or null when it is scrolled away. */
export function getBoxRange(box: TableColumnBox, geometry: TableGeometry, left: number): { readonly from: number; readonly to: number } | null {
  const x = getBoxX(box, geometry, left);
  const from = Math.max(x, box.isPinned ? geometry.checkboxWidth : geometry.pinnedWidth);
  const to = Math.min(x + box.width, geometry.bodyWidth);
  return to > from ? { from, to } : null;
}

/** All rows fit at this height, or are at their normal one. */
export function getMinRowHeight(bodyHeight: number, rowCount: number, normalRowHeight: number): number {
  return rowCount === 0 || bodyHeight <= 0 ? normalRowHeight : Math.min(normalRowHeight, bodyHeight / rowCount);
}

/** Keeps a viewport on the rows and columns. */
export function clampTableViewport(
  { left, rowHeight, rows, top }: TableViewport, { bodyHeight, bodyWidth, contentWidth, pinnedWidth }: TableGeometry, rowCount: number,
  normalRowHeight: number,
): TableViewport {
  // Nothing says how much fits while a page hides the table.
  if (bodyHeight <= 0) return { left: Math.max(0, left), rowHeight: rowHeight > 0 ? Math.min(rowHeight, normalRowHeight) : normalRowHeight, rows, top: Math.max(0, top) };
  const height = clamp(rowHeight, getMinRowHeight(bodyHeight, rowCount, normalRowHeight), normalRowHeight);
  return {
    left: clamp(left, 0, Math.max(0, contentWidth - (bodyWidth - pinnedWidth))), rowHeight: height, rows,
    top: clamp(top, 0, Math.max(0, rowCount - bodyHeight / height)),
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

export function equalTableViewports(left: TableViewport, right: TableViewport): boolean {
  return left.left === right.left && left.rowHeight === right.rowHeight && left.top === right.top && equalRowSets(left.rows, right.rows);
}

const equalRowSets = (left: TableRowSet | null, right: TableRowSet | null) => left?.mask === right?.mask;
