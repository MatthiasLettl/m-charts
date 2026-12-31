import {
  addEventListenerDisposable, createDomInputAdapter, createLatestRafScheduler, DisposableStack, normalizeKeyEvent, normalizePointerEvent,
  snapshotBrushModifiers, type BrushCssPoint, type BrushPhase, type InputModifiers, type NormalizedKeyEvent, type NormalizedPointerEvent,
  type NormalizedWheelEvent,
} from '../../plot-engine/core/index.js';
import {
  capturePointer, changesPlot, consumeNativeInteraction, createClickTracker, createGestureEvent, createGestureResolver, isEditableTarget,
  isInteractivePointerTarget, isTouchEvent, MOUSE_CLICKS, MOUSE_DRAGS, reportsClick, withHeldShiftModifier, XY_GESTURES,
  type GestureMap, type ResolvedGestureAction,
} from '../../plot-engine/core/gestures.js';
import { createTouchGestures, type TouchPinch } from '../../plot-engine/core/touch.js';
import type { XySelectionKind } from '../../xy-plot/core/types.js';
import { MAP_PLOT_ID } from '../core/lookup.js';
import type { MapMeasurementReference, ResolvedMapViewport } from '../core/types.js';
import { createMapMeasurement, getMapInternals } from './createMapEngine.js';
import type { MapBrushEvent } from './mapEvents.js';
import type { MapBinding, MapPlotInstance } from './types.js';

export type MapDragAction =
  /** `brush` only reports the rectangle with the brush events. */
  | 'brush' | 'measure' | 'pan'
  /** Sideways turns the map, up and down tilts it. */
  | 'rotate'
  | 'select' | 'zoom'
  /** The shape follows the mode of the plot and the lasso key by default. */
  | { readonly action: 'select'; readonly kind?: XySelectionKind; readonly shape?: 'auto' | 'lasso' | 'rectangle' };
/** `zoom` doubles the scale at the pointer. */
export type MapPressAction = 'clear' | 'inspect' | 'marker' | 'undo' | 'zoom';
/** `adjust` changes the size of points and lines. */
export type MapWheelAction = 'adjust' | 'pan' | 'zoom';
/**
 * `zoom` also moves and turns the map with the fingers, `pan` only moves it and
 * `rotate` turns it and tilts it when both fingers move up or down.
 */
export type MapPinchAction = 'pan' | 'rotate' | 'zoom';
/** `lasso` selects with a lasso while the key is held. `north` turns the map back and lays it flat. */
export type MapKeyAction = 'clear' | 'lasso' | 'north' | 'undo';
export type MapGestureMap = GestureMap<MapDragAction, MapPressAction, MapWheelAction, MapPinchAction, MapKeyAction>;
/**
 * `charts` has the gestures of the other charts: a drag zooms into a rectangle
 * and the wheel changes the size. `maps` has the ones of usual maps: a drag
 * moves the map and the wheel zooms.
 */
export type MapGesturePreset = 'charts' | 'maps';

export interface DefaultMapBindingsOptions {
  /**
   * Select without blocking the page, see `selectLassoAsync`. The
   * `selectionchange` event then arrives after the gesture has ended. If the
   * selection is dropped before that, a `brushcancel` event follows.
   */
  asyncSelection?: boolean;
  /**
   * What each mouse, keyboard and touch gesture does, on top of the preset.
   * `'event'` only emits the `gesture` event, `false` turns a gesture off.
   */
  gestures?: MapGestureMap;
  /** Element that receives pointer, touch and keyboard input. Defaults to the chart's host. */
  inputElement?: HTMLElement;
  /**
   * Vertical swipes over the map scroll the page. One finger then drags
   * sideways or after a hold. Default false: the map takes every swipe.
   */
  pageScroll?: boolean;
  /** Default `charts`. */
  preset?: MapGesturePreset;
  /** Prevents the browser's context menu over the chart. */
  suppressContextMenu?: boolean;
}

const CHART_GESTURES: Readonly<Record<string, unknown>> = {
  ...XY_GESTURES,
  // A map has one scale for both directions.
  'alt+shift+drag': 'zoom',
  'alt+wheel': 'zoom',
  'ctrl+drag': 'rotate',
  'ctrl+wheel': 'zoom',
  'double-click': 'marker',
  'key:n': 'north',
  'shift+wheel': 'zoom',
};

