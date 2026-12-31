import { addRowMask, getRows, getRowsCount, listRows, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, countRowMask, createRowMask, equalRowMasks, type RowMask } from '../../client-data-view/core/rowMask.js';
import { isVisibleLinkedRows } from '../../client-data-view/core/linkAdapter.js';
import { createSourceSelection } from '../../client-data-view/core/sourceSelection.js';
import {
  addEventListenerDisposable, brushEventNameForPhase, createEmitter, createLatestRafScheduler, createResizeLifecycle, DisposableStack, toDisposable, type Disposable,
} from '../../plot-engine/core/index.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { installDefaultStyles } from '../../plot-engine/core/defaultStyles.js';
import type { GesturePoint } from '../../plot-engine/core/gestures.js';
import { hasOwnSource } from '../../plot-engine/core/rowNumbers.js';
import { rowsToSourceIndices } from '../../xy-plot/core/asyncSelection.js';
import { createXySelectionState, mergeXySelectionSourceIndices } from '../../xy-plot/core/selection.js';
import { findRow, invalidateRows, resolveRowId } from '../../xy-plot/core/sourceSelection.js';
import { linkedSelections, ownSelections, selectionInputs } from '../../xy-plot/engine/selectionState.js';
import type { XyRenderState } from '../../xy-plot/engine/state.js';
import { getRowLooks, viewSources } from '../core/clientView.js';
import {
  createDefaultTableSpec, createTableSources, getNumberKernel, getTableRowCount, hasSameValueRows, hasValue, resolveTableColumns, sampleRows, type ResolvedTableColumn, type TableColumnSource,
} from '../core/columns.js';
import {
  clamp, clampTableViewport, createTableGeometry, DEFAULT_ROW_HEIGHT, equalTableViewports, getBoxX, getMinRowHeight, MIN_TEXT_ROW_HEIGHT,
  SCROLLBAR_SIZE, TABLE_PLOT_ID, type TableGeometry,
} from '../core/layout.js';
import {
  BLOCK_ROWS, countSelectedRows, createCategoryLevels, createNumberLevels, createSelectionMarks, findCategories, searchSelectionMarks, type TableColumnLevels,
} from '../core/levels.js';
import { findDomain, NO_DOMAIN, readDomain, type Domain } from '../core/domain.js';
import { CELL_PADDING, getCategoryCode, getColumnFont, getRowsPerLine, TableRenderer, type TableColumnLook, type TableFrame } from '../core/renderer.js';
import {
  appendRows, clipOrder, createOwnOrder, createPlainOrder, filterOrder, growRowMask, hasRow, intersectMasks, keepsPlaces, resizeRowMask, type TableRowOrder,
} from '../core/rows.js';
import { createSearchedOrder, type SearchedOrder } from '../core/search.js';
import { createListedSelection, createMaskedSelection, type TableSelectedRows } from '../core/selection.js';
import { canInsertRows, insertRows, isFasterToInsert } from '../core/insertRows.js';
import { sortRows } from '../core/sort.js';
import { DEFAULT_FONT_SIZE, DEFAULT_NUMBER_FAMILY, resolveTableTheme, toCssFont, type ResolvedTableTheme, type TableFonts } from '../core/theme.js';
import type {
  TableCell, TableCellAddress, TableCellRange, TableCellSelectionEvent, TableColumns, TableColumnState, TableHoverEvent, TableMetricsEvent, TablePlotSpec, TableRowRef, TableRowSet, TableSelectionEvent,
  TableSelectionKind, TableSort, TableViewport,
} from '../core/types.js';
import { ROWS_PER_STEP, runInSlices, runNow, type RowWork } from '../core/work.js';
import { clipCellRanges, indexCells, sameCellRange, selectCellRange } from './cellSelection.js';
import { createTableElements } from './elements.js';
import { createTableHeader, type TableHeader } from './header.js';
import { createTableMirror } from './mirror.js';
import { createTableScrollbar } from './scrollbars.js';
import { TABLE_STYLES } from './styles.js';
import type { TablePlotCommands, TableRowRequest, TableTextOptions } from './tableCommands.js';
import type {
  TableColumnLayoutChangeEvent, TableColumnPlace, TableEngineEvents, TableLayoutChangeEvent, TableLayoutSnapshot, TableRowsChangeEvent,
  TableViewportChangePhase, TableViewportChangeReason,
} from './tableEvents.js';
import type { TableBinding, TableEngineOptions, TablePlotInstance, TablePlotUpdateOptions } from './types.js';

const DEFAULT_HEADER_HEIGHT = 36;
/** Up to this many rows a new order is ready at once. */
const MAX_SYNC_SORT_ROWS = 200_000;
/** A stream sorts its new rows in after this many times the last sort. */
const SORT_PAUSE = 4;
const MAX_SYNC_FILTER_ROWS = 2_000_000;
/** Longer searches for single pages cost more than the whole order, which takes about as long per million rows. */
const [MAX_SEARCH_MS, MAX_SEARCH_MS_PER_MILLION] = [100, 10];
const COMPLETE_DELAY_MS = 150;
/** A list of more rows does not fit into one array in most browsers. */
const MAX_LISTED_ROWS = 2 ** 29 - 2 ** 14;
const MAX_AUTO_WIDTH = 320;
const WIDTH_SAMPLE_ROWS = 100;
const MAX_SAMPLE_LOOKUPS = 50;
const HEADER_EXTRA_CSS_PX = 34;
const FLASH_MS = 1600;
const MIRROR_DELAY_MS = 150;
const MAX_COPIED_ROWS = 100_000;
const EMPTY = new Uint32Array(0);

type SizedState = TableColumnState & { readonly width: number };
type Focus = { readonly cellOnly?: boolean; readonly columnId: string | null; readonly position: number };

/** What the default bindings and streams need on top of the commands. */
export interface TableInternals {
  readonly header: TableHeader;
  /** Columns with more rows. `keepsFirstRows` tells whether the ones before still have the same values. */
  append(columns: TableColumns, keepsFirstRows?: boolean): void;
  /** The rows at these positions, also for a preview. The last position is not part of it. */
  createPositionMask(from: number, to: number): RowMask;
  finishAppend(): void;
  /** -1 stands for the header. */
  getFocus(): Focus | null;
  /** Last keyboard move without extending, until a press, a selection key or a focus command. */
  keyboardMove: 'cells' | 'rows' | null;
  getPositionAtPoint(yCssPx: number): number;
  /** Whether a pointer is at the boxes before the first column. */
  isCheckbox(event: MouseEvent): boolean;
  /** Whether a target belongs to an element of a column with `render`. */
  isElement(target: EventTarget | null): boolean;
  /** Pinch and wheel go faster through many rows. */
  getZoomSpeed(): number;
  /** Shows only these rows. */
  isolatePositions(from: number, to: number): void;
  /** A gesture in table order. Only the last block changes when extended. */
  markCells(start: Focus, end: Focus, options: { extend?: boolean; kind?: TableSelectionKind; preview?: boolean }): void;
  /** Scrolls until a cell is visible. */
  revealCell(position: number, columnId: string): void;
  selectPositions(from: number, to: number, kind: TableSelectionKind): TableSelectionEvent | null;
  setBrush(brush: TableFrame['brush']): void;
  /** All rows of a linked selection, also the ones that the other charts hide. */
  setLinkedRows(rows: RowMask): void;
  setFocus(focus: Focus | null, isVisible: boolean): void;
  /** Leaving and returning to the table only changes the outline, keeping both anchors. */
  setFocusVisible(isVisible: boolean): void;
  /** Fills the height with these rows. The others stay above and below. */
  zoomToPositions(from: number, to: number): void;
}

/** All rows by the columns of a sort. Null as an order means that they lie in it. */
interface SortedRows {
  readonly key: string;
  readonly order: Uint32Array | null;
  readonly rowCount: number;
  readonly sources: readonly TableColumnSource[];
}

const internals = new WeakMap<object, TableInternals>();
let nextId = 1;

/** @internal */
export function getTableInternals(plot: object): TableInternals {
  const found = internals.get(plot);
  if (found === undefined) throw new Error('This plot is not a table.');
  return found;
}

