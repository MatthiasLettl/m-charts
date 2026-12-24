import type { ClientDataFieldKind, ClientDataValue } from '../../client-data-view/core/types.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import type { XyColorArray, XyRecordIdentity, XySelectionKind } from '../../xy-plot/core/types.js';

/** `categorical` also covers free text. */
export type TableColumnKind = ClientDataFieldKind;

/** One value per row. Not a number, `null` and `undefined` are missing values. */
export type TableColumnValues =
  | BigInt64Array | BigUint64Array | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint16Array | Uint32Array
  | readonly ClientDataValue[];

/**
 * The rows of a table. `ids`, `axisByColumn`, `sourceIndex` and the styles are the
 * ones of the other charts, so row 5 is the same row in all of them.
 */
export interface TableColumns {
  /** Optional visibility bits in source row order. */
  readonly activeMask?: Uint32Array;
  /** What encoded numbers mean, for example timestamps and category codes. */
  readonly axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
  /** Shown as a mark at the start of each row, or as `rowColor` says. Transparent colors leave a row as it is. */
  readonly color?: XyColorArray;
  readonly colorFormat?: 'rgba8' | 'rgba32';
  readonly ids?: readonly string[];
  /** From 0 to 1. Rows below 1 fade. */
  readonly opacity?: Float32Array;
  readonly recordIdentityBySourceIndex?: readonly XyRecordIdentity[];
  /** Defaults to the length of the first column. */
  readonly rowCount?: number;
  readonly sourceIndex?: Uint32Array;
  readonly values: Readonly<Record<string, TableColumnValues>>;
}

export interface TableFont {
  /** CSS font family. */
  readonly family?: string;
  /** In CSS pixels. */
  readonly size?: number;
  readonly style?: 'italic' | 'normal';
  readonly weight?: number | string;
}

export type TableAlign = 'center' | 'left' | 'right';

/** CSS colors of a single cell. */
export interface TableCellStyle {
  readonly backgroundColor?: string;
  readonly color?: string;
}

/** The cell of a column with `render`. */
export interface TableElementCell extends TableRowRef {
  readonly columnId: string;
  readonly text: string;
  readonly value: ClientDataValue;
}

/**
 * What the color of a row changes. `mark` is a stripe at the start of the row,
 * `background` a light tint that keeps the text readable.
 */
export type TableRowColor = 'background' | 'mark' | 'text';

export interface TableColumnSpec {
  /** Numbers are on the right by default, everything else on the left. */
  readonly align?: TableAlign;
  /** Draws a bar for the number behind its text. Default false. */
  readonly bar?: boolean;
  /** Colors for single cells, for example red for numbers below zero. Runs for the visible rows of every frame, so keep it cheap. */
  readonly cellStyle?: (value: ClientDataValue, row: number) => TableCellStyle | undefined;
  /** Where the bars of a number begin and end. Defaults to the values of the column. */
  readonly domain?: { readonly max: number; readonly min: number };
  /** On top of the font of the table. */
  readonly font?: TableFont;
  /** Text of a value. `row` is the position in `columns`. */
  readonly format?: (value: ClientDataValue, row: number) => string;
  /** Defaults to `key`. */
  readonly id?: string;
  /** Column in `columns.values`, or a field of the client view. A column with an `id` and `render` works without one. */
  readonly key?: string;
  /** Detected by default. Tells for example timestamps from other numbers. */
  readonly kind?: TableColumnKind;
  /** Defaults to the title in `axisByColumn` or to `key`. */
  readonly label?: string;
  readonly maxWidth?: number;
  /** Default 48. */
  readonly minWidth?: number;
  /** Pinned columns come first and stay in place. */
  readonly pinned?: boolean;
  /**
   * Fills an element of the page for each visible row, for example with an icon,
   * a button or a link, instead of drawing the text. A few elements serve all
   * rows, so an element keeps what an earlier row put into it. A returned
   * function runs before the next row and when the element goes away. The
   * overview hides the elements.
   */
  readonly render?: (element: HTMLElement, cell: TableElementCell) => (() => void) | void;
  /** False ignores clicks on the header. Default true. */
  readonly sortable?: boolean;
  /** Next to the label, for example `km/h`. */
  readonly unit?: string;
  /** In CSS pixels. Fits the content by default. */
  readonly width?: number;
}

export interface TablePlotSpec {
  readonly columns: readonly TableColumnSpec[];
}

/** Position, width and pinning of a column. Plain data that an application can store. */
export interface TableColumnState {
  readonly hidden?: boolean;
  readonly id: string;
  readonly pinned?: boolean;
  readonly width?: number;
}

export type TableSortDirection = 'ascending' | 'descending';

export interface TableSort {
  readonly columnId: string;
  readonly direction: TableSortDirection;
}

/** A set of rows that a zoom shows. It stays the same when the order changes. */
export interface TableRowSet {
  readonly count: number;
  /** One bit per row in `columns`. */
  readonly mask: RowMask;
}

export interface TableViewport {
  /** How far the columns that are not pinned are scrolled, in CSS pixels. */
  readonly left: number;
  /** In CSS pixels. Below 1 several rows share a line. */
  readonly rowHeight: number;
  /** The rows of a zoom, or null for all rows. */
  readonly rows: TableRowSet | null;
  /** Position of the first row that is visible, with fractions. */
  readonly top: number;
}

/** CSS colors. Text, lines and marks follow the text color of the page by default. */
export interface TableTheme {
  /** Transparent by default. */
  readonly backgroundColor?: string;
  readonly barColor?: string;
  /** For the most frequent values of a column in the overview. */
  readonly categoryColors?: readonly string[];
  readonly hoverColor?: string;
  readonly lineColor?: string;
  readonly mutedTextColor?: string;
  /** Bars below zero. */
  readonly negativeBarColor?: string;
  /** For selected rows, ticked boxes and drags that select. */
  readonly selectionColor?: string;
  readonly textColor?: string;
}

/** The place of a row and column on the screen. */
export interface TableRect {
  readonly heightCssPx: number;
  readonly widthCssPx: number;
  readonly xCssPx: number;
  readonly yCssPx: number;
}

export interface TableRowRef {
  readonly id: string;
  /** Where the row is at the moment, from 0. */
  readonly position: number;
  readonly record?: XyRecordIdentity;
  readonly sourceIndex: number;
}

export interface TableCell extends TableRowRef {
  readonly columnId: string;
  /** In the plot, for example to place a menu. */
  readonly rect: TableRect;
  readonly text: string;
  readonly value: ClientDataValue;
}

export interface TableHoverEvent {
  /** Null next to the columns and for a row that a command hovers. */
  readonly cell: TableCell | null;
  readonly point: TableRowRef;
  readonly source: 'pointer' | 'programmatic';
}

export type TableSelectionKind = XySelectionKind;

export interface TableSelectionEvent {
  readonly durationMs: number;
  readonly kind: TableSelectionKind;
  /** Always `table`. */
  readonly plotId: string;
  readonly sampleIds: readonly string[];
  readonly selectedCount: number;
  readonly sourceIndices: Uint32Array;
  /** `rows` for rows that follow each other in the table, `row` for a single one. */
  readonly tool: 'programmatic' | 'row' | 'rows';
  readonly viewport: TableViewport;
}

export interface TableMetricsEvent {
  readonly at: number;
  readonly detail?: string;
  readonly durationMs?: number;
  /** `order` for sorted and filtered rows. */
  readonly phase: 'hover' | 'init' | 'interaction' | 'order' | 'render' | 'selection';
  readonly pointCount?: number;
  readonly selectedPointCount?: number;
}
