import type { BrushEventBase, PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { XyBrushDefaultAction, XyRenderStateEvent, XyViewportUndoRequestEvent } from '../../xy-plot/engine/events.js';
import type {
  TableCellSelectionEvent, TableColumnState, TableHoverEvent, TableMetricsEvent, TableSelectionEvent, TableSort, TableViewport,
} from '../core/types.js';

export type TableViewportChangePhase = 'commit' | 'preview';
/**
 * `zoom` for another row height, `rectangle-zoom` for rows that a drag picked and
 * `rows` when a filter leaves fewer rows than before and `resize` when the table,
 * its header or its columns change their size.
 */
export type TableViewportChangeReason = 'fit' | 'programmatic' | 'rectangle-zoom' | 'resize' | 'rows' | 'scroll' | 'sort' | 'stream' | 'zoom';

export interface TableViewportChangeEvent {
  readonly phase: TableViewportChangePhase;
  readonly reason: TableViewportChangeReason;
  readonly viewport: TableViewport;
}

/** Where a column is in the plot. `xCssPx` can be outside of it while the column is scrolled away. */
export interface TableColumnPlace {
  readonly columnId: string;
  readonly isPinned: boolean;
  readonly widthCssPx: number;
  readonly xCssPx: number;
}

/** What the last frame shows. Elements that line up with rows or columns follow this event. */
export interface TableViewportRenderEvent {
  readonly columns: readonly TableColumnPlace[];
  readonly viewport: TableViewport;
}

export interface TableLayoutSnapshot {
  /** Height of the rows, without the header and the scrollbar. */
  readonly bodyHeightCssPx: number;
  readonly bodyWidthCssPx: number;
  readonly columns: readonly TableColumnPlace[];
  readonly headerHeightCssPx: number;
  readonly heightCssPx: number;
  readonly pinnedWidthCssPx: number;
  /** Rows that the table shows, without the ones that a filter or a zoom hides. */
  readonly rowCount: number;
  readonly viewport: TableViewport;
  readonly widthCssPx: number;
}

export interface TableLayoutChangeEvent {
  readonly layout: TableLayoutSnapshot;
  readonly reason: 'columns' | 'data' | 'resize' | 'update';
}

export interface TableColumnLayoutChangeEvent {
  /** Null when several columns changed. */
  readonly columnId: string | null;
  /** All columns in their order. An application can store this and pass it as `columnLayout`. */
  readonly layout: readonly TableColumnState[];
  readonly phase: 'cancel' | 'commit' | 'preview';
  readonly reason: 'fit' | 'layout' | 'pin' | 'reorder' | 'resize' | 'visibility';
}

export interface TableSortChangeEvent {
  /** The columns to sort by, in order. Empty means the original order. */
  readonly sort: readonly TableSort[];
  /** Whether the pointer, the keyboard or your code caused it. */
  readonly source: 'command' | 'keyboard' | 'pointer';
}

/** The rows of the table are in another order, or other ones. */
export interface TableRowsChangeEvent {
  readonly reason: 'data' | 'filter' | 'sort' | 'zoom';
  readonly rowCount: number;
}

export interface TableCopyEvent {
  /** False when the browser did not allow it or there were no visible values to copy. */
  readonly copied: boolean;
  /** Rows in the text, 0 when all of them are hidden. */
  readonly rowCount: number;
  /** The selection has more rows than one copy takes. */
  readonly truncated: boolean;
}

export interface TableBrushTarget {
  readonly plotId: string;
}

/** Positions of the first and the last row, starting at 0. */
export interface TableBrushRange {
  readonly max: number;
  readonly min: number;
}

export type TableBrushEvent = BrushEventBase<TableBrushTarget, TableBrushRange, XyBrushDefaultAction>;

export interface TableEngineEvents {
  /** A drag was cancelled. The selection stays as it was. */
  brushcancel: TableBrushEvent & { phase: 'cancel' };
  /** A drag ended. */
  brushcommit: TableBrushEvent & { phase: 'commit' };
  /** A drag moved. */
  brushpreview: TableBrushEvent & { phase: 'preview' };
  /** A drag started. */
  brushstart: TableBrushEvent & { phase: 'start' };
  /** The selected cells changed. Row selection and links are independent. */
  cellselectionchange: TableCellSelectionEvent;
  /** A column was moved, resized, pinned or hidden. */
  columnlayoutchange: TableColumnLayoutChangeEvent;
  /** The user copied rows or cells. */
  copy: TableCopyEvent;
  /** Gestures that the default bindings map to `'event'`. `plotId` is the id of the column. */
  gesture: PlotGestureEvent;
  /** Another row is hovered, or none (`null`). */
  hoverchange: TableHoverEvent | null;
  /** The size or position of the chart's areas changed. */
  layoutchange: TableLayoutChangeEvent;
  /** Timings of the last draw, for diagnostics. */
  metrics: TableMetricsEvent;
  /** Same as `renderstatechange`. */
  renderstate: XyRenderStateEvent;
  /** Drawing started, finished or failed. */
  renderstatechange: XyRenderStateEvent;
  /** The visible rows changed, by sorting, a filter or a link. */
  rowschange: TableRowsChangeEvent;
  /** The selected rows changed. */
  selectionchange: TableSelectionEvent;
  /** The sorting changed. */
  sortchange: TableSortChangeEvent;
  /** The table was scrolled, by the user or by a command. */
  viewportchange: TableViewportChangeEvent;
  /** A frame with a new visible range was drawn. Keep your own HTML in sync with it. */
  viewportrender: TableViewportRenderEvent;
  /** The user asked to go back to the previous range. */
  viewportundorequest: XyViewportUndoRequestEvent;
}

export type TableEngineEventName = keyof TableEngineEvents & string;