export function createTableEngine(hostElement: HTMLElement, options: TableEngineOptions): TablePlotInstance {
  const document = hostElement.ownerDocument ?? globalThis.document;
  if (!document) throw new Error('A table requires a DOM document.');
  const emitter = createEmitter<TableEngineEvents>();
  const disposables = new DisposableStack();
  const bindingDisposables = new DisposableStack();
  const idPrefix = `table-plot-${nextId++}`;

  let optionsState: TableEngineOptions = { ...options };
  let disposed = false;
  let renderState: XyRenderState = 'idle';
  let renderStateMessage: string | undefined;
  let size = readSize();

  // Data. `spec` and `columns` only change together with what is derived from them.
  let { columns } = options;
  let spec: TablePlotSpec = options.spec ?? createDefaultTableSpec(columns);
  let rowCount = getTableRowCount(columns);
  let resolved: readonly ResolvedTableColumn[] = resolveColumns();
  let rowLooks = getRowLooks(columns);
  let states: readonly SizedState[] = [];
  /** Columns whose width still follows their content. */
  const autoWidths = new Set<string>();

  // Rows
  let sort: readonly TableSort[] = checkSort(options.sort ?? []);
  let order: TableRowOrder = createPlainOrder(rowCount);
  /** Set while `order` finds each row when somebody looks at it. */
  let searched: SearchedOrder | null = null;
  let isCompleting = false;
  /** Whether it cannot count its selected rows without a list. */
  let isUncounted = false;
  /** So many rows were too many for the memory of this device. */
  let unlistedRows = Infinity;
  let completeTimer: ReturnType<typeof setTimeout> | undefined;
  disposables.defer(() => clearTimeout(completeTimer));
  /** The order before some rows went. Without them it shows until the next one is there. */
  let replaced: TableRowOrder | null = null;
  let sorted: SortedRows | null = null;
  let ownOrder: TableRowOrder | undefined;
  /** The filter behind `order`, or undefined for the rows of a zoom. */
  let shownMask: RowMask | null | undefined;
  let orderVersion = 0;
  let isOrdering = false;
  /** When the rows of a stream are sorted in next. */
  let nextOrderAt = 0;
  let wasInsertion = false;
  let orderTimer: ReturnType<typeof setTimeout> | undefined;
  /** Moves the view once its rows are ready, also when another order overtakes the one that asked for it. */
  const places = new Map<TableRowsChangeEvent['reason'], () => void>();
  /** What an update asked for while rows are sorted in the background. The ones before can have no room for it. */
  let wanted: { rowHeight?: number; top?: number } = {};
  const isWaiting = () => places.size > 0 || wanted.rowHeight !== undefined || wanted.top !== undefined;
  /** Positions that are already known, since finding one can mean reading all rows. */
  let positions: { readonly byRow: Map<number, number>; readonly order: TableRowOrder } = { byRow: new Map(), order };

  // An application can have filled the same array again since the last table.
  if (columns.sourceIndex !== undefined) invalidateRows(columns.sourceIndex);

  // Marks
  let selection = createListedSelection(options.selectedSourceIndices ?? EMPTY);
  let isStreaming = false;
  /** Whether a selection names rows that a stream can still add. */
  let hasLateRows = false;
  let isUpdating = false;
  /** Whether all rows should fit, also when a few of them fit anyway. */
  let isOverview = false;
  let selectedMask: RowMask | null = toMask(selection.sourceIndices);
  /** `counts` has the blocks of rows. A searched order only knows the `shares` of the scrollbar. */
  let selectedCounts: {
    readonly counts: Uint8Array | null; readonly mask: RowMask; readonly order: TableRowOrder; readonly shares?: Float32Array; readonly total: number;
  } | null = null;
  /** Pixels of the scrollbar that the marks were made for, 0 without any. */
  let markedPixels = 0;
  /** Also the selected rows that a client view hides. */
  let committedMask: RowMask | null = null;
  let hover: TableHoverEvent | null = null;
  let hoverRow = options.hoverSourceIndex == null ? -1 : toRow(options.hoverSourceIndex);
  let hoveredIndex = options.hoverSourceIndex ?? null;
  let focus: (Focus & { readonly sourceIndex: number | null }) | null = null;
  let cellAnchor: TableCellAddress | null = null;
  let isFocusVisible = false;
  let brush: TableFrame['brush'] = null;
  let flash: { readonly row: number; readonly startedAt: number } | null = null;

  // What the overview knows about the columns.
  const looks = new Map<string, { look: TableColumnLook; readonly source: TableColumnSource }>();
  /** Of the first rows of a column. A stream only adds what follows them. */
  const domains = new Map<string, { count: number; domain: Domain }>();
  /** Of the rows at the first positions. */
  const levels = new Map<string, { readonly categories: TableColumnLook['categories']; count: number; levels: TableColumnLevels | null }>();
  let backgroundWork: Promise<void> | null = null;
  const pendingWork = new Map<string, () => Promise<void>>();

  // Elements
  const previous = {
    className: hostElement.className, position: hostElement.style.position, tabIndex: hostElement.getAttribute('tabindex'),
  };
  hostElement.classList.add(...(options.hostClassName ?? 'table-plot-host').split(/\s+/u).filter(Boolean));
  if (hostElement.style.position === '' && (document.defaultView?.getComputedStyle(hostElement).position ?? 'static') === 'static') {
    hostElement.style.position = 'relative';
  }
  if (previous.tabIndex === null) hostElement.tabIndex = 0;
  const attributes: Record<string, string> = { 'aria-multiselectable': 'true', role: 'grid' };
  for (const [name, value] of Object.entries(attributes)) hostElement.setAttribute(name, value);
  if (options.defaultStyles !== false) disposables.defer(installDefaultStyles(hostElement, 'table', TABLE_STYLES));
  const canvas = document.createElement('canvas');
  canvas.className = options.canvasClassName ?? 'table-plot-canvas';
  canvas.dataset.renderer = 'canvas2d-table';
  canvas.dataset.testid = 'table-plot-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, { display: 'block', left: '0', position: 'absolute', touchAction: 'var(--m-charts-touch-action, none)' });
  const overlayElement = document.createElement('div');
  overlayElement.className = options.overlayClassName ?? 'table-plot-overlay';
  overlayElement.dataset.testid = 'table-plot-overlay';
  Object.assign(overlayElement.style, { left: '0', overflow: 'hidden', pointerEvents: 'none', position: 'absolute' });
  const elements = createTableElements(document, idPrefix);
  const header = createTableHeader(document, idPrefix, () => {
    // Rows that a filter or a zoom hides stay as they are.
    const visible = order.mark(0, order.count, rowCount);
    // The count for the box can still be on its way.
    const isAll = selectedMask !== null && visible.every((word, index) => (word & ~selectedMask![index]!) === 0);
    if (isAll) takeOut(visible, 'programmatic', performance.now());
    else {
      commitSelection(visible, 'append', 'programmatic', performance.now());
      checkedState = 'all';
    }
    header.setChecked(getCheckedState());
  });
  const mirror = createTableMirror(document, idPrefix);
  const hasScrollbars = options.scrollbars !== false;
  const scrollbars = hasScrollbars ? {
    x: createTableScrollbar(document, 'x', (left, phase) => changeViewport({ left }, 'scroll', phase)),
    y: createTableScrollbar(document, 'y', (top, phase) => changeViewport({ top }, 'scroll', phase)),
  } : null;
  hostElement.append(canvas, elements.element, header.element, overlayElement, ...(scrollbars === null ? [] : [scrollbars.y.element, scrollbars.x.element]), mirror.element);
  let renderer: TableRenderer | null = null;
  disposables.defer(() => {
    clearTimeout(orderTimer);
    bindingDisposables.dispose();
    scrollbars?.x.dispose();
    scrollbars?.y.dispose();
    for (const element of [canvas, overlayElement, mirror.element]) element.remove();
    header.dispose();
    elements.dispose();
    hostElement.className = previous.className;
    hostElement.style.position = previous.position;
    if (previous.tabIndex === null) hostElement.removeAttribute('tabindex');
    for (const name of [...Object.keys(attributes), 'aria-activedescendant', 'aria-busy', 'aria-colcount', 'aria-label', 'aria-rowcount', 'data-ordering']) {
      hostElement.removeAttribute(name);
    }
  });
  let theme: ResolvedTableTheme = readTheme();
  let fonts: TableFonts = readFonts();

  function readSize() {
    const rect = hostElement.getBoundingClientRect();
    return { height: rect.height, width: rect.width };
  }

  function resolveColumns(): readonly ResolvedTableColumn[] {
    const sources = viewSources.get(columns) ?? createTableSources(columns, spec);
    return resolveTableColumns(columns, spec, sources, optionsState.locale ?? 'en');
  }

  function checkSort(next: readonly TableSort[]): readonly TableSort[] {
    for (const { columnId, direction } of next) {
      if (!resolved.some(({ id }) => id === columnId)) throw new TypeError(`Cannot sort by "${columnId}", which is not a column of the table.`);
      if (direction !== 'ascending' && direction !== 'descending') throw new TypeError(`Unknown sort direction "${String(direction)}".`);
    }
    return next.filter(({ columnId }, index) => next.findIndex((other) => other.columnId === columnId) === index);
  }

  // Row numbers. A row is a place in `columns`, a source index is what other charts know.

  function toRow(sourceIndex: number): number {
    const row = columns.sourceIndex === undefined ? sourceIndex : findRow(columns.sourceIndex, sourceIndex);
    return Number.isInteger(row) && row >= 0 && row < rowCount ? row : -1;
  }
  const toSourceIndex = (row: number) => columns.sourceIndex?.[row] ?? row;
  const getRow = (position: number) => order.getRow(position);
  let cells = indexCells(options.selectedCellRanges ?? [], toSourceIndex);
  let cellGroups: { cells: typeof cells; order: TableRowOrder; marks: TableFrame['cellGroups'] } | null = null;
  let lastSelection: 'cells' | 'rows' = 'cells';

  /** Whether the numbers of the rows are the only ones that they have. */
  function isOwnSource(): boolean {
    return hasOwnSource({ sourceIndex: columns.sourceIndex, x: { length: rowCount } });
  }

  function toMask(sourceIndices: Uint32Array | readonly number[]): RowMask | null {
    if (sourceIndices.length === 0) return null;
    const mask = new Uint32Array(Math.ceil(rowCount / 32));
    if (isOwnSource()) {
      for (let index = 0; index < sourceIndices.length; index += 1) {
        const row = sourceIndices[index]!;
        if (row < rowCount) mask[row >>> 5]! |= 1 << (row & 31);
        else if (columns.sourceIndex === undefined) hasLateRows = true;
      }
      return mask;
    }
    const selection = createSourceSelection(sourceIndices, rowCount);
    for (let row = 0; row < rowCount; row += 1) if (selection.has(columns.sourceIndex![row]!)) mask[row >>> 5]! |= 1 << (row & 31);
    return mask;
  }

  function getPosition(row: number): number {
    const known = positions.order === order ? positions.byRow.get(row) : undefined;
    return known ?? rememberPosition(row, order.getPosition(row));
  }

  function rememberPosition(row: number, position: number): number {
    if (positions.order !== order || positions.byRow.size > 64) positions = { byRow: new Map(), order };
    positions.byRow.set(row, position);
    return position;
  }

  function describeRow(row: number, position = getPosition(row)): TableRowRef {
    const sourceIndex = toSourceIndex(row);
    const record = columns.recordIdentityBySourceIndex?.[sourceIndex];
    return {
      id: resolveRowId({ ids: columns.ids ?? [], sourceIndex: columns.sourceIndex }, sourceIndex) ?? String(sourceIndex), position, ...(record && { record }),
      sourceIndex,
    };
  }

  function describeCell(position: number, columnId: string): TableCell | null {
    const box = geometry.boxes.find(({ column }) => column.id === columnId);
    if (box === undefined || position < 0 || position >= order.count) return null;
    const row = getRow(position);
    return {
      ...describeRow(row, position), columnId,
      rect: {
        heightCssPx: viewport.rowHeight, widthCssPx: box.width, xCssPx: getBoxX(box, geometry, viewport.left),
        yCssPx: geometry.headerHeight + (position - viewport.top) * viewport.rowHeight,
      },
      text: box.column.format(row), value: box.column.source.read(row),
    };
  }

  // Looks

  function readTheme(): ResolvedTableTheme {
    const color = document.defaultView?.getComputedStyle(hostElement).color ?? '';
    const next = resolveTableTheme(optionsState.theme, color, isLightColor(optionsState.theme?.textColor ?? color, document));
    header.element.style.setProperty('--table-plot-checkbox', next.selectionColor);
    return next;
  }

  function readFonts(): TableFonts {
    const family = document.defaultView?.getComputedStyle(hostElement).fontFamily || 'system-ui, sans-serif';
    const { font, numberFont } = optionsState;
    return { base: { family, size: DEFAULT_FONT_SIZE, ...font }, number: { family: DEFAULT_NUMBER_FAMILY, ...numberFont } };
  }

  const getNormalRowHeight = () => Math.max(MIN_TEXT_ROW_HEIGHT, optionsState.rowHeight ?? DEFAULT_ROW_HEIGHT);

  // Columns

  function measure(text: string, font: string, fallbackSize: number): number {
    return renderer?.measureText(text, font) ?? text.length * fallbackSize * 0.6;
  }

  /** Row numbers and times are often widest at the end. */
  const sampleEnds = (count: number) => [...sampleRows(count, WIDTH_SAMPLE_ROWS), ...(count > 0 ? [count - 1] : [])];

  /** Of all rows by default, so that a filter or a sort does not move the columns. */
  function getContentWidth(column: ResolvedTableColumn, rows: readonly number[] = sampleEnds(rowCount)): number {
    const { base } = fonts;
    if (column.spec.key === undefined) return clamp(Math.ceil(measure(column.label, toCssFont({ ...base, size: 12, weight: 600 }), 12)) + 24, 44, column.maxWidth);
    const label = measure(column.label + (column.unit === undefined ? '' : ` ${column.unit}`), toCssFont({ ...base, size: 12, weight: 600 }), 12);
    const font = getColumnFont(column, fonts);
    const cells = rows.map((row) => measure(column.format(row), font, 13));
    const slot = header.getSlot(column.id)?.offsetWidth ?? 0;
    const width = Math.max(label + HEADER_EXTRA_CSS_PX + slot, Math.max(0, ...cells) + 2 * CELL_PADDING + 4);
    return clamp(Math.ceil(width), column.minWidth, column.maxWidth);
  }

  const getAutoWidth = (column: ResolvedTableColumn, rows?: readonly number[]) =>
    Math.max(column.minWidth, Math.min(MAX_AUTO_WIDTH, getContentWidth(column, rows)));

  /** Follows new values and fonts, where nobody chose a width. `added` only makes the columns wider. */
  function fitAutoWidths(added?: readonly number[]): void {
    states = states.map((state) => {
      if (!autoWidths.has(state.id)) return state;
      const width = getAutoWidth(resolved.find(({ id }) => id === state.id)!, added);
      return { ...state, width: added === undefined ? width : Math.max(state.width, width) };
    });
  }

  /** Every column once: the requested ones first, then the others in the order of the spec. */
  function resolveStates(requested: readonly TableColumnState[], known: readonly SizedState[]): readonly SizedState[] {
    const byId = new Map(resolved.map((column) => [column.id, column]));
    const listed = requested.filter(({ id }, index) => byId.has(id) && requested.findIndex((other) => other.id === id) === index);
    const missing = resolved.filter(({ id }) => !listed.some((state) => state.id === id)).map(({ id }): TableColumnState => ({ id }));
    return [...listed, ...missing].map(({ hidden, id, pinned, width }) => {
      const column = byId.get(id)!;
      const own = known.find((state) => state.id === id);
      const fixed = width ?? own?.width ?? column.spec.width;
      if (fixed === undefined) autoWidths.add(id);
      else if (width !== undefined || own?.width === undefined) autoWidths.delete(id);
      const isPinned = pinned ?? own?.pinned ?? column.spec.pinned ?? false;
      return {
        // A stored layout has to say that a column is no longer pinned, or the spec would pin it again.
        ...((hidden ?? own?.hidden) && { hidden: true }), id, ...((isPinned || column.spec.pinned) && { pinned: isPinned }),
        width: fixed === undefined ? getAutoWidth(column) : clamp(fixed, column.minWidth, column.maxWidth),
      };
    });
  }

  /** The columns stay as users left them. New ones get the place of the spec. */
  function mergeStates(before: readonly ResolvedTableColumn[]): readonly TableColumnState[] {
    const merged: TableColumnState[] = states.flatMap((state) => {
      const column = resolved.find(({ id }) => id === state.id);
      if (column === undefined) return [];
      const { width } = column.spec;
      const isNewWidth = width !== undefined && width !== before.find(({ id }) => id === state.id)?.spec.width;
      return [{ ...state, width: isNewWidth ? width : undefined }];
    });
    resolved.forEach(({ id }, index) => {
      if (!merged.some((state) => state.id === id)) merged.splice(index, 0, { id });
    });
    return merged;
  }

  function readGeometry(): TableGeometry {
    const headerHeight = Math.max(0, optionsState.headerHeight ?? DEFAULT_HEADER_HEIGHT);
    return createTableGeometry({
      checkboxes: optionsState.checkboxes === true, columns: resolved, headerHeight, height: size.height, scrollbars: hasScrollbars, states, width: size.width,
    });
  }

  function layout(): void {
    geometry = readGeometry();
    // A scrollbar or a higher header takes some of the height.
    fitOverview();
    const { bodyHeight, bodyWidth, boxes, checkboxWidth, hasHorizontalScrollbar, headerHeight } = geometry;
    if (focus?.columnId != null && !boxes.some(({ column }) => column.id === focus?.columnId)) {
      focus = null;
      cellAnchor = null;
    }
    canvas.style.top = `${headerHeight}px`;
    Object.assign(overlayElement.style, { height: `${bodyHeight}px`, top: `${headerHeight}px`, width: `${bodyWidth}px` });
    renderer?.resize(bodyWidth, bodyHeight, getRatio());
    header.layout(geometry, resolved, optionsState.selectAllLabel ?? 'Select all rows');
    header.setSort(sort);
    scrollbars?.y.layout({ height: bodyHeight, left: bodyWidth, top: headerHeight, width: SCROLLBAR_SIZE });
    scrollbars?.x.layout(hasHorizontalScrollbar
      ? { height: SCROLLBAR_SIZE, left: geometry.pinnedWidth, top: headerHeight + bodyHeight, width: bodyWidth - geometry.pinnedWidth } : null);
    hostElement.setAttribute('aria-colcount', String(boxes.length + (checkboxWidth > 0 ? 1 : 0)));
    hostElement.setAttribute('aria-label', optionsState.label ?? 'Table');
  }

  const getRatio = () => globalThis.devicePixelRatio || 1;
  const getColumnLayout = (): readonly TableColumnState[] => states.map((state) => ({ ...state }));

  function emitColumnLayout(columnId: string | null, reason: TableColumnLayoutChangeEvent['reason'], phase: TableColumnLayoutChangeEvent['phase']): void {
    layout();
    clampViewport('resize');
    requestRender();
    const event = { columnId, layout: getColumnLayout(), phase, reason };
    optionsState.onColumnLayoutChange?.(event);
    emitter.emit('columnlayoutchange', event);
    emitLayoutChange('columns');
  }

  const changeState = (columnId: string, change: Partial<SizedState>): boolean => {
    if (disposed || !states.some(({ id }) => id === columnId)) return false;
    states = states.map((state) => state.id === columnId ? { ...state, ...change } : state);
    return true;
  };

  // Viewport

  const clampView = (next: TableViewport) => clampTableViewport(next, geometry, order.count, getNormalRowHeight());

  const getOverviewHeight = () => getMinRowHeight(geometry.bodyHeight, order.count, getNormalRowHeight());

  /** `asksHeight` says whether somebody chose the height of the rows, which can start or end the overview. */
  function setView(next: TableViewport, asksHeight: boolean): void {
    const height = getOverviewHeight();
    if (asksHeight) isOverview = next.rowHeight === 0 || (geometry.bodyHeight > 0 && height < getNormalRowHeight() && next.rowHeight <= height * (1 + 1e-9));
    viewport = clampView(isOverview ? { ...next, rowHeight: height } : next);
  }

  /** The overview keeps showing all rows, no matter how many there are and how much room they have. */
  function fitOverview(): void {
    if (isOverview) viewport = { ...viewport, rowHeight: getOverviewHeight() };
  }

  /** After fewer rows, a new size or other columns. */
  function clampViewport(reason: TableViewportChangeReason): void {
    viewport = clampView(viewport);
    // A view that waits for its rows is reported once they show, and an update reports its result.
    if (isUpdating || isWaiting() || equalTableViewports(knownViewport, viewport)) return;
    emitViewport(reason, 'commit');
  }

  function emitViewport(reason: TableViewportChangeReason, phase: TableViewportChangePhase): void {
    knownViewport = viewport;
    optionsState.onViewportChange?.(viewport, reason, phase);
    emitter.emit('viewportchange', { phase, reason, viewport });
  }

  function changeViewport(change: Partial<TableViewport>, reason: TableViewportChangeReason, phase: TableViewportChangePhase): void {
    if (disposed) return;
    const before = viewport;
    const next = { ...viewport, ...change };
    const hasOtherRows = next.rows?.mask !== before.rows?.mask;
    if (hasOtherRows) {
      viewport = { ...before, rows: next.rows };
      wanted = {};
      // The place belongs to the new rows, which can need a moment.
      void refreshOrder('zoom', () => {
        setView({ ...viewport, ...change, rows: viewport.rows }, change.rowHeight !== undefined);
        emitViewport(reason, phase);
      });
      return;
    }
    // Somebody moved on before the rows for an earlier place were ready.
    if (change.top !== undefined) wanted.top = undefined;
    if (change.rowHeight !== undefined) wanted.rowHeight = undefined;
    setView(next, change.rowHeight !== undefined);
    requestRender();
    if (phase === 'commit' || !equalTableViewports(before, viewport)) emitViewport(reason, phase);
  }

  // Order of the rows

  function readSortKeys() {
    const keys = sort.map(({ columnId, direction }) => ({ isDescending: direction === 'descending', source: resolved.find(({ id }) => id === columnId)!.source }));
    const key = JSON.stringify([optionsState.locale, keys.map(({ isDescending, source }) => [isDescending, source.kind])]);
    // A source stays the same one while its values and their meaning do.
    const known = sorted?.key === key && keys.every(({ source }, index) => sorted!.sources[index] === source) ? sorted : null;
    return { isKnown: known?.rowCount === rowCount, key, keys, known };
  }

  /** Sorted rows keep their order when a stream adds others, unless their values mean something else now. */
  function continueSorted(rows: SortedRows, before: readonly ResolvedTableColumn[]): SortedRows | null {
    const sources = rows.sources.flatMap((source) => {
      const id = before.find((column) => column.source === source)?.id;
      const next = resolved.find((column) => column.id === id)?.source;
      return next === source || (next?.kind === source.kind && continues(next.axis ?? null, source.axis ?? null) && canInsertRows(next)) ? [next] : [];
    });
    return sources.length === rows.sources.length ? { ...rows, sources } : null;
  }

  /** The rows that the filter shows in their own order. Only counts the ones that a stream added. */
  function getOwnOrder(): TableRowOrder {
    const mask = columns.activeMask ?? null;
    // An application can write into its mask later.
    const isKept = mask === null || viewSources.has(columns);
    return ownOrder = createOwnOrder(isKept ? mask : resizeRowMask(mask, rowCount).slice(), rowCount, ownOrder);
  }

  function* findOrder(mask: RowMask | null): RowWork<TableRowOrder> {
    const count = rowCount;
    if (sort.length === 0) return viewport.rows === null ? getOwnOrder() : yield* filterOrder(null, mask, count);
    const { isKnown, key, keys, known } = readSortKeys();
    let rows = known?.order ?? null;
    if (!isKnown) {
      const before = resolved;
      const locale = optionsState.locale ?? 'en';
      rows = known === null || known.rowCount > count ? yield* sortRows(keys, count, locale)
        : yield* insertRows(keys, known.order, known.rowCount, count, locale);
      sorted = continueSorted({ key, order: rows, rowCount: count, sources: keys.map(({ source }) => source) }, before);
    }
    let found = yield* filterOrder(rows, mask, count);
    if (!found.isPlain && found.count > MAX_SYNC_SORT_ROWS) {
      const own = mask && resizeRowMask(mask, count);
      const search = createSearchedOrder(keys, own === mask ? own && own.slice() : own, count, optionsState.locale ?? 'en');
      found = search?.withRows(found.read(0, found.count)) ?? found;
    }
    // Rows that a stream added in the meantime wait at the end.
    return viewport.rows === null && rowCount > count ? appendRows(found, getOwnOrder()) : found;
  }

  function restoreFocus(): void {
    if (focus?.sourceIndex == null || (focus.position < order.count && toSourceIndex(getRow(focus.position)) === focus.sourceIndex)) return;
    const position = commands.getRowPosition(focus.sourceIndex);
    focus = position < 0 ? null : { ...focus, position };
    if (!focus) cellAnchor = null;
  }

  /** Shows the rows in their new order, or in the same one again. */
  function applyOrder(reason: TableRowsChangeEvent['reason'], startedAt: number, next: TableRowOrder, search: SearchedOrder | null): void {
    const isSamePlaces = next === order || keepsPlaces(next, order);
    if (next !== order) selectedCounts = null;
    if (search !== searched) isUncounted = false;
    order = next;
    replaced = null;
    shownMask = viewport.rows === null ? columns.activeMask ?? null : undefined;
    searched = search;
    if (!isSamePlaces) levels.clear();
    hostElement.setAttribute('aria-rowcount', String(order.count + 1));
    restoreFocus();
    fitOverview();
    const { rowHeight, top } = wanted;
    wanted = {};
    if (rowHeight !== undefined || top !== undefined) {
      setView({ ...viewport, rowHeight: rowHeight ?? viewport.rowHeight, top: top ?? viewport.top }, rowHeight !== undefined);
    }
    for (const [key, run] of places) {
      places.delete(key);
      run();
    }
    clampViewport('rows');
    requestRender();
    emitMetrics({
      at: performance.now(), detail: JSON.stringify({ reason }), durationMs: performance.now() - startedAt, phase: 'order', pointCount: order.count,
    });
    emitter.emit('rowschange', { reason, rowCount: order.count });
  }

  /** `place` moves the view before the new rows are drawn. */
  function refreshOrder(reason: TableRowsChangeEvent['reason'], place?: () => void): Promise<boolean> {
    const version = ++orderVersion;
    clearTimeout(completeTimer);
    completeTimer = undefined;
    if (place !== undefined) places.set(reason, place);
    clearTimeout(orderTimer);
    orderTimer = undefined;
    const startedAt = performance.now();
    const mask = intersectMasks(columns.activeMask, viewport.rows?.mask);
    const work = findOrder(mask);
    const isInsertion = canInsertWaiting();
    const apply = (next: TableRowOrder, search: SearchedOrder | null = null) => {
      setOrdering(false);
      nextOrderAt = performance.now() + (performance.now() - startedAt) * SORT_PAUSE;
      wasInsertion = isInsertion;
      applyOrder(reason, startedAt, next, search);
      return true;
    };
    const { isKnown, keys } = readSortKeys();
    if (sort.length === 0 || rowCount <= (isKnown ? mask === null ? Infinity : MAX_SYNC_FILTER_ROWS : MAX_SYNC_SORT_ROWS)) return Promise.resolve(apply(runNow(work)));
    // The rows that show are ready at once. The others can wait until somebody needs them.
    const search = isInsertion ? null : createSearchedOrder(keys, mask && resizeRowMask(mask, rowCount), rowCount, optionsState.locale ?? 'en');
    if (search !== null) return Promise.resolve(apply(search, search));
    if (replaced !== null) [order, replaced] = [clipOrder(replaced, rowCount), null];
    restoreFocus();
    setOrdering(true);
    return runInSlices(work, () => !disposed && version === orderVersion).then((next) => {
      if (next === null || disposed || version !== orderVersion) return false;
      apply(next);
      // Rows that a stream added in the meantime wait at the end. One more pass sorts them in.
      if (!disposed && version === orderVersion && sort.length > 0 && !readSortKeys().isKnown) sortInLater();
      return true;
    });
  }

  /** Without a list of all rows, each page of them stays a search of its own. */
  const canListRows = () => rowCount <= MAX_LISTED_ROWS && rowCount < unlistedRows;

  /** Finds the whole order in the background, for pictures of all rows and for those who look around a lot. */
  function completeOrder(): void {
    completeTimer = undefined;
    if (disposed || searched === null || isCompleting || !canListRows()) return;
    const version = orderVersion;
    const count = rowCount;
    const before = order;
    isCompleting = true;
    const work = findOrder(intersectMasks(columns.activeMask, viewport.rows?.mask));
    void runInSlices(work, () => !disposed && version === orderVersion).then((next) => {
      isCompleting = false;
      if (next !== null && !disposed && version === orderVersion) {
        order = next;
        searched = null;
        isUncounted = false;
        positions = { byRow: positions.order === before ? positions.byRow : new Map(), order };
        // A stream added rows in the meantime.
        if (!readSortKeys().isKnown) sortInLater();
      }
      requestRender();
    }).catch((error: unknown) => {
      isCompleting = false;
      if (!(error instanceof RangeError)) throw error;
      unlistedRows = count;
      isUncounted = false;
      // Rows that a stream added find their place in another search.
      if (!disposed && version === orderVersion && order !== searched) void refreshOrder('data');
      else requestRender();
    });
  }

  /** Whether the rows that wait at the end find their place without a sort of all rows. */
  function canInsertWaiting(): boolean {
    const known = sort.length === 0 ? null : readSortKeys().known;
    return known !== null && isFasterToInsert(rowCount - known.rowCount, known.rowCount);
  }

  /** A stream would otherwise sort all the time. */
  function sortInLater(): void {
    if (isOrdering || orderTimer !== undefined) return;
    // The time of a full sort says nothing about the first rows after it.
    const waitMs = canInsertWaiting() && !wasInsertion ? 0 : nextOrderAt - performance.now();
    if (waitMs <= 0) void refreshOrder('data');
    else orderTimer = setTimeout(() => void refreshOrder('data'), waitMs);
  }

  function setOrdering(next: boolean): void {
    isOrdering = next;
    hostElement.toggleAttribute('data-ordering', next);
    hostElement.setAttribute('aria-busy', String(next));
  }

  // Work for the overview, one column after the other

  function schedule(key: string, run: () => Promise<void>): void {
    pendingWork.set(key, run);
    backgroundWork ??= (async () => {
      // The frame that asked for it comes first.
      await Promise.resolve();
      for (const [next, start] of pendingWork) {
        pendingWork.delete(next);
        await start();
        if (disposed) return;
      }
      backgroundWork = null;
      requestRender();
    })();
  }

  function getLook(column: ResolvedTableColumn): TableColumnLook {
    const { id, source, spec, valueRows } = column;
    // Bars with a domain of their own need no look at the rows.
    if (source.readNumber !== null && spec.domain !== undefined) return spec;
    const last = looks.get(id);
    if (last?.source === source) return last.look;
    const { readNumber } = source;
    const sample = sampleRows(rowCount, 4096);
    const rows = sample.filter((row) => hasValue(valueRows, row));
    if (readNumber === null) {
      const values = findCategories(source, rows, isStreaming || valueRows !== undefined ? levels.get(id)?.categories : undefined);
      const look = { categories: values && new Map(values.map((value, index) => [value, index])) };
      looks.set(id, { look, source });
      return look;
    }
    let known = domains.get(id);
    if (known === undefined) domains.set(id, known = { count: 0, domain: NO_DOMAIN });
    if (rowCount - known.count <= (known.count === 0 ? sample.length : ROWS_PER_STEP)) {
      known.domain = runNow(readDomain(source, known.count, rowCount, known.domain, valueRows));
      known.count = rowCount;
    } else {
      const [count, own] = [rowCount, known];
      schedule(`look-${id}`, async () => {
        if (own.count >= count) return;
        const domain = await runInSlices(readDomain(source, own.count, count, own.domain, valueRows), () => !disposed && domains.get(id) === own, true);
        if (domain === null) return;
        Object.assign(own, { count, domain });
        looks.delete(id);
      });
    }
    // Until all rows are read, some of them have to do.
    const domain = known.count === rowCount ? known.domain : findDomain(rows.map(readNumber), known.domain);
    const look = { domain: domain.max < domain.min ? { max: 1, min: 0 } : domain };
    looks.set(id, { look, source });
    return look;
  }

  function getLevels(column: ResolvedTableColumn): TableColumnLevels | null {
    const { id, source } = column;
    const { readNumber } = source;
    const { categories } = getLook(column);
    if ((readNumber === null && categories == null) || searched !== null) return null;
    let known = levels.get(id);
    if (known === undefined || !hasSameCategories(known.categories, categories)) levels.set(id, known = { categories, count: 0, levels: null });
    if (known.count === order.count) return known.levels;
    const [own, rows] = [known, order];
    const work = () => {
      if (readNumber !== null) return createNumberLevels(rows, readNumber, own, getNumberKernel(source));
      const { values } = source;
      const codes = values instanceof Uint8Array || values instanceof Uint16Array
        ? { codes: values, kinds: Uint8Array.from({ length: 1 << 8 * values.BYTES_PER_ELEMENT }, (_, code) => getCategoryCode(source, code, categories!)) } : null;
      return createCategoryLevels(rows, (row) => getCategoryCode(source, values[row], categories!), own, codes);
    };
    if (own.count > 0 && rows.count - own.count <= ROWS_PER_STEP) return Object.assign(own, { count: rows.count, levels: runNow(work()) }).levels;
    if (pendingWork.has(`levels-${id}`)) return null;
    schedule(`levels-${id}`, async () => {
      if (levels.get(id) !== own || own.count >= rows.count) return;
      const next = await runInSlices(work(), () => !disposed && levels.get(id) === own, true);
      if (next !== null) Object.assign(own, { count: rows.count, levels: next });
      requestRender();
    });
    return null;
  }

  /** The last known state while many rows are still counted. */
  let checkedState: 'all' | 'none' | 'some' = 'none';
  function getCheckedState(): typeof checkedState {
    if (selectedMask === null || order.count === 0) checkedState = 'none';
    else if (selectedCounts?.mask === selectedMask && selectedCounts.order === order) {
      const { total } = selectedCounts;
      checkedState = total === 0 ? 'none' : total === order.count ? 'all' : 'some';
    }
    return checkedState;
  }

  /** Counts the selected rows for the overview and the marks at the scrollbar. */
  function refreshSelectedCounts(): void {
    if (selectedMask === null) {
      if (markedPixels > 0) scrollbars?.y.drawMarks(null, theme.selectionColor);
      markedPixels = 0;
      selectedCounts = null;
      return;
    }
    const hasTotal = () => selectedCounts?.mask === selectedMask && selectedCounts.order === order;
    const isCounted = () => hasTotal() && (selectedCounts!.counts !== null || selectedCounts!.shares?.length === getMarkCount());
    if (isCounted()) {
      // A horizontal scrollbar or a higher header takes some of the height.
      if (markedPixels !== getMarkCount()) drawScrollbarMarks();
      return;
    }
    const apply = (counts: Uint8Array, mask: RowMask, rows: TableRowOrder) => {
      selectedCounts = { counts, mask, order: rows, total: sum(counts) };
      drawScrollbarMarks();
    };
    if (order.count <= MAX_SYNC_SORT_ROWS || order.isPlain) {
      apply(runNow(countSelectedRows(order, selectedMask)), selectedMask, order);
      return;
    }
    // The box in the header does not wait for the marks.
    if (order === searched && !hasTotal()) selectedCounts = { counts: null, mask: selectedMask, order, total: searched.countRows(selectedMask) };
    // The list is there soon, if there can be one.
    if ((searched !== null && (order !== searched || isUncounted || needsList())) || pendingWork.has('selected')) return;
    schedule('selected', async () => {
      if (selectedMask === null || isCounted()) return;
      const [mask, rows, search, length] = [selectedMask, order, searched, getMarkCount()];
      const isCurrent = () => !disposed && selectedMask === mask && order === rows;
      const hasSameMarks = () => isCurrent() && getMarkCount() === length;
      if (search === null) {
        const counts = await runInSlices(countSelectedRows(rows, mask), isCurrent, true);
        if (counts !== null && isCurrent()) apply(counts, mask, rows);
        return;
      }
      const found = await runInSlices(searchSelectionMarks(search, mask, length, canListRows()), hasSameMarks);
      if (!hasSameMarks()) return;
      if (found !== null) {
        selectedCounts = { counts: null, mask, order: rows, ...found };
        drawScrollbarMarks();
      } else isUncounted = true;
    });
  }

  /** Each pixel of the scrollbar has one. */
  const getMarkCount = () => Math.max(1, Math.round(geometry.bodyHeight));

  /** Whether the order has to become a list: for a picture of all rows, or because the searches take long. */
  const needsList = () => searched !== null && canListRows() &&
    (viewport.rowHeight < MIN_TEXT_ROW_HEIGHT || (selectedMask !== null && isUncounted) ||
      searched.getSearchMs() > Math.max(MAX_SEARCH_MS, rowCount / 1e6 * MAX_SEARCH_MS_PER_MILLION));

  /** Rows without a selection follow those that are counted. */
  function keepSelectedCounts({ counts: known, total }: NonNullable<typeof selectedCounts>): void {
    const counts = new Uint8Array(Math.ceil(order.count / BLOCK_ROWS));
    counts.set(known!);
    selectedCounts = { counts, mask: selectedMask!, order, total };
    drawScrollbarMarks();
  }

  function drawScrollbarMarks(): void {
    if (scrollbars === null || selectedCounts === null) return;
    const { counts, mask, order: rows, shares = null } = selectedCounts;
    if (counts === null && shares === null) return;
    scrollbars.y.drawMarks(counts === null ? shares : createSelectionMarks(rows, mask, counts, getMarkCount()), theme.selectionColor);
    markedPixels = getMarkCount();
  }

  // Drawing

  const renderScheduler = createLatestRafScheduler<void>(() => draw());
  disposables.add(renderScheduler);
  let mirrorTimer: ReturnType<typeof setTimeout> | undefined;
  disposables.defer(() => clearTimeout(mirrorTimer));

  function requestRender(): void {
    if (!disposed) renderScheduler.schedule();
  }

  function getPlaces(): readonly TableColumnPlace[] {
    return geometry.boxes.map((box) => ({
      columnId: box.column.id, isPinned: box.isPinned, widthCssPx: box.width, xCssPx: getBoxX(box, geometry, viewport.left),
    }));
  }

  function draw(): void {
    if (disposed || renderer === null) return;
    const startedAt = performance.now();
    // Not for every batch of a stream or every step of a filter.
    if (needsList() && !isCompleting) completeTimer ??= setTimeout(completeOrder, COMPLETE_DELAY_MS);
    refreshSelectedCounts();
    const elapsed = flash === null ? FLASH_MS : startedAt - flash.startedAt;
    if (elapsed >= FLASH_MS) flash = null;
    header.scroll(viewport.left);
    scrollbars?.y.update({ content: order.count, position: viewport.top, visible: geometry.bodyHeight / viewport.rowHeight });
    scrollbars?.x.update({ content: geometry.contentWidth, position: viewport.left, visible: geometry.bodyWidth - geometry.pinnedWidth });
    renderer.draw({
      brush, flash: flash && { row: flash.row, strength: 1 - elapsed / FLASH_MS },
      cellGroups: getCellGroups(),
      cells: cells.ranges.length && !brush?.replaceCells ? cells : null,
      focus: isFocusVisible && focus !== null && focus.position >= 0 ? focus : null, fonts, geometry, getLevels, getLook, getPosition, hoverRow, looks: rowLooks, order,
      rowColor: optionsState.rowColor ?? 'mark', selected: selectedMask, selectedCounts: selectedCounts?.order === order && selectedCounts.mask === selectedMask ? selectedCounts.counts : null,
      theme, viewport,
    });
    elements.update({ describeRow, fonts, geometry, isCellSelected: cells.has, rowCount: order.count, toRow: getRow, viewport });
    if (geometry.checkboxWidth > 0) header.setChecked(getCheckedState());
    const durationMs = performance.now() - startedAt;
    emitMetrics({ at: performance.now(), durationMs, phase: 'render', pointCount: order.count, selectedPointCount: selection.count });
    emitter.emit('viewportrender', { columns: getPlaces(), viewport });
    if (flash !== null) requestRender();
    clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(updateMirror, MIRROR_DELAY_MS);
  }

  /** Group once per row order, as with the counts for a row selection. */
  function getCellGroups(): TableFrame['cellGroups'] {
    if (cellGroups && (cellGroups.cells !== cells || cellGroups.order !== order)) cellGroups = null;
    if (!cells.ranges.length || searched || getRowsPerLine(viewport, getRatio()) < BLOCK_ROWS) return null;
    if (cellGroups) return cellGroups.marks;
    const state = { cells, order, marks: null as TableFrame['cellGroups'] };
    cellGroups = state;
    const ownSource = isOwnSource();
    const work = cells.overview(order, ownSource);
    if (order.count <= MAX_SYNC_SORT_ROWS || (order.isPlain && ownSource && cells.isSmall)) state.marks = runNow(work);
    else schedule('cell-groups', async () => {
      state.marks = await runInSlices(work, () => !disposed && cellGroups === state, true);
    });
    return state.marks;
  }

  function updateMirror(): void {
    if (disposed) return;
    const first = Math.floor(viewport.top);
    const id = mirror.update({
      columns: geometry.boxes.map(({ column }) => column), columnStart: geometry.checkboxWidth > 0 ? 2 : 1, first, focus, getElementId: elements.getCellId,
      isCellSelected: cells.has,
      isSelected: (row) => selectedMask !== null && hasRow(selectedMask, row),
      last: Math.min(order.count, Math.ceil(viewport.top + geometry.bodyHeight / viewport.rowHeight)), rowCount: order.count, toRow: getRow,
    });
    const active = focus?.position === -1 && focus.columnId !== null ? header.getCell(focus.columnId)?.id ?? null : id;
    if (active === null) hostElement.removeAttribute('aria-activedescendant');
    else hostElement.setAttribute('aria-activedescendant', active);
  }

  // Events

  function emitRenderState(state: XyRenderState, message?: string): void {
    if (disposed || (renderState === state && renderStateMessage === message)) return;
    renderState = state;
    renderStateMessage = message;
    emitter.emit('renderstate', { message, state });
    emitter.emit('renderstatechange', { message, state });
  }

  function emitMetrics(metrics: TableMetricsEvent): void {
    if (disposed) return;
    optionsState.onMetrics?.(metrics);
    emitter.emit('metrics', metrics);
  }

  function getLayout(): TableLayoutSnapshot {
    return {
      bodyHeightCssPx: geometry.bodyHeight, bodyWidthCssPx: geometry.bodyWidth, columns: getPlaces(), headerHeightCssPx: geometry.headerHeight,
      heightCssPx: size.height, pinnedWidthCssPx: geometry.pinnedWidth, rowCount: order.count, viewport, widthCssPx: size.width,
    };
  }

  function emitLayoutChange(reason: TableLayoutChangeEvent['reason']): void {
    if (!disposed) emitter.emit('layoutchange', { layout: getLayout(), reason });
  }

  // Hover and selection

  function commitHover(next: TableHoverEvent | null): void {
    const row = next === null ? -1 : toRow(next.point.sourceIndex);
    hoveredIndex = next?.point.sourceIndex ?? null;
    if (row === hoverRow && next?.cell?.columnId === hover?.cell?.columnId && (next === null) === (hover === null)) return;
    hover = next;
    if (row !== hoverRow) requestRender();
    hoverRow = row;
    optionsState.onHoverChange?.(next);
    emitter.emit('hoverchange', next);
  }

  function setSelection(next: TableSelectedRows, mask: RowMask | null): void {
    selection = next;
    selectedMask = mask;
    requestRender();
  }

  function commitCells(ranges: readonly TableCellRange[], kind: TableSelectionKind, gesture?: { anchor: TableCellAddress; end: Focus }): TableCellSelectionEvent {
    cells = indexCells(ranges, toSourceIndex);
    if (gesture) setFocus({ ...gesture.end, cellOnly: true }, true);
    cellAnchor = gesture?.anchor ?? null;
    lastSelection = ranges.length ? 'cells' : 'rows';
    requestRender();
    const event = { kind, ranges };
    optionsState.onCellSelectionChange?.(event);
    emitter.emit('cellselectionchange', event);
    return event;
  }

  /** A list of the same length may be the one that the table gave out before. */
  const isSelected = (rows: Rows) => rows instanceof RowList ? rows.mask === selection.mask : rows.length === selection.count && rows === selection.sourceIndices;
  const hasSelected = (rows: Rows) => getRowsCount(rows) === selection.count && (rows instanceof RowList && selection.mask !== null
    ? equalRowMasks(rows.mask, selection.mask) : equalIndices(selection.sourceIndices, listRows(rows)));

  /** `rows` are the rows of this gesture, also the ones that a client view hides. `late` are selected ones that a stream can still add. */
  function commitSelection(
    rows: RowMask, kind: TableSelectionKind, tool: TableSelectionEvent['tool'], startedAt: number, keepsHidden = false, late: Uint32Array = EMPTY,
  ): TableSelectionEvent {
    const isAppend = kind === 'append' && selection.count > 0;
    const before = isAppend ? selection : null;
    let own: TableSelectedRows;
    let next: TableSelectedRows;
    // Other rows than the ones here only have a list.
    if (late.length === 0 && !hasLateRows && (columns.sourceIndex === undefined || !isAppend || selection.mask !== null) && isOwnSource()) {
      // A row is its own source index, so nobody has to list them.
      const mask = keepsHidden || columns.activeMask === undefined ? rows : intersectMasks(rows, columns.activeMask)!;
      own = createMaskedSelection(mask);
      next = before === null || selectedMask === null ? own : createMaskedSelection(combineRowMasks(mask, selectedMask, 'union'));
      setSelection(next, next.count === 0 ? null : next.mask);
    } else {
      const known = rowsToSourceIndices(rows, keepsHidden ? { sourceIndex: columns.sourceIndex } : columns);
      own = createListedSelection(late.length === 0 ? known : mergeXySelectionSourceIndices(known, late));
      next = createListedSelection(createXySelectionState(
        { ids: [], sourceIndex: columns.sourceIndex }, before === null ? own.sourceIndices : mergeXySelectionSourceIndices(before.sourceIndices, own.sourceIndices),
      ).sourceIndices);
      setSelection(next, toMask(next.sourceIndices));
    }
    // An application can also select rows that are not here, such as those of another page.
    const sampleIds: string[] = [];
    for (const sourceIndex of columns.ids === undefined ? [] : next.getFirst(MAX_SAMPLE_LOOKUPS)) {
      if (sampleIds.length === 5) break;
      const id = resolveRowId({ ids: columns.ids!, sourceIndex: columns.sourceIndex }, sourceIndex);
      if (id !== undefined) sampleIds.push(id);
    }
    committedMask = kind === 'append' && committedMask !== null ? unite(committedMask, rows) : rows;
    const event: TableSelectionEvent = addRowMask({
      durationMs: performance.now() - startedAt, kind, plotId: TABLE_PLOT_ID, sampleIds, selectedCount: next.count,
      get sourceIndices() { return next.sourceIndices; }, tool, viewport,
    }, () => next.mask);
    selectionInputs.set(event, { continues: ownSelections.has(instance), rows, get sourceIndices() { return own.sourceIndices; } });
    ownSelections.add(instance);
    lastSelection = next.count ? 'rows' : 'cells';
    emitSelection(event);
    return event;
  }

  /** Also the selected rows that are hidden. */
  const getWholeSelection = () => linkedSelections.has(instance) ? committedMask : selectedMask;

  /** Selected rows that are not here, such as those of another page or later ones of a stream. */
  function findAbsentSelection(): Uint32Array {
    if (columns.sourceIndex === undefined) return hasLateRows ? selection.sourceIndices.filter((index) => index >= rowCount) : EMPTY;
    // Links only select rows that are here.
    if (linkedSelections.has(instance) || (selectedMask !== null && countRowMask(selectedMask) === selection.count)) return EMPTY;
    if (isOwnSource()) return selection.sourceIndices.filter((index) => index >= rowCount);
    const here = createSourceSelection(columns.sourceIndex.subarray(0, rowCount), rowCount);
    return selection.sourceIndices.filter((index) => !here.has(index));
  }

  function takeOut(rows: RowMask, tool: TableSelectionEvent['tool'], startedAt: number): TableSelectionEvent | null {
    const whole = getWholeSelection();
    const rest = whole ? combineRowMasks(whole, rows, 'subtract') : undefined;
    const late = findAbsentSelection();
    return rest === undefined || (countRowMask(rest) === 0 && late.length === 0)
      ? commands.clearSelection() : commitSelection(rest, 'replace', tool, startedAt, !linkedSelections.has(instance), late);
  }

  function emitSelection(event: TableSelectionEvent): void {
    optionsState.onSelectionChange?.(event);
    emitter.emit('selectionchange', event);
    emitMetrics({ at: performance.now(), durationMs: event.durationMs, phase: 'selection', selectedPointCount: event.selectedCount });
  }

  function toRowSet(request: TableRowRequest): TableRowSet {
    if ('rows' in request) return resizeSet(request.rows);
    const mask = 'sourceIndices' in request
      ? toMask(request.sourceIndices) ?? createRowMask([], rowCount)
      : order.mark(Math.floor(Math.min(request.from, request.to)), Math.floor(Math.max(request.from, request.to)) + 1, rowCount);
    return { count: countRowMask(mask), mask };
  }

  /** The rows of a zoom are as high as they can be, up to their normal height. */
  function getZoomHeight(count: number): number {
    return clamp(geometry.bodyHeight / Math.max(1, count), 0, getNormalRowHeight());
  }

  function zoomTo(place: Partial<TableViewport>, count: number): void {
    const startedAt = performance.now();
    changeViewport({ ...place, rowHeight: getZoomHeight(count) }, 'rectangle-zoom', 'commit');
    emitMetrics({
      at: performance.now(), detail: JSON.stringify({ operation: 'rectangle-zoom', rowCount: count }), durationMs: performance.now() - startedAt,
      phase: 'interaction',
    });
  }

  function zoomToSet(rows: TableRowSet): TableViewport | null {
    if (disposed || rows.count === 0) return null;
    const place = { rowHeight: getZoomHeight(rows.count), rows, top: 0 };
    zoomTo(place, rows.count);
    // The rows can still need a moment. The event reports when they show.
    return isOrdering ? clampTableViewport({ ...viewport, ...place }, geometry, rows.count, getNormalRowHeight()) : viewport;
  }

  const getColumnAtPoint = ({ xCssPx }: GesturePoint): string | null => {
    if (xCssPx < 0 || xCssPx >= geometry.bodyWidth) return null;
    return geometry.boxes.find((box) => {
      const x = getBoxX(box, geometry, viewport.left);
      return xCssPx >= Math.max(x, box.isPinned ? 0 : geometry.pinnedWidth) && xCssPx < x + box.width;
    })?.column.id ?? null;
  };
  const getPositionAtPoint = (yCssPx: number) => viewport.top + (yCssPx - geometry.headerHeight) / viewport.rowHeight;
  const isInBody = ({ yCssPx }: GesturePoint) => yCssPx >= geometry.headerHeight && yCssPx < geometry.headerHeight + geometry.bodyHeight;

  /** Links and echoed updates never change the user's choice of what to copy. */
  function readSelection({ headers = false, maxRows = MAX_COPIED_ROWS, target = 'auto' }: TableTextOptions = {}) {
    const useCells = target === 'cells' || (target === 'auto' && cells.ranges.length > 0 && (selection.count === 0 || lastSelection === 'cells'));
    let boxes = geometry.boxes.map(({ column }) => column).filter(({ spec: { key } }) => key !== undefined);
    if (!boxes.length) return { count: 0, isTruncated: false, text: '' };
    const limit = Math.max(0, Math.floor(maxRows)) || 0;
    const selected = useCells ? cells.rowsToCopy(new Set(boxes.map(({ id }) => id)), order, rowCount, isOwnSource(), limit + 1) : selectedMask;
    const found = Array.isArray(selected) ? selected : findSelectedRows(selected, limit + 1);
    const rows = found.slice(0, limit);
    if (useCells) boxes = boxes.filter(({ id }) => rows.some((row) => cells.has(row, id)));
    const lines: string[] = headers ? [boxes.map(({ label, unit }) => toCellText(unit === undefined ? label : `${label} (${unit})`)).join('\t')] : [];
    for (const row of rows) {
      lines.push(boxes.map((column) => useCells && !cells.has(row, column.id) ? '' : toCellText(column.format(row))).join('\t'));
    }
    return { count: rows.length, isTruncated: found.length > limit, text: rows.length === 0 ? '' : lines.join('\n') };
  }

  /** The first selected rows that show, in their order. */
  function findSelectedRows(mask: RowMask | null, limit: number): readonly number[] {
    if (mask === null) return [];
    const found = searched?.within(mask);
    const rows = Array.from(found?.read(0, Math.min(found.count, limit)) ?? []);
    // Rows that a stream added wait behind those of a search.
    for (let start = searched?.count ?? 0; start < order.count && rows.length < limit; start += ROWS_PER_STEP) {
      for (const row of order.read(start, Math.min(order.count, start + ROWS_PER_STEP))) if (hasRow(mask, row)) rows.push(row);
    }
    return rows.slice(0, limit);
  }

  const commands: TablePlotCommands = {
    clearCellSelection: () => disposed || cells.ranges.length === 0 ? null : commitCells([], 'replace'),
    clearHover: () => {
      if (!disposed) commitHover(null);
    },
    clearSelection() {
      if (disposed) return null;
      ownSelections.delete(instance);
      committedMask = null;
      const event: TableSelectionEvent = {
        durationMs: 0, kind: 'replace', plotId: TABLE_PLOT_ID, sampleIds: [], selectedCount: 0, sourceIndices: EMPTY, tool: 'programmatic', viewport,
      };
      if (selection.count === 0 && !linkedSelections.has(instance)) return event;
      setSelection(createListedSelection(EMPTY), null);
      lastSelection = 'cells';
      selectionInputs.set(event, { continues: false, rows: createRowMask([], rowCount), sourceIndices: EMPTY });
      emitSelection(event);
      return event;
    },
    async copySelection(textOptions = {}) {
      if (disposed) return false;
      const { target = 'auto' } = textOptions;
      const hasSelection = (target !== 'cells' && selection.count > 0) || (target !== 'rows' && cells.ranges.length > 0);
      const cell = hasSelection || target !== 'auto' || focus?.columnId == null ||
        !resolved.some(({ id, spec }) => id === focus?.columnId && spec.key !== undefined) ? null : describeCell(focus.position, focus.columnId);
      if (!hasSelection && cell === null) return false;
      const { count, isTruncated, text } = hasSelection ? readSelection(textOptions) : { count: 1, isTruncated: false, text: cell!.text };
      // A filter or a zoom can hide every selected row. What is in the clipboard stays there.
      const copied = count > 0 && await writeClipboard(text, document);
      if (!disposed) emitter.emit('copy', { copied, rowCount: count, truncated: isTruncated });
      return copied;
    },
    emitBrushEvent(event) {
      if (!disposed) emitter.emit(brushEventNameForPhase(event.phase), event as never);
    },
    emitGesture(event) {
      if (!disposed) emitter.emit('gesture', event);
    },
    fitColumn(columnId) {
      if (disposed) return;
      for (const column of resolved) {
        if (columnId !== undefined && column.id !== columnId) continue;
        changeState(column.id, { width: getContentWidth(column, sampleEnds(order.count).map(getRow)) });
        autoWidths.delete(column.id);
      }
      emitColumnLayout(columnId ?? null, 'fit', 'commit');
    },
    fitRows: () => changeViewport({ rowHeight: getNormalRowHeight(), rows: null, top: 0 }, 'fit', 'commit'),
    getCanvas: () => canvas,
    getCellAtPoint(point) {
      const columnId = getColumnAtPoint(point);
      return disposed || columnId === null || !isInBody(point) ? null : describeCell(Math.floor(getPositionAtPoint(point.yCssPx)), columnId);
    },
    getColumnAtPoint,
    getHeaderSlot: header.getSlot,
    getHostElement: () => hostElement,
    getLayout,
    getOverlayElement: () => overlayElement,
    getRenderSnapshot: () => ({
      canvas: { cssHeight: geometry.bodyHeight, cssWidth: geometry.bodyWidth, devicePixelRatio: getRatio(), height: canvas.height, width: canvas.width },
      renderState, renderStateMessage,
    }),
    getRowPosition(sourceIndex) {
      const row = toRow(sourceIndex);
      return row < 0 ? -1 : getPosition(row);
    },
    getSelectionText: (textOptions) => readSelection(textOptions).text,
    getSourceIndex: (position) => Number.isInteger(position) && position >= 0 && position < order.count ? toSourceIndex(getRow(position)) : null,
    getStateSnapshot() {
      const selected = selection;
      return {
        columnLayout: getColumnLayout(), focusedCell: focus === null || focus.columnId === null ? null : describeCell(focus.position, focus.columnId),
        hoverSourceIndex: hoverRow < 0 ? null : toSourceIndex(hoverRow), isOrdering, render: commands.getRenderSnapshot(), rowCount: order.count,
        selectedCellRanges: cells.ranges, get selectedSourceIndices() { return selected.sourceIndices; }, sort, viewport,
      };
    },
    hoverAtPoint(point) {
      if (disposed) return null;
      const position = Math.floor(getPositionAtPoint(point.yCssPx));
      if (!isInBody(point) || point.xCssPx < 0 || point.xCssPx >= geometry.bodyWidth || position >= order.count) {
        commitHover(null);
        return null;
      }
      const row = getRow(position);
      rememberPosition(row, position);
      const next: TableHoverEvent = { cell: commands.getCellAtPoint(point), point: describeRow(row, position), source: 'pointer' };
      commitHover(next);
      return next;
    },
    moveColumn({ columnId, index, phase = 'commit' }) {
      const state = states.find(({ id }) => id === columnId);
      if (disposed || state === undefined) return;
      const others = states.filter((other) => other !== state);
      others.splice(clamp(Math.round(index), 0, others.length), 0, state);
      if (phase === 'preview' && others.every((other, at) => other === states[at])) return;
      states = others;
      emitColumnLayout(columnId, 'reorder', phase);
    },
    render() {
      if (disposed) return;
      theme = readTheme();
      fonts = readFonts();
      renderScheduler.cancel();
      draw();
    },
    requestViewportUndo(source = 'command') {
      if (!disposed) emitter.emit('viewportundorequest', { source });
    },
    resize() {
      if (!disposed) resize(readSize());
    },
    scrollBy({ phase = 'commit', rows = 0, xCssPx = 0, yCssPx = 0 }) {
      const before = viewport;
      const top = rows + yCssPx / before.rowHeight;
      changeViewport({ ...(xCssPx !== 0 && { left: before.left + xCssPx }), ...(top !== 0 && { top: before.top + top }) }, 'scroll', phase);
      return !equalTableViewports(before, viewport);
    },
    scrollToRow({ align = 'nearest', highlight = true, sourceIndex }) {
      const row = toRow(sourceIndex);
      const position = row < 0 ? -1 : getPosition(row);
      if (disposed || position < 0) return false;
      const visible = geometry.bodyHeight / viewport.rowHeight;
      const isVisible = position >= viewport.top && position + 1 <= viewport.top + visible;
      if (highlight) flash = { row, startedAt: performance.now() };
      if (align === 'start') changeViewport({ top: position }, 'programmatic', 'commit');
      else if (align === 'center' || !isVisible) changeViewport({ top: position + 0.5 - visible / 2 }, 'programmatic', 'commit');
      else requestRender();
      return true;
    },
    selectAll() {
      if (disposed) return null;
      const event = commitSelection(order.mark(0, order.count, rowCount), 'replace', 'programmatic', performance.now());
      checkedState = 'all';
      return event;
    },
    selectCells(request) {
      if (disposed) return null;
      const { kind = 'replace' } = request;
      const block = selectCellRange(request, order, rowCount, isOwnSource() ? undefined : columns.sourceIndex);
      if (!block) return kind === 'replace' ? commands.clearCellSelection() : null;
      return commitCells(kind === 'append' ? [...cells.ranges, block] : [block], kind);
    },
    selectRows(request) {
      return disposed ? null : commitSelection(toRowSet(request).mask, request.kind ?? 'replace', 'programmatic', performance.now());
    },
    setColumnHidden(columnId, hidden) {
      if (changeState(columnId, { hidden })) emitColumnLayout(columnId, 'visibility', 'commit');
    },
    setColumnLayout(next) {
      if (disposed) return;
      states = resolveStates(next.map(completeState), states);
      emitColumnLayout(null, 'layout', 'commit');
    },
    setColumnPinned(columnId, pinned) {
      if (changeState(columnId, { pinned })) emitColumnLayout(columnId, 'pin', 'commit');
    },
    setColumnWidth({ columnId, phase = 'commit', width }) {
      const column = resolved.find(({ id }) => id === columnId);
      if (column === undefined || !Number.isFinite(width)) return;
      if (!changeState(columnId, { width: clamp(Math.round(width), column.minWidth, column.maxWidth) })) return;
      autoWidths.delete(columnId);
      emitColumnLayout(columnId, 'resize', phase);
    },
    setFocusedCell(cell) {
      if (disposed) return false;
      if (cell === null) {
        setFocus(null, false);
        return true;
      }
      const position = commands.getRowPosition(cell.sourceIndex);
      if (position < 0 || !geometry.boxes.some(({ column }) => column.id === cell.columnId)) return false;
      table.revealCell(position, cell.columnId);
      setFocus({ cellOnly: true, columnId: cell.columnId, position }, true);
      return true;
    },
    setHoverSourceIndex(sourceIndex) {
      if (disposed) return;
      const row = sourceIndex === null ? -1 : toRow(sourceIndex);
      commitHover(row < 0 ? null : { cell: null, point: describeRow(row), source: 'programmatic' });
    },
    setSort(next, source = 'command') {
      if (disposed) return Promise.resolve(false);
      sort = checkSort(next);
      header.setSort(sort);
      const event = { sort, source };
      optionsState.onSortChange?.(event);
      emitter.emit('sortchange', event);
      return refreshOrder('sort', () => {
        if (viewport.top === 0) return;
        viewport = { ...viewport, top: 0 };
        emitViewport('sort', 'commit');
      });
    },
    setViewport(next, reason = 'programmatic', phase = 'commit') {
      const rows = next.rows && resizeSet(next.rows);
      changeViewport({ ...next, ...(rows !== undefined && { rows }) }, reason, phase);
    },
    showOverview: () => changeViewport({ rowHeight: 0, top: 0 }, 'zoom', 'commit'),
    toggleRow(sourceIndex) {
      const row = toRow(sourceIndex);
      if (disposed || row < 0) return null;
      const startedAt = performance.now();
      const one = createRowMask([row], rowCount);
      const before = getWholeSelection();
      return before === null || !hasRow(before, row) ? commitSelection(one, 'append', 'row', startedAt) : takeOut(one, 'row', startedAt);
    },
    toggleSort({ append = false, columnId, first = 'ascending', source }) {
      const current = sort.find((entry) => entry.columnId === columnId);
      const second = first === 'ascending' ? 'descending' : 'ascending';
      const next = current === undefined ? first : current.direction === first ? second : null;
      const others = append ? sort : [];
      if (next === null) return commands.setSort(others.filter((entry) => entry.columnId !== columnId), source);
      const entry: TableSort = { columnId, direction: next };
      return commands.setSort(others.some((other) => other.columnId === columnId)
        ? others.map((other) => other.columnId === columnId ? entry : other) : [...others, entry], source);
    },
    zoomRows({ phase = 'commit', scale, startViewport = viewport, yCssPx = geometry.headerHeight }) {
      const offset = clamp(yCssPx - geometry.headerHeight, 0, geometry.bodyHeight);
      const rowHeight = clamp(startViewport.rowHeight * scale, getMinRowHeight(geometry.bodyHeight, order.count, getNormalRowHeight()), getNormalRowHeight());
      changeViewport({ rowHeight, top: startViewport.top + offset / startViewport.rowHeight - offset / rowHeight }, 'zoom', phase);
      return viewport;
    },
    zoomToRows: (request) => zoomToSet(toRowSet(request)),
  };

  const resizeSet = (rows: TableRowSet): TableRowSet => {
    const mask = resizeRowMask(rows.mask, rowCount);
    return mask === rows.mask ? rows : { count: countRowMask(mask), mask };
  };

  const instance: TablePlotInstance = {
    canvas, commands, hostElement, overlayElement,
    dispose() {
      if (disposed) return;
      disposed = true;
      disposables.dispose();
      emitter.clear();
    },
    on: (event, handler) => emitter.on(event, handler),
    update,
    use(binding: TableBinding) {
      if (disposed) return toDisposable(() => {});
      const attached = typeof binding === 'function' ? binding(instance) : binding.attach(instance);
      const disposable: Disposable = !attached ? toDisposable(() => {}) : typeof attached === 'function' ? toDisposable(attached) : attached;
      bindingDisposables.add(disposable);
      return disposable;
    },
  };

  /** Reads other data, or keeps the current one and explains what is wrong with it. */
  function applyData(nextColumns: TableColumns, nextSpec: TablePlotSpec, nextSort: readonly TableSort[] = [], isAppending = false): void {
    const before = { columns, resolved, rowCount, spec };
    columns = nextColumns;
    spec = nextSpec;
    rowCount = getTableRowCount(columns);
    try {
      resolved = resolveColumns();
      rowLooks = getRowLooks(columns);
      checkSort(nextSort);
    } catch (error) {
      ({ columns, resolved, rowCount, spec } = before);
      throw error;
    }
    // What is known about the values stays, unless an application passes columns. It can have filled the same arrays again.
    const keepsValues = columns === before.columns || (viewSources.has(columns) && before.rowCount === rowCount);
    resolved = resolved.map((column) => {
      const old = keepsValues ? before.resolved.find(({ id }) => id === column.id) : undefined;
      return old !== undefined && old.source.values === column.source.values && old.source.kind === column.source.kind && old.source.axis === column.source.axis
        ? { ...column, source: old.source } : column;
    });
    // Large arrays must not stay in memory once no column uses them.
    const sources = new Set(resolved.map(({ source }) => source));
    for (const [id, { source }] of looks) if (!sources.has(source)) looks.delete(id);
    const knownCount = Math.min(before.rowCount, rowCount);
    // Behind a filter, formulas share a mask that grows with the rows.
    const hasOtherValueRows = (next: RowMask | undefined, known: RowMask | undefined): boolean =>
      !(next !== undefined && known !== undefined && continues(next, known)) && !hasSameValueRows(next, known, knownCount);
    for (const { id, source, valueRows } of before.resolved) {
      if (!isAppending && !sources.has(source)) {
        domains.delete(id);
        levels.delete(id);
      } else if (resolved.some((column) => column.id === id && hasOtherValueRows(column.valueRows, valueRows))) {
        // Another filter in front of a formula.
        domains.delete(id);
        looks.delete(id);
      }
    }
    if (sorted?.sources.some((source) => !sources.has(source))) sorted = null;
    if (rowCount < before.rowCount) {
      replaced ??= order;
      order = { ...createPlainOrder(Math.min(order.count, rowCount)), isPlain: false };
      searched = null;
    }
    if (!sort.every(({ columnId }) => resolved.some(({ id }) => id === columnId))) sort = sort.filter(({ columnId }) => resolved.some(({ id }) => id === columnId));
  }

  function update(changes: TablePlotUpdateOptions): void {
    if (disposed) return;
    const before = { columns, isOverview, isWaiting: isWaiting(), knownViewport, locale: optionsState.locale, order, resolved, rowCount, sort, spec, viewport };
    const nextColumns = changes.columns ?? columns;
    const hasOwnSpec = optionsState.spec !== undefined || changes.spec !== undefined;
    const nextSpec = changes.spec ?? (hasOwnSpec || changes.columns === undefined ? spec : createDefaultTableSpec(nextColumns));
    const { hoverSourceIndex, viewport: nextViewport } = changes;
    // Linked rows come as a mask, and reading the property would list them.
    const nextSelection = getRows(changes, 'selectedSourceIndices');
    const previousOptions = optionsState;
    const names = Object.keys(changes).filter((name) => name !== 'selectedSourceIndices' && name !== 'selectedCellRanges') as (keyof TablePlotUpdateOptions)[];
    optionsState = { ...optionsState, ...Object.fromEntries(names.map((name) => [name, changes[name]]).filter(([, value]) => value !== undefined)) };
    if ('theme' in changes) optionsState.theme = changes.theme;
    const isNewData = nextColumns !== columns || nextSpec !== spec || optionsState.locale !== before.locale;
    // An application can fill the same arrays again. Those of a client view stay as they are.
    const isRefilled = nextColumns !== columns && !viewSources.has(nextColumns);
    if (isRefilled || nextColumns.sourceIndex !== columns.sourceIndex) cellGroups = null;
    if (isRefilled && nextColumns.sourceIndex !== undefined) invalidateRows(nextColumns.sourceIndex);
    try {
      if (isNewData) applyData(nextColumns, nextSpec, changes.sort);
      else checkSort(changes.sort ?? []);
    } catch (error) {
      optionsState = previousOptions;
      throw error;
    }
    const endsZoom = before.rowCount !== rowCount && viewport.rows !== null;
    if (endsZoom) {
      isOverview = false;
      viewport = { ...viewport, rowHeight: getNormalRowHeight(), rows: null };
    }
    const hasNewFont = changes.font !== undefined || changes.numberFont !== undefined;
    if (hasNewFont) fonts = readFonts();
    if ('theme' in changes) theme = readTheme();
    if (nextSpec !== before.spec || changes.columnLayout !== undefined) {
      states = resolveStates(changes.columnLayout?.map(completeState) ?? mergeStates(before.resolved), states);
    }
    // Another language, unit or formula also needs other widths. Sorts do not, and filters only in front of a formula.
    const hasNewValues = isNewData && resolved.some(({ source, valueRows }) =>
      !before.resolved.some((column) => column.source === source && hasSameValueRows(column.valueRows, valueRows, rowCount)));
    if (hasNewValues || hasNewFont || nextSpec !== before.spec || optionsState.locale !== before.locale) fitAutoWidths();
    if (changes.selectedCellRanges !== undefined && changes.selectedCellRanges !== cells.ranges) {
      if (cellAnchor && !sameCellRange(changes.selectedCellRanges.at(-1), cells.ranges.at(-1))) cellAnchor = null;
      cells = indexCells(changes.selectedCellRanges, toSourceIndex);
    } else if (cells.ranges.length && rowCount < before.rowCount && columns.sourceIndex === undefined) {
      cells = indexCells(clipCellRanges(cells.ranges, rowCount), toSourceIndex);
      cellAnchor = null;
    }
    if (nextSelection !== undefined && !isSelected(nextSelection)) {
      const isLinked: boolean = isVisibleLinkedRows(nextSelection);
      if (!isLinked && !hasSelected(nextSelection)) {
        ownSelections.delete(instance);
        committedMask = null;
      }
      // An application can also select rows by numbers of their own, or ones that a stream still brings.
      if (nextSelection instanceof RowList && (isLinked || nextSelection.rowCount <= rowCount && isOwnSource())) {
        const mask = resizeRowMask(nextSelection.mask, rowCount);
        setSelection(createMaskedSelection(mask, nextSelection.count), nextSelection.count === 0 ? null : mask);
      } else {
        const list = listRows(nextSelection);
        setSelection(createListedSelection(list), toMask(list));
      }
    } else if (before.rowCount !== rowCount || before.columns.sourceIndex !== columns.sourceIndex || (isRefilled && columns.sourceIndex !== undefined)) {
      // Without numbers of their own, rows that are gone can never come back.
      const { sourceIndices } = selection;
      const known = rowCount < before.rowCount && columns.sourceIndex === undefined ? sourceIndices.filter((index) => index < rowCount) : sourceIndices;
      // A mask has no place for rows that are gone.
      setSelection(known === sourceIndices && selection.mask === null ? selection : createListedSelection(known), toMask(known));
      if (committedMask !== null) committedMask = resizeRowMask(committedMask, rowCount);
    }
    if (hoverSourceIndex !== undefined) {
      hoverRow = hoverSourceIndex === null ? -1 : toRow(hoverSourceIndex);
      hoveredIndex = hoverSourceIndex;
      hover = null;
    } else if (hoveredIndex !== null) hoverRow = toRow(hoveredIndex);
    layout();
    if (changes.sort !== undefined) sort = checkSort(changes.sort);
    header.setSort(sort);
    const isFiltered = before.columns.activeMask !== columns.activeMask;
    isUpdating = true;
    try {
      if (changes.sort !== undefined || isNewData) {
        const reason = changes.sort !== undefined ? 'sort' : isFiltered && nextSpec === before.spec ? 'filter' : 'data';
        // Another look or another column leaves the rows where they are.
        const getSource = (columns: readonly ResolvedTableColumn[], columnId: string) => columns.find(({ id }) => id === columnId)?.source;
        const isSameOrder = reason === 'data' && !isFiltered && !isRefilled && !isOrdering && order === before.order && rowCount === before.rowCount &&
          optionsState.locale === before.locale && sort === before.sort && viewport.rows === before.viewport.rows &&
          sort.every(({ columnId }) => getSource(resolved, columnId) === getSource(before.resolved, columnId));
        if (isSameOrder) applyOrder(reason, performance.now(), order, searched);
        else void refreshOrder(reason);
      }
      if (nextViewport !== undefined) {
        const rows = nextViewport.rows && resizeSet(nextViewport.rows);
        const next = { ...viewport, ...nextViewport, ...(rows !== undefined && { rows }) };
        // The overview goes on when an application passes back the height that it had.
        const asksHeight = nextViewport.rowHeight !== undefined && !(before.isOverview && nextViewport.rowHeight === before.viewport.rowHeight);
        // Applications pass back what they know with every update. That must not end a zoom or a sort whose rows are not ready.
        const asksFor = (isSame: (other: TableViewport) => boolean) => !isSame(before.viewport) && !(before.isWaiting && isSame(before.knownViewport));
        const asksTop = asksFor(({ top }) => top === next.top);
        const asksNewHeight = asksFor(({ rowHeight }) => rowHeight === next.rowHeight);
        const asksRows = asksFor(({ rows: known }) => known?.mask === next.rows?.mask);
        // Only a view that turns out different is news, such as a zoom that the update does not mention.
        knownViewport = { ...knownViewport, ...nextViewport, rows: nextViewport.rows === undefined ? knownViewport.rows : next.rows };
        if (asksTop) places.delete('sort');
        if (asksTop || asksNewHeight || asksRows) places.delete('zoom');
        if (before.isWaiting && !asksTop && !asksNewHeight && !asksRows) setView({ ...viewport, left: next.left }, false);
        else if (next.rows?.mask !== viewport.rows?.mask) {
          viewport = { ...viewport, left: next.left, rows: next.rows };
          wanted = { top: asksTop ? next.top : wanted.top ?? next.top, ...(asksHeight && { rowHeight: next.rowHeight }) };
          void refreshOrder('zoom');
        } else {
          setView(next, asksHeight);
          // The rows that are still sorted in the background can have more room.
          if (isOrdering && asksHeight && asksNewHeight) wanted.rowHeight = next.rowHeight;
          if (isOrdering && (asksTop || asksNewHeight)) wanted.top = asksTop ? next.top : wanted.top ?? next.top;
        }
      } else if (changes.rowHeight !== undefined && viewport.rowHeight === Math.max(MIN_TEXT_ROW_HEIGHT, previousOptions.rowHeight ?? DEFAULT_ROW_HEIGHT)) {
        viewport = { ...viewport, rowHeight: getNormalRowHeight() };
      }
    } finally {
      isUpdating = false;
    }
    clampViewport(endsZoom || order.count !== before.order.count ? 'rows' : nextViewport === undefined ? 'resize' : 'programmatic');
    requestRender();
    if (isNewData || hasNewFont || [changes.checkboxes, changes.columnLayout, changes.headerHeight, changes.rowHeight].some((change) => change !== undefined)) emitLayoutChange('update');
  }

  function resize(next: typeof size): void {
    // A page hides the table, for example behind a tab. Its view stays as it is.
    if (next.height <= 0 || next.width <= 0) return;
    const wasHidden = geometry.bodyHeight <= 0;
    size = next;
    layout();
    setView(viewport, wasHidden && !isOverview);
    clampViewport('resize');
    renderScheduler.cancel();
    draw();
    emitLayoutChange('resize');
  }

  function setFocus(next: Focus | null, isVisible: boolean): void {
    table.keyboardMove = null;
    cellAnchor = null;
    const position = next === null ? -1 : clamp(next.position, -1, order.count - 1);
    focus = next === null || order.count === 0 ? null : { ...next, position, sourceIndex: commands.getSourceIndex(position) };
    setFocusVisible(isVisible);
  }

  function setFocusVisible(isVisible: boolean): void {
    isFocusVisible = isVisible;
    header.setFocused(isVisible && focus?.position === -1 ? focus.columnId : null);
    clearTimeout(mirrorTimer);
    updateMirror();
    requestRender();
  }

  const table: TableInternals = {
    append(next, keepsFirstRows = true) {
      if (disposed) return;
      isStreaming = true;
      const [before, from, known] = [resolved, rowCount, sorted];
      applyData(next, optionsState.spec ?? createDefaultTableSpec(next), [], keepsFirstRows);
      sorted = known && keepsFirstRows ? continueSorted(known, before) : null;
      optionsState = { ...optionsState, columns: next };
      if (viewport.rows !== null) viewport = { ...viewport, rows: { ...viewport.rows, mask: growRowMask(viewport.rows.mask, rowCount) } };
      // New rows are not selected, except those that the application knew before.
      const counted = selectedCounts?.mask === selectedMask && selectedCounts.counts !== null && !hasLateRows ? selectedCounts : null;
      if (hasLateRows) {
        hasLateRows = false;
        selectedMask = toMask(selection.sourceIndices);
      } else if (selectedMask !== null) selectedMask = growRowMask(selectedMask, rowCount);
      if (hoverRow < 0 && hoveredIndex !== null) hoverRow = toRow(hoveredIndex);
      if (committedMask !== null) committedMask = growRowMask(committedMask, rowCount);
      fitAutoWidths([...sampleRows(rowCount - from, 8).map((row) => from + row), rowCount - 1]);
      layout();
      const { activeMask = null } = columns;
      const isLonger = keepsFirstRows && shownMask !== undefined && viewport.rows === null && continues(activeMask, shownMask);
      if (sort.length === 0 || !(isLonger || isOrdering || viewport.rows !== null)) {
        void refreshOrder('data');
        if (counted !== null && keepsPlaces(order, counted.order)) keepSelectedCounts(counted);
        return;
      }
      // New rows wait at the end. A sort for every batch would never end.
      if (isLonger) {
        order = appendRows(order, getOwnOrder());
        shownMask = activeMask;
      }
      if (counted !== null) keepSelectedCounts(counted);
      hostElement.setAttribute('aria-rowcount', String(order.count + 1));
      fitOverview();
      clampViewport('rows');
      requestRender();
      emitter.emit('rowschange', { reason: 'data', rowCount: order.count });
      // New rows find their place in the whole order much faster than a search does.
      if (searched === null) sortInLater();
      else if (canListRows()) completeOrder();
      else void refreshOrder('data');
    },
    createPositionMask: (from, to) => order.mark(from, to, rowCount),
    finishAppend() {
      if (disposed) return;
      isStreaming = false;
      looks.clear();
      requestRender();
      if (sort.length > 0) void refreshOrder('data');
    },
    getFocus: () => focus,
    keyboardMove: null,
    getPositionAtPoint,
    getZoomSpeed: () => clamp(Math.log(getNormalRowHeight() / getMinRowHeight(geometry.bodyHeight, order.count, getNormalRowHeight())) / 3, 1, 4),
    header,
    isCheckbox: ({ clientX }) => geometry.checkboxWidth > 0 && clientX - hostElement.getBoundingClientRect().left < geometry.checkboxWidth,
    isElement: (target) => elements.element.contains(target as Node | null),
    markCells(start, end, { extend, kind = 'replace', preview }) {
      const { boxes } = geometry;
      const anchor = extend ? cellAnchor : null;
      let from = anchor ? commands.getRowPosition(anchor.sourceIndex) : start.position;
      let a = boxes.findIndex(({ column }) => column.id === (anchor?.columnId ?? start.columnId ?? end.columnId));
      // When the corner is hidden, restart just the active block at the current focus.
      if (anchor && (from < 0 || a < 0)) {
        from = start.position;
        a = boxes.findIndex(({ column }) => column.id === start.columnId);
      }
      const b = boxes.findIndex(({ column }) => column.id === end.columnId);
      if (from < 0 || from >= order.count || end.position < 0 || end.position >= order.count || a < 0 || b < 0) return;
      const columnIds = boxes.slice(Math.min(a, b), Math.max(a, b) + 1).map(({ column }) => column.id);
      const to = end.position;
      if (preview) {
        this.setBrush({ action: 'select', columnIds, from: Math.min(from, to), replaceCells: kind === 'replace', to: Math.max(from, to) + 1 });
        return;
      }
      const block = selectCellRange({ columnIds, from, to }, order, rowCount, isOwnSource() ? undefined : columns.sourceIndex);
      if (block === null) return;
      const earlier = anchor ? cells.ranges.slice(0, -1) : kind === 'append' ? cells.ranges : [];
      commitCells([...earlier, block], anchor ? 'replace' : kind, {
        anchor: { columnId: boxes[a]!.column.id, sourceIndex: toSourceIndex(getRow(from)) }, end,
      });
    },
    revealCell(position, columnId) {
      const visible = geometry.bodyHeight / viewport.rowHeight;
      const top = position < 0 ? viewport.top : Math.min(position, Math.max(viewport.top, position + 1 - visible));
      const box = geometry.boxes.find(({ column }) => column.id === columnId);
      const width = geometry.bodyWidth - geometry.pinnedWidth;
      const left = box === undefined || box.isPinned ? viewport.left : Math.min(box.offset, Math.max(viewport.left, box.offset + box.width - width));
      if (top !== viewport.top || left !== viewport.left) changeViewport({ left, top }, 'scroll', 'commit');
    },
    selectPositions(from, to, kind) {
      if (disposed) return null;
      const startedAt = performance.now();
      return commitSelection(order.mark(from, to, rowCount), kind, to - from === 1 ? 'row' : 'rows', startedAt);
    },
    setLinkedRows(rows) {
      committedMask = rows;
    },
    setBrush(next) {
      brush = next;
      requestRender();
    },
    setFocus,
    setFocusVisible,
    isolatePositions(from, to) {
      const mask = order.mark(from, to, rowCount);
      zoomToSet({ count: Math.max(0, Math.min(order.count, to) - Math.max(0, from)), mask });
    },
    zoomToPositions(from, to) {
      if (disposed || to <= from) return;
      const next = clampTableViewport({ ...viewport, rowHeight: getZoomHeight(to - from), top: from }, geometry, order.count, getNormalRowHeight());
      // Otherwise the application would get a step to undo that changed nothing.
      if (!equalTableViewports(viewport, next)) zoomTo({ top: from }, to - from);
    },
  };
  internals.set(instance, table);

  // First frame. The renderer comes first, since it measures the widths of the columns.
  let geometry: TableGeometry = { bodyHeight: 0, bodyWidth: 0, boxes: [], checkboxWidth: 0, contentWidth: 0, hasHorizontalScrollbar: false, headerHeight: 0, pinnedWidth: 0 };
  let viewport: TableViewport = { left: 0, rowHeight: getNormalRowHeight(), rows: options.viewport?.rows ? resizeSet(options.viewport.rows) : null, top: 0 };
  /** The last view that the application knows. */
  let knownViewport = viewport;
  try {
    renderer = new TableRenderer(canvas);
  } catch (error) {
    renderStateMessage = error instanceof Error ? error.message : String(error);
    renderState = 'error';
  }
  // A first sort can take a moment. Until then only its order is missing, not the filter.
  if (sort.length > 0) order = runNow(filterOrder(null, intersectMasks(columns.activeMask, viewport.rows?.mask), rowCount));
  states = resolveStates(options.columnLayout ?? [], []);
  layout();
  hostElement.setAttribute('aria-rowcount', String(order.count + 1));
  void refreshOrder('data');
  setView({ ...viewport, ...options.viewport, rows: viewport.rows }, options.viewport?.rowHeight !== undefined);
  knownViewport = viewport;
  if (renderer !== null) {
    disposables.add(createResizeLifecycle(hostElement, ({ cssSize }) => resize(cssSize)));
    emitRenderState('ready');
  }

  // The browser would scroll the header or the elements on their own to show what gets the focus.
  disposables.add(addEventListenerDisposable(hostElement, 'focusin', ({ target }) => {
    if (!(target as Element).matches(':focus-visible')) return;
    const cell = elements.findCell(target);
    const columnId = cell?.columnId ?? header.find(target)?.columnId;
    if (columnId !== undefined) table.revealCell(cell?.position ?? -1, columnId);
  }));

  const view = document.defaultView;
  const refreshLooks = () => {
    if (disposed) return;
    theme = readTheme();
    drawScrollbarMarks();
    requestRender();
  };
  // Pages switch between light and dark without telling the table.
  if (view !== null && typeof view.MutationObserver === 'function') {
    const observer = new view.MutationObserver(refreshLooks);
    for (const target of [document.documentElement, document.body, hostElement]) {
      if (target) observer.observe(target, { attributeFilter: ['class', 'style', 'data-theme'], attributes: true });
    }
    disposables.defer(() => observer.disconnect());
  }
  const scheme = view?.matchMedia?.('(prefers-color-scheme: dark)');
  scheme?.addEventListener?.('change', refreshLooks);
  disposables.defer(() => scheme?.removeEventListener?.('change', refreshLooks));
  const refreshFonts = () => {
    if (disposed) return;
    fonts = readFonts();
    renderer?.fitter.clear();
    fitAutoWidths();
    layout();
    clampViewport('resize');
    requestRender();
    emitLayoutChange('update');
  };
  document.fonts?.addEventListener?.('loadingdone', refreshFonts);
  disposables.defer(() => document.fonts?.removeEventListener?.('loadingdone', refreshFonts));
  return instance;
}

