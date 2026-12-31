import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type { TableClientViewBinding } from '../core/clientView.js';
import type {
  TableCellRange, TableCellSelectionEvent, TableColumns, TableColumnState, TableFont, TableHoverEvent, TableMetricsEvent, TablePlotSpec, TableRowColor, TableSelectionEvent, TableSort, TableTheme,
  TableViewport,
} from '../core/types.js';
import type { TablePlotCommands } from './tableCommands.js';
import type {
  TableColumnLayoutChangeEvent, TableEngineEventName, TableEngineEvents, TableSortChangeEvent, TableViewportChangePhase, TableViewportChangeReason,
} from './tableEvents.js';

export interface TableEngineOptions {
  /** CSS class of the canvas. */
  canvasClassName?: string;
  /**
   * Boxes before the first column that select rows, with one in the header for
   * all rows of the table. Default false.
   */
  checkboxes?: boolean;
  /** Order, widths and pinning from an earlier `columnlayoutchange` event. */
  columnLayout?: readonly TableColumnState[];
  /** The data. Columns are used as they are and must not be changed afterwards. */
  columns: TableColumns;
  /** False leaves the looks of the header and the scrollbars to the class names. They start with `table-plot-`. Creation-only. */
  defaultStyles?: boolean;
  /** Font of the cells. Defaults to the font of the page, 13 pixels. */
  font?: TableFont;
  /** In CSS pixels. 0 hides the header. Default 36. */
  headerHeight?: number;
  /** CSS class of the element the chart creates. */
  hostClassName?: string;
  /** Source row shown as hovered. */
  hoverSourceIndex?: number | null;
  /** For screen readers. */
  label?: string;
  /** For numbers and the order of texts, for example `de`. Default `en`. */
  locale?: string;
  /** Font of numbers and times. Defaults to the monospace font of the system. */
  numberFont?: TableFont;
  /** Called with every `cellselectionchange`. */
  onCellSelectionChange?: (selection: TableCellSelectionEvent) => void;
  /** Called with every `columnlayoutchange`. */
  onColumnLayoutChange?: (event: TableColumnLayoutChangeEvent) => void;
  /** Called with every `hoverchange`. */
  onHoverChange?: (hover: TableHoverEvent | null) => void;
  /** Called with every `metrics`. */
  onMetrics?: (metrics: TableMetricsEvent) => void;
  /** Called with every `selectionchange`. */
  onSelectionChange?: (selection: TableSelectionEvent) => void;
  /** Called with every `sortchange`. */
  onSortChange?: (event: TableSortChangeEvent) => void;
  /** Called with every `viewportchange`. */
  onViewportChange?: (viewport: TableViewport, reason: TableViewportChangeReason, phase: TableViewportChangePhase) => void;
  /** CSS class of the overlay element. */
  overlayClassName?: string;
  /** Where the colors in `columns.color` appear. Default `mark`, a stripe at the start of the row. */
  rowColor?: TableRowColor;
  /** Height of a row with text in CSS pixels. Default 28. */
  rowHeight?: number;
  /** Default true. Creation-only. */
  scrollbars?: boolean;
  /** For screen readers, on the box in the header. Default `Select all rows`. */
  selectAllLabel?: string;
  /** Selected cell blocks, independent of `selectedSourceIndices`. Set silently with `update`. */
  selectedCellRanges?: readonly TableCellRange[];
  /** Source rows shown as selected. */
  selectedSourceIndices?: Uint32Array;
  /** The first column counts most. */
  sort?: readonly TableSort[];
  /** Every column in `columns.values` by default. */
  spec?: TablePlotSpec;
  /** Colors of the text, lines and highlighted rows. */
  theme?: TableTheme;
  /** First visible row and horizontal position. */
  viewport?: Partial<TableViewport>;
}

export interface TablePlotOptions extends TableEngineOptions {
  /** Creation-only pipeline over resident source rows. */
  clientView?: TableClientViewBinding;
}

export type TablePlotUpdateOptions = Partial<Omit<
  TableEngineOptions, 'canvasClassName' | 'defaultStyles' | 'hostClassName' | 'overlayClassName' | 'scrollbars'
>>;

export type TableBinding =
  | ((plot: TablePlotInstance) => Disposable | (() => void) | void)
  | { attach(plot: TablePlotInstance): Disposable | (() => void) | void };

export interface TablePlotInstance extends Disposable {
  readonly canvas: HTMLCanvasElement;
  readonly commands: TablePlotCommands;
  readonly hostElement: HTMLElement;
  /** Above the rows, for elements of the application. */
  readonly overlayElement: HTMLDivElement;
  dispose(): void;
  on<K extends TableEngineEventName>(event: K, handler: (payload: TableEngineEvents[K]) => void): Unsubscribe;
  update(options: TablePlotUpdateOptions): void;
  use(binding: TableBinding): Disposable;
}
