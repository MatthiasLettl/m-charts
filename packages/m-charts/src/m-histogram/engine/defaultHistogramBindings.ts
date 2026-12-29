import {
  addEventListenerDisposable,
  DisposableStack,
  createDomInputAdapter,
  createLatestRafScheduler,
  normalizePointerEvent,
  normalizeBrushNumericRange,
  snapshotBrushModifiers,
  type BrushCssGeometry,
  type BrushPhase,
  type InputModifiers,
  type NormalizedKeyEvent,
  type NormalizedPointerEvent,
  type NormalizedWheelEvent,
} from '../../plot-engine/core/index.js';
import {
  capturePointer,
  changesPlot,
  consumeNativeInteraction,
  createClickTracker,
  createGestureEvent,
  createGestureResolver,
  eventStartedInsideInputTarget,
  isInteractivePointerTarget,
  isTouchEvent,
  modifiersMatch,
  MOUSE_CLICKS,
  MOUSE_DRAGS,
  moveAxisRange,
  reportsClick,
  isEditableTarget,
  withHeldShiftModifier,
  XY_GESTURES,
  type GestureMap,
  type GestureResolver,
  type PlotGestureEvent,
  type ResolvedGestureAction,
} from '../../plot-engine/core/gestures.js';
import { createTouchGestures, type TouchPinch } from '../../plot-engine/core/touch.js';
import {
  createHistogramMeasurementReference,
  createHistogramRectangleZoomFeedback,
  histogramPixelToAxis,
  type HistogramAxisMode,
  type HistogramPlotRect,
  type HistogramPoint,
  type HistogramRectangleZoomAxisModeStrategy,
  type HistogramSelectionKind,
  type HistogramViewport,
} from '../core/index.js';
import type { HistogramBinding, HistogramPlotInstance } from './types.js';
import { histogramBinSizeForAdjustment } from './histogramState.js';
import type {
  HistogramBrushDefaultAction,
  HistogramBrushEvent,
  HistogramBrushRange,
} from './histogramEvents.js';

export interface DefaultHistogramBindingsOptions {
  /**
   * What each mouse, keyboard and touch gesture does, on top of the defaults.
   * `'event'` only emits the `gesture` event, `false` turns a gesture off.
   */
  gestures?: HistogramGestureMap;
  /** Element that receives pointer, touch and keyboard input. Defaults to the parent of the chart's host. */
  inputElement?: HTMLElement;
  /**
   * Vertical swipes over the plot scroll the page. One finger then drags
   * sideways or after a hold. Default false: the plot takes every swipe.
   */
  pageScroll?: boolean;
  /** Extra modifier and button combinations that draw a rectangle. */
  rectangleBrushGestures?: readonly HistogramRectangleBrushGesture[];
  /** Prevents the browser's context menu over the chart. */
  suppressContextMenu?: boolean;
}

/** `zoom` picks the axis from the direction of the drag unless `axisMode` is set. */
export type HistogramDragAction =
  | 'brush' | 'measure' | 'pan' | 'select' | 'zoom'
  /** `brush` only reports the rectangle with the brush events. */
  | { readonly action: 'brush' | 'zoom'; readonly axisMode?: HistogramAxisMode | 'auto' }
  | { readonly action: 'pan'; readonly axisMode?: HistogramAxisMode }
  /** The shape follows the mode of the plot and the lasso key by default. */
  | { readonly action: 'select'; readonly kind?: HistogramSelectionKind; readonly shape?: 'auto' | 'lasso' | 'rectangle' };
export type HistogramPressAction = 'clear' | 'inspect' | 'undo';
/** `adjust` changes the size of the bins. */
export type HistogramWheelAction =
  | 'adjust' | 'pan' | 'zoom'
  | { readonly action: 'pan' | 'zoom'; readonly axisMode?: HistogramAxisMode };
/** `zoom` also pans with the fingers, `pan` keeps the scale. */
export type HistogramPinchAction = 'pan' | 'zoom' | { readonly action: 'pan' | 'zoom'; readonly axisMode?: HistogramAxisMode };
/** `lasso` selects with a lasso while the key is held. */
export type HistogramKeyAction = 'clear' | 'lasso' | 'undo';
export type HistogramGestureMap = GestureMap<
  HistogramDragAction, HistogramPressAction, HistogramWheelAction, HistogramPinchAction, HistogramKeyAction
>;

export interface HistogramRectangleBrushGesture {
  axisMode?: HistogramAxisMode | 'auto';
  button: 0 | 2;
  defaultAction: Extract<HistogramBrushDefaultAction, 'none' | 'zoom'>;
  modifiers?: Partial<InputModifiers>;
}

type HistogramPointerDrag =
  | EventDrag
  | PanDrag
  /** A press that can only become a click. */
  | { kind: 'press'; pointerId: number }
  | RectangleZoomDrag
  | RectangleSelectionDrag
  | LassoSelectionDrag
  | MeasurementDrag;

/** Reported to the application step by step. */
interface EventDrag {
  gesture: string;
  kind: 'event';
  plotId: string;
  pointerId: number;
  startPoint: NonNullable<PlotGestureEvent['startPoint']>;
}

interface PanDrag {
  axisMode: HistogramAxisMode;
  kind: 'pan';
  pointerId: number;
  startViewport: HistogramViewport;
  subplotId: string;
  updateCount: number;
  x: number;
  y: number;
}

interface RectangleZoomDrag {
  axisMode: HistogramAxisMode;
  axisModeStrategy: HistogramRectangleZoomAxisModeStrategy;
  defaultAction: Extract<HistogramBrushDefaultAction, 'none' | 'zoom'>;
  kind: 'rectangle-zoom';
  modifiers: NormalizedPointerEvent['modifiers'];
  plotRect: HistogramPlotRect;
  pointerId: number;
  startedAt: number;
  x: number;
  y: number;
}

interface RectangleSelectionDrag {
  kind: 'rectangle-selection';
  modifiers: NormalizedPointerEvent['modifiers'];
  plotRect: HistogramPlotRect;
  pointerId: number;
  selectionKind: HistogramSelectionKind;
  x: number;
  y: number;
}

