import {
  addEventListenerDisposable, createDomInputAdapter, createLatestRafScheduler, DisposableStack, normalizePointerEvent, snapshotBrushModifiers,
  type BrushPhase, type InputModifiers, type NormalizedKeyEvent, type NormalizedPointerEvent, type NormalizedWheelEvent,
} from '../../plot-engine/core/index.js';
import {
  capturePointer, changesPlot, consumeNativeInteraction, createClickTracker, createGestureEvent, createGestureResolver, isInteractivePointerTarget,
  isTouchEvent, MOUSE_CLICKS, MOUSE_DRAGS, withHeldShiftModifier, type GestureMap, type ResolvedGestureAction,
} from '../../plot-engine/core/gestures.js';
import { createTouchGestures, type TouchPinch } from '../../plot-engine/core/touch.js';
import { normalizeWheelDeltaY, WHEEL_ZOOM_SENSITIVITY } from '../../xy-plot/core/zoom.js';
import { DEFAULT_ROW_HEIGHT, TABLE_PLOT_ID } from '../core/layout.js';
import type { TableCellAddress, TableSelectionKind, TableViewport } from '../core/types.js';
import { getTableInternals } from './createTableEngine.js';
import type { TableBinding, TablePlotInstance } from './types.js';

/**
 * `zoom` fills the height with the rows of the drag, and the others stay above
 * and below. `isolate` hides the others until the zoom is undone. `brush` only
 * reports the rows with the brush events. `scroll` moves the rows and columns
 * with the pointer. `select-cells` marks a rectangle without selecting rows.
 */
export type TableDragAction =
  | 'brush' | 'isolate' | 'scroll' | 'select' | 'select-cells' | 'zoom'
  | { readonly action: 'select'; readonly kind?: TableSelectionKind }
  | { readonly action: 'select-cells'; readonly kind?: TableSelectionKind };
/** A press and a key share the same row anchor. Without a visible anchor, a range starts at the target row. */
type SelectRows = 'select' | { readonly action: 'select'; readonly kind?: TableSelectionKind | 'toggle'; readonly range?: boolean };

/** `focus` moves only the focus. `range` extends from the row or cell where the selection started. */
export type TablePressAction =
  | 'clear' | 'focus' | 'inspect' | 'select-cells' | 'undo' | SelectRows
  | { readonly action: 'select-cells'; readonly kind?: TableSelectionKind; readonly range?: boolean };
/** `zoom` makes the rows flatter or higher, down to an overview of all rows. */
export type TableWheelAction = 'scroll' | 'zoom' | { readonly action: 'scroll'; readonly axis?: 'x' | 'y' };
export type TablePinchAction = 'zoom';
export type TableMoveTarget =
  | 'down' | 'first-column' | 'first-row' | 'last-column' | 'last-row' | 'left' | 'page-down' | 'page-up' | 'right' | 'up';
/**
 * `move` moves the focused cell. `extend` selects rows, or extends the active block with `target: 'cells'`.
 * `select` takes the focused row. With `range: true`, it includes every row from the row anchor to the focus, as for a Shift-click.
 * `resize`, `reorder` and `sort` change a column while its header has the focus.
 */
export type TableKeyAction =
  | 'clear' | 'copy' | 'select-all' | 'sort' | 'toggle' | 'undo' | SelectRows
  | { readonly action: 'move'; readonly extend?: boolean; readonly target?: 'cells' | 'rows'; readonly to: TableMoveTarget }
  | { readonly action: 'reorder' | 'resize'; readonly by: number };
export type TableGestureMap = GestureMap<TableDragAction, TablePressAction, TableWheelAction, TablePinchAction, TableKeyAction>;

export type TableHeaderDragAction = 'reorder' | 'scroll';
/** `append` keeps the other columns of the sort. */
export type TableHeaderPressAction = 'sort' | { readonly action: 'sort'; readonly append?: boolean };
export type TableHeaderGestureMap = GestureMap<TableHeaderDragAction, TableHeaderPressAction, TableWheelAction, never, never>;

/**
 * `charts` has the gestures of the other charts: a left drag zooms, a right
 * drag selects. `tables` has the ones of usual tables: a left drag selects.
 */
export type TableGesturePreset = 'charts' | 'tables';

export interface DefaultTableBindingsOptions {
  /** The same as `gestures` for the boxes before the first column, on top of what the rows do. */
  checkboxGestures?: TableGestureMap;
  /** Drag the edge of a header to change the width, double-click it to fit the content. Default true. */
  columnResize?: boolean;
  /**
   * What each mouse, keyboard and touch gesture on the rows does, on top of the
   * preset. `'event'` only emits the `gesture` event, `false` turns a gesture off.
   * Bind `{ action: 'select', range: true }` to a key to select through the focused row.
   */
  gestures?: TableGestureMap;
  /** The same for the header. */
  headerGestures?: TableHeaderGestureMap;
  /** Vertical swipes over the table scroll the page. Default false. */
  pageScroll?: boolean;
  /** Default `charts`. */
  preset?: TableGesturePreset;
  /** Prevents the browser's context menu over the chart. */
  suppressContextMenu?: boolean;
}