/** The defaults of each preset, for example to list them. */
export const MAP_GESTURES: Readonly<Record<MapGesturePreset, Readonly<Record<string, unknown>>>> = {
  charts: CHART_GESTURES,
  maps: {
    ...CHART_GESTURES,
    'alt+shift+drag': false,
    'alt+wheel': 'adjust',
    'ctrl+wheel': 'adjust',
    'double-click': 'zoom',
    drag: 'pan',
    'middle-drag': 'rotate',
    move: 'inspect',
    'shift+double-click': 'marker',
    'shift+drag': 'zoom',
    'shift+wheel': 'adjust',
    'touch-double-tap': 'zoom',
    'touch-drag': 'pan',
    wheel: 'zoom',
  },
};

const NO_MODIFIERS: InputModifiers = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
const PAN_MIN_MOVE_CSS_PX = 3;
const ZOOM_ANIMATION_MS = 300;
const WHEEL_COMMIT_MS = 80;
const WHEEL_LINE_CSS_PX = 16;
/** Fingers never move exactly straight, so a small turn is not one. */
const MIN_ROTATION_DEGREES = 12;
const PINCH_PITCH_DEGREES_PER_PX = 0.4;

interface DragBase {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
}

type MapDrag = DragBase & (
  | { readonly kind: 'event'; readonly gesture: string }
  | { readonly kind: 'measure'; readonly reference: MapMeasurementReference }
  /** A press that is a click so far. `startDrag` follows once it moves. */
  | { readonly kind: 'press'; readonly startDrag?: () => MapDrag | null }
  | { readonly kind: 'pan' | 'rotate'; readonly startViewport: ResolvedMapViewport; hasMoved: boolean }
  | BrushDrag
);

interface BrushDrag extends DragBase {
  readonly action: 'brush' | 'select' | 'zoom';
  readonly kind: 'brush';
  readonly points: BrushCssPoint[];
  readonly selectionKind: XySelectionKind;
  readonly shape: 'lasso' | 'rectangle';
}

/** Gestures for the mouse, the keyboard and touch screens. */
export function createDefaultMapBindings(options: DefaultMapBindingsOptions = {}): MapBinding {
  return { attach: (plot) => attachMapBindings(plot, options) };
}