interface LassoSelectionDrag {
  kind: 'lasso';
  modifiers: NormalizedPointerEvent['modifiers'];
  pixelPoints: HistogramPoint[];
  plotRect: HistogramPlotRect;
  pointerId: number;
  selectionKind: HistogramSelectionKind;
}

interface MeasurementDrag {
  kind: 'measurement';
  pointerId: number;
  reference: NonNullable<ReturnType<HistogramPlotInstance['commands']['getBinAtPoint']>>;
}

const PAN_MIN_MOVE_CSS_PX = 3;
const WHEEL_LINE_CSS_PX = 16;
const NO_MODIFIERS: InputModifiers = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

export function createDefaultHistogramBindings(
  options: DefaultHistogramBindingsOptions = {},
): HistogramBinding {
  return {
    attach(plot) {
      const disposables = new DisposableStack();
      const inputTarget = options.inputElement ?? plot.hostElement.parentElement ?? plot.hostElement;
      const input = createDomInputAdapter(inputTarget, {
        coordinateTarget: plot.hostElement,
        suppressContextMenu: options.suppressContextMenu,
      });
      disposables.add(input);

      const gestures = createGestureResolver(XY_GESTURES, options.gestures);
      const clicks = createClickTracker();
      let pointerDrag: HistogramPointerDrag | null = null;
      let pressedByTouch = false;
      let handledKeyDown: Event | null = null;
      let lastPointerEvent: NormalizedPointerEvent | null = null;
      let lassoHeld = false;
      let shiftHeld = false;
      const hoverScheduler = createLatestRafScheduler<NormalizedPointerEvent>((event) => {
        if (gestures('move', event.modifiers)?.action !== 'inspect' || pointerDrag !== null) {
          return;
        }
        const hover = plot.commands.hoverAtPoint({
          pointerCssX: event.host.x,
          pointerCssY: event.host.y,
          source: 'shift-hover',
        });
        if (hover !== null) {
          plot.commands.setCursorState('default', 'pointer');
        }
      });
      disposables.add(hoverScheduler);

      input.on('wheel', (event) => {
        const action = gestures('wheel', event.modifiers);
        if (changesPlot(action)) pointerOptions.releaseHover();
        handleWheel(plot, event, action);
      });
      const hideDetails = () => {
        pointerOptions.keepHover = false;
        clearHover(plot, hoverScheduler);
      };
      const pointerOptions = {
        ...options,
        gestureOf: gestures,
        // A click or tap that shows a bin keeps it until a gesture does something else.
        keepHover: false,
        releaseHover() {
          if (pointerOptions.keepHover) hideDetails();
        },
      };
      const dispatchPointer = (event: NormalizedPointerEvent) => {
        const click = clicks.take(event);
        if (click !== null) {
          // The press did not move, so its drag never happened.
          if (pointerDrag !== null) {
            updatePointerDrag(plot, { ...event, type: 'pointercancel' }, pointerDrag);
            pointerDrag = null;
          }
          consumeNativeInteraction(event.originalEvent);
          if (changesPlot(click.action)) pointerOptions.releaseHover();
          runPressAction(plot, click.gesture, click.action, event);
          if (click.action.action === 'inspect') pointerOptions.keepHover = true;
          return;
        }
        if (pointerDrag !== null && pointerDrag.kind !== 'event' && pointerDrag.kind !== 'press' && !clicks.isPending()) {
          pointerOptions.releaseHover();
        }
        pointerDrag = handlePointer(plot, event, pointerDrag, lassoHeld, hoverScheduler, pointerOptions);
        if (event.type !== 'pointerdown') return;
        const gesture = MOUSE_CLICKS[event.button];
        const action = gesture === undefined ? null : gestures(gesture, event.modifiers);
        if (action === null || plot.commands.getPlotRectAtPoint(event.host.x, event.host.y) === null) return;
        clicks.press(event, gesture!, action);
        if (pointerDrag === null) {
          consumeNativeInteraction(event.originalEvent);
          capturePointer(event.originalEvent, event.pointerId);
          pointerDrag = { kind: 'press', pointerId: event.pointerId };
        }
      };
      disposables.add(
        addEventListenerDisposable(inputTarget, 'dblclick', (event) => {
          // Browsers add a double click to a double tap.
          const action = gestures('double-click', event);
          if (event.button !== 0 || pointerDrag !== null || pressedByTouch || action === null) return;
          consumeNativeInteraction(event);
          if (changesPlot(action)) pointerOptions.releaseHover();
          runPressAction(plot, 'double-click', action, normalizePointerEvent(plot.hostElement, event, 'pointermove'));
          if (action.action === 'inspect') pointerOptions.keepHover = true;
        }),
      );
      const zoomPinch = createPinch(plot);
      // A pinch keeps its action when a held key is released.
      let pinchAction: ResolvedGestureAction | null = null;
      disposables.add(addEventListenerDisposable(inputTarget, 'pointerleave', (event) => {
        // With a held key, the hover ends with the key.
        if (pointerDrag !== null || isTouchEvent(event) || pointerOptions.keepHover || gestures('move', NO_MODIFIERS)?.action !== 'inspect') return;
        clearHover(plot, hoverScheduler);
      }));
      disposables.add(createTouchGestures(inputTarget, {
        begin: (event) => isInteractivePointerTarget(event.originalEvent.target) ||
          plot.commands.getPlotRectAtPoint(event.host.x, event.host.y) === null ? null : 'plot',
        drag(event) {
          if (pointerDrag !== null) dispatchPointer(event);
        },
        dragStart(gesture, event) {
          // A brush on the plain left button also belongs to one finger.
          const brush = gesture === 'touch-drag' && options.gestures?.[gesture] === undefined
            ? resolveBrushAction(event, options.rectangleBrushGestures)
            : null;
          const action = brush ?? gestures(gesture, event.modifiers);
          if (changesPlot(action)) hideDetails();
          pointerDrag = startDrag(plot, event, gesture, action, lassoHeld);
        },
        pinch(phase, pinch, event) {
          if (phase === 'start') {
            pinchAction = gestures('touch-pinch', event.modifiers);
            if (changesPlot(pinchAction)) hideDetails();
          }
          zoomPinch(phase, pinch, event, pinchAction);
        },
        tap(gesture, event) {
          const action = gestures(gesture, event.modifiers);
          if (changesPlot(action) && action.action !== 'inspect') hideDetails();
          runPressAction(plot, gesture, action, event);
          if (action?.action === 'inspect') pointerOptions.keepHover = true;
        },
      }, {
        coordinateTarget: plot.hostElement,
        isOn: (gesture, modifiers = NO_MODIFIERS) => gestures(gesture, modifiers) !== null,
        pageScroll: options.pageScroll === true,
      }));
      let lassoKeyCode: string | null = null;
      // The key ends the lasso, also when its modifiers were released before.
      const isLassoKey = (event: NormalizedKeyEvent) => {
        if (event.type === 'keyup') return event.code === lassoKeyCode;
        if (gestures.key(event)?.action.action !== 'lasso') return false;
        lassoKeyCode = event.code;
        return true;
      };
      input.on('pointer', (event) => {
        if (event.type === 'pointerdown') pressedByTouch = event.pointerType === 'touch';
        if (event.pointerType === 'touch') return;
        const normalizedEvent = withHeldShiftModifier(event, shiftHeld);
        if (normalizedEvent.type === 'pointermove') {
          lastPointerEvent = normalizedEvent;
          if (pointerDrag === null && gestures('move', normalizedEvent.modifiers)?.action === 'event') {
            const plotId = plot.commands.getPlotRectAtPoint(event.host.x, event.host.y)?.id ?? null;
            plot.commands.emitGesture(createGestureEvent('move', 'commit', plotId, normalizedEvent));
          }
        }
        dispatchPointer(normalizedEvent);
      });
      input.on('key', (event) => {
        if (isLassoKey(event)) {
          lassoHeld =
            event.type === 'keydown' &&
            !isEditableTarget(event.originalEvent.target);
        }
        if (event.type === 'keydown') handledKeyDown = event.originalEvent;
        handleKey(plot, event, gestures, hoverScheduler, pointerOptions.keepHover);
      });
      input.on('blur', () => {
        clearTransientInspection(plot, hoverScheduler, pointerOptions.keepHover);
      });

      if (typeof globalThis.window !== 'undefined') {
        const handleWindowPointerEnd = (event: PointerEvent | MouseEvent) => {
          if (pointerDrag === null || isTouchEvent(event)) {
            return;
          }
          const normalized = normalizePointerEvent(
            plot.hostElement,
            event,
            event.type === 'pointercancel' ? 'pointercancel' : 'pointerup',
          );
          dispatchPointer({
            ...withHeldShiftModifier(normalized, shiftHeld),
            pointerId: pointerDrag.pointerId,
          });
        };
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'pointerup', handleWindowPointerEnd),
        );
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'pointercancel', handleWindowPointerEnd),
        );
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'mouseup', handleWindowPointerEnd),
        );
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'pointermove', (event) => {
            if (isTouchEvent(event)) return;
            if (pointerDrag !== null) {
              if (eventStartedInsideInputTarget(event, inputTarget)) {
                return;
              }
              const normalized = normalizePointerEvent(plot.hostElement, event, 'pointermove');
              dispatchPointer(withHeldShiftModifier(normalized, shiftHeld));
              return;
            }
            if (!event.shiftKey && !shiftHeld) {
              return;
            }
            const normalized = normalizePointerEvent(plot.hostElement, event, 'pointermove');
            lastPointerEvent = {
              ...normalized,
              modifiers: {
                ...normalized.modifiers,
                shiftKey: true,
              },
            };
            dispatchPointer(lastPointerEvent);
          }),
        );
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'keyup', (event) => {
            const normalized = normalizeWindowKeyEvent(event);
            if (isLassoKey(normalized)) {
              lassoHeld = false;
            }
            if (event.key === 'Shift') {
              shiftHeld = false;
            }
            handleKey(plot, normalized, gestures, hoverScheduler, pointerOptions.keepHover);
          }),
        );
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'keydown', (event) => {
            const normalized = normalizeWindowKeyEvent(event);
            if (isLassoKey(normalized) && !isEditableTarget(event.target)) {
              lassoHeld = true;
              if (isPointerOverPlot(plot, lastPointerEvent)) {
                event.preventDefault();
              }
            }
            if (event.key === 'Shift') {
              shiftHeld = true;
              if (lastPointerEvent !== null && pointerDrag === null) {
                const shiftedEvent = withHeldShiftModifier(lastPointerEvent, true);
                const plotRect = plot.commands.getPlotRectAtPoint(
                  shiftedEvent.host.x,
                  shiftedEvent.host.y,
                );
                plot.commands.setCursorState('default', 'pointer');
                if (plotRect !== null && gestures('move', shiftedEvent.modifiers)?.action === 'inspect') {
                  pointerOptions.keepHover = false;
                  hoverScheduler.schedule(shiftedEvent);
                }
              }
            }
            // Keys pressed inside the plot were handled there. Outside, only the defaults work.
            if (event !== handledKeyDown && gestures.key(normalized)?.own !== true) handleKey(plot, normalized, gestures, hoverScheduler, pointerOptions.keepHover);
          }),
        );
      }

      return disposables;
    },
  };
}