const move = (to: TableMoveTarget, extend = false) => ({ action: 'move', extend, to } as const);
const CHART_GESTURES: Readonly<Record<string, unknown>> = {
  'alt+key:arrowleft': { action: 'resize', by: -16 },
  'alt+key:arrowright': { action: 'resize', by: 16 },
  'alt+shift+key:arrowleft': { action: 'reorder', by: -1 },
  'alt+shift+key:arrowright': { action: 'reorder', by: 1 },
  click: 'select',
  'ctrl+click': { action: 'select', kind: 'toggle' },
  'ctrl+key:a': 'select-all',
  'ctrl+key:c': 'copy',
  'ctrl+key:end': move('last-row'),
  'ctrl+key:home': move('first-row'),
  'ctrl+right-drag': { action: 'select', kind: 'append' },
  'ctrl+shift+click': { action: 'select', kind: 'append', range: true },
  'ctrl+wheel': 'zoom',
  drag: 'zoom',
  'key:arrowdown': move('down'),
  'key:arrowleft': move('left'),
  'key:arrowright': move('right'),
  'key:arrowup': move('up'),
  'key:end': move('last-row'),
  'key:enter': 'sort',
  'key:escape': 'clear',
  'key:home': move('first-row'),
  'key:pagedown': move('page-down'),
  'key:pageup': move('page-up'),
  'key:q': 'undo',
  'key:space': 'toggle',
  'meta+click': { action: 'select', kind: 'toggle' },
  'meta+key:a': 'select-all',
  'meta+key:arrowdown': move('last-row'),
  'meta+key:arrowleft': move('first-column'),
  'meta+key:arrowright': move('last-column'),
  'meta+key:arrowup': move('first-row'),
  'meta+key:c': 'copy',
  'meta+right-drag': { action: 'select', kind: 'append' },
  'meta+shift+click': { action: 'select', kind: 'append', range: true },
  'meta+wheel': 'zoom',
  'middle-click': 'undo',
  'middle-drag': 'scroll',
  'right-drag': 'select',
  'shift+click': { action: 'select', range: true },
  'shift+key:arrowdown': move('down', true),
  'shift+key:arrowup': move('up', true),
  'shift+key:end': move('last-row', true),
  'shift+key:home': move('first-row', true),
  'shift+key:pagedown': move('page-down', true),
  'shift+key:pageup': move('page-up', true),
  'shift+move': 'inspect',
  'shift+wheel': { action: 'scroll', axis: 'x' },
  'touch-double-tap': 'undo',
  'touch-drag': 'scroll',
  'touch-hold-drag': 'select',
  'touch-pinch': 'zoom',
  'touch-tap': 'inspect',
  wheel: 'scroll',
};

/** The defaults of each preset, for example to list them. */
export const TABLE_GESTURES: Readonly<Record<TableGesturePreset, Readonly<Record<string, unknown>>>> = {
  charts: CHART_GESTURES,
  tables: {
    ...CHART_GESTURES,
    'ctrl+drag': { action: 'select', kind: 'append' },
    drag: 'select',
    'meta+drag': { action: 'select', kind: 'append' },
    move: 'inspect',
    'shift+drag': 'zoom',
    'touch-tap': 'select',
  },
};

const appendCells = { action: 'select-cells', kind: 'append' } as const;
const extendCells = { action: 'select-cells', range: true } as const;
const appendRange = { ...appendCells, range: true } as const;
const extendTo = (to: TableMoveTarget) => ({ ...move(to, true), target: 'cells' } as const);

/** Optional gestures for selecting cells on top of either preset. Right drags and checkboxes still select rows. */
export const TABLE_CELL_GESTURES = {
  click: 'focus',
  'ctrl+click': appendCells,
  'ctrl+drag': appendCells,
  'ctrl+shift+click': appendRange,
  drag: 'select-cells',
  'meta+click': appendCells,
  'meta+drag': appendCells,
  'meta+shift+click': appendRange,
  'shift+click': extendCells,
  'shift+key:arrowdown': extendTo('down'),
  'shift+key:arrowleft': extendTo('left'),
  'shift+key:arrowright': extendTo('right'),
  'shift+key:arrowup': extendTo('up'),
  'shift+key:end': extendTo('last-row'),
  'shift+key:home': extendTo('first-row'),
  'shift+key:pagedown': extendTo('page-down'),
  'shift+key:pageup': extendTo('page-up'),
  'touch-hold-drag': 'select-cells',
  'touch-tap': 'focus',
} as const satisfies TableGestureMap;

/** The defaults for the header, the same in both presets. */
export const TABLE_HEADER_GESTURES: Readonly<Record<string, unknown>> = {
  click: 'sort',
  'ctrl+click': { action: 'sort', append: true },
  drag: 'reorder',
  'meta+click': { action: 'sort', append: true },
  'middle-drag': 'scroll',
  'shift+click': { action: 'sort', append: true },
  'shift+wheel': { action: 'scroll', axis: 'x' },
  'touch-drag': 'scroll',
  'touch-hold-drag': 'reorder',
  'touch-tap': 'sort',
  wheel: 'scroll',
};

/** The defaults for the boxes before the first column, on top of the ones for the rows. */
export const TABLE_CHECKBOX_GESTURES: Readonly<Record<string, unknown>> = {
  click: { action: 'select', kind: 'toggle' },
  drag: { action: 'select', kind: 'append' },
  'shift+click': { action: 'select', kind: 'append', range: true },
  'touch-hold-drag': { action: 'select', kind: 'append' },
  'touch-tap': { action: 'select', kind: 'toggle' },
};

const NO_MODIFIERS: InputModifiers = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
const WHEEL_COMMIT_MS = 120;
/** A wheel that reaches the last row does not go on with the page right away. */
const WHEEL_HOLD_MS = 250;
const EDGE_CSS_PX = 24;
const MIN_FLING_CSS_PX_PER_MS = 0.1;
const FLING_FRICTION_PER_MS = 0.997;

/** Inputs that need every move of a finger themselves. */
const TYPED_INPUT = 'input:not([type="checkbox"],[type="radio"]),select,textarea,[contenteditable="true"]';

type Zone = { readonly kind: 'header'; readonly columnId: string } | { readonly kind: 'resizer'; readonly columnId: string } |
  { readonly kind: 'checkbox' | 'rows' };

interface DragBase {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
}

interface RowsDrag extends DragBase {
  readonly action: 'brush' | 'isolate' | 'select' | 'select-cells' | 'zoom';
  readonly anchor: number;
  readonly cell?: TableCellAddress;
  readonly kind: 'rows';
  readonly selectionKind: TableSelectionKind;
}

type TableDrag = RowsDrag | (DragBase & (
  | { readonly kind: 'event'; readonly gesture: string; readonly plotId: string | null }
  /** A press that is a click so far. `start` follows once it moves. */
  | { readonly kind: 'press'; readonly start: (() => TableDrag | null) | null }
  | { readonly kind: 'reorder'; readonly columnId: string; readonly startIndex: number }
  | { readonly kind: 'resize'; readonly columnId: string; readonly startWidth: number }
  | { readonly kind: 'scroll'; readonly startViewport: TableViewport; readonly trace: { at: number; x: number; y: number }[] }
));

/** Gestures for the mouse, the keyboard and touch screens. */
export function createDefaultTableBindings(options: DefaultTableBindingsOptions = {}): TableBinding {
  return { attach: (plot) => attachTableBindings(plot, options) };
}