function attachMapBindings(plot: MapPlotInstance, options: DefaultMapBindingsOptions): DisposableStack {
  const { canvas, commands, hostElement, overlayElement } = plot;
  const disposables = new DisposableStack();
  const inputTarget = options.inputElement ?? hostElement;
  const window = hostElement.ownerDocument.defaultView;
  const { preset = 'charts' } = options;
  if (MAP_GESTURES[preset] === undefined) throw new TypeError(`Unknown gesture preset "${String(preset)}".`);
  const gestures = createGestureResolver(MAP_GESTURES[preset], options.gestures);
  const clicks = createClickTracker();
  const lifetime = new AbortController();
  disposables.defer(() => lifetime.abort());

  // Without bindings the pointer belongs to the basemap.
  const previousPointerEvents = canvas.style.pointerEvents;
  canvas.style.pointerEvents = 'auto';
  canvas.style.touchAction = 'var(--m-charts-touch-action, none)';
  disposables.defer(() => {
    canvas.style.pointerEvents = previousPointerEvents;
    canvas.style.touchAction = '';
    canvas.style.cursor = '';
  });
  const showCursor = () => {
    const { cursor } = commands.getStateSnapshot();
    canvas.style.cursor = cursor === 'default' ? '' : cursor;
  };
  disposables.defer(plot.on('cursorchange', showCursor));
  showCursor();

  let drag: MapDrag | null = null;
  let lastPointer: NormalizedPointerEvent | null = null;
  let lassoHeld = false;
  let lassoKeyCode: string | null = null;
  let ctrlHeld = false;
  let shiftHeld = false;
  let pressedByTouch = false;
  // A click or tap that shows a row keeps it until a gesture does something else.
  let keepHover = false;

  /** Controls of the basemap and of the application share the host. */
  const isOnMap = (event: Event): boolean => {
    const target = event.target as Node | null;
    if (isInteractivePointerTarget(target)) return false;
    return options.inputElement !== undefined || target === canvas || target === hostElement || overlayElement.contains(target);
  };
  const isInside = ({ x, y }: { readonly x: number; readonly y: number }) => {
    const { heightCssPx, widthCssPx } = commands.getLayout();
    return x >= 0 && y >= 0 && x <= widthCssPx && y <= heightCssPx;
  };
  const getViewport = () => commands.getStateSnapshot().viewport;

  const hoverScheduler = createLatestRafScheduler<NormalizedPointerEvent>((event) => {
    if (drag !== null || gestures('move', event.modifiers)?.action !== 'inspect') return;
    commands.hoverAtPoint({ pointerCssX: event.host.x, pointerCssY: event.host.y, source: 'shift-hover' });
  });
  disposables.add(hoverScheduler);
  const hideHover = () => {
    keepHover = false;
    hoverScheduler.cancel();
    if (commands.getStateSnapshot().hoverSourceIndex !== null) commands.clearHover('pointer');
  };
  const releaseHover = () => {
    if (keepHover) hideHover();
  };

  // Wheel

  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingWheel: NormalizedWheelEvent | null = null;
  const applyWheel = (event: NormalizedWheelEvent, action: ResolvedGestureAction) => {
    pendingWheel = null;
    const { x, y } = event.host;
    if (action.action === 'zoom') {
      commands.zoomAtPointer({ deltaMode: event.deltaMode, deltaY: getWheelDelta(event), phase: 'preview', pointerCssX: x, pointerCssY: y });
      return;
    }
    const factor = event.deltaMode === 0 ? 1 : event.deltaMode === 1 ? WHEEL_LINE_CSS_PX : commands.getLayout().heightCssPx;
    commands.moveViewport({
      from: { x, y }, phase: 'preview', reason: 'drag', to: { x: x - event.deltaX * factor, y: y - event.deltaY * factor },
    });
  };
  const resolveWheel = (event: NormalizedWheelEvent) => {
    const action = gestures('wheel', event.modifiers);
    // Browsers report two fingers on a touchpad as a held Ctrl key. They always zoom if the wheel does.
    if (!event.modifiers.ctrlKey || ctrlHeld || !changesPlot(action) || action.action === 'zoom') return action;
    const plain = gestures('wheel', { ...event.modifiers, ctrlKey: false });
    return plain?.action === 'zoom' ? plain : action;
  };
  const wheelScheduler = createLatestRafScheduler<{ readonly action: ResolvedGestureAction; readonly event: NormalizedWheelEvent }>(
    ({ action, event }) => applyWheel(event, action),
  );
  disposables.add(wheelScheduler);
  disposables.defer(() => clearTimeout(wheelTimer));

  // Drags

  const emitBrush = (brush: BrushDrag, phase: BrushPhase, event: NormalizedPointerEvent) => {
    const cssGeometry = brush.shape === 'lasso'
      ? { points: [...brush.points], shape: 'lasso' as const }
      : { rect: getRect(brush, event), shape: 'rectangle' as const };
    commands.emitBrushEvent(createBrushEvent(plot, {
      cssGeometry,
      defaultAction: brush.action === 'brush' ? 'none' : brush.action,
      modifiers: snapshotBrushModifiers(event.modifiers),
      phase,
      ...(brush.action === 'select' && { selectionKind: brush.selectionKind }),
    }));
  };
  const getRect = ({ x, y }: DragBase, { host }: NormalizedPointerEvent) => {
    const { heightCssPx, widthCssPx } = commands.getLayout();
    const left = Math.max(0, Math.min(x, host.x));
    const top = Math.max(0, Math.min(y, host.y));
    return {
      heightCssPx: Math.max(0, Math.min(heightCssPx, Math.max(y, host.y)) - top),
      widthCssPx: Math.max(0, Math.min(widthCssPx, Math.max(x, host.x)) - left),
      xCssPx: left,
      yCssPx: top,
    };
  };
  const showBrush = (brush: BrushDrag, event: NormalizedPointerEvent) => {
    const isSelection = brush.action === 'select';
    const base = { id: 'map-brush', plotId: MAP_PLOT_ID, ...(isSelection && { selectionKind: brush.selectionKind }) };
    commands.setOverlays([brush.shape === 'lasso'
      ? { ...base, kind: 'lasso', points: [...brush.points] }
      : { ...base, kind: isSelection ? 'rectangle-selection' : 'rectangle-zoom', rect: getRect(brush, event) }]);
  };
  const hideBrush = (brush: BrushDrag) => commands.clearOverlays(
    brush.shape === 'lasso' ? 'lasso' : brush.action === 'select' ? 'rectangle-selection' : 'rectangle-zoom',
  );

  /** A row near the pointer, or the place below it. */
  const getMeasured = ({ host: { x, y } }: NormalizedPointerEvent): MapMeasurementReference | null => {
    const hover = commands.hoverAtPoint({ pointerCssX: x, pointerCssY: y, source: 'measure' });
    if (hover !== null) return { point: hover.point, x: hover.point.x, y: hover.point.y };
    return commands.unproject(x, y);
  };

  /** Starts what `action` does with a drag. Null when nothing can be dragged here. */
  const startDrag = (event: NormalizedPointerEvent, gesture: string, action: ResolvedGestureAction | null): MapDrag | null => {
    const { host: { x, y }, pointerId } = event;
    if (action === null || !isInside(event.host)) return null;
    const base = { pointerId, x, y };
    const take = () => {
      consumeNativeInteraction(event.originalEvent);
      capturePointer(event.originalEvent, pointerId);
    };
    switch (action.action) {
      case 'measure': {
        const reference = getMeasured(event);
        if (reference === null) return null;
        take();
        commands.setMeasurement(createMapMeasurement(reference, reference), event.host);
        return { ...base, kind: 'measure', reference };
      }
      case 'pan':
      case 'rotate':
        take();
        commands.setCursorState(action.action === 'pan' ? 'grab' : 'move', 'pointer');
        return { ...base, hasMoved: false, kind: action.action, startViewport: getViewport() };
      case 'brush':
      case 'select':
      case 'zoom': {
        take();
        const { shape = 'auto' } = action;
        const isLasso = action.action === 'select' && (shape === 'lasso' ||
          (shape === 'auto' && (lassoHeld || commands.getStateSnapshot().mode === 'lasso')));
        const brush: BrushDrag = {
          ...base, action: action.action, kind: 'brush', points: [{ xCssPx: x, yCssPx: y }],
          selectionKind: (action.kind as XySelectionKind | undefined) ?? 'replace', shape: isLasso ? 'lasso' : 'rectangle',
        };
        commands.setCursorState('crosshair', 'pointer');
        showBrush(brush, event);
        emitBrush(brush, 'start', event);
        return brush;
      }
      default:
        take();
        commands.emitGesture(createGestureEvent(gesture, 'start', MAP_PLOT_ID, event, { startPoint: { xCssPx: x, yCssPx: y } }));
        return { ...base, gesture, kind: 'event' };
    }
  };

  const finishBrush = (brush: BrushDrag, event: NormalizedPointerEvent) => {
    hideBrush(brush);
    commands.setCursorState('default', 'pointer');
    const { action, points, selectionKind: kind, shape } = brush;
    const rect = getRect(brush, event);
    const isEmpty = shape === 'lasso' ? points.length < 3 : action === 'select' && !(rect.widthCssPx >= 2 && rect.heightCssPx >= 2);
    if (event.type === 'pointercancel' || isEmpty) {
      if (event.type !== 'pointercancel' && shape === 'lasso' && kind === 'replace') commands.clearSelection('replace');
      emitBrush(brush, 'cancel', event);
      return;
    }
    emitBrush(brush, 'commit', event);
    if (action === 'zoom') {
      commands.zoomToRectangle({
        currentPointerCssX: event.host.x, currentPointerCssY: event.host.y, durationMs: ZOOM_ANIMATION_MS,
        startPointerCssX: brush.x, startPointerCssY: brush.y,
      });
    } else if (action === 'select') {
      const isLasso = shape === 'lasso';
      if (options.asyncSelection !== true) {
        if (isLasso) commands.selectLasso({ kind, pixelPoints: points });
        else commands.selectRectangle({ kind, rect });
        return;
      }
      const { signal } = lifetime;
      const pending = isLasso
        ? commands.selectLassoAsync({ kind, pixelPoints: points, signal })
        : commands.selectRectangleAsync({ kind, rect, signal });
      void pending.then((selection) => {
        // Nothing was selected, so a preview of the gesture must end as well.
        if (selection === null) emitBrush(brush, 'cancel', event);
      });
    }
  };

  const updateDrag = (current: MapDrag, event: NormalizedPointerEvent): MapDrag | null => {
    const isMove = event.type === 'pointermove';
    if (current.kind === 'press') return isMove ? current : null;
    consumeNativeInteraction(event.originalEvent);
    const { x, y } = event.host;
    switch (current.kind) {
      case 'event': {
        const phase = isMove ? 'preview' : event.type === 'pointerup' ? 'commit' : 'cancel';
        commands.emitGesture(createGestureEvent(current.gesture, phase, MAP_PLOT_ID, event, {
          startPoint: { xCssPx: current.x, yCssPx: current.y },
        }));
        break;
      }
      case 'measure': {
        const place = isMove ? getMeasured(event) : null;
        // Next to the globe the last place stays.
        if (!isMove) commands.setMeasurement(null);
        else if (place !== null) commands.setMeasurement(createMapMeasurement(current.reference, place), event.host);
        break;
      }
      case 'brush':
        if (!isMove) {
          finishBrush(current, event);
          break;
        }
        if (current.shape === 'lasso') {
          const last = current.points.at(-1)!;
          if (Math.hypot(x - last.xCssPx, y - last.yCssPx) < 2) return current;
          current.points.push({ xCssPx: x, yCssPx: y });
        }
        showBrush(current, event);
        emitBrush(current, 'preview', event);
        break;
      default: {
        if (isMove) {
          if (!current.hasMoved && Math.hypot(x - current.x, y - current.y) <= PAN_MIN_MOVE_CSS_PX) return current;
          current.hasMoved = true;
          const request = {
            currentPointerCssX: x, currentPointerCssY: y, startPointerCssX: current.x, startPointerCssY: current.y,
            startViewport: current.startViewport,
          };
          if (current.kind === 'pan') commands.panFromDrag(request);
          else commands.rotateFromDrag(request);
          break;
        }
        // A second finger or the browser ends the drag where it is, like a pinch.
        if (current.hasMoved) commands.setViewport(getViewport(), current.kind === 'pan' ? 'drag' : 'rotate', 'commit');
        commands.setCursorState('default', 'pointer');
      }
    }
    return isMove ? current : null;
  };

  const runPress = (gesture: string, action: ResolvedGestureAction | null, event: NormalizedPointerEvent) => {
    const { x: pointerCssX, y: pointerCssY } = event.host;
    if (changesPlot(action) && action.action !== 'inspect') releaseHover();
    switch (action?.action) {
      case 'clear':
        commands.clearSelection();
        commands.clearPointMarkers();
        break;
      case 'event':
        commands.emitGesture(createGestureEvent(gesture, 'commit', MAP_PLOT_ID, event));
        break;
      case 'inspect':
        commands.hoverAtPoint({ pointerCssX, pointerCssY, source: 'shift-hover' });
        keepHover = true;
        break;
      case 'marker': {
        const hover = commands.hoverAtPoint({ pointerCssX, pointerCssY, source: 'shift-hover' });
        if (hover !== null) commands.togglePointMarker({ sourceIndex: hover.point.sourceIndex });
        commands.clearHover('binding');
        break;
      }
      case 'undo':
        commands.requestViewportUndo('pointer');
        break;
      case 'zoom': {
        const { width, height } = { height: commands.getLayout().heightCssPx / 2, width: commands.getLayout().widthCssPx / 2 };
        // Half of the size around the pointer, which keeps the place below it.
        commands.zoomToRectangle({
          currentPointerCssX: pointerCssX / 2 + width, currentPointerCssY: pointerCssY / 2 + height, durationMs: ZOOM_ANIMATION_MS,
          startPointerCssX: pointerCssX / 2, startPointerCssY: pointerCssY / 2,
        });
      }
    }
  };

  // Mouse

  const dispatchPointer = (event: NormalizedPointerEvent) => {
    const click = clicks.take(event);
    if (click !== null) {
      // The press did not move, so its drag never happened.
      if (drag !== null) updateDrag(drag, { ...event, type: 'pointercancel' });
      drag = null;
      consumeNativeInteraction(event.originalEvent);
      runPress(click.gesture, click.action, event);
      return;
    }
    if (drag !== null && !clicks.isPending() && drag.kind !== 'event' && (drag.kind !== 'press' || drag.startDrag !== undefined)) {
      releaseHover();
    }
    if (drag?.kind === 'press' && drag.startDrag !== undefined && event.type === 'pointermove' && !clicks.isPending()) drag = drag.startDrag();
    if (event.type === 'pointerdown') {
      press(event);
      return;
    }
    if (drag !== null) {
      if (event.pointerId !== drag.pointerId) return;
      const { kind } = drag;
      drag = updateDrag(drag, event);
      if (drag === null && kind === 'measure' && gestures('move', event.modifiers)?.action !== 'inspect') hideHover();
      return;
    }
    if (event.type !== 'pointermove') return;
    const action = gestures('move', event.modifiers);
    if (action?.action === 'inspect') {
      keepHover = false;
      hoverScheduler.schedule(event);
    } else if (action?.action === 'event') {
      commands.emitGesture(createGestureEvent('move', 'commit', isInside(event.host) ? MAP_PLOT_ID : null, event));
    } else if (!keepHover) hideHover();
  };
  const press = (event: NormalizedPointerEvent) => {
    if (drag !== null || !isInside(event.host)) return;
    const gesture = MOUSE_DRAGS[event.button];
    const action = gesture === undefined ? null : gestures(gesture, event.modifiers);
    if (changesPlot(action) && !reportsClick(gestures, event)) releaseHover();
    if (!keepHover && action?.action !== 'measure' && action?.action !== 'event') hideHover();
    const start = () => startDrag(event, gesture!, action);
    // Measuring shows the row below the press. Pinned details stay if it turns out to be a click.
    if (action?.action === 'measure' && keepHover) drag = { kind: 'press', pointerId: event.pointerId, startDrag: start, ...event.host };
    else if (action !== null) drag = start();
    const clickGesture = MOUSE_CLICKS[event.button];
    const clickAction = clickGesture === undefined ? null : gestures(clickGesture, event.modifiers);
    if (clickAction !== null) {
      clicks.press(event, clickGesture!, clickAction);
      drag ??= { kind: 'press', pointerId: event.pointerId, ...event.host };
    }
    if (drag?.kind === 'press') {
      consumeNativeInteraction(event.originalEvent);
      capturePointer(event.originalEvent, event.pointerId);
    }
  };

  const input = createDomInputAdapter(inputTarget, { coordinateTarget: hostElement, suppressContextMenu: options.suppressContextMenu });
  disposables.add(input);
  input.on('pointer', (event) => {
    if (event.type === 'pointerdown') pressedByTouch = event.pointerType === 'touch';
    if (event.pointerType === 'touch') return;
    if (drag === null && !isOnMap(event.originalEvent)) {
      if (event.type === 'pointermove' && !keepHover) hideHover();
      return;
    }
    const pointer = withHeldShiftModifier(event, shiftHeld);
    if (pointer.type === 'pointermove') lastPointer = pointer;
    dispatchPointer(pointer);
  });
  input.on('wheel', (event) => {
    if (!isOnMap(event.originalEvent) || !isInside(event.host)) return;
    const action = resolveWheel(event);
    if (action === null) return;
    if (action.action === 'event') {
      commands.emitGesture(createGestureEvent('wheel', 'commit', MAP_PLOT_ID, event, {
        delta: { mode: event.deltaMode, x: event.deltaX, y: event.deltaY },
      }));
      return;
    }
    releaseHover();
    consumeNativeInteraction(event.originalEvent);
    if (action.action === 'adjust') {
      const delta = getWheelDelta(event);
      if (delta !== 0) commands.requestSizeAdjust({ delta: delta < 0 ? 1 : -1, source: 'wheel' });
      return;
    }
    if (drag !== null) return;
    pendingWheel = pendingWheel === null ? event : {
      ...event,
      deltaX: pendingWheel.deltaX + event.deltaX,
      deltaY: pendingWheel.deltaY + event.deltaY,
      deltaZ: pendingWheel.deltaZ + event.deltaZ,
    };
    wheelScheduler.schedule({ action, event: pendingWheel });
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      wheelScheduler.cancel();
      if (pendingWheel !== null) applyWheel(pendingWheel, action);
      commands.setViewport(getViewport(), action.action === 'pan' ? 'drag' : 'wheel', 'commit');
    }, WHEEL_COMMIT_MS);
  });
  disposables.add(addEventListenerDisposable(inputTarget, 'dblclick', (event) => {
    // Browsers add a double click to a double tap.
    if (drag !== null || pressedByTouch || event.button !== 0 || !isOnMap(event)) return;
    const action = gestures('double-click', event);
    if (action === null) return;
    consumeNativeInteraction(event);
    runPress('double-click', action, normalizePointerEvent(hostElement, event, 'pointermove'));
  }));
  disposables.add(addEventListenerDisposable(inputTarget, 'pointerleave', (event) => {
    if (drag !== null || isTouchEvent(event)) return;
    lastPointer = null;
    if (!keepHover) hideHover();
  }));

  // Touch

  let pinchAction: ResolvedGestureAction | null = null;
  let pinchViewport = getViewport();
  let ignoredRotation: number | null = null;
  const pinch = (phase: 'commit' | 'preview' | 'start', touch: TouchPinch, event: NormalizedPointerEvent) => {
    const { center, moved, rotation, scale, startCenter } = touch;
    if (phase === 'start') {
      // The action stays when a held key is released.
      pinchAction = gestures('touch-pinch', event.modifiers);
      pinchViewport = getViewport();
      ignoredRotation = null;
      if (changesPlot(pinchAction)) hideHover();
    }
    if (pinchAction === null) return;
    if (pinchAction.action === 'event') {
      commands.emitGesture(createGestureEvent('touch-pinch', phase, MAP_PLOT_ID, { ...event, host: center }, {
        scale, startPoint: { xCssPx: startCenter.x, yCssPx: startCenter.y },
      }));
      return;
    }
    if (phase === 'start' || !moved) return;
    if (ignoredRotation === null && Math.abs(rotation) >= MIN_ROTATION_DEGREES) ignoredRotation = Math.sign(rotation) * MIN_ROTATION_DEGREES;
    const bearingDelta = pinchAction.action === 'pan' || ignoredRotation === null ? 0 : ignoredRotation - rotation;
    commands.moveViewport({
      bearingDelta,
      from: startCenter,
      phase,
      reason: 'drag',
      startViewport: pinchViewport,
      ...(pinchAction.action === 'rotate'
        ? { pitchDelta: (startCenter.y - center.y) * PINCH_PITCH_DEGREES_PER_PX }
        : { to: center, ...(pinchAction.action === 'zoom' && { zoomDelta: Math.log2(scale) }) }),
    });
  };
  disposables.add(createTouchGestures(inputTarget, {
    begin: (event) => isOnMap(event.originalEvent) && isInside(event.host) ? 'plot' : null,
    drag(event) {
      if (drag !== null) drag = updateDrag(drag, event);
    },
    dragStart(gesture, event) {
      const action = gestures(gesture, event.modifiers);
      if (changesPlot(action)) hideHover();
      drag = startDrag(event, gesture, action);
    },
    pinch,
    tap(gesture, event) {
      runPress(gesture, gestures(gesture, event.modifiers), event);
    },
  }, {
    coordinateTarget: hostElement,
    isOn: (gesture, modifiers = NO_MODIFIERS) => gestures(gesture, modifiers) !== null,
    pageScroll: options.pageScroll === true,
  }));

  // Keys and what happens outside of the host

  const isLassoKey = (event: NormalizedKeyEvent) => {
    // The key ends the lasso, also when its modifiers were released before.
    if (event.type === 'keyup') return event.code === lassoKeyCode;
    if (gestures.key(event)?.action.action !== 'lasso') return false;
    lassoKeyCode = event.code;
    return true;
  };
  input.on('key', (event) => {
    if (event.type !== 'keydown' || event.repeat || event.defaultPrevented) return;
    const pressed = gestures.key(event, true);
    switch (pressed?.action.action) {
      case 'clear':
        commands.clearSelection();
        commands.clearPointMarkers();
        break;
      case 'event':
        commands.emitGesture(createGestureEvent(pressed!.gesture, 'commit', null, event));
        return;
      case 'north':
        commands.setViewport({ ...getViewport(), bearing: 0, pitch: 0 }, 'rotate', 'commit', { durationMs: ZOOM_ANIMATION_MS });
        break;
      case 'undo':
        commands.requestViewportUndo('keyboard');
        break;
      default:
        return;
    }
    consumeNativeInteraction(event.originalEvent);
  });
  input.on('blur', () => {
    if (!keepHover) hideHover();
  });
  if (window) {
    const endDrag = (event: MouseEvent | PointerEvent) => {
      if (drag === null || isTouchEvent(event)) return;
      const end = normalizePointerEvent(hostElement, event, event.type === 'pointercancel' ? 'pointercancel' : 'pointerup');
      dispatchPointer(withHeldShiftModifier({ ...end, pointerId: drag.pointerId }, shiftHeld));
    };
    disposables.add(addEventListenerDisposable(window, 'pointerup', endDrag));
    disposables.add(addEventListenerDisposable(window, 'pointercancel', endDrag));
    disposables.add(addEventListenerDisposable(window, 'mouseup', endDrag));
    disposables.add(addEventListenerDisposable(window, 'pointermove', (event) => {
      if (drag === null || isTouchEvent(event) || inputTarget.contains(event.target as Node | null)) return;
      dispatchPointer(withHeldShiftModifier(normalizePointerEvent(hostElement, event, 'pointermove'), shiftHeld));
    }));
    const trackKey = (event: KeyboardEvent) => {
      const isDown = event.type === 'keydown';
      if (event.key === 'Control') ctrlHeld = isDown;
      if (isLassoKey(normalizeKeyEvent(event)) && !(isDown && isEditableTarget(event.target))) {
        lassoHeld = isDown;
        if (isDown && lastPointer !== null) event.preventDefault();
      }
      if (event.key !== 'Shift' || shiftHeld === isDown) return;
      shiftHeld = isDown;
      // The row below a resting pointer appears and disappears with the key.
      if (lastPointer === null || drag !== null) return;
      const resting = { ...lastPointer, modifiers: { ...lastPointer.modifiers, shiftKey: isDown } };
      // A key is not a move to report.
      if (gestures('move', resting.modifiers)?.action !== 'event') dispatchPointer(resting);
    };
    disposables.add(addEventListenerDisposable(window, 'keydown', trackKey));
    disposables.add(addEventListenerDisposable(window, 'keyup', trackKey));
    // The browser never reports the end of a key that is released in another window.
    disposables.add(addEventListenerDisposable(window, 'blur', () => {
      ctrlHeld = false;
      lassoHeld = false;
      shiftHeld = false;
    }));
  }
  return disposables;
}