function handleWheel(
  plot: HistogramPlotInstance,
  event: NormalizedWheelEvent,
  action: ResolvedGestureAction | null,
): void {
  const plotRect = plot.commands.getPlotRectAtPoint(event.host.x, event.host.y);
  if (plotRect === null || action === null) {
    return;
  }
  if (action.action === 'event') {
    plot.commands.emitGesture(createGestureEvent('wheel', 'commit', plotRect.id, event, {
      delta: { mode: event.deltaMode, x: event.deltaX, y: event.deltaY },
    }));
    return;
  }

  plot.commands.setActivePlot(plotRect.id, 'pointer');
  const axisMode = action.action === 'adjust' ? null : (action.axisMode as HistogramAxisMode | undefined) ?? 'xy';
  if (action.action === 'pan') {
    consumeNativeInteraction(event.originalEvent);
    const factor = event.deltaMode === 0 ? 1 : event.deltaMode === 1 ? WHEEL_LINE_CSS_PX : plotRect.heightCssPx;
    plot.commands.panFromDrag({
      axisMode: axisMode!,
      currentPointerCssX: -event.deltaX * factor,
      currentPointerCssY: -event.deltaY * factor,
      startPointerCssX: 0,
      startPointerCssY: 0,
      startViewport: plot.commands.getStateSnapshot().viewport,
      subplotId: plotRect.id,
      updateCount: 1,
    });
    plot.commands.setViewport(plot.commands.getStateSnapshot().viewport, 'drag', 'commit');
    return;
  }
  const deltaY = resolveWheelZoomDeltaY(event, axisMode);
  if (deltaY === null) {
    return;
  }

  consumeNativeInteraction(event.originalEvent);
  if (axisMode !== null) {
    plot.commands.zoomAtPointer({
      axisMode,
      deltaMode: event.deltaMode,
      deltaY,
      pointerCssX: event.host.x,
      pointerCssY: event.host.y,
    });
    return;
  }

  const snapshot = plot.commands.getStateSnapshot();
  if (snapshot.aggregation.mode !== 'histogram') {
    return;
  }
  const binSize = histogramBinSizeForAdjustment(snapshot, plotRect.id);
  if (binSize?.mode !== 'continuous') {
    return;
  }
  plot.commands.requestBinSizeAdjust({
    binSize,
    delta: deltaY < 0 ? -1 : 1,
    source: 'wheel',
    subplotId: plotRect.id,
  });
}