function attachTableBindings(plot: TablePlotInstance, options: DefaultTableBindingsOptions): DisposableStack {
  const { canvas, commands, hostElement, overlayElement } = plot;
  const table = getTableInternals(plot);
  const disposables = new DisposableStack();
  const window = hostElement.ownerDocument.defaultView;
  const { columnResize = true, preset = 'charts' } = options;
  if (TABLE_GESTURES[preset] === undefined) throw new TypeError(`Unknown gesture preset "${String(preset)}".`);
  const rowGestures = createGestureResolver(TABLE_GESTURES[preset], options.gestures);
  // A modified cell drag would otherwise win over the unmodified drag of a checkbox.
  const shared = Object.fromEntries(Object.entries(options.gestures ?? {}).filter(([, value]) =>
    value !== 'focus' && (typeof value === 'object' ? value?.action : value) !== 'select-cells'));
  const checkboxGestures = createGestureResolver(TABLE_GESTURES[preset], shared, TABLE_CHECKBOX_GESTURES, options.checkboxGestures);
  const headerGestures = createGestureResolver(TABLE_HEADER_GESTURES, options.headerGestures);
  const clicks = createClickTracker();
  let drag: TableDrag | null = null;
  /** Presses, row drags and keys that select rows share this anchor, independent of the cell focus. */
  let anchorSourceIndex: number | null = null;
  // Row navigation changes the start of a Shift-click. A range key uses the focus as its destination.
  let movedRowFocus = false;
  let lastPointer: NormalizedPointerEvent | null = null;
  let shiftHeld = false;
  let pressedByTouch = false;
  let touchZone: Zone | null = null;
  /** A button of the application. It gets the taps, and the table gets everything that moves. */
  let isTouchOnButton = false;
  // A tap that shows a row keeps it until another gesture.
  let keepHover = false;

  const getZone = (event: Event): Zone | null => {
    const target = event.target as Element | null;
    if (isInteractivePointerTarget(target)) return null;
    if (typeof target?.closest === 'function' && target.closest('.table-plot-column-slot') !== null) return null;
    const found = table.header.find(target);
    if (found !== null) return { columnId: found.columnId, kind: found.isResizer && columnResize ? 'resizer' : 'header' };
    if (target !== canvas && target !== hostElement && !overlayElement.contains(target) && !table.isElement(target)) return null;
    return { kind: target === canvas && table.isCheckbox(event as PointerEvent) ? 'checkbox' : 'rows' };
  };
  const isRows = (zone: Zone) => zone.kind === 'rows' || zone.kind === 'checkbox';
  const resolverOf = (zone: Zone | null) => zone?.kind === 'header' ? headerGestures : zone?.kind === 'checkbox' ? checkboxGestures : rowGestures;
  const toPoint = ({ x, y }: { readonly x: number; readonly y: number }) => ({ xCssPx: x, yCssPx: y });
  const getPlotId = (event: NormalizedPointerEvent | NormalizedWheelEvent) => commands.getColumnAtPoint(toPoint(event.host));
  const getViewport = () => commands.getLayout().viewport;
  const setCursor = (cursor: string) => { hostElement.style.cursor = cursor; };
  disposables.defer(() => {
    setCursor('');
    hostElement.removeAttribute('data-pointer-focus');
  });

  // Hover

  const hoverScheduler = createLatestRafScheduler<NormalizedPointerEvent>((event) => {
    if (drag === null) commands.hoverAtPoint(toPoint(event.host));
  });
  disposables.add(hoverScheduler);
  const hideHover = () => {
    keepHover = false;
    hoverScheduler.cancel();
    commands.clearHover();
  };

  // Rows under a drag

  const getPosition = (y: number) => {
    const { rowCount } = commands.getLayout();
    return Math.max(0, Math.min(rowCount - 1, Math.floor(table.getPositionAtPoint(y))));
  };
  const getRange = ({ anchor }: RowsDrag, y: number) => {
    const position = getPosition(y);
    return { max: Math.max(anchor, position), min: Math.min(anchor, position) };
  };
  const emitBrush = (rows: RowsDrag, phase: BrushPhase, event: NormalizedPointerEvent) => {
    // Row brushes preview a filter in every linked plot. Cell selections stay local.
    if (rows.action === 'select-cells') return;
    const { bodyHeightCssPx, bodyWidthCssPx, headerHeightCssPx, viewport: { rowHeight, top } } = commands.getLayout();
    const range = getRange(rows, event.host.y);
    const from = Math.max(0, (range.min - top) * rowHeight);
    const to = Math.min(bodyHeightCssPx, (range.max + 1 - top) * rowHeight);
    commands.emitBrushEvent({
      cssGeometry: {
        rect: { heightCssPx: Math.max(0, to - from), widthCssPx: bodyWidthCssPx, xCssPx: 0, yCssPx: headerHeightCssPx + from }, shape: 'rectangle',
      },
      defaultAction: rows.action === 'brush' ? 'none' : rows.action === 'isolate' ? 'zoom' : rows.action, modifiers: snapshotBrushModifiers(event.modifiers), phase, range,
      ...(rows.action === 'select' && { selectionKind: rows.selectionKind }), shape: 'rectangle', source: 'pointer', target: { plotId: TABLE_PLOT_ID },
    });
  };
  const markCells = (rows: RowsDrag, event: NormalizedPointerEvent, preview: boolean) => {
    if (!rows.cell) return;
    const { bodyWidthCssPx, columns, pinnedWidthCssPx } = commands.getLayout();
    const x = Math.max(0, Math.min(bodyWidthCssPx - 0.5, event.host.x));
    const columnId = commands.getColumnAtPoint({ xCssPx: x, yCssPx: event.host.y }) ??
      (x < pinnedWidthCssPx ? columns[0] : columns.at(-1))?.columnId;
    if (!preview) movedRowFocus = false;
    if (columnId !== undefined) table.markCells(
      { columnId: rows.cell.columnId, position: rows.anchor }, { columnId, position: getPosition(event.host.y) }, { kind: rows.selectionKind, preview },
    );
  };
  const showRows = (rows: RowsDrag, event: NormalizedPointerEvent) => {
    if (rows.action === 'select-cells') return markCells(rows, event, true);
    const { max, min } = getRange(rows, event.host.y);
    table.setBrush({ action: rows.action === 'select' ? 'select' : 'zoom', from: min, to: max + 1 });
  };

  // A drag beyond the first or last visible row scrolls.
  let edgeFrame = 0;
  let edgeEvent: NormalizedPointerEvent | null = null;
  const stopEdgeScroll = () => {
    cancelAnimationFrame(edgeFrame);
    edgeFrame = 0;
    edgeEvent = null;
  };
  disposables.defer(stopEdgeScroll);
  /** What moved the rows last, until the application knows the result. */
  let movedBy: 'scroll' | 'zoom' | null = null;
  let moveTimer: ReturnType<typeof setTimeout> | undefined;
  disposables.defer(() => clearTimeout(moveTimer));
  const commitMove = () => {
    clearTimeout(moveTimer);
    const reason = movedBy;
    movedBy = null;
    if (reason !== null) commands.setViewport({}, reason, 'commit');
  };
  const scrollAtEdge = (event: NormalizedPointerEvent) => {
    edgeEvent = event;
    if (edgeFrame !== 0) return;
    const step = () => {
      edgeFrame = 0;
      if (drag?.kind !== 'rows' || edgeEvent === null) return;
      const { bodyHeightCssPx, bodyWidthCssPx, headerHeightCssPx, pinnedWidthCssPx } = commands.getLayout();
      const { x, y } = edgeEvent.host;
      // The start of a drag near the edge is no wish to scroll.
      const distance = (at: number, start: number, low: number, high: number) =>
        at > start ? Math.max(0, at - high + EDGE_CSS_PX) : at < start ? Math.min(0, at - low - EDGE_CSS_PX) : 0;
      const left = drag.x >= pinnedWidthCssPx ? pinnedWidthCssPx : 0;
      const dx = drag.action === 'select-cells' ? distance(x, drag.x, left, bodyWidthCssPx) : 0;
      const dy = distance(y, drag.y, headerHeightCssPx, headerHeightCssPx + bodyHeightCssPx);
      if ((!dx && !dy) || !commands.scrollBy({ phase: 'preview', xCssPx: dx * 0.6, yCssPx: dy * 0.6 })) return;
      movedBy ??= 'scroll';
      showRows(drag, edgeEvent);
      emitBrush(drag, 'preview', edgeEvent);
      edgeFrame = requestAnimationFrame(step);
    };
    edgeFrame = requestAnimationFrame(step);
  };

  // Touch scrolling goes on for a moment after the finger is gone.
  let flingFrame = 0;
  const stopFling = () => {
    if (flingFrame === 0) return;
    cancelAnimationFrame(flingFrame);
    flingFrame = 0;
    commands.setViewport({}, 'scroll', 'commit');
  };
  disposables.defer(() => cancelAnimationFrame(flingFrame));
  const fling = (velocityX: number, velocityY: number) => {
    let [x, y] = [velocityX, velocityY];
    let at = performance.now();
    const step = () => {
      const now = performance.now();
      const elapsed = Math.min(50, now - at);
      at = now;
      const isMoved = commands.scrollBy({ phase: 'preview', xCssPx: -x * elapsed, yCssPx: -y * elapsed });
      const friction = FLING_FRICTION_PER_MS ** elapsed;
      x *= friction;
      y *= friction;
      if (isMoved && Math.hypot(x, y) > MIN_FLING_CSS_PX_PER_MS / 2) flingFrame = requestAnimationFrame(step);
      else {
        flingFrame = 0;
        commands.setViewport({}, 'scroll', 'commit');
      }
    };
    flingFrame = requestAnimationFrame(step);
  };

  // What moved the rows before ends with every press, also on a scrollbar or in the header.
  disposables.add(addEventListenerDisposable(hostElement, 'pointerdown', () => {
    stopFling();
    commitMove();
  }, { capture: true }));

  // Drags

  const startDrag = (event: NormalizedPointerEvent, gesture: string, action: ResolvedGestureAction | null, zone: Zone): TableDrag | null => {
    const { host: { x, y }, pointerId } = event;
    if (action === null) return null;
    const base = { pointerId, x, y };
    switch (action.action) {
      case 'brush':
      case 'isolate':
      case 'select':
      case 'select-cells':
      case 'zoom': {
        if (!isRows(zone) || commands.getLayout().rowCount === 0) return null;
        const isCells = action.action === 'select-cells';
        const anchor = getPosition(y);
        let cell: TableCellAddress | undefined;
        if (isCells) {
          const columnId = getPlotId(event);
          const sourceIndex = commands.getSourceIndex(Math.floor(table.getPositionAtPoint(y)));
          if (columnId === null || sourceIndex === null || zone.kind !== 'rows') return null;
          cell = { columnId, sourceIndex };
        }
        const rows: RowsDrag = {
          ...base, action: action.action, anchor, cell, kind: 'rows', selectionKind: (action.kind as TableSelectionKind | undefined) ?? 'replace',
        };
        setCursor(isCells ? 'crosshair' : 'row-resize');
        showRows(rows, event);
        emitBrush(rows, 'start', event);
        return rows;
      }
      case 'reorder': {
        if (zone.kind !== 'header') return null;
        const { columnId } = zone;
        table.header.setMoving(columnId);
        setCursor('grabbing');
        return { ...base, columnId, kind: 'reorder', startIndex: commands.getStateSnapshot().columnLayout.findIndex(({ id }) => id === columnId) };
      }
      case 'scroll':
        setCursor('grabbing');
        return { ...base, kind: 'scroll', startViewport: getViewport(), trace: [] };
      default: {
        const plotId = getPlotId(event);
        commands.emitGesture(createGestureEvent(gesture, 'start', plotId, event, { startPoint: toPoint({ x, y }) }));
        return { ...base, gesture, kind: 'event', plotId };
      }
    }
  };
  const startResize = ({ host: { x, y }, pointerId }: NormalizedPointerEvent, columnId: string): TableDrag => {
    table.header.setResizing(columnId);
    setCursor('col-resize');
    const startWidth = commands.getLayout().columns.find((column) => column.columnId === columnId)?.widthCssPx ?? 0;
    return { columnId, kind: 'resize', pointerId, startWidth, x, y };
  };

  const finishRows = (rows: RowsDrag, event: NormalizedPointerEvent) => {
    stopEdgeScroll();
    commitMove();
    table.setBrush(null);
    const { max, min } = getRange(rows, event.host.y);
    // A held finger that did not move takes its row.
    const isReleased = event.type === 'pointerup' || event.originalEvent.type === 'pointerup';
    if (!isReleased || (max === min && (rows.action === 'isolate' || rows.action === 'zoom'))) {
      emitBrush(rows, 'cancel', event);
      return;
    }
    emitBrush(rows, 'commit', event);
    if (rows.action === 'zoom') table.zoomToPositions(min, max + 1);
    else if (rows.action === 'isolate') table.isolatePositions(min, max + 1);
    else if (rows.action === 'select-cells') markCells(rows, event, false);
    else if (rows.action === 'select') {
      anchorSourceIndex = commands.getSourceIndex(rows.anchor);
      movedRowFocus = false;
      table.setFocus({ columnId: getPlotId(event) ?? table.getFocus()?.columnId ?? null, position: getPosition(event.host.y) }, false);
      table.selectPositions(min, max + 1, rows.selectionKind);
    }
  };

  /** The place of a dragged header among all columns, also hidden ones. */
  const findColumnIndex = (columnId: string, x: number): number => {
    const { columns } = commands.getLayout();
    const layout = commands.getStateSnapshot().columnLayout;
    const own = columns.find((column) => column.columnId === columnId);
    const current = layout.findIndex(({ id }) => id === columnId);
    const target = columns.find(({ columnId: id, isPinned, widthCssPx, xCssPx }) =>
      id !== columnId && isPinned === own?.isPinned && x >= xCssPx && x < xCssPx + widthCssPx);
    if (own === undefined || target === undefined) return current;
    // Neighbors with other widths must not swap back and forth.
    const isAfter = target.xCssPx > own.xCssPx;
    const isPast = isAfter ? x > target.xCssPx + Math.max(0, target.widthCssPx - own.widthCssPx) : x < target.xCssPx + Math.min(target.widthCssPx, own.widthCssPx);
    return isPast ? layout.findIndex(({ id }) => id === target.columnId) : current;
  };

  const updateDrag = (current: TableDrag, event: NormalizedPointerEvent): TableDrag | null => {
    const isMove = event.type === 'pointermove';
    if (current.kind === 'press') return isMove ? current : null;
    consumeNativeInteraction(event.originalEvent);
    const { x, y } = event.host;
    const phase = isMove ? 'preview' : event.type === 'pointerup' ? 'commit' : 'cancel';
    switch (current.kind) {
      case 'event':
        commands.emitGesture(createGestureEvent(current.gesture, phase, current.plotId, event, { startPoint: toPoint(current) }));
        break;
      case 'reorder':
        commands.moveColumn({
          columnId: current.columnId, index: phase === 'cancel' ? current.startIndex : findColumnIndex(current.columnId, x), phase,
        });
        if (!isMove) table.header.setMoving(null);
        break;
      case 'resize':
        commands.setColumnWidth({ columnId: current.columnId, phase, width: phase === 'cancel' ? current.startWidth : current.startWidth + x - current.x });
        if (!isMove) table.header.setResizing(null);
        break;
      case 'rows':
        if (!isMove) finishRows(current, event);
        else {
          showRows(current, event);
          emitBrush(current, 'preview', event);
          scrollAtEdge(event);
        }
        break;
      default: {
        const { startViewport, trace } = current;
        if (isMove) {
          commands.setViewport({
            left: startViewport.left + current.x - x, top: startViewport.top + (current.y - y) / startViewport.rowHeight,
          }, 'scroll', 'preview');
          trace.push({ at: event.timeStamp, x, y });
          while (trace.length > 2 && event.timeStamp - trace[0]!.at > 100) trace.shift();
          break;
        }
        const [first, last] = [trace[0], trace.at(-1)];
        const elapsed = first === undefined ? 0 : last!.at - first.at;
        const isFlung = event.pointerType === 'touch' && event.type === 'pointerup' && elapsed > 0 && event.timeStamp - last!.at < 60;
        const [velocityX, velocityY] = isFlung ? [(last!.x - first!.x) / elapsed, (last!.y - first!.y) / elapsed] : [0, 0];
        if (Math.hypot(velocityX, velocityY) > MIN_FLING_CSS_PX_PER_MS) fling(velocityX, velocityY);
        else commands.setViewport({}, 'scroll', 'commit');
      }
    }
    if (!isMove) setCursor('');
    return isMove ? current : null;
  };
  const cancelDrag = () => {
    if (drag === null) return;
    const originalEvent = new Event('cancel');
    const event: NormalizedPointerEvent = {
      button: 0, buttons: 0, client: drag, defaultPrevented: false, host: drag, modifiers: NO_MODIFIERS, originalEvent, pointerId: drag.pointerId,
      pointerType: '', timeStamp: performance.now(), type: 'pointercancel',
    };
    clicks.take(event);
    drag = updateDrag(drag, event);
  };
  // Appending rows may continue during a drag. A sort or filter that moves its first cell invalidates the preview.
  disposables.defer(plot.on('rowschange', () => {
    if (drag?.kind === 'rows' && drag.cell && commands.getSourceIndex(drag.anchor) !== drag.cell.sourceIndex) cancelDrag();
  }));
  disposables.defer(() => {
    stopEdgeScroll();
    if (drag !== null && drag.kind !== 'press') table.setBrush(null);
  });

  // Row selection by press or key

  const selectRow = (position: number, { kind, range }: Partial<Record<string, unknown>>) => {
    const sourceIndex = commands.getSourceIndex(position);
    if (sourceIndex === null) return;
    movedRowFocus = false;
    const anchor = range && anchorSourceIndex !== null ? commands.getRowPosition(anchorSourceIndex) : -1;
    if (anchor >= 0) {
      table.selectPositions(Math.min(anchor, position), Math.max(anchor, position) + 1, kind === 'append' ? 'append' : 'replace');
      return;
    }
    anchorSourceIndex = sourceIndex;
    if (kind === 'toggle') commands.toggleRow(sourceIndex);
    else table.selectPositions(position, position + 1, kind === 'append' ? 'append' : 'replace');
  };

  const runPress = (gesture: string, action: ResolvedGestureAction | null, event: NormalizedPointerEvent, zone: Zone) => {
    if (changesPlot(action) && action.action !== 'inspect' && keepHover) hideHover();
    switch (action?.action) {
      case 'clear':
        commands.clearSelection();
        break;
      case 'event':
        commands.emitGesture(createGestureEvent(gesture, 'commit', getPlotId(event), event));
        break;
      case 'focus':
      case 'select-cells': {
        const cell = zone.kind === 'rows' ? commands.getCellAtPoint(toPoint(event.host)) : null;
        if (cell === null) break;
        movedRowFocus = false;
        const end = { columnId: cell.columnId, position: cell.position };
        if (action.action === 'focus') table.setFocus({ ...end, cellOnly: true }, true);
        else {
          const before = table.getFocus();
          const start = action.range && before && before.position >= 0 ? before : end;
          table.markCells(start, end, { extend: action.range === true, kind: action.kind === 'append' ? 'append' : 'replace' });
        }
        break;
      }
      case 'inspect':
        commands.hoverAtPoint(toPoint(event.host));
        keepHover = true;
        break;
      case 'select': {
        const position = Math.floor(table.getPositionAtPoint(event.host.y));
        const { headerHeightCssPx, rowCount } = commands.getLayout();
        if (!isRows(zone) || event.host.y < headerHeightCssPx || position >= rowCount) break;
        const before = table.getFocus();
        if (movedRowFocus && !before?.cellOnly) anchorSourceIndex = before ? commands.getSourceIndex(before.position) : null;
        table.setFocus({ columnId: getPlotId(event) ?? before?.columnId ?? null, position }, false);
        selectRow(position, action);
        break;
      }
      case 'sort':
        if (zone.kind === 'header') sortBy(zone.columnId, action.append === true, 'pointer');
        break;
      case 'undo':
        commands.requestViewportUndo('pointer');
    }
  };
  const sortBy = (columnId: string, append: boolean, source: 'keyboard' | 'pointer') => {
    if (table.header.getCell(columnId)?.hasAttribute('data-sortable')) void commands.toggleSort({ append, columnId, source });
  };

  // Mouse

  const press = (event: NormalizedPointerEvent, zone: Zone) => {
    if (drag !== null) return;
    // A click needs no outline that says where the keyboard is.
    hostElement.toggleAttribute('data-pointer-focus', true);
    hostElement.focus({ preventScroll: true });
    const index = event.button;
    const gesture = MOUSE_DRAGS[index];
    if (gesture === undefined) return;
    const gestures = resolverOf(zone);
    const base = { pointerId: event.pointerId, x: event.host.x, y: event.host.y };
    if (zone.kind === 'resizer') {
      if (index === 0) drag = startResize(event, zone.columnId);
    } else {
      const action = gestures(gesture, event.modifiers);
      const clickGesture = MOUSE_CLICKS[index]!;
      const clickAction = gestures(clickGesture, event.modifiers);
      if (action === null && clickAction === null) return;
      clicks.press(event, clickGesture, clickAction ?? { action: 'none' });
      drag = { ...base, kind: 'press', start: action === null ? null : () => startDrag(event, gesture, action, zone) };
    }
    if (drag === null) return;
    consumeNativeInteraction(event.originalEvent);
    capturePointer(event.originalEvent, event.pointerId);
  };
  // The host captures the pointer, so clicks no longer name the element below it.
  let pressZone: Zone | null = null;

  const dispatchPointer = (event: NormalizedPointerEvent, zone: Zone | null) => {
    const click = clicks.take(event);
    if (click !== null) {
      // The press did not move, so its drag never began.
      drag = null;
      consumeNativeInteraction(event.originalEvent);
      if (pressZone !== null) runPress(click.gesture, click.action, event, pressZone);
      return;
    }
    if (event.type === 'pointerdown') {
      if (drag === null) pressZone = zone;
      if (zone !== null) press(event, zone);
      return;
    }
    if (drag !== null) {
      if (event.pointerId !== drag.pointerId) return;
      if (drag.kind === 'press' && event.type === 'pointermove' && !clicks.isPending() && drag.start !== null) {
        hideHover();
        drag = drag.start();
      }
      if (drag !== null) drag = updateDrag(drag, event);
      return;
    }
    if (event.type !== 'pointermove') return;
    setCursor(zone?.kind === 'checkbox' ? 'pointer' : '');
    const action = zone === null ? null : resolverOf(zone)('move', event.modifiers);
    if (zone !== null && isRows(zone) && action?.action === 'inspect') {
      keepHover = false;
      hoverScheduler.schedule(event);
    } else if (action?.action === 'event') commands.emitGesture(createGestureEvent('move', 'commit', getPlotId(event), event));
    else if (!keepHover) hideHover();
  };

  const input = createDomInputAdapter(hostElement, { suppressContextMenu: options.suppressContextMenu });
  disposables.add(input);
  input.on('pointer', (event) => {
    if (event.type === 'pointerdown') pressedByTouch = event.pointerType === 'touch';
    if (event.pointerType === 'touch') return;
    const pointer = withHeldShiftModifier(event, shiftHeld);
    if (pointer.type === 'pointermove') lastPointer = pointer;
    dispatchPointer(pointer, getZone(event.originalEvent));
  });
  disposables.add(addEventListenerDisposable(hostElement, 'dblclick', (event) => {
    const zone = pressZone;
    if (drag !== null || pressedByTouch || event.button !== 0 || zone === null) return;
    if (zone.kind === 'resizer') {
      commands.fitColumn(zone.columnId);
      return;
    }
    const action = resolverOf(zone)('double-click', event);
    if (action !== null) runPress('double-click', action, normalizePointerEvent(hostElement, event, 'pointermove'), zone);
  }));
  disposables.add(addEventListenerDisposable(hostElement, 'pointerleave', (event) => {
    if (drag !== null || isTouchEvent(event)) return;
    lastPointer = null;
    if (!keepHover) hideHover();
  }));

  // Wheel

  let consumedAt = -Infinity;
  input.on('wheel', (event) => {
    const target = event.originalEvent.target as Element;
    // Buttons and links in cells need no wheel, unlike fields.
    const zone: Zone | null = table.isElement(target) && target.closest(TYPED_INPUT) === null ? { kind: 'rows' } : getZone(event.originalEvent);
    const action = zone === null ? null : resolverOf(zone)('wheel', event.modifiers);
    if (action === null) return;
    if (action.action === 'event') {
      commands.emitGesture(createGestureEvent('wheel', 'commit', getPlotId(event), event, {
        delta: { mode: event.deltaMode, x: event.deltaX, y: event.deltaY },
      }));
      return;
    }
    if (drag !== null && drag.kind !== 'rows') return;
    stopFling();
    const { deltaMode, deltaX, deltaY, modifiers } = event;
    const reason = action.action === 'zoom' ? 'zoom' : 'scroll';
    // A zoom is a step of its own, even when scrolling follows right away.
    if (movedBy !== reason) commitMove();
    let isMoved = true;
    if (action.action === 'zoom') {
      const delta = normalizeWheelDeltaY(deltaY !== 0 ? deltaY : deltaX, deltaMode);
      commands.zoomRows({ phase: 'preview', scale: Math.exp(-delta * WHEEL_ZOOM_SENSITIVITY * table.getZoomSpeed()), yCssPx: event.host.y });
    } else {
      const factor = deltaMode === 0 ? 1 : deltaMode === 1 ? DEFAULT_ROW_HEIGHT : commands.getLayout().bodyHeightCssPx;
      const x = action.axis === 'y' ? 0 : action.axis === 'x' && deltaX === 0 ? deltaY : deltaX;
      // Shift turns the wheel sideways on some systems.
      const y = action.axis === 'x' ? 0 : action.axis === 'y' && modifiers.shiftKey && deltaY === 0 ? deltaX : deltaY;
      isMoved = commands.scrollBy({ phase: 'preview', xCssPx: x * factor, yCssPx: y * factor });
    }
    // At the last row the page scrolls on, like in other scroll areas.
    if (!isMoved && event.timeStamp - consumedAt > WHEEL_HOLD_MS) return;
    if (isMoved) consumedAt = event.timeStamp;
    consumeNativeInteraction(event.originalEvent);
    movedBy = reason;
    if (drag?.kind === 'rows') {
      showRows(drag, lastPointer ?? { ...event, button: 0, buttons: 0, pointerId: 0, pointerType: 'mouse', type: 'pointermove' });
      return;
    }
    if (!keepHover) hideHover();
    clearTimeout(moveTimer);
    moveTimer = setTimeout(commitMove, WHEEL_COMMIT_MS);
  });

  // Touch

  let pinchAction: ResolvedGestureAction | null = null;
  let pinchViewport = getViewport();
  const pinch = (phase: 'commit' | 'preview' | 'start', touch: TouchPinch, event: NormalizedPointerEvent) => {
    const { center, moved, scale, startCenter } = touch;
    if (phase === 'start') {
      pinchAction = rowGestures('touch-pinch', event.modifiers);
      pinchViewport = getViewport();
      if (changesPlot(pinchAction)) hideHover();
    }
    if (pinchAction === null) return;
    if (pinchAction.action === 'event') {
      commands.emitGesture(createGestureEvent('touch-pinch', phase, getPlotId({ ...event, host: center }), { ...event, host: center }, {
        scale, startPoint: toPoint(startCenter),
      }));
      return;
    }
    if (phase === 'start' || !moved) return;
    commands.zoomRows({ phase, scale: scale ** table.getZoomSpeed(), startViewport: pinchViewport, yCssPx: startCenter.y });
  };
  disposables.add(createTouchGestures(hostElement, {
    begin(event) {
      stopFling();
      touchZone = getZone(event.originalEvent);
      const target = event.originalEvent.target as Element | null;
      isTouchOnButton = touchZone === null && table.isElement(target) && target!.closest(TYPED_INPUT) === null;
      if (isTouchOnButton) touchZone = { kind: 'rows' };
      return touchZone === null ? null : touchZone.kind === 'resizer' ? 'object' : 'plot';
    },
    drag(event) {
      if (drag !== null) drag = updateDrag(drag, event);
    },
    dragStart(gesture, event) {
      if (touchZone === null) return;
      if (touchZone.kind === 'resizer') {
        drag = startResize(event, touchZone.columnId);
        return;
      }
      const action = resolverOf(touchZone)(gesture, event.modifiers);
      if (changesPlot(action)) hideHover();
      drag = startDrag(event, gesture, action, touchZone);
    },
    pinch,
    tap(gesture, event) {
      if (touchZone === null || isTouchOnButton) return;
      if (touchZone.kind === 'resizer') {
        if (gesture === 'touch-double-tap') commands.fitColumn(touchZone.columnId);
        return;
      }
      runPress(gesture, resolverOf(touchZone)(gesture, event.modifiers), event, touchZone);
    },
  }, {
    coordinateTarget: hostElement,
    isOn: (gesture, modifiers = NO_MODIFIERS) =>
      gesture === 'touch-double-tap' && (isTouchOnButton || touchZone?.kind === 'resizer') ? !isTouchOnButton : resolverOf(touchZone)(gesture, modifiers) !== null,
    pageScroll: options.pageScroll === true,
  }));

  // Keyboard

  const moveFocus = (to: TableMoveTarget, extend: boolean, cells: boolean) => {
    const { bodyHeightCssPx, columns, headerHeightCssPx, rowCount, viewport: { rowHeight, top } } = commands.getLayout();
    if (columns.length === 0) return;
    const firstVisible = Math.min(rowCount - 1, Math.ceil(top - 1e-6));
    const before = table.getFocus();
    const start = before ?? { columnId: columns[0]!.columnId, position: firstVisible };
    const column = Math.max(0, columns.findIndex(({ columnId }) => columnId === start.columnId));
    // In the overview a line stands for many rows.
    const step = Math.max(1, Math.floor(1 / rowHeight));
    const page = Math.max(1, Math.floor(bodyHeightCssPx / rowHeight) - 1);
    const isInHeader = start.position < 0;
    let { position } = start;
    let nextColumn = column;
    if (to === 'left') nextColumn -= 1;
    else if (to === 'right') nextColumn += 1;
    else if (to === 'first-column') nextColumn = 0;
    else if (to === 'last-column') nextColumn = columns.length - 1;
    else if (to === 'first-row') position = 0;
    else if (to === 'last-row') position = rowCount - 1;
    // The first arrow key only shows where the focus is.
    else if (before === null) position = firstVisible;
    else if (to === 'down') position = isInHeader ? firstVisible : position + step;
    else if (to === 'page-down') position = isInHeader ? firstVisible : position + page;
    else if (to === 'page-up') position = Math.max(0, position - page);
    else position = position === 0 && headerHeightCssPx > 0 && !extend ? -1 : isInHeader ? -1 : Math.max(0, position - step);
    if (position >= 0) position = Math.min(rowCount - 1, position);
    const { columnId } = columns[Math.max(0, Math.min(columns.length - 1, nextColumn))]!;
    if (extend && cells) {
      movedRowFocus = false;
      if (position < 0) table.setFocus({ cellOnly: true, columnId, position }, true);
      else table.markCells(isInHeader ? { columnId, position } : start, { columnId, position }, { extend: true });
      table.revealCell(position, columnId);
      return;
    }
    if (extend && (movedRowFocus || anchorSourceIndex === null)) anchorSourceIndex = commands.getSourceIndex(start.position);
    movedRowFocus = !extend && !start.cellOnly;
    table.setFocus({ cellOnly: !extend && start.cellOnly, columnId, position }, true);
    table.revealCell(position, columnId);
    if (!extend) return;
    const anchor = anchorSourceIndex === null ? -1 : commands.getRowPosition(anchorSourceIndex);
    if (anchor >= 0 && position >= 0) table.selectPositions(Math.min(anchor, position), Math.max(anchor, position) + 1, 'replace');
  };

  /** Returns false when the key means nothing at the moment, so that the page can use it. */
  const runKey = (action: ResolvedGestureAction, gesture: string, event: NormalizedKeyEvent): boolean => {
    const focus = table.getFocus();
    const isInHeader = focus !== null && focus.position < 0 && focus.columnId !== null;
    switch (action.action) {
      case 'clear':
        if (drag !== null) cancelDrag();
        else if (!commands.clearCellSelection()) commands.clearSelection();
        return true;
      case 'copy':
        void commands.copySelection();
        return true;
      case 'event':
        commands.emitGesture(createGestureEvent(gesture, 'commit', focus?.columnId ?? null, event));
        return false;
      case 'move':
        moveFocus(action.to as TableMoveTarget, action.extend === true, action.target === 'cells');
        return true;
      case 'reorder': {
        if (!isInHeader) return false;
        const { columnLayout } = commands.getStateSnapshot();
        const start = columnLayout.findIndex(({ id }) => id === focus.columnId);
        const by = action.by as number;
        // Hidden columns and the ones on the other side of the pinned edge are no step.
        const others = columnLayout.flatMap(({ hidden, pinned }, index) =>
          !hidden && !!pinned === !!columnLayout[start]?.pinned && (index - start) * by > 0 ? [index] : []);
        const index = by > 0 ? others[Math.min(by, others.length) - 1] : others.at(Math.max(by, -others.length));
        if (index !== undefined) commands.moveColumn({ columnId: focus.columnId!, index });
        table.revealCell(-1, focus.columnId!);
        return true;
      }
      case 'resize': {
        if (!isInHeader) return false;
        const width = commands.getLayout().columns.find(({ columnId }) => columnId === focus.columnId)?.widthCssPx ?? 0;
        commands.setColumnWidth({ columnId: focus.columnId!, width: width + (action.by as number) });
        return true;
      }
      case 'select':
        if (!focus || focus.position < 0) return false;
        selectRow(focus.position, action);
        return true;
      case 'select-all':
        commands.selectAll();
        return true;
      case 'sort':
        if (isInHeader) sortBy(focus.columnId!, event.modifiers.shiftKey, 'keyboard');
        return isInHeader;
      case 'toggle': {
        if (isInHeader) sortBy(focus.columnId!, event.modifiers.shiftKey, 'keyboard');
        else if (focus) selectRow(focus.position, { kind: 'toggle' });
        return focus !== null;
      }
      case 'undo':
        commands.requestViewportUndo('keyboard');
        return true;
      default:
        return false;
    }
  };
  input.on('key', (event) => {
    // Fields and buttons in the header keep their keys.
    if (event.type !== 'keydown' || event.defaultPrevented || event.originalEvent.target !== hostElement) return;
    hostElement.removeAttribute('data-pointer-focus');
    const pressed = rowGestures.key(event, true);
    if (pressed === null || (event.repeat && pressed.action.action !== 'move' && pressed.action.action !== 'resize')) return;
    commitMove();
    if (runKey(pressed.action, pressed.gesture, event)) consumeNativeInteraction(event.originalEvent);
  });
  input.on('blur', () => {
    hostElement.removeAttribute('data-pointer-focus');
    table.setFocus(table.getFocus(), false);
    if (!keepHover) hideHover();
  });
  // The focused cell appears as soon as the keyboard reaches the table.
  input.on('focus', () => {
    const focus = table.getFocus();
    if (focus !== null && hostElement.matches(':focus-visible')) table.setFocus(focus, true);
  });

  // What happens outside of the host

  if (window) {
    const endDrag = (event: PointerEvent) => {
      if (drag === null || isTouchEvent(event)) return;
      dispatchPointer({ ...normalizePointerEvent(hostElement, event, event.type as 'pointercancel' | 'pointerup'), pointerId: drag.pointerId }, null);
    };
    disposables.add(addEventListenerDisposable(window, 'pointerup', endDrag));
    disposables.add(addEventListenerDisposable(window, 'pointercancel', endDrag));
    disposables.add(addEventListenerDisposable(window, 'pointermove', (event) => {
      if (drag === null || isTouchEvent(event) || hostElement.contains(event.target as Node | null)) return;
      dispatchPointer(withHeldShiftModifier(normalizePointerEvent(hostElement, event, 'pointermove'), shiftHeld), null);
    }));
    const trackShift = (event: KeyboardEvent) => {
      const isDown = event.type === 'keydown';
      if (event.key !== 'Shift' || shiftHeld === isDown) return;
      shiftHeld = isDown;
      // The row below a resting pointer appears and disappears with the key.
      if (lastPointer === null || drag !== null) return;
      const resting = { ...lastPointer, modifiers: { ...lastPointer.modifiers, shiftKey: isDown } };
      if (rowGestures('move', resting.modifiers)?.action !== 'event') dispatchPointer(resting, getZone(resting.originalEvent));
    };
    disposables.add(addEventListenerDisposable(window, 'keydown', trackShift));
    disposables.add(addEventListenerDisposable(window, 'keyup', trackShift));
    disposables.add(addEventListenerDisposable(window, 'blur', () => { shiftHeld = false; }));
  }
  return disposables;
}
