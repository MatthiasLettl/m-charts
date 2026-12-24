import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type { TableClientViewBinding } from '../core/clientView.js';
import type {
  TableColumns, TableColumnState, TableFont, TableHoverEvent, TableMetricsEvent, TablePlotSpec, TableRowColor, TableSelectionEvent, TableSort, TableTheme,
  TableViewport,
} from '../core/types.js';
import type { TablePlotCommands } from './tableCommands.js';
import type {
  TableColumnLayoutChangeEvent, TableEngineEventName, TableEngineEvents, TableSortChangeEvent, TableViewportChangePhase, TableViewportChangeReason,
} from './tableEvents.js';

export interface TableEngineOptions {
  canvasClassName?: string;
  /**
   * Boxes before the first column that select rows, with one in the header for
   * all rows of the table. Default false.
   */
  checkboxes?: boolean;
  /** Order, widths and pinning from an earlier `columnlayoutchange` event. */
  columnLayout?: readonly TableColumnState[];
  columns: TableColumns;
  /** False leaves the looks of the header and the scrollbars to the class names. They start with `table-plot-`. Creation-only. */
  defaultStyles?: boolean;
  /** Font of the cells. Defaults to the font of the page, 13 pixels. */
  font?: TableFont;
  /** In CSS pixels. 0 hides the header. Default 36. */
  headerHeight?: number;
  hostClassName?: string;
  hoverSourceIndex?: number | null;
  /** For screen readers. */
  label?: string;
  /** For numbers and the order of texts, for example `de`. Default `en`. */
  locale?: string;
  /** Font of numbers and times. Defaults to the monospace font of the system. */
  numberFont?: TableFont;
  onColumnLayoutChange?: (event: TableColumnLayoutChangeEvent) => void;
  onHoverChange?: (hover: TableHoverEvent | null) => void;
  onMetrics?: (metrics: TableMetricsEvent) => void;
  onSelectionChange?: (selection: TableSelectionEvent) => void;
  onSortChange?: (event: TableSortChangeEvent) => void;
  onViewportChange?: (viewport: TableViewport, reason: TableViewportChangeReason, phase: TableViewportChangePhase) => void;
  overlayClassName?: string;
  /** Where the colors in `columns.color` appear. Default `mark`, a stripe at the start of the row. */
  rowColor?: TableRowColor;
  /** Height of a row with text in CSS pixels. Default 28. */
  rowHeight?: number;
  /** Default true. Creation-only. */
  scrollbars?: boolean;
  /** For screen readers, on the box in the header. Default `Select all rows`. */
  selectAllLabel?: string;
  selectedSourceIndices?: Uint32Array;
  /** The first column counts most. */
  sort?: readonly TableSort[];
  /** Every column in `columns.values` by default. */
  spec?: TablePlotSpec;
  theme?: TableTheme;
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