/** Layouts leave out what is false. */
const completeState = (state: TableColumnState): TableColumnState => ({ hidden: false, pinned: false, ...state });



const sum = (counts: Uint8Array) => counts.reduce((total, count) => total + count, 0);

function unite(left: RowMask, right: RowMask): RowMask {
  const mask = left.slice();
  for (let index = 0; index < mask.length; index += 1) mask[index]! |= right[index]!;
  return mask;
}

function hasSameCategories(left: TableColumnLook['categories'], right: TableColumnLook['categories']): boolean {
  if (left == null || right == null) return left == right;
  const others = right.keys();
  return left.size === right.size && [...left.keys()].every((value) => value === others.next().value);
}

function equalIndices(left: Uint32Array, right: Uint32Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Tabs and line breaks separate cells and rows, so texts that contain them need quotes. */
function toCellText(text: string): string {
  return /[\t\n\r"]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Any CSS color, read back from a canvas. */
function isLightColor(color: string, document: Document): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null || color === '') return false;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
  return red * 0.299 + green * 0.587 + blue * 0.114 > 140;
}

async function writeClipboard(text: string, document: Document): Promise<boolean> {
  try {
    await document.defaultView!.navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Pages without HTTPS have no clipboard API.
    const area = document.createElement('textarea');
    const focused = document.activeElement as HTMLElement | null;
    area.value = text;
    Object.assign(area.style, { left: '-9999px', position: 'fixed' });
    document.body.append(area);
    area.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
      focused?.focus?.({ preventScroll: true });
    }
  }
}