function handlePointer(
  plot: HistogramPlotInstance,
  event: NormalizedPointerEvent,
  pointerDrag: HistogramPointerDrag | null,
  lassoHeld: boolean,
  hoverScheduler: ReturnType<typeof createLatestRafScheduler<NormalizedPointerEvent>>,
  options: Pick<DefaultHistogramBindingsOptions, 'rectangleBrushGestures'> & { gestureOf: GestureResolver; keepHover: boolean; releaseHover(): void },
): HistogramPointerDrag | null {
  const dragGesture = MOUSE_DRAGS[event.button];
  if (event.type === 'pointerdown' && dragGesture !== undefined) {
    // Brushes of the application come before the gestures.
    const action = resolveBrushAction(event, options.rectangleBrushGestures) ??
      options.gestureOf(dragGesture, event.modifiers);
    if (changesPlot(action) && !reportsClick(options.gestureOf, event)) options.releaseHover();
    if (action !== null) return startDrag(plot, event, dragGesture, action, lassoHeld);
  }

  if (pointerDrag !== null && event.pointerId === pointerDrag.pointerId) {
    const next = updatePointerDrag(plot, event, pointerDrag);
    if (
      pointerDrag.kind === 'measurement' && event.type === 'pointerup' &&
      event.pointerType !== 'touch' && options.gestureOf('move', event.modifiers)?.action === 'inspect'
    ) {
      plot.commands.hoverAtPoint({
        pointerCssX: event.host.x,
        pointerCssY: event.host.y,
        source: 'shift-hover',
      });
    }
    return next;
  }

  if (event.type !== 'pointermove') {
    return pointerDrag;
  }

  const moveAction = options.gestureOf('move', event.modifiers);
  if (moveAction?.action === 'inspect') {
    options.keepHover = false;
    plot.commands.setCursorState('default', 'pointer');
    hoverScheduler.schedule(event);
    return pointerDrag;
  }

  if (moveAction?.action === 'event') return pointerDrag;
  if (!options.keepHover) {
    hoverScheduler.cancel();
    plot.commands.clearHover('pointer');
  }
  const plotRect = plot.commands.getPlotRectAtPoint(event.host.x, event.host.y);
  if (plotRect === null) {
    plot.commands.setCursorState('default', 'pointer');
    return pointerDrag;
  }
  plot.commands.setActivePlot(plotRect.id, 'pointer');
  plot.commands.setCursorState('default', 'pointer');
  return pointerDrag;
}

