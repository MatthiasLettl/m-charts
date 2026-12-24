import type { BrushEventBase, PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { XyBrushDefaultAction, XyRenderStateEvent, XyViewportUndoRequestEvent } from '../../xy-plot/engine/events.js';
import type {
  TableColumnState, TableHoverEvent, TableMetricsEvent, TableSelectionEvent, TableSort, TableViewport,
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
  readonly sort: readonly TableSort[];
  readonly source: 'command' | 'keyboard' | 'pointer';
}

/** The rows of the table are in another order, or other ones. */
export interface TableRowsChangeEvent {
  readonly reason: 'data' | 'filter' | 'sort' | 'zoom';
  readonly rowCount: number;
}

export interface TableCopyEvent {
  /** False when the browser did not allow it, or when a filter or a zoom hides every selected row. */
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
  brushcancel: TableBrushEvent & { phase: 'cancel' };
  brushcommit: TableBrushEvent & { phase: 'commit' };
  brushpreview: TableBrushEvent & { phase: 'preview' };
  brushstart: TableBrushEvent & { phase: 'start' };
  columnlayoutchange: TableColumnLayoutChangeEvent;
  copy: TableCopyEvent;
  /** Gestures that the default bindings map to `'event'`. `plotId` is the id of the column. */
  gesture: PlotGestureEvent;
  hoverchange: TableHoverEvent | null;
  layoutchange: TableLayoutChangeEvent;
  metrics: TableMetricsEvent;
  renderstate: XyRenderStateEvent;
  renderstatechange: XyRenderStateEvent;
  rowschange: TableRowsChangeEvent;
  selectionchange: TableSelectionEvent;
  sortchange: TableSortChangeEvent;
  viewportchange: TableViewportChangeEvent;
  viewportrender: TableViewportRenderEvent;
  viewportundorequest: XyViewportUndoRequestEvent;
}

export type TableEngineEventName = keyof TableEngineEvents & string;