/** Shift turns the wheel sideways on some systems. */
function getWheelDelta({ deltaX, deltaY, modifiers }: NormalizedWheelEvent): number {
  return deltaY !== 0 || !modifiers.shiftKey ? deltaY : deltaX;
}

/** Adds the outline on the ground, which linked plots and previews read. */
function createBrushEvent(
  plot: MapPlotInstance, event: Pick<MapBrushEvent, 'cssGeometry' | 'defaultAction' | 'modifiers' | 'phase' | 'selectionKind'>,
): MapBrushEvent {
  const geometry = event.cssGeometry!;
  const isLasso = geometry.shape === 'lasso';
  const corners = geometry.shape === 'rectangle' ? getCorners(geometry.rect) : isLasso ? geometry.points : [];
  const { parameterKey, plotId, points, ranges, xKey, yKey } = getMapInternals(plot).describe(
    { kind: 'screen', points: corners.map(({ xCssPx: x, yCssPx: y }) => ({ x, y })) }, isLasso ? 'lasso' : 'rectangle',
  );
  return {
    ...event, range: { ...ranges, points }, shape: geometry.shape, source: 'pointer', target: { parameterKey, plotId, xParameterKey: xKey, yKey },
  };
}

const getCorners = ({ heightCssPx, widthCssPx, xCssPx: left, yCssPx: top }: {
  readonly heightCssPx: number; readonly widthCssPx: number; readonly xCssPx: number; readonly yCssPx: number;
}): readonly BrushCssPoint[] => [
  { xCssPx: left, yCssPx: top }, { xCssPx: left + widthCssPx, yCssPx: top },
  { xCssPx: left + widthCssPx, yCssPx: top + heightCssPx }, { xCssPx: left, yCssPx: top + heightCssPx },
];