/** Starts what `action` does with a drag. Null when nothing can be dragged here. */
function startDrag(
  plot: HistogramPlotInstance,
  event: NormalizedPointerEvent,
  gesture: string,
  action: ResolvedGestureAction | null,
  lassoHeld: boolean,
): HistogramPointerDrag | null {
  const { host: { x, y }, modifiers, pointerId } = event;
  if (action?.action === 'measure') {
    const hit = plot.commands.getBinAtPoint(x, y);
    const reference = hit === null ? null : createHistogramMeasurementReference(hit);
    if (hit === null || reference === null) {
      return null;
    }
    consumeNativeInteraction(event.originalEvent);
    capturePointer(event.originalEvent, pointerId);
    plot.commands.setMeasurement({ current: reference, reference });
    plot.commands.setCursorState('default', 'pointer');
    return { kind: 'measurement', pointerId, reference: hit };
  }

  const plotRect = plot.commands.getPlotRectAtPoint(x, y);
  if (plotRect === null || action === null) {
    return null;
  }
  consumeNativeInteraction(event.originalEvent);
  capturePointer(event.originalEvent, pointerId);
  if (changesPlot(action)) plot.commands.setActivePlot(plotRect.id, 'pointer');

  if (action.action === 'zoom' || action.action === 'brush') {
    const axisMode = action.axisMode as HistogramAxisMode | 'auto' | undefined;
    const drag: RectangleZoomDrag = {
      axisMode: axisMode === undefined || axisMode === 'auto' ? 'xy' : axisMode,
      axisModeStrategy: axisMode === undefined || axisMode === 'auto' ? 'auto' : 'fixed',
      defaultAction: action.action === 'brush' ? 'none' : 'zoom',
      kind: 'rectangle-zoom',
      modifiers,
      plotRect,
      pointerId,
      startedAt: performance.now(),
      x,
      y,
    };
    plot.commands.setCursorState('crosshair', 'pointer');
    updateRectangleZoomOverlay(plot, drag, x, y);
    emitHistogramBrushEvent(plot, drag, 'start', event, drag.defaultAction);
    return drag;
  }

  if (action.action === 'select') {
    plot.commands.setCursorState('crosshair', 'pointer');
    const selectionKind = (action.kind as HistogramSelectionKind | undefined) ?? 'replace';
    const shape = action.shape ?? 'auto';
    if (shape === 'lasso' || (shape === 'auto' && (lassoHeld || shouldUseLasso(plot)))) {
      const drag: LassoSelectionDrag = {
        kind: 'lasso', modifiers, pixelPoints: [{ x, y }], plotRect, pointerId, selectionKind,
      };
      updateLassoOverlay(plot, drag);
      emitHistogramBrushEvent(plot, drag, 'start', event, 'select');
      return drag;
    }
    const drag: RectangleSelectionDrag = {
      kind: 'rectangle-selection', modifiers, plotRect, pointerId, selectionKind, x, y,
    };
    updateRectangleSelectionOverlay(plot, drag, x, y);
    emitHistogramBrushEvent(plot, drag, 'start', event, 'select');
    return drag;
  }

  plot.commands.setCursorState('default', 'pointer');
  if (action.action === 'pan') {
    return {
      axisMode: (action.axisMode as HistogramAxisMode | undefined) ?? 'xy',
      kind: 'pan',
      pointerId,
      startViewport: plot.commands.getStateSnapshot().viewport,
      subplotId: plotRect.id,
      updateCount: 0,
      x,
      y,
    };
  }
  const startPoint = { xCssPx: x, yCssPx: y };
  plot.commands.emitGesture(createGestureEvent(gesture, 'start', plotRect.id, event, { startPoint }));
  return { gesture, kind: 'event', plotId: plotRect.id, pointerId, startPoint };
}

function createPinch(plot: HistogramPlotInstance) {
  let origin: { plotRect: HistogramPlotRect; viewport: HistogramViewport } | null = null;
  return (
    phase: 'start' | 'preview' | 'commit',
    { center, moved, scale, startCenter }: TouchPinch,
    event: NormalizedPointerEvent,
    action: ResolvedGestureAction | null,
  ): void => {
    if (phase === 'start') {
      const plotRect = plot.commands.getPlotRectAtPoint(startCenter.x, startCenter.y);
      origin = plotRect && { plotRect, viewport: plot.commands.getStateSnapshot().viewport };
      if (plotRect !== null && changesPlot(action)) plot.commands.setActivePlot(plotRect.id, 'pointer');
    }
    if (origin === null || action === null) return;
    const { plotRect, viewport } = origin;
    if (action.action === 'event') {
      plot.commands.emitGesture(createGestureEvent('touch-pinch', phase, plotRect.id, { ...event, host: center }, {
        scale, startPoint: { xCssPx: startCenter.x, yCssPx: startCenter.y },
      }));
      return;
    }
    const range = viewport.subplotById[plotRect.id];
    if (phase === 'start' || !moved || range === undefined) return;
    const zoom = action.action === 'zoom' ? scale : 1;
    const axisMode = action.axisMode ?? 'xy';
    plot.commands.setViewport({
      ...viewport,
      subplotById: {
        ...viewport.subplotById,
        [plotRect.id]: {
          ...range,
          x: axisMode === 'y' ? range.x : moveAxisRange(range.x, {
            current: center.x, from: plotRect.xCssPx, scale: zoom, start: startCenter.x,
            to: plotRect.xCssPx + plotRect.widthCssPx,
          }),
          y: axisMode === 'x' ? range.y : moveAxisRange(range.y, {
            current: center.y, from: plotRect.yCssPx + plotRect.heightCssPx, scale: zoom, start: startCenter.y,
            to: plotRect.yCssPx,
          }),
        },
      },
    }, 'drag', phase);
  };
}

function runPressAction(
  plot: HistogramPlotInstance,
  gesture: string,
  action: ResolvedGestureAction | null,
  event: NormalizedPointerEvent,
): void {
  const { x: pointerCssX, y: pointerCssY } = event.host;
  switch (action?.action) {
    case 'clear':
      clearSelection(plot);
      return;
    case 'event':
      plot.commands.emitGesture(createGestureEvent(
        gesture, 'commit', plot.commands.getPlotRectAtPoint(pointerCssX, pointerCssY)?.id ?? null, event,
      ));
      return;
    case 'inspect':
      plot.commands.hoverAtPoint({ pointerCssX, pointerCssY, source: 'shift-hover' });
      return;
    case 'undo':
      plot.commands.requestViewportUndo('pointer');
  }
}

function clearHover(
  plot: HistogramPlotInstance,
  hoverScheduler: ReturnType<typeof createLatestRafScheduler<NormalizedPointerEvent>>,
): void {
  hoverScheduler.cancel();
  plot.commands.clearHover('pointer');
}

function clearSelection(plot: HistogramPlotInstance): void {
  plot.commands.clearOverlays('committed-selection');
  plot.commands.clearSelection();
}

