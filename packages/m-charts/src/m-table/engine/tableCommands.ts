import type { PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { GesturePoint } from '../../plot-engine/core/gestures.js';
import type { XyRenderSnapshot } from '../../xy-plot/engine/state.js';
import type {
  TableCell, TableColumnState, TableHoverEvent, TableRowSet, TableSelectionEvent, TableSelectionKind, TableSort, TableSortDirection, TableViewport,
} from '../core/types.js';
import type {
  TableBrushEvent, TableColumnLayoutChangeEvent, TableLayoutSnapshot, TableSortChangeEvent, TableViewportChangePhase, TableViewportChangeReason,
} from './tableEvents.js';

/** Rows by their source index, by a set, or by their positions in the table. The last position is part of it. */
export type TableRowRequest =
  | { readonly from: number; readonly to: number }
  | { readonly rows: TableRowSet }
  | { readonly sourceIndices: Uint32Array | readonly number[] };

export interface TableStateSnapshot {
  readonly columnLayout: readonly TableColumnState[];
  /** The cell that the keyboard is at. */
  readonly focusedCell: TableCell | null;
  readonly hoverSourceIndex: number | null;
  /** Sorting or filtering still runs. The table shows the rows from before. */
  readonly isOrdering: boolean;
  readonly render: XyRenderSnapshot;
  readonly rowCount: number;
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
  readonly headers?: boolean;
  /** Default 100,000. */
  readonly maxRows?: number;
}

export interface TablePlotCommands {
  clearHover(): void;
  clearSelection(): TableSelectionEvent | null;
  /** Copies the visible selected rows as text that spreadsheets understand, or the focused cell without a selection. */
  copySelection(options?: TableTextOptions): Promise<boolean>;
  emitBrushEvent(event: TableBrushEvent): void;
  emitGesture(event: PlotGestureEvent): void;
  /** Sets the width of a column to its content. All columns without an id. */
  fitColumn(columnId?: string): void;
  /** All rows at their normal height, from the first one. */
  fitRows(): void;
  getCanvas(): HTMLCanvasElement;
  /** What is below a point of the plot, for example of a `gesture` event. */
  getCellAtPoint(point: GesturePoint): TableCell | null;
  /** The column of a header or of cells at a point. */
  getColumnAtPoint(point: GesturePoint): string | null;
  /** An element in the header of a column for buttons, filters or a small chart. It moves with the column. */
  getHeaderSlot(columnId: string): HTMLElement | null;
  getHostElement(): HTMLElement;
  getLayout(): TableLayoutSnapshot;
  getOverlayElement(): HTMLDivElement;
  getRenderSnapshot(): XyRenderSnapshot;
  /** Where a row is at the moment, or -1. */
  getRowPosition(sourceIndex: number): number;
  /** The selected rows as text, in the order of the table. Hidden columns are left out. */
  getSelectionText(options?: TableTextOptions): string;
  /** The row at a position, or null. */
  getSourceIndex(position: number): number | null;
  getStateSnapshot(): TableStateSnapshot;
  hoverAtPoint(point: GesturePoint): TableHoverEvent | null;
  /** `index` counts all columns, also hidden ones. */
  moveColumn(request: { readonly columnId: string; readonly index: number; readonly phase?: TableColumnLayoutChangeEvent['phase'] }): void;
  render(): void;
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  resize(): void;
  scrollBy(request: {
    readonly phase?: TableViewportChangePhase; readonly rows?: number; readonly xCssPx?: number; readonly yCssPx?: number;
  }): boolean;
  /** Returns false for a row that a filter or a zoom hides. */
  scrollToRow(request: TableScrollToRowRequest): boolean;
  selectAll(): TableSelectionEvent | null;
  selectRows(request: TableRowRequest & { readonly kind?: TableSelectionKind }): TableSelectionEvent | null;
  setColumnHidden(columnId: string, hidden: boolean): void;
  setColumnLayout(layout: readonly TableColumnState[]): void;
  setColumnPinned(columnId: string, pinned: boolean): void;
  setColumnWidth(request: { readonly columnId: string; readonly phase?: TableColumnLayoutChangeEvent['phase']; readonly width: number }): void;
  setHoverSourceIndex(sourceIndex: number | null): void;
  /** Resolves with true once the table shows the new order, or with false when another one replaced it. */
  setSort(sort: readonly TableSort[], source?: TableSortChangeEvent['source']): Promise<boolean>;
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
