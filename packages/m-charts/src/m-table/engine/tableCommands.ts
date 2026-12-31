import type { PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { GesturePoint } from '../../plot-engine/core/gestures.js';
import type { XyRenderSnapshot } from '../../xy-plot/engine/state.js';
import type {
  TableCell, TableCellAddress, TableCellRange, TableCellSelectionEvent, TableColumnState, TableHoverEvent, TableRowSet, TableSelectionEvent,
  TableSelectionKind, TableSort, TableSortDirection, TableViewport,
} from '../core/types.js';
import type {
  TableBrushEvent, TableColumnLayoutChangeEvent, TableLayoutSnapshot, TableSortChangeEvent, TableViewportChangePhase, TableViewportChangeReason,
} from './tableEvents.js';

/** Rows by their source index, by a set, or by their positions in the table. The last position is part of it. */
export type TableRowRequest =
  | { readonly from: number; readonly to: number }
  | { readonly rows: TableRowSet }
  | { readonly sourceIndices: Uint32Array | readonly number[] };

/** A block uses the same rows as `selectRows`, restricted to these columns. */
export type TableCellRequest = TableRowRequest & {
  readonly columnIds: readonly string[];
  readonly kind?: TableSelectionKind;
};

export interface TableStateSnapshot {
  readonly columnLayout: readonly TableColumnState[];
  /** The cell that the keyboard is at. */
  readonly focusedCell: TableCell | null;
  readonly hoverSourceIndex: number | null;
  /** Sorting or filtering still runs. The table shows the rows from before. */
  readonly isOrdering: boolean;
  readonly render: XyRenderSnapshot;
  readonly rowCount: number;
  /** Cell blocks in the order they were selected, independent of selected rows. */
  readonly selectedCellRanges: readonly TableCellRange[];
  readonly selectedSourceIndices: Uint32Array;
  readonly sort: readonly TableSort[];
  readonly viewport: TableViewport;
}

export interface TableScrollToRowRequest {
  /** `nearest` only scrolls when the row is not visible. The default. */
  readonly align?: 'center' | 'nearest' | 'start';
  /** Marks the row for a moment. Default true. */
  readonly highlight?: boolean;
  readonly sourceIndex: number;
}

export interface TableTextOptions {
  /** Include column labels and units. Default false. */
  readonly headers?: boolean;
  /** Default 100,000. */
  readonly maxRows?: number;
  /** `auto` (default) takes the last selection made in the table when both exist. */
  readonly target?: 'auto' | 'cells' | 'rows';
}

export interface TablePlotCommands {
  /** Clears only the cell blocks. Returns null when there were none. */
  clearCellSelection(): TableCellSelectionEvent | null;
  /** Removes the hover and emits `hoverchange` with `null`. */
  clearHover(): void;
  /** Clears the row selection and emits `selectionchange`. */
  clearSelection(): TableSelectionEvent | null;
  /** Copies the selected cells or rows as tab-separated text. In `auto`, copies the focused cell when neither is selected. */
  copySelection(options?: TableTextOptions): Promise<boolean>;
  /** Emits a brush event. Custom bindings use it to report a drag. */
  emitBrushEvent(event: TableBrushEvent): void;
  /** Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. */
  emitGesture(event: PlotGestureEvent): void;
  /** Sets the width of a column to its content. All columns without an id. */
  fitColumn(columnId?: string): void;
  /** All rows at their normal height, from the first one. */
  fitRows(): void;
  /** The canvas the chart draws on. */
  getCanvas(): HTMLCanvasElement;
  /** What is below a point of the plot, for example of a `gesture` event. */
  getCellAtPoint(point: GesturePoint): TableCell | null;
  /** The column of a header or of cells at a point. */
  getColumnAtPoint(point: GesturePoint): string | null;
  /** An element in the header of a column for buttons, filters or a small chart. It moves with the column. */
  getHeaderSlot(columnId: string): HTMLElement | null;
  /** The element the chart was created in. */
  getHostElement(): HTMLElement;
  /** Current sizes and positions of header, columns and rows, in CSS pixels. */
  getLayout(): TableLayoutSnapshot;
  /** The element above the canvas for your own HTML. */
  getOverlayElement(): HTMLDivElement;
  /** What the last frame drew: viewport, sizes and render state. */
  getRenderSnapshot(): XyRenderSnapshot;
  /** Where a row is at the moment, or -1. */
  getRowPosition(sourceIndex: number): number;
  /** Selected cells or rows as tab-separated text in table order. Empty without a selection. */
  getSelectionText(options?: TableTextOptions): string;
  /** The row at a position, or null. */
  getSourceIndex(position: number): number | null;
  /** The current state: viewport, selection, hover and options. */
  getStateSnapshot(): TableStateSnapshot;
  /** Finds the row at a point, shows it as hovered and emits `hoverchange`. */
  hoverAtPoint(point: GesturePoint): TableHoverEvent | null;
  /** `index` counts all columns, also hidden ones. */
  moveColumn(request: { readonly columnId: string; readonly index: number; readonly phase?: TableColumnLayoutChangeEvent['phase'] }): void;
  /** Draws now instead of on the next frame. */
  render(): void;
  /** Emits `viewportundorequest`. Your app keeps the history and sets the range. */
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  /** Measures the host again. Size changes are normally noticed on their own. */
  resize(): void;
  /** Scrolls by rows or by CSS pixels. */
  scrollBy(request: {
    readonly phase?: TableViewportChangePhase; readonly rows?: number; readonly xCssPx?: number; readonly yCssPx?: number;
  }): boolean;
  /** Returns false for a row that a filter or a zoom hides. */
  scrollToRow(request: TableScrollToRowRequest): boolean;
  /** Selects every visible row. */
  selectAll(): TableSelectionEvent | null;
  /** Selects a block of cells, replacing earlier blocks unless `kind` is `append`. Keeps selected rows. */
  selectCells(request: TableCellRequest): TableCellSelectionEvent | null;
  /** Selects rows by position or range. */
  selectRows(request: TableRowRequest & { readonly kind?: TableSelectionKind }): TableSelectionEvent | null;
  /** Hides or shows a column. */
  setColumnHidden(columnId: string, hidden: boolean): void;
  /** Sets order, width, pinning and visibility of the columns, for example from a stored view. */
  setColumnLayout(layout: readonly TableColumnState[]): void;
  /** Keeps a column at the left edge, or releases it. */
  setColumnPinned(columnId: string, pinned: boolean): void;
  /** Sets the width of a column in CSS pixels. */
  setColumnWidth(request: { readonly columnId: string; readonly phase?: TableColumnLayoutChangeEvent['phase']; readonly width: number }): void;
  /** Moves the keyboard focus in the table and reveals the cell, or clears it with null. Returns false for a missing or hidden cell. */
  setFocusedCell(cell: TableCellAddress | null): boolean;
  /** Shows a source row as hovered, or none with `null`. */
  setHoverSourceIndex(sourceIndex: number | null): void;
  /** Resolves with true once the table shows the new order, or with false when another one replaced it. */
  setSort(sort: readonly TableSort[], source?: TableSortChangeEvent['source']): Promise<boolean>;
  /** Scrolls to a row or horizontal position and emits `viewportchange`. */
  setViewport(viewport: Partial<TableViewport>, reason?: TableViewportChangeReason, phase?: TableViewportChangePhase): void;
  /** Rows so flat that all of them fit, with bars instead of text. */
  showOverview(): void;
  /** Adds a row to the selection, or takes it out. */
  toggleRow(sourceIndex: number): TableSelectionEvent | null;
  /** Ascending, descending, then without order. `append` keeps the other columns. */
  toggleSort(request: {
    readonly append?: boolean; readonly columnId: string; readonly first?: TableSortDirection; readonly source?: TableSortChangeEvent['source'];
  }): Promise<boolean>;
  /** Changes the row height. The row at `yCssPx` stays where it is. */
  zoomRows(request: { readonly phase?: TableViewportChangePhase; readonly scale: number; readonly startViewport?: TableViewport; readonly yCssPx?: number }): TableViewport;
  /** Shows only these rows, as high as they fit. */
  zoomToRows(request: TableRowRequest): TableViewport | null;
}