function updatePointerDrag(
  plot: HistogramPlotInstance,
  event: NormalizedPointerEvent,
  drag: HistogramPointerDrag,
): HistogramPointerDrag | null {
  if (drag.kind === 'press') {
    return event.type === 'pointermove' ? drag : null;
  }
  if (drag.kind === 'event') {
    consumeNativeInteraction(event.originalEvent);
    const phase = event.type === 'pointermove' ? 'preview' : event.type === 'pointerup' ? 'commit' : 'cancel';
    plot.commands.emitGesture(createGestureEvent(drag.gesture, phase, drag.plotId, event, { startPoint: drag.startPoint }));
    return phase === 'preview' ? drag : null;
  }
  if (drag.kind === 'rectangle-zoom') {
    if (event.type === 'pointermove') {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      updateRectangleZoomOverlay(plot, drag, event.host.x, event.host.y);
      emitHistogramBrushEvent(plot, drag, 'preview', event, drag.defaultAction);
      return drag;
    }
    plot.commands.clearOverlays('rectangle-zoom');
    if (event.type !== 'pointercancel') {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      const brushEvent = createHistogramBrushEvent(
        plot,
        drag,
        'commit',
        event,
        drag.defaultAction,
      );
      plot.commands.emitBrushEvent(brushEvent);
      if (
        drag.defaultAction === 'none' &&
        brushEvent.cssGeometry?.shape === 'rectangle'
      ) {
        plot.commands.setOverlays([
          {
            binDescriptors: brushEvent.range?.bins,
            id: 'color-rule-brush',
            kind: 'color-rule-brush',
            rect: brushEvent.cssGeometry.rect,
            subplotId: drag.plotRect.id,
          },
        ]);
      }
      if (drag.defaultAction === 'zoom') {
        plot.commands.zoomToRectangle({
          axisMode: drag.axisMode,
          axisModeStrategy: drag.axisModeStrategy,
          currentPointerCssX: event.host.x,
          currentPointerCssY: event.host.y,
          plotRect: drag.plotRect,
          startPointerCssX: drag.x,
          startPointerCssY: drag.y,
          startedAt: drag.startedAt,
        });
      }
      plot.commands.clearOverlays('rectangle-zoom');
    } else {
      emitHistogramBrushEvent(plot, drag, 'cancel', event, drag.defaultAction);
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  if (drag.kind === 'rectangle-selection') {
    if (event.type === 'pointermove') {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      updateRectangleSelectionOverlay(plot, drag, event.host.x, event.host.y);
      emitHistogramBrushEvent(plot, drag, 'preview', event, 'select');
      return drag;
    }
    plot.commands.clearOverlays('rectangle-selection');
    if (event.type !== 'pointercancel') {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      const bounds = rectangleSelectionBounds(drag, event.host.x, event.host.y);
      if (bounds === null) {
        emitHistogramBrushEvent(plot, drag, 'cancel', event, 'select');
        plot.commands.setCursorState('default', 'pointer');
        return null;
      }
      emitHistogramBrushEvent(plot, drag, 'commit', event, 'select');
      const selection = plot.commands.selectRectangle({
        bounds,
        kind: drag.selectionKind,
        subplotId: drag.plotRect.id,
      });
      if ((selection === null || selection.selectedBinCount === 0) && drag.selectionKind === 'replace') {
        plot.commands.clearOverlays('committed-selection');
      }
    } else {
      emitHistogramBrushEvent(plot, drag, 'cancel', event, 'select');
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  if (drag.kind === 'lasso') {
    if (event.type === 'pointermove') {
      const last = drag.pixelPoints.at(-1);
      if (
        last === undefined ||
        Math.hypot(event.host.x - last.x, event.host.y - last.y) >= 2
      ) {
        drag.pixelPoints.push({ x: event.host.x, y: event.host.y });
        updateLassoOverlay(plot, drag);
        drag.modifiers = event.modifiers;
        emitHistogramBrushEvent(plot, drag, 'preview', event, 'select');
      }
      consumeNativeInteraction(event.originalEvent);
      return drag;
    }
    plot.commands.clearOverlays('lasso');
    if (event.type !== 'pointercancel' && drag.pixelPoints.length >= 3) {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      emitHistogramBrushEvent(plot, drag, 'commit', event, 'select');
      const selection = plot.commands.selectLasso({
        kind: drag.selectionKind,
        points: drag.pixelPoints,
        subplotId: drag.plotRect.id,
      });
      if ((selection === null || selection.selectedBinCount === 0) && drag.selectionKind === 'replace') {
        plot.commands.clearOverlays('committed-selection');
      }
    } else {
      if (event.type !== 'pointercancel' && drag.selectionKind === 'replace') plot.commands.clearSelection('replace');
      emitHistogramBrushEvent(plot, drag, 'cancel', event, 'select');
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  if (drag.kind === 'measurement') {
    if (event.type === 'pointermove') {
      consumeNativeInteraction(event.originalEvent);
      const hit = plot.commands.getBinAtPoint(event.host.x, event.host.y);
      plot.commands.setMeasurement({
        current: hit === null ? null : createHistogramMeasurementReference(hit),
        reference: createHistogramMeasurementReference(drag.reference)!,
      });
      plot.commands.setCursorState('default', 'pointer');
      return drag;
    }
    plot.commands.setMeasurement(null);
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  const moved =
    Math.hypot(event.host.x - drag.x, event.host.y - drag.y) > PAN_MIN_MOVE_CSS_PX;
  if (event.type === 'pointermove') {
    plot.commands.setCursorState('default', 'pointer');
    if (!moved) {
      return drag;
    }
    consumeNativeInteraction(event.originalEvent);
    const result = plot.commands.panFromDrag({
      axisMode: drag.axisMode,
      currentPointerCssX: event.host.x,
      currentPointerCssY: event.host.y,
      startPointerCssX: drag.x,
      startPointerCssY: drag.y,
      startViewport: drag.startViewport,
      subplotId: drag.subplotId,
      updateCount: drag.updateCount + 1,
    });
    if (result !== null) {
      drag.updateCount += 1;
    }
    return drag;
  }
  // A second finger or the browser ends a pan where it is, like a pinch.
  if (event.type === 'pointerup' || event.pointerType === 'touch') {
    consumeNativeInteraction(event.originalEvent);
    if (drag.updateCount > 0) {
      plot.commands.setViewport(plot.commands.getStateSnapshot().viewport, 'drag', 'commit');
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }
  if (event.type === 'pointercancel') {
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }
  return drag;
}

function updateRectangleZoomOverlay(
  plot: HistogramPlotInstance,
  drag: RectangleZoomDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
): void {
  const feedback = createRectangleBrushRect(drag, currentPointerCssX, currentPointerCssY);
  if (feedback === null) {
    plot.commands.clearOverlays('rectangle-zoom');
    return;
  }
  plot.commands.setOverlays([
    {
      id: 'rectangle-zoom-preview',
      kind: 'rectangle-zoom',
      rect: feedback,
      subplotId: feedback.subplotId,
    },
  ]);
}

function updateRectangleSelectionOverlay(
  plot: HistogramPlotInstance,
  drag: RectangleSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
): void {
  plot.commands.setOverlays([
    {
      id: 'rectangle-selection-preview',
      kind: 'rectangle-selection',
      rect: cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY),
      subplotId: drag.plotRect.id,
    },
  ]);
}

function updateLassoOverlay(plot: HistogramPlotInstance, drag: LassoSelectionDrag): void {
  plot.commands.setOverlays([
    {
      id: 'lasso-preview',
      kind: 'lasso',
      points: drag.pixelPoints.map((point) => ({
        xCssPx: point.x,
        yCssPx: point.y,
      })),
      subplotId: drag.plotRect.id,
    },
  ]);
}

function cssRectFromDrag(
  drag: RectangleSelectionDrag | RectangleZoomDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
) {
  const xMin = Math.max(drag.plotRect.xCssPx, Math.min(drag.x, currentPointerCssX));
  const xMax = Math.min(
    drag.plotRect.xCssPx + drag.plotRect.widthCssPx,
    Math.max(drag.x, currentPointerCssX),
  );
  const yMin = Math.max(drag.plotRect.yCssPx, Math.min(drag.y, currentPointerCssY));
  const yMax = Math.min(
    drag.plotRect.yCssPx + drag.plotRect.heightCssPx,
    Math.max(drag.y, currentPointerCssY),
  );
  return {
    heightCssPx: Math.max(0, yMax - yMin),
    widthCssPx: Math.max(0, xMax - xMin),
    xCssPx: xMin,
    yCssPx: yMin,
  };
}

function emitHistogramBrushEvent(
  plot: HistogramPlotInstance,
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  phase: BrushPhase,
  event: NormalizedPointerEvent,
  defaultAction: HistogramBrushDefaultAction,
): void {
  plot.commands.emitBrushEvent(
    createHistogramBrushEvent(plot, drag, phase, event, defaultAction),
  );
}

function createHistogramBrushEvent(
  plot: HistogramPlotInstance,
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  phase: BrushPhase,
  event: NormalizedPointerEvent,
  defaultAction: HistogramBrushDefaultAction,
): HistogramBrushEvent {
  const parameterKey = resolveHistogramParameterKey(plot, drag.plotRect.id);
  return {
    cssGeometry: createHistogramBrushCssGeometry(drag, event.host.x, event.host.y),
    defaultAction,
    modifiers: snapshotBrushModifiers(event.modifiers),
    phase,
    range: createHistogramBrushRange(
      plot,
      drag,
      event.host.x,
      event.host.y,
      defaultAction,
    ),
    ...(defaultAction === 'select' && 'selectionKind' in drag ? { selectionKind: drag.selectionKind } : {}),
    shape: drag.kind === 'lasso' ? 'lasso' : 'rectangle',
    source: 'pointer',
    target: {
      parameterKey,
      subplotId: drag.plotRect.id,
    },
  };
}

function createHistogramBrushCssGeometry(
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
): BrushCssGeometry {
  if (drag.kind === 'lasso') {
    return {
      points: drag.pixelPoints.map((point) => ({
        xCssPx: point.x,
        yCssPx: point.y,
      })),
      shape: 'lasso',
    };
  }
  return {
    rect:
      drag.kind === 'rectangle-zoom'
        ? createRectangleBrushRect(drag, currentPointerCssX, currentPointerCssY) ??
          cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY)
        : cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY),
    shape: 'rectangle',
  };
}

function createHistogramBrushRange(
  plot: HistogramPlotInstance,
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
  defaultAction: HistogramBrushDefaultAction,
): HistogramBrushRange | undefined {
  if (drag.kind === 'lasso') {
    const bounds = histogramPointBounds(drag.pixelPoints);
    if (bounds === null) {
      return undefined;
    }
    const range = histogramPixelBoundsToRange(plot, drag.plotRect, {
      maxX: bounds.x.max,
      maxY: bounds.y.max,
      minX: bounds.x.min,
      minY: bounds.y.min,
    });
    return addObservedHistogramBins(plot, drag, range, defaultAction, undefined);
  }
  const bounds = histogramRectangleDragBounds(drag, currentPointerCssX, currentPointerCssY);
  const range = histogramPixelBoundsToRange(plot, drag.plotRect, {
    maxX: bounds.maxX,
    maxY: bounds.maxY,
    minX: bounds.minX,
    minY: bounds.minY,
  });
  return addObservedHistogramBins(plot, drag, range, defaultAction, bounds);
}

function histogramRectangleDragBounds(
  drag: RectangleSelectionDrag | RectangleZoomDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
) {
  const rect =
    drag.kind === 'rectangle-zoom'
      ? createRectangleBrushRect(drag, currentPointerCssX, currentPointerCssY) ??
        cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY)
      : cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY);
  return {
    maxX: rect.xCssPx + rect.widthCssPx,
    maxY: rect.yCssPx + rect.heightCssPx,
    minX: rect.xCssPx,
    minY: rect.yCssPx,
  };
}

function addObservedHistogramBins(
  plot: HistogramPlotInstance,
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  range: HistogramBrushRange | undefined,
  defaultAction: HistogramBrushDefaultAction,
  bounds:
    | {
        maxX: number;
        maxY: number;
        minX: number;
        minY: number;
      }
    | undefined,
): HistogramBrushRange | undefined {
  if (range === undefined || defaultAction !== 'none') {
    return range;
  }
  const query =
    drag.kind === 'lasso'
      ? plot.commands.queryBinsInLasso({
          points: drag.pixelPoints,
          subplotId: drag.plotRect.id,
        })
      : bounds === undefined
        ? null
        : plot.commands.queryBinsInRectangle({
            bounds,
            subplotId: drag.plotRect.id,
          });
  const bins = query?.binDescriptors ?? [];
  return {
    ...range,
    bins,
  };
}

function histogramPixelBoundsToRange(
  plot: HistogramPlotInstance,
  plotRect: HistogramPlotRect,
  bounds: { maxX: number; maxY: number; minX: number; minY: number },
): HistogramBrushRange | undefined {
  const subplotViewport = plot.commands.getStateSnapshot().viewport.subplotById[plotRect.id];
  if (subplotViewport === undefined) {
    return undefined;
  }
  const x = normalizeBrushNumericRange({
    max: histogramPixelToAxis(
      bounds.maxX,
      subplotViewport.x,
      plotRect.xCssPx,
      plotRect.xCssPx + plotRect.widthCssPx,
    ),
    min: histogramPixelToAxis(
      bounds.minX,
      subplotViewport.x,
      plotRect.xCssPx,
      plotRect.xCssPx + plotRect.widthCssPx,
    ),
  });
  const y = normalizeBrushNumericRange({
    max: histogramPixelToAxis(
      bounds.minY,
      subplotViewport.y,
      plotRect.yCssPx + plotRect.heightCssPx,
      plotRect.yCssPx,
    ),
    min: histogramPixelToAxis(
      bounds.maxY,
      subplotViewport.y,
      plotRect.yCssPx + plotRect.heightCssPx,
      plotRect.yCssPx,
    ),
  });
  return {
    value: x,
    x,
    y,
  };
}

function histogramPointBounds(
  points: readonly HistogramPoint[],
): { x: { max: number; min: number }; y: { max: number; min: number } } | null {
  if (points.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }
  return {
    x: { max: maxX, min: minX },
    y: { max: maxY, min: minY },
  };
}

function resolveHistogramParameterKey(
  plot: HistogramPlotInstance,
  subplotId: string,
): string {
  const subplot = plot.commands
    .getStateSnapshot()
    .aggregation.subplots.find((candidate) => candidate.subplotId === subplotId);
  return subplot?.parameterKey ?? subplotId;
}

function rectangleSelectionBounds(
  drag: RectangleSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
) {
  const rect = cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY);
  // A straight drag along the axis has no height and still means its bars.
  if (rect.widthCssPx < 4 && rect.heightCssPx < 4) {
    return null;
  }
  return {
    maxX: rect.xCssPx + rect.widthCssPx,
    maxY: rect.yCssPx + rect.heightCssPx,
    minX: rect.xCssPx,
    minY: rect.yCssPx,
  };
}

function shouldUseLasso(plot: HistogramPlotInstance): boolean {
  const snapshot = plot.commands.getStateSnapshot() as { readonly mode?: string };
  return snapshot.mode === 'lasso';
}

function handleKey(
  plot: HistogramPlotInstance,
  event: NormalizedKeyEvent,
  gestures: GestureResolver,
  hoverScheduler?: ReturnType<typeof createLatestRafScheduler<NormalizedPointerEvent>>,
  keepHover = false,
): void {
  if (event.type === 'keyup' && event.key === 'Shift') {
    clearTransientInspection(plot, hoverScheduler, keepHover);
    return;
  }
  if (event.type !== 'keydown' || event.repeat || event.defaultPrevented) {
    return;
  }
  const pressed = gestures.key(event);
  switch (pressed?.action.action) {
    case 'clear':
      consumeNativeInteraction(event.originalEvent);
      clearSelection(plot);
      return;
    case 'event':
      plot.commands.emitGesture(createGestureEvent(pressed!.gesture, 'commit', null, event));
      return;
    case 'undo':
      consumeNativeInteraction(event.originalEvent);
      plot.commands.requestViewportUndo('keyboard');
  }
}

function isPointerOverPlot(
  plot: HistogramPlotInstance,
  event: NormalizedPointerEvent | null,
): boolean {
  return event !== null && plot.commands.getPlotRectAtPoint(event.host.x, event.host.y) !== null;
}

function clearTransientInspection(
  plot: HistogramPlotInstance,
  hoverScheduler?: ReturnType<typeof createLatestRafScheduler<NormalizedPointerEvent>>,
  keepHover = false,
): void {
  hoverScheduler?.cancel();
  if (!keepHover) plot.commands.clearHover('binding');
  plot.commands.setMeasurement(null);
  plot.commands.setCursorState('default', 'binding');
}

function resolveWheelZoomDeltaY(
  event: Pick<NormalizedWheelEvent, 'deltaX' | 'deltaY' | 'modifiers'>,
  axisMode: HistogramAxisMode | null,
): number | null {
  if (Number.isFinite(event.deltaY) && event.deltaY !== 0) {
    return event.deltaY;
  }
  if (
    axisMode === 'y' &&
    event.modifiers.shiftKey &&
    Number.isFinite(event.deltaX) &&
    event.deltaX !== 0
  ) {
    return event.deltaX;
  }
  return null;
}

function resolveBrushAction(
  event: NormalizedPointerEvent,
  gestures: readonly HistogramRectangleBrushGesture[] | undefined,
): ResolvedGestureAction | null {
  const gesture = gestures?.find(
    ({ button, modifiers }) => button === event.button && modifiersMatch(event.modifiers, modifiers),
  );
  return gesture === undefined ? null : {
    action: gesture.defaultAction === 'none' ? 'brush' : 'zoom',
    axisMode: gesture.axisMode,
  };
}

function createRectangleBrushRect(
  drag: RectangleZoomDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
) {
  return createHistogramRectangleZoomFeedback({
    axisMode: drag.axisMode,
    axisModeStrategy: drag.axisModeStrategy,
    currentPointerCssX,
    currentPointerCssY,
    plotRect: drag.plotRect,
    startPointerCssX: drag.x,
    startPointerCssY: drag.y,
  });
}

function normalizeWindowKeyEvent(event: KeyboardEvent): NormalizedKeyEvent {
  return {
    code: event.code,
    defaultPrevented: event.defaultPrevented,
    key: event.key,
    modifiers: {
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    },
    originalEvent: event,
    repeat: event.repeat,
    timeStamp: event.timeStamp,
    type: event.type === 'keyup' ? 'keyup' : 'keydown',
  };
}
