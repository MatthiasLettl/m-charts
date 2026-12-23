import {
  addEventListenerDisposable,
  DisposableStack,
  createDomInputAdapter,
  createLatestRafScheduler,
  normalizeKeyEvent,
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
  shouldIgnoreSpaceShortcutTarget,
  withHeldShiftModifier,
  XY_GESTURES,
  type GestureMap,
  type GestureResolver,
  type PlotGestureEvent,
  type ResolvedGestureAction,
} from '../../plot-engine/core/gestures.js';
import { createTouchGestures, type TouchPinch } from '../../plot-engine/core/touch.js';
import {
  createFastScatterRectangleZoomFeedback,
  createFastScatterMeasurementReferenceFromHover,
  pixelToAxis,
  type FastScatterAxisMode,
  type FastScatterEasterEggPlaybackOptions,
  type FastScatterPlotRect,
  type FastScatterRectangleZoomAxisModeStrategy,
  type FastScatterSelectionEvent,
  type FastScatterSelectionKind,
  type FastScatterSelectionPoint,
  type FastScatterViewport,
} from '../core/index.js';
import type { FastScatterBinding, FastScatterPlotInstance } from './types.js';
import type {
  FastScatterBrushDefaultAction,
  FastScatterBrushEvent,
  FastScatterBrushRange,
} from './scatterEvents.js';

export interface DefaultScatterBindingsOptions {
  /**
   * Select without blocking the page, see `selectLassoAsync`. The
   * `selectionchange` event then arrives after the gesture has ended. If the
   * selection is dropped before that, a `brushcancel` event follows.
   */
  asyncSelection?: boolean;
  easterEgg?: false | ScatterEasterEggBindingOptions;
  /**
   * What each mouse, keyboard and touch gesture does, on top of the defaults.
   * `'event'` only emits the `gesture` event, `false` turns a gesture off.
   */
  gestures?: ScatterGestureMap;
  inputElement?: HTMLElement;
  /**
   * Vertical swipes over the plot scroll the page. One finger then drags
   * sideways or after a hold. Default false: the plot takes every swipe.
   */
  pageScroll?: boolean;
  rectangleBrushGestures?: readonly ScatterRectangleBrushGesture[];
  referenceLineGestures?: false | ScatterReferenceLineGestures;
  suppressContextMenu?: boolean;
}

/** `zoom` picks the axis from the direction of the drag unless `axisMode` is set. */
export type ScatterDragAction =
  | 'brush' | 'measure' | 'pan' | 'select' | 'zoom'
  /** `brush` only reports the rectangle with the brush events. */
  | { readonly action: 'brush' | 'zoom'; readonly axisMode?: FastScatterAxisMode | 'auto' }
  | { readonly action: 'pan'; readonly axisMode?: FastScatterAxisMode }
  /** The shape follows the mode of the plot and the lasso key by default. */
  | { readonly action: 'select'; readonly kind?: FastScatterSelectionKind; readonly shape?: 'auto' | 'lasso' | 'rectangle' };
export type ScatterPressAction = 'clear' | 'inspect' | 'marker' | 'undo';
/** `adjust` changes the point size, or the size of heat map cells. */
export type ScatterWheelAction =
  | 'adjust' | 'pan' | 'zoom'
  | { readonly action: 'pan' | 'zoom'; readonly axisMode?: FastScatterAxisMode };
/** `zoom` also pans with the fingers, `pan` keeps the scale. */
export type ScatterPinchAction = 'pan' | 'zoom' | { readonly action: 'pan' | 'zoom'; readonly axisMode?: FastScatterAxisMode };
/** `lasso` selects with a lasso while the key is held. */
export type ScatterKeyAction = 'clear' | 'lasso' | 'undo';
export type ScatterGestureMap = GestureMap<
  ScatterDragAction, ScatterPressAction, ScatterWheelAction, ScatterPinchAction, ScatterKeyAction
>;

export interface ScatterReferenceLinePointerGesture {
  button: 0 | 1 | 2;
  hitToleranceCssPx?: number;
  modifiers?: Partial<InputModifiers>;
}

export interface ScatterReferenceLineHoverGesture {
  hitToleranceCssPx?: number;
  modifiers?: Partial<InputModifiers>;
}

export interface ScatterReferenceLineGestures {
  /** A double-click gesture. Omit or set to false to disable in-chart creation. */
  create?: false | Omit<ScatterReferenceLinePointerGesture, 'hitToleranceCssPx'>;
  /** Defaults to an unmodified left drag when reference-line gestures are enabled. */
  drag?: false | ScatterReferenceLinePointerGesture;
  /** Controls when hover details are visible; proximity highlighting remains direct. */
  hover?: false | ScatterReferenceLineHoverGesture;
}

export interface ScatterEasterEggBindingOptions extends FastScatterEasterEggPlaybackOptions {
  sequence?: string;
}

export interface ScatterRectangleBrushGesture {
  axisMode?: FastScatterAxisMode | 'auto';
  button: 0 | 2;
  defaultAction: Extract<FastScatterBrushDefaultAction, 'none' | 'zoom'>;
  modifiers?: Partial<InputModifiers>;
}

export function createDefaultScatterBindings(
  options: DefaultScatterBindingsOptions = {},
): FastScatterBinding {
  return {
    attach(plot: FastScatterPlotInstance) {
      const disposables = new DisposableStack();
      const inputTarget = options.inputElement ?? plot.hostElement.parentElement ?? plot.hostElement;
      const input = createDomInputAdapter(inputTarget, {
        coordinateTarget: plot.hostElement,
        suppressContextMenu: options.suppressContextMenu,
      });
      disposables.add(input);
      const gestures = createGestureResolver({ ...XY_GESTURES, 'double-click': 'marker' }, options.gestures);
      const clicks = createClickTracker();
      const easterEggHandledKeyEvents = new WeakSet<KeyboardEvent>();
      let pointerDrag: ScatterPointerDrag | null = null;
      let lastPointerEvent: NormalizedPointerEvent | null = null;
      let easterEggKeyBuffer = '';
      let lassoHeld = false;
      let pressedByTouch = false;
      let shiftHeld = false;
      let wheelCommitTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
      let pendingWheel: NormalizedWheelEvent | null = null;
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
      const wheelScheduler = createLatestRafScheduler<NormalizedWheelEvent>((event) => {
        pendingWheel = null;
        handleWheel(plot, event, gestures('wheel', event.modifiers), 'preview');
      });
      disposables.add(wheelScheduler);
      const referenceLinePreviewScheduler = createLatestRafScheduler<{
        drag: ReferenceLineDrag;
        value: number;
      }>(({ drag, value }) => {
        plot.commands.setReferenceLineValue({
          emit: true,
          id: drag.id,
          phase: 'preview',
          previousValue: drag.startValue,
          source: 'pointer',
          value,
        });
      });
      disposables.add(referenceLinePreviewScheduler);

      input.on('wheel', (event) => {
        const action = gestures('wheel', event.modifiers);
        if (changesPlot(action)) pointerOptions.releaseHover();
        if (action?.action !== 'zoom' && action?.action !== 'pan') {
          handleWheel(plot, event, action);
          return;
        }
        if (plot.commands.getPlotRectAtPoint(event.host.x, event.host.y) === null) return;
        consumeNativeInteraction(event.originalEvent);
        pendingWheel = pendingWheel === null
          ? event
          : {
              ...event,
              deltaX: pendingWheel.deltaX + event.deltaX,
              deltaY: pendingWheel.deltaY + event.deltaY,
              deltaZ: pendingWheel.deltaZ + event.deltaZ,
            };
        wheelScheduler.schedule(pendingWheel);
        if (wheelCommitTimer !== null) globalThis.clearTimeout(wheelCommitTimer);
        wheelCommitTimer = globalThis.setTimeout(() => {
          wheelCommitTimer = null;
          if (pendingWheel !== null) {
            const latest = pendingWheel;
            pendingWheel = null;
            wheelScheduler.cancel();
            handleWheel(plot, latest, gestures('wheel', latest.modifiers), 'preview');
          }
          plot.commands.setViewport(
            plot.commands.getStateSnapshot().viewport,
            action.action === 'pan' ? 'drag' : 'wheel',
            'commit',
          );
        }, 80);
      });
      disposables.defer(() => {
        if (wheelCommitTimer !== null) globalThis.clearTimeout(wheelCommitTimer);
      });
      disposables.add(
        addEventListenerDisposable(inputTarget, 'dblclick', (event) => {
          // Browsers add a double click to a double tap.
          if (pointerDrag !== null || pressedByTouch) {
            return;
          }
          const action = gestures('double-click', event);
          if (changesPlot(action)) pointerOptions.releaseHover();
          handleDoubleClick(plot, event, options, action);
          if (action?.action === 'inspect') {
            pointerOptions.keepHover = true;
            plot.commands.setReferenceLineHover(null);
          }
        }),
      );
      disposables.add(
        addEventListenerDisposable(inputTarget, 'pointerleave', (event) => {
          if (pointerDrag !== null || isTouchEvent(event)) return;
          if (!pointerOptions.keepHover) plot.commands.setReferenceLineHover(null);
          plot.commands.setCursorState('default', 'pointer');
        }),
      );
      const lifetime = new AbortController();
      disposables.defer(() => lifetime.abort());
      const hideDetails = () => {
        pointerOptions.keepHover = false;
        clearHover(plot, hoverScheduler);
        plot.commands.setReferenceLineHover(null);
      };
      const pointerOptions = {
        ...options,
        gestureOf: gestures,
        // A click or tap that shows a point or line keeps it until a gesture does something else.
        keepHover: false,
        releaseHover() {
          if (pointerOptions.keepHover) hideDetails();
        },
        selectionSignal: options.asyncSelection === true ? lifetime.signal : undefined,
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
          if (click.action.action === 'inspect') {
            pointerOptions.keepHover = true;
            plot.commands.setReferenceLineHover(null);
          }
          return;
        }
        if (pointerDrag !== null && pointerDrag.kind !== 'event' && pointerDrag.kind !== 'press' && !clicks.isPending()) {
          pointerOptions.releaseHover();
        }
        if (pointerDrag?.kind === 'press' && pointerDrag.startDrag && event.type === 'pointermove' && !clicks.isPending()) {
          pointerOptions.releaseHover();
          pointerDrag = pointerDrag.startDrag();
        }
        pointerDrag = handlePointer(
          plot,
          event,
          pointerDrag,
          lassoHeld,
          hoverScheduler,
          referenceLinePreviewScheduler,
          pointerOptions,
        );
        if (event.type !== 'pointerdown' || pointerDrag?.kind === 'navigator' || pointerDrag?.kind === 'reference-line') return;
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
      const zoomPinch = createPinch(plot);
      // A pinch keeps its action when a held key is released.
      let pinchAction: ResolvedGestureAction | null = null;
      disposables.add(createTouchGestures(inputTarget, {
        begin(event) {
          if (isInteractivePointerTarget(event.originalEvent.target)) return null;
          const { x, y } = event.host;
          if (startNavigatorDrag(plot, event) !== null || (
            options.referenceLineGestures && options.referenceLineGestures.drag !== false &&
            plot.commands.getReferenceLineAtPoint({
              draggableOnly: true, hitToleranceCssPx: TOUCH_HIT_TOLERANCE_CSS_PX, pointerCssX: x, pointerCssY: y,
            }) !== null
          )) return 'object';
          return plot.commands.getPlotRectAtPoint(x, y) === null ? null : 'plot';
        },
        drag(event) {
          if (pointerDrag !== null) dispatchPointer(event);
        },
        dragStart(gesture, event) {
          if (gesture === 'object') {
            hideDetails();
            dispatchPointer(event);
            return;
          }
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
          if (gesture === 'touch-double-tap' && requestReferenceLine(plot, event, options)) return;
          // Creating lines may be the only use of the double tap.
          const name = gestures(gesture, event.modifiers) === null ? 'touch-tap' : gesture;
          const action = gestures(name, event.modifiers);
          const line = action?.action === 'inspect'
            ? getReferenceLineHoverHit(plot, event, options.referenceLineGestures, TOUCH_HIT_TOLERANCE_CSS_PX)
            : null;
          if (line !== null || (changesPlot(action) && action.action !== 'inspect')) hideDetails();
          if (line === null) {
            if (changesPlot(action)) plot.commands.setReferenceLineHover(null);
            runPressAction(plot, name, action, event);
          } else {
            plot.commands.setReferenceLineHover({
              detailsVisible: true, hit: line.hit, pointerCssX: event.host.x, pointerCssY: event.host.y,
            });
          }
          if (action?.action === 'inspect') pointerOptions.keepHover = true;
        },
      }, {
        coordinateTarget: plot.hostElement,
        isOn: (gesture, modifiers = NO_MODIFIERS) => gestures(gesture, modifiers) !== null ||
          (gesture === 'touch-double-tap' && Boolean(options.referenceLineGestures && options.referenceLineGestures.create)),
        pageScroll: options.pageScroll === true,
      }));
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
            ...normalized,
            pointerId: pointerDrag.pointerId,
            modifiers: {
              ...normalized.modifiers,
              shiftKey: normalized.modifiers.shiftKey || shiftHeld,
            },
          });
        };
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'pointerup', handleWindowPointerEnd),
        );
        disposables.add(
          addEventListenerDisposable(
            globalThis.window,
            'pointercancel',
            handleWindowPointerEnd,
          ),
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
              const normalized = normalizePointerEvent(
                plot.hostElement,
                event,
                'pointermove',
              );
              dispatchPointer({
                ...normalized,
                modifiers: {
                  ...normalized.modifiers,
                  shiftKey: normalized.modifiers.shiftKey || shiftHeld,
                },
              });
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
      }
      let lassoKeyCode: string | null = null;
      // The key ends the lasso, also when its modifiers were released before.
      const isLassoKey = (event: NormalizedKeyEvent) => {
        if (event.type === 'keyup') return event.code === lassoKeyCode;
        if (gestures.key(event)?.action.action !== 'lasso') return false;
        lassoKeyCode = event.code;
        return true;
      };
      input.on('key', (event) => {
        if (isLassoKey(event)) {
          lassoHeld =
            event.type === 'keydown' &&
            !shouldIgnoreSpaceShortcutTarget(event.originalEvent.target);
        }
        if (!easterEggHandledKeyEvents.has(event.originalEvent as KeyboardEvent)) {
          easterEggKeyBuffer = handleEasterEggKey(
            plot,
            event,
            easterEggKeyBuffer,
            options.easterEgg,
          );
        }
        handleKey(plot, event, gestures, hoverScheduler, pointerOptions.keepHover);
      });
      if (typeof globalThis.window !== 'undefined') {
        disposables.add(
          addEventListenerDisposable(
            globalThis.window,
            'keydown',
            (event) => {
              easterEggKeyBuffer = handleEasterEggKey(
                plot,
                normalizeKeyEvent(event),
                easterEggKeyBuffer,
                options.easterEgg,
              );
              easterEggHandledKeyEvents.add(event);
            },
            { capture: true },
          ),
        );
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'keyup', (event) => {
            const normalized = normalizeKeyEvent(event);
            if (isLassoKey(normalized)) {
              lassoHeld = false;
            }
            if (event.key === 'Shift') {
              shiftHeld = false;
              if (!pointerOptions.keepHover) plot.commands.setReferenceLineHover(null);
            }
            handleKey(plot, normalized, gestures, hoverScheduler, pointerOptions.keepHover);
          }),
        );
        disposables.add(
          addEventListenerDisposable(globalThis.window, 'keydown', (event) => {
            if (isLassoKey(normalizeKeyEvent(event)) && !shouldIgnoreSpaceShortcutTarget(event.target)) {
              lassoHeld = true;
              if (isPointerOverPlot(plot, lastPointerEvent)) {
                event.preventDefault();
              }
            }
            if (event.key === 'Shift') {
              shiftHeld = true;
              if (lastPointerEvent !== null && pointerDrag === null) {
                const shiftedEvent = withHeldShiftModifier(lastPointerEvent, true);
                dispatchPointer(shiftedEvent);
              }
            }
            if (!easterEggHandledKeyEvents.has(event)) {
              easterEggKeyBuffer = handleEasterEggKey(
                plot,
                normalizeKeyEvent(event),
                easterEggKeyBuffer,
                options.easterEgg,
              );
            }
          }),
        );
      }
      input.on('blur', () => {
        clearTransientInspection(plot, hoverScheduler, pointerOptions.keepHover);
        if (!pointerOptions.keepHover) plot.commands.setReferenceLineHover(null);
      });

      return disposables;
    },
  };
}

type ScatterPointerDrag =
  | EventDrag
  | PanDrag
  /** A press that is a click so far. `startDrag` follows once it moves. */
  | { kind: 'press'; pointerId: number; startDrag?: () => ScatterPointerDrag | null }
  | RectangleZoomDrag
  | RectangleSelectionDrag
  | LassoSelectionDrag
  | MeasurementDrag
  | NavigatorDrag
  | ReferenceLineDrag;

interface ReferenceLineDrag {
  currentValue: number;
  /** Distance of a finger from the line, so that the line does not jump to it. */
  grabOffsetCssPx: number;
  id: string;
  kind: 'reference-line';
  plotRect: FastScatterPlotRect;
  pointerId: number;
  startValue: number;
}

/** Reported to the application step by step. */
interface EventDrag {
  gesture: string;
  kind: 'event';
  plotId: string;
  pointerId: number;
  startPoint: NonNullable<PlotGestureEvent['startPoint']>;
}

interface PanDrag {
  axisMode: FastScatterAxisMode;
  kind: 'pan';
  plotId: string;
  pointerId: number;
  startViewport: FastScatterViewport;
  updateCount: number;
  x: number;
  y: number;
}

interface RectangleZoomDrag {
  axisMode: FastScatterAxisMode;
  axisModeStrategy: FastScatterRectangleZoomAxisModeStrategy;
  defaultAction: Extract<FastScatterBrushDefaultAction, 'none' | 'zoom'>;
  kind: 'rectangle-zoom';
  modifiers: NormalizedPointerEvent['modifiers'];
  plotRect: FastScatterPlotRect;
  pointerId: number;
  startedAt: number;
  x: number;
  y: number;
}

interface RectangleSelectionDrag {
  kind: 'rectangle-selection';
  modifiers: NormalizedPointerEvent['modifiers'];
  plotRect: FastScatterPlotRect;
  pointerId: number;
  selectionKind: FastScatterSelectionKind;
  x: number;
  y: number;
}

interface LassoSelectionDrag {
  axisPoints: FastScatterSelectionPoint[];
  kind: 'lasso';
  modifiers: NormalizedPointerEvent['modifiers'];
  pixelPoints: { xCssPx: number; yCssPx: number }[];
  plotRect: FastScatterPlotRect;
  pointerId: number;
  selectionKind: FastScatterSelectionKind;
  yKey: string;
}

interface MeasurementDrag {
  kind: 'measurement';
  pointerId: number;
  reference: NonNullable<ReturnType<FastScatterPlotInstance['commands']['hoverAtPoint']>>;
  startedAt: number;
}

interface NavigatorDrag {
  edge: 'max' | 'min' | null;
  kind: 'navigator';
  pointerId: number;
  startPointerCssX: number;
  startWindow: FastScatterViewport['x'];
  updateCount: number;
  widthCssPx: number;
  xCssPx: number;
}

const PAN_MIN_MOVE_CSS_PX = 3;
/** Fingers cover more than a pointer. */
const TOUCH_HIT_TOLERANCE_CSS_PX = 18;
const WHEEL_LINE_CSS_PX = 16;
const NO_MODIFIERS: InputModifiers = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

function handleWheel(
  plot: FastScatterPlotInstance,
  event: NormalizedWheelEvent,
  action: ResolvedGestureAction | null,
  phase: 'preview' | 'commit' = 'commit',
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
  const axisMode = action.action === 'adjust' ? null : (action.axisMode as FastScatterAxisMode | undefined) ?? 'xy';
  const deltaY = resolveWheelZoomDeltaY(event, axisMode);

  if (action.action === 'pan') {
    consumeNativeInteraction(event.originalEvent);
    const factor = event.deltaMode === 0 ? 1 : event.deltaMode === 1 ? WHEEL_LINE_CSS_PX : plotRect.heightCssPx;
    plot.commands.panFromDrag({
      axisMode: axisMode!,
      currentPointerCssX: -event.deltaX * factor,
      currentPointerCssY: -event.deltaY * factor,
      plotId: plotRect.id,
      startPointerCssX: 0,
      startPointerCssY: 0,
      startViewport: plot.commands.getStateSnapshot().viewport,
      updateCount: 1,
    });
    return;
  }

  if (axisMode === null) {
    if (deltaY === null) {
      return;
    }

    consumeNativeInteraction(event.originalEvent);
    if (plot.commands.getStateSnapshot().visualizationMode === 'heatmap') {
      plot.commands.requestHeatmapBinSizeAdjust({
        delta: deltaY < 0 ? -1 : 1,
        source: 'wheel',
      });
      return;
    }

    plot.commands.requestPointSizeAdjust({
      delta: deltaY < 0 ? 1 : -1,
      source: 'wheel',
    });
    return;
  }

  if (deltaY === null) {
    return;
  }

  consumeNativeInteraction(event.originalEvent);
  plot.commands.zoomAtPointer({
    axisMode,
    deltaMode: event.deltaMode,
    deltaX: event.deltaX,
    deltaY,
    pointerCssX: event.host.x,
    pointerCssY: event.host.y,
    phase,
  });
}

function handlePointer(
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent,
  pointerDrag: ScatterPointerDrag | null,
  lassoHeld: boolean,
  hoverScheduler: ReturnType<typeof createLatestRafScheduler<NormalizedPointerEvent>>,
  referenceLinePreviewScheduler: ReturnType<typeof createLatestRafScheduler<{
    drag: ReferenceLineDrag;
    value: number;
  }>>,
  options: Pick<
    DefaultScatterBindingsOptions,
    'rectangleBrushGestures' | 'referenceLineGestures'
  > & { gestureOf: GestureResolver; keepHover: boolean; releaseHover(): void; selectionSignal?: AbortSignal },
): ScatterPointerDrag | null {
  const dragGesture = MOUSE_DRAGS[event.button];
  // Brushes of the application come before the gestures.
  const dragAction = event.type !== 'pointerdown' || dragGesture === undefined
    ? null
    : resolveBrushAction(event, options.rectangleBrushGestures) ??
      options.gestureOf(dragGesture, event.modifiers);
  if (event.type === 'pointerdown') {
    if (changesPlot(dragAction) && !reportsClick(options.gestureOf, event)) options.releaseHover();
    if (!options.keepHover && dragAction?.action !== 'measure' && dragAction?.action !== 'event') {
      clearHover(plot, hoverScheduler);
    }
  }

  if (
    pointerDrag?.kind === 'reference-line' &&
    event.pointerId === pointerDrag.pointerId
  ) {
    return updateReferenceLineDrag(
      plot,
      event,
      pointerDrag,
      referenceLinePreviewScheduler,
    );
  }

  // The left button belongs to the navigator and the reference lines first.
  const start = () => startDrag(plot, event, dragGesture!, dragAction, lassoHeld);
  // Measuring shows the point below the press. Pinned details stay if it turns out to be a click.
  const startMeasurement = (): ScatterPointerDrag | null => {
    if (!options.keepHover) return start();
    if (plot.commands.getPlotRectAtPoint(event.host.x, event.host.y) === null) return null;
    consumeNativeInteraction(event.originalEvent);
    capturePointer(event.originalEvent, event.pointerId);
    return { kind: 'press', pointerId: event.pointerId, startDrag: start };
  };
  if (dragAction?.action === 'measure' && event.button !== 0) return startMeasurement();

  if (event.type === 'pointerdown' && event.button === 0) {
    const navigatorDrag = startNavigatorDrag(plot, event);
    if (navigatorDrag !== null) {
      options.releaseHover();
      consumeNativeInteraction(event.originalEvent);
      capturePointer(event.originalEvent, event.pointerId);
      plot.commands.setCursorState('default', 'pointer');
      return navigatorDrag;
    }
  }

  if (event.type === 'pointerdown') {
    const lineGesture = resolveReferenceLineDragGesture(options.referenceLineGestures);
    if (
      lineGesture !== null &&
      (event.pointerType === 'touch' || (
        event.button === lineGesture.button &&
        modifiersMatch(event.modifiers, lineGesture.modifiers)
      ))
    ) {
      const hit = plot.commands.getReferenceLineAtPoint({
        draggableOnly: true,
        hitToleranceCssPx: event.pointerType === 'touch' ? TOUCH_HIT_TOLERANCE_CSS_PX : lineGesture.hitToleranceCssPx,
        pointerCssX: event.host.x,
        pointerCssY: event.host.y,
      });
      const plotRect = hit === null
        ? null
        : plot.commands.getPlotRectAtPoint(event.host.x, event.host.y);
      if (hit !== null && plotRect !== null) {
        options.releaseHover();
        consumeNativeInteraction(event.originalEvent);
        capturePointer(event.originalEvent, event.pointerId);
        if (plot.commands.getStateSnapshot().hoverSourceIndex !== null) {
          plot.commands.clearHover('pointer');
        }
        plot.commands.setReferenceLineHover(null);
        plot.commands.setActivePlot(hit.plotId, 'pointer');
        plot.commands.setCursorState('col-resize', 'pointer');
        plot.commands.setReferenceLineValue({
          emit: true,
          id: hit.id,
          phase: 'start',
          previousValue: hit.value,
          source: 'pointer',
          value: hit.value,
        });
        return {
          currentValue: hit.value,
          grabOffsetCssPx: event.pointerType === 'touch' ? event.host.x - hit.xCssPx : 0,
          id: hit.id,
          kind: 'reference-line',
          plotRect,
          pointerId: event.pointerId,
          startValue: hit.value,
        };
      }
    }
  }

  if (dragAction !== null) return dragAction.action === 'measure' ? startMeasurement() : start();

  if (pointerDrag !== null && event.pointerId === pointerDrag.pointerId) {
    const next = updatePointerDrag(plot, event, pointerDrag, options.selectionSignal);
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

  const referenceLineHit = getReferenceLineHoverHit(
    plot,
    event,
    options.referenceLineGestures,
  );
  if (referenceLineHit !== null) {
    options.keepHover = false;
    clearHover(plot, hoverScheduler);
    plot.commands.setReferenceLineHover({
      detailsVisible: referenceLineHit.detailsVisible,
      hit: referenceLineHit.hit,
      pointerCssX: event.host.x,
      pointerCssY: event.host.y,
    });
    plot.commands.setActivePlot(referenceLineHit.hit.plotId, 'pointer');
    plot.commands.setCursorState(
      referenceLineHit.hit.line.draggable === true ? 'col-resize' : 'default',
      'pointer',
    );
    return pointerDrag;
  }
  if (!options.keepHover) plot.commands.setReferenceLineHover(null);

  const moveAction = options.gestureOf('move', event.modifiers);
  if (moveAction?.action === 'inspect') {
    if (options.keepHover) plot.commands.setReferenceLineHover(null);
    options.keepHover = false;
    plot.commands.setCursorState('default', 'pointer');
    hoverScheduler.schedule(event);
    return pointerDrag;
  }
  if (moveAction?.action === 'event') {
    // The cursor of a reference line ends with it.
    if (plot.commands.getStateSnapshot().cursor === 'col-resize') plot.commands.setCursorState('default', 'pointer');
    return pointerDrag;
  }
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
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent,
  gesture: string,
  action: ResolvedGestureAction | null,
  lassoHeld: boolean,
): ScatterPointerDrag | null {
  if (action?.action === 'measure') {
    const hover = plot.commands.hoverAtPoint({
      pointerCssX: event.host.x,
      pointerCssY: event.host.y,
      source: 'measure',
    });
    if (hover === null) {
      return null;
    }
    consumeNativeInteraction(event.originalEvent);
    capturePointer(event.originalEvent, event.pointerId);
    const reference = createFastScatterMeasurementReferenceFromHover(hover);
    plot.commands.setMeasurement({
      current: reference,
      reference,
    });
    plot.commands.setCursorState('default', 'pointer');
    return {
      kind: 'measurement',
      pointerId: event.pointerId,
      reference: hover,
      startedAt: performance.now(),
    };
  }

  const plotRect = plot.commands.getPlotRectAtPoint(event.host.x, event.host.y);
  if (plotRect === null || action === null) {
    return null;
  }
  const { host: { x, y }, modifiers, pointerId } = event;
  consumeNativeInteraction(event.originalEvent);
  capturePointer(event.originalEvent, pointerId);
  if (changesPlot(action)) plot.commands.setActivePlot(plotRect.id, 'pointer');

  if (action.action === 'zoom' || action.action === 'brush') {
    const axisMode = action.axisMode as FastScatterAxisMode | 'auto' | undefined;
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
    emitScatterBrushEvent(plot, drag, 'start', event, drag.defaultAction);
    return drag;
  }

  if (action.action === 'select') {
    plot.commands.setCursorState('crosshair', 'pointer');
    const selectionKind = (action.kind as FastScatterSelectionKind | undefined) ?? 'replace';
    const shape = action.shape ?? 'auto';
    if (shape === 'lasso' || (
      shape === 'auto' && (lassoHeld || plot.commands.getStateSnapshot().mode === 'lasso')
    )) {
      const axisPoint = pointCssToAxis(plot, plotRect, x, y);
      if (axisPoint === null) {
        return null;
      }
      const drag: LassoSelectionDrag = {
        axisPoints: [axisPoint],
        kind: 'lasso',
        modifiers,
        pixelPoints: [{ xCssPx: x, yCssPx: y }],
        plotRect,
        pointerId,
        selectionKind,
        yKey: plot.commands.getPlotYKey(plotRect.id) ?? plotRect.id,
      };
      updateLassoOverlay(plot, drag);
      emitScatterBrushEvent(plot, drag, 'start', event, 'select');
      return drag;
    }
    const drag: RectangleSelectionDrag = {
      kind: 'rectangle-selection',
      modifiers,
      plotRect,
      pointerId,
      selectionKind,
      x,
      y,
    };
    updateRectangleSelectionOverlay(plot, drag, x, y);
    emitScatterBrushEvent(plot, drag, 'start', event, 'select');
    return drag;
  }

  plot.commands.setCursorState('default', 'pointer');
  if (action.action === 'pan') {
    return {
      axisMode: (action.axisMode as FastScatterAxisMode | undefined) ?? 'xy',
      kind: 'pan',
      plotId: plotRect.id,
      pointerId,
      startViewport: plot.commands.getStateSnapshot().viewport,
      updateCount: 0,
      x,
      y,
    };
  }
  const startPoint = { xCssPx: x, yCssPx: y };
  plot.commands.emitGesture(createGestureEvent(gesture, 'start', plotRect.id, event, { startPoint }));
  return { gesture, kind: 'event', plotId: plotRect.id, pointerId, startPoint };
}

function createPinch(plot: FastScatterPlotInstance) {
  let origin: { plotRect: FastScatterPlotRect; viewport: FastScatterViewport } | null = null;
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
    if (phase === 'start' || !moved) return;
    const zoom = action.action === 'zoom' ? scale : 1;
    const axisMode = action.axisMode ?? 'xy';
    const yRange = viewport.yByPlot[plotRect.id];
    plot.commands.setViewport({
      x: axisMode === 'y' ? viewport.x : moveAxisRange(viewport.x, {
        current: center.x, from: plotRect.xCssPx, scale: zoom, start: startCenter.x,
        to: plotRect.xCssPx + plotRect.widthCssPx,
      }),
      yByPlot: axisMode === 'x' || yRange === undefined ? viewport.yByPlot : {
        ...viewport.yByPlot,
        [plotRect.id]: moveAxisRange(yRange, {
          current: center.y, from: plotRect.yCssPx + plotRect.heightCssPx, scale: zoom, start: startCenter.y,
          to: plotRect.yCssPx,
        }),
      },
    }, 'drag', phase);
  };
}

function requestReferenceLine(
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent,
  { referenceLineGestures }: Pick<DefaultScatterBindingsOptions, 'referenceLineGestures'>,
): boolean {
  if (!referenceLineGestures || !referenceLineGestures.create) return false;
  const { button, modifiers } = referenceLineGestures.create;
  if (event.button !== button || !modifiersMatch(event.modifiers, modifiers)) return false;
  const request = plot.commands.requestReferenceLineCreate({
    pointerCssX: event.host.x,
    pointerCssY: event.host.y,
    source: 'pointer',
  });
  if (request !== null) consumeNativeInteraction(event.originalEvent);
  return true;
}

function handleDoubleClick(
  plot: FastScatterPlotInstance,
  event: MouseEvent,
  options: Pick<DefaultScatterBindingsOptions, 'referenceLineGestures'>,
  action: ResolvedGestureAction | null,
): void {
  const normalized = normalizePointerEvent(plot.hostElement, event, 'pointermove');
  if (requestReferenceLine(plot, normalized, options) || event.button !== 0) return;
  if (action !== null && action.action !== 'marker') consumeNativeInteraction(event);
  runPressAction(plot, 'double-click', action, normalized);
}

function runPressAction(
  plot: FastScatterPlotInstance,
  gesture: string,
  action: ResolvedGestureAction | null,
  event: NormalizedPointerEvent,
): void {
  const { x: pointerCssX, y: pointerCssY } = event.host;
  const plotRect = plot.commands.getPlotRectAtPoint(pointerCssX, pointerCssY);
  switch (action?.action) {
    case 'clear':
      plot.commands.clearSelection();
      plot.commands.clearPointMarkers();
      return;
    case 'event':
      plot.commands.emitGesture(createGestureEvent(gesture, 'commit', plotRect?.id ?? null, event));
      return;
    case 'inspect':
      plot.commands.hoverAtPoint({ pointerCssX, pointerCssY, source: 'shift-hover' });
      return;
    case 'undo':
      plot.commands.requestViewportUndo('pointer');
      return;
    case 'marker':
  }
  if (
    action?.action !== 'marker' || plotRect === null ||
    (plot.commands.getStateSnapshot().visualizationMode ?? 'points') !== 'points'
  ) return;
  const hover = plot.commands.hoverAtPoint({ pointerCssX, pointerCssY, source: 'shift-hover' });
  if (hover === null || hover.aggregate !== undefined) {
    plot.commands.clearHover('binding');
    return;
  }

  consumeNativeInteraction(event.originalEvent);
  plot.commands.togglePointMarker({ sourceIndex: hover.point.sourceIndex });
  plot.commands.clearHover('binding');
}

function clearHover(
  plot: FastScatterPlotInstance,
  hoverScheduler: ReturnType<typeof createLatestRafScheduler<NormalizedPointerEvent>>,
): void {
  hoverScheduler.cancel();
  if (plot.commands.getStateSnapshot().hoverSourceIndex !== null) {
    plot.commands.clearHover('pointer');
  }
}

function updateReferenceLineDrag(
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent,
  drag: ReferenceLineDrag,
  previewScheduler?: ReturnType<typeof createLatestRafScheduler<{
    drag: ReferenceLineDrag;
    value: number;
  }>>,
): ReferenceLineDrag | null {
  const value = referenceLineValueAtPointer(drag.plotRect, plot, event.host.x - drag.grabOffsetCssPx);
  if (event.type === 'pointermove') {
    consumeNativeInteraction(event.originalEvent);
    drag.currentValue = value;
    previewScheduler?.schedule({ drag, value });
    if (previewScheduler === undefined) {
      plot.commands.setReferenceLineValue({
        emit: true,
        id: drag.id,
        phase: 'preview',
        previousValue: drag.startValue,
        source: 'pointer',
        value,
      });
    }
    return drag;
  }

  previewScheduler?.cancel();
  consumeNativeInteraction(event.originalEvent);
  if (event.type === 'pointercancel') {
    plot.commands.setReferenceLineValue({
      emit: true,
      id: drag.id,
      phase: 'cancel',
      previousValue: drag.startValue,
      source: 'pointer',
      value: drag.startValue,
    });
  } else {
    drag.currentValue = value;
    plot.commands.setReferenceLineValue({
      emit: true,
      id: drag.id,
      phase: 'commit',
      previousValue: drag.startValue,
      source: 'pointer',
      value,
    });
  }
  plot.commands.setCursorState('default', 'pointer');
  return null;
}

function referenceLineValueAtPointer(
  plotRect: FastScatterPlotRect,
  plot: FastScatterPlotInstance,
  pointerCssX: number,
): number {
  const clampedX = Math.max(
    plotRect.xCssPx,
    Math.min(plotRect.xCssPx + plotRect.widthCssPx, pointerCssX),
  );
  return pixelToAxis(
    clampedX,
    plot.commands.getStateSnapshot().viewport.x,
    plotRect.xCssPx,
    plotRect.xCssPx + plotRect.widthCssPx,
  );
}

function updatePointerDrag(
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent,
  drag: ScatterPointerDrag,
  /** Set when selections run in the background. */
  selectionSignal?: AbortSignal,
): ScatterPointerDrag | null {
  if (drag.kind === 'reference-line') {
    return updateReferenceLineDrag(plot, event, drag);
  }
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
      emitScatterBrushEvent(plot, drag, 'preview', event, drag.defaultAction);
      return drag;
    }

    plot.commands.clearOverlays('rectangle-zoom');
    if (event.type !== 'pointercancel') {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      const brushEvent = createScatterBrushEvent(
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
            id: 'color-rule-brush',
            kind: 'color-rule-brush',
            plotId: drag.plotRect.id,
            rect: brushEvent.cssGeometry.rect,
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
      emitScatterBrushEvent(plot, drag, 'cancel', event, drag.defaultAction);
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  if (drag.kind === 'navigator') {
    if (event.type === 'pointermove') {
      consumeNativeInteraction(event.originalEvent);
      drag.updateCount += 1;
      plot.commands.dragNavigator({
        currentPointerCssX: event.host.x - drag.xCssPx,
        edge: drag.edge,
        startPointerCssX: drag.startPointerCssX,
        startWindow: drag.startWindow,
        updateCount: drag.updateCount,
        widthCssPx: drag.widthCssPx,
      });
      plot.commands.setCursorState('default', 'pointer');
      return drag;
    }
    if ((event.type === 'pointerup' || event.pointerType === 'touch') && drag.updateCount > 0) {
      consumeNativeInteraction(event.originalEvent);
      plot.commands.setViewport(plot.commands.getStateSnapshot().viewport, 'navigator', 'commit');
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  if (drag.kind === 'rectangle-selection') {
    if (event.type === 'pointermove') {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      updateRectangleSelectionOverlay(plot, drag, event.host.x, event.host.y);
      emitScatterBrushEvent(plot, drag, 'preview', event, 'select');
      return drag;
    }
    plot.commands.clearOverlays('rectangle-selection');
    if (event.type !== 'pointercancel') {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      const bounds = rectangleSelectionBounds(plot, drag, event.host.x, event.host.y);
      if (bounds === null) {
        emitScatterBrushEvent(plot, drag, 'cancel', event, 'select');
        plot.commands.setCursorState('default', 'pointer');
        return null;
      }
      emitScatterBrushEvent(plot, drag, 'commit', event, 'select');
      const request = { bounds, kind: drag.selectionKind, plotId: drag.plotRect.id };
      if (selectionSignal === undefined) finishSelection(plot, drag, plot.commands.selectRectangle(request));
      else {
        finishAsyncSelection(
          plot, drag, event, plot.commands.selectRectangleAsync({ ...request, signal: selectionSignal }),
        );
      }
    } else {
      emitScatterBrushEvent(plot, drag, 'cancel', event, 'select');
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  if (drag.kind === 'lasso') {
    if (event.type === 'pointermove') {
      const last = drag.pixelPoints.at(-1);
      if (
        last === undefined ||
        Math.hypot(event.host.x - last.xCssPx, event.host.y - last.yCssPx) >= 2
      ) {
        const axisPoint = pointCssToAxis(plot, drag.plotRect, event.host.x, event.host.y);
        if (axisPoint !== null) {
          drag.pixelPoints.push({ xCssPx: event.host.x, yCssPx: event.host.y });
          drag.axisPoints.push(axisPoint);
          updateLassoOverlay(plot, drag);
          drag.modifiers = event.modifiers;
          emitScatterBrushEvent(plot, drag, 'preview', event, 'select');
        }
      }
      consumeNativeInteraction(event.originalEvent);
      return drag;
    }
    plot.commands.clearOverlays('lasso');
    if (event.type !== 'pointercancel' && drag.axisPoints.length >= 3) {
      consumeNativeInteraction(event.originalEvent);
      drag.modifiers = event.modifiers;
      emitScatterBrushEvent(plot, drag, 'commit', event, 'select');
      const request = {
        kind: drag.selectionKind,
        pixelPoints: drag.pixelPoints,
        plotId: drag.plotRect.id,
        points: drag.axisPoints,
        yKey: drag.yKey,
      };
      if (selectionSignal === undefined) finishSelection(plot, drag, plot.commands.selectLasso(request));
      else {
        finishAsyncSelection(
          plot, drag, event, plot.commands.selectLassoAsync({ ...request, signal: selectionSignal }),
        );
      }
    } else {
      if (event.type !== 'pointercancel' && drag.selectionKind === 'replace') plot.commands.clearSelection('replace');
      emitScatterBrushEvent(plot, drag, 'cancel', event, 'select');
    }
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  if (drag.kind === 'measurement') {
    if (event.type === 'pointermove') {
      consumeNativeInteraction(event.originalEvent);
      const hover = plot.commands.hoverAtPoint({
        pointerCssX: event.host.x,
        pointerCssY: event.host.y,
        source: 'measure',
      });
      plot.commands.setMeasurement({
        current: hover === null ? null : createFastScatterMeasurementReferenceFromHover(hover),
        reference: createFastScatterMeasurementReferenceFromHover(drag.reference),
      });
      plot.commands.setCursorState('default', 'pointer');
      return drag;
    }
    plot.commands.setMeasurement(null);
    plot.commands.setCursorState('default', 'pointer');
    return null;
  }

  const moved =
    Math.hypot(event.host.x - drag.x, event.host.y - drag.y) >
    PAN_MIN_MOVE_CSS_PX;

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
      plotId: drag.plotId,
      startPointerCssX: drag.x,
      startPointerCssY: drag.y,
      startViewport: drag.startViewport,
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

function startNavigatorDrag(
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent,
): NavigatorDrag | null {
  const navigatorRect = plot.commands.getNavigatorRect();
  if (
    navigatorRect === null ||
    event.host.x < navigatorRect.xCssPx ||
    event.host.x > navigatorRect.xCssPx + navigatorRect.widthCssPx ||
    event.host.y < navigatorRect.yCssPx ||
    event.host.y > navigatorRect.yCssPx + navigatorRect.heightCssPx
  ) {
    return null;
  }

  const pointerCssX = event.host.x - navigatorRect.xCssPx;
  const windowPixels = plot.commands.getNavigatorWindowPixels(navigatorRect.widthCssPx);
  const windowLeft = windowPixels.leftCssPx;
  const windowRight = windowLeft + windowPixels.widthCssPx;
  const edgeHitSize = Math.max(8, Math.min(event.pointerType === 'touch' ? 28 : 18, windowPixels.widthCssPx * 0.2));
  const leftDistance = Math.abs(pointerCssX - windowLeft);
  const rightDistance = Math.abs(pointerCssX - windowRight);
  const edge =
    leftDistance <= edgeHitSize || rightDistance <= edgeHitSize
      ? leftDistance < rightDistance
        ? 'min'
        : 'max'
      : null;

  return {
    edge,
    kind: 'navigator',
    pointerId: event.pointerId,
    startPointerCssX: pointerCssX,
    startWindow: plot.commands.getStateSnapshot().viewport.x,
    updateCount: 0,
    widthCssPx: navigatorRect.widthCssPx,
    xCssPx: navigatorRect.xCssPx,
  };
}

function cssRectFromDrag(
  drag: RectangleSelectionDrag | RectangleZoomDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
) {
  const xMin = Math.max(
    drag.plotRect.xCssPx,
    Math.min(drag.x, currentPointerCssX),
  );
  const xMax = Math.min(
    drag.plotRect.xCssPx + drag.plotRect.widthCssPx,
    Math.max(drag.x, currentPointerCssX),
  );
  const yMin = Math.max(
    drag.plotRect.yCssPx,
    Math.min(drag.y, currentPointerCssY),
  );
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

function finishSelection(
  plot: FastScatterPlotInstance,
  drag: RectangleSelectionDrag | LassoSelectionDrag,
  selection: FastScatterSelectionEvent | null,
): void {
  if ((selection === null || selection.selectedCount === 0) && drag.selectionKind === 'replace') {
    plot.commands.clearOverlays('committed-selection');
  }
}

function finishAsyncSelection(
  plot: FastScatterPlotInstance,
  drag: RectangleSelectionDrag | LassoSelectionDrag,
  event: NormalizedPointerEvent,
  pending: Promise<FastScatterSelectionEvent | null>,
): void {
  void pending.then((selection) => {
    if (selection !== null) finishSelection(plot, drag, selection);
    // Nothing was selected, so a preview of the gesture must end as well.
    else emitScatterBrushEvent(plot, drag, 'cancel', event, 'select');
  });
}

function emitScatterBrushEvent(
  plot: FastScatterPlotInstance,
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  phase: BrushPhase,
  event: NormalizedPointerEvent,
  defaultAction: FastScatterBrushDefaultAction,
): void {
  plot.commands.emitBrushEvent(
    createScatterBrushEvent(plot, drag, phase, event, defaultAction),
  );
}

function createScatterBrushEvent(
  plot: FastScatterPlotInstance,
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  phase: BrushPhase,
  event: NormalizedPointerEvent,
  defaultAction: FastScatterBrushDefaultAction,
): FastScatterBrushEvent {
  const yKey = plot.commands.getPlotYKey(drag.plotRect.id) ?? drag.plotRect.id;
  const xKey = plot.commands.getPlotXKey();
  const range = createScatterBrushRange(plot, drag, event.host.x, event.host.y);
  const axisMode = drag.kind === 'rectangle-zoom' ? drag.axisMode : 'xy';
  const parameterKey = axisMode === 'x' ? xKey ?? 'x' : yKey;
  return {
    cssGeometry: createScatterBrushCssGeometry(drag, event.host.x, event.host.y),
    defaultAction,
    modifiers: snapshotBrushModifiers(event.modifiers),
    phase,
    range,
    ...(defaultAction === 'select' && 'selectionKind' in drag ? { selectionKind: drag.selectionKind } : {}),
    shape: drag.kind === 'lasso' ? 'lasso' : 'rectangle',
    source: 'pointer',
    target: {
      axisMode,
      parameterKey,
      plotId: drag.plotRect.id,
      xParameterKey: xKey ?? undefined,
      yKey,
    },
  };
}

function createScatterBrushCssGeometry(
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
): BrushCssGeometry {
  if (drag.kind === 'lasso') {
    return {
      points: drag.pixelPoints,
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

function createScatterBrushRange(
  plot: FastScatterPlotInstance,
  drag: RectangleZoomDrag | RectangleSelectionDrag | LassoSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
): FastScatterBrushRange | undefined {
  if (drag.kind === 'lasso') {
    const bounds = axisPointBounds(drag.axisPoints);
    if (bounds === null) {
      return undefined;
    }
    return {
      parameter: normalizeBrushNumericRange(bounds.y),
      points: [...drag.axisPoints],
      x: normalizeBrushNumericRange(bounds.x),
      y: normalizeBrushNumericRange(bounds.y),
    };
  }

  const rect =
    drag.kind === 'rectangle-zoom'
      ? createRectangleBrushRect(drag, currentPointerCssX, currentPointerCssY) ??
        cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY)
      : cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY);
  const viewport = plot.commands.getStateSnapshot().viewport;
  const yRange = viewport.yByPlot[drag.plotRect.id];
  if (yRange === undefined) {
    return undefined;
  }
  const x = normalizeBrushNumericRange({
    max: pixelToAxis(
      rect.xCssPx + rect.widthCssPx,
      viewport.x,
      drag.plotRect.xCssPx,
      drag.plotRect.xCssPx + drag.plotRect.widthCssPx,
    ),
    min: pixelToAxis(
      rect.xCssPx,
      viewport.x,
      drag.plotRect.xCssPx,
      drag.plotRect.xCssPx + drag.plotRect.widthCssPx,
    ),
  });
  const y = normalizeBrushNumericRange({
    max: pixelToAxis(
      rect.yCssPx,
      yRange,
      drag.plotRect.yCssPx + drag.plotRect.heightCssPx,
      drag.plotRect.yCssPx,
    ),
    min: pixelToAxis(
      rect.yCssPx + rect.heightCssPx,
      yRange,
      drag.plotRect.yCssPx + drag.plotRect.heightCssPx,
      drag.plotRect.yCssPx,
    ),
  });
  return {
    parameter: drag.kind === 'rectangle-zoom' && drag.axisMode === 'x' ? x : y,
    x,
    y,
  };
}

function axisPointBounds(
  points: readonly FastScatterSelectionPoint[],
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

function rectangleSelectionBounds(
  plot: FastScatterPlotInstance,
  drag: RectangleSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
) {
  const rect = cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY);
  if (rect.widthCssPx < 4 || rect.heightCssPx < 4) {
    return null;
  }
  const viewport = plot.commands.getStateSnapshot().viewport;
  const yRange = viewport.yByPlot[drag.plotRect.id];
  if (yRange === undefined) {
    return null;
  }
  return {
    x: {
      max: pixelToAxis(
        rect.xCssPx + rect.widthCssPx,
        viewport.x,
        drag.plotRect.xCssPx,
        drag.plotRect.xCssPx + drag.plotRect.widthCssPx,
      ),
      min: pixelToAxis(
        rect.xCssPx,
        viewport.x,
        drag.plotRect.xCssPx,
        drag.plotRect.xCssPx + drag.plotRect.widthCssPx,
      ),
    },
    y: {
      max: pixelToAxis(
        rect.yCssPx,
        yRange,
        drag.plotRect.yCssPx + drag.plotRect.heightCssPx,
        drag.plotRect.yCssPx,
      ),
      min: pixelToAxis(
        rect.yCssPx + rect.heightCssPx,
        yRange,
        drag.plotRect.yCssPx + drag.plotRect.heightCssPx,
        drag.plotRect.yCssPx,
      ),
    },
    yKey: plot.commands.getPlotYKey(drag.plotRect.id) ?? drag.plotRect.id,
  };
}

function pointCssToAxis(
  plot: FastScatterPlotInstance,
  plotRect: FastScatterPlotRect,
  pointerCssX: number,
  pointerCssY: number,
): FastScatterSelectionPoint | null {
  const viewport = plot.commands.getStateSnapshot().viewport;
  const yRange = viewport.yByPlot[plotRect.id];
  if (yRange === undefined) {
    return null;
  }
  return {
    x: pixelToAxis(
      pointerCssX,
      viewport.x,
      plotRect.xCssPx,
      plotRect.xCssPx + plotRect.widthCssPx,
    ),
    y: pixelToAxis(
      pointerCssY,
      yRange,
      plotRect.yCssPx + plotRect.heightCssPx,
      plotRect.yCssPx,
    ),
  };
}

function updateRectangleSelectionOverlay(
  plot: FastScatterPlotInstance,
  drag: RectangleSelectionDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
): void {
  plot.commands.setOverlays([
    {
      id: 'rectangle-selection-preview',
      kind: 'rectangle-selection',
      plotId: drag.plotRect.id,
      rect: cssRectFromDrag(drag, currentPointerCssX, currentPointerCssY),
      selectionKind: drag.selectionKind,
    },
  ]);
}

function updateLassoOverlay(
  plot: FastScatterPlotInstance,
  drag: LassoSelectionDrag,
): void {
  plot.commands.setOverlays([
    {
      id: 'lasso-preview',
      kind: 'lasso',
      plotId: drag.plotRect.id,
      points: [...drag.pixelPoints],
      selectionKind: drag.selectionKind,
    },
  ]);
}

function updateRectangleZoomOverlay(
  plot: FastScatterPlotInstance,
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
      plotId: feedback.plotId,
      rect: feedback,
    },
  ]);
}

function handleKey(
  plot: FastScatterPlotInstance,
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
      plot.commands.clearSelection();
      plot.commands.clearPointMarkers();
      return;
    case 'event':
      plot.commands.emitGesture(createGestureEvent(pressed!.gesture, 'commit', null, event));
      return;
    case 'undo':
      consumeNativeInteraction(event.originalEvent);
      plot.commands.requestViewportUndo('keyboard');
  }
}

function handleEasterEggKey(
  plot: FastScatterPlotInstance,
  event: NormalizedKeyEvent,
  currentBuffer: string,
  options: DefaultScatterBindingsOptions['easterEgg'],
): string {
  if (
    options === undefined ||
    options === false ||
    event.type !== 'keydown' ||
    event.repeat ||
    event.defaultPrevented ||
    hasShortcutModifier(event) ||
    shouldIgnoreSpaceShortcutTarget(event.originalEvent.target)
  ) {
    return currentBuffer;
  }

  const sequence = normalizeEasterEggSequence(
    typeof options === 'object' ? options.sequence : undefined,
  );
  const key = normalizeEasterEggKey(event);
  if (key === null) {
    return currentBuffer;
  }

  const nextBuffer = (currentBuffer + key).slice(-sequence.length);
  if (nextBuffer.length > 0 && sequence.startsWith(nextBuffer)) {
    consumeNativeInteraction(event.originalEvent);
  }
  if (nextBuffer !== sequence) {
    return nextBuffer;
  }

  const playbackOptions =
    typeof options === 'object'
      ? {
          color: options.color,
          enterDurationMs: options.enterDurationMs,
          exitDurationMs: options.exitDurationMs,
          holdDurationMs: options.holdDurationMs,
          pointSizePx: options.pointSizePx,
          staggerMs: options.staggerMs,
          word: options.word,
        }
      : undefined;
  if (plot.commands.playEasterEgg(playbackOptions)) {
    consumeNativeInteraction(event.originalEvent);
  }
  return '';
}

function normalizeEasterEggSequence(sequence: string | undefined): string {
  const normalized = (sequence ?? 'future').toLowerCase().replace(/[^a-z0-9]/g, '');
  return normalized.length === 0 ? 'future' : normalized;
}

function normalizeEasterEggKey(event: NormalizedKeyEvent): string | null {
  if (event.key.length === 1 && /^[a-z0-9]$/i.test(event.key)) {
    return event.key.toLowerCase();
  }
  if (/^Key[A-Z]$/.test(event.code)) {
    return event.code.slice(3).toLowerCase();
  }
  if (/^Digit[0-9]$/.test(event.code)) {
    return event.code.slice(5);
  }
  return null;
}

function hasShortcutModifier(event: NormalizedKeyEvent): boolean {
  return event.modifiers.altKey || event.modifiers.ctrlKey || event.modifiers.metaKey;
}

function isPointerOverPlot(
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent | null,
): boolean {
  return event !== null && plot.commands.getPlotRectAtPoint(event.host.x, event.host.y) !== null;
}

function clearTransientInspection(
  plot: FastScatterPlotInstance,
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
  axisMode: FastScatterAxisMode | null,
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
  gestures: readonly ScatterRectangleBrushGesture[] | undefined,
): ResolvedGestureAction | null {
  const gesture = gestures?.find(
    ({ button, modifiers }) => button === event.button && modifiersMatch(event.modifiers, modifiers),
  );
  return gesture === undefined ? null : {
    action: gesture.defaultAction === 'none' ? 'brush' : 'zoom',
    axisMode: gesture.axisMode,
  };
}

function resolveReferenceLineDragGesture(
  gestures: DefaultScatterBindingsOptions['referenceLineGestures'],
): ScatterReferenceLinePointerGesture | null {
  if (gestures === false) return null;
  if (gestures?.drag === false) return null;
  return gestures === undefined
    ? null
    : gestures.drag ?? { button: 0, hitToleranceCssPx: 6 };
}

function getReferenceLineHoverHit(
  plot: FastScatterPlotInstance,
  event: NormalizedPointerEvent,
  gestures: DefaultScatterBindingsOptions['referenceLineGestures'],
  hitToleranceCssPx?: number,
): {
  detailsVisible: boolean;
  hit: NonNullable<ReturnType<FastScatterPlotInstance['commands']['getReferenceLineAtPoint']>>;
} | null {
  if (gestures === false || gestures === undefined || gestures.hover === false) return null;
  const hoverGesture = gestures.hover ?? {};
  const hit = plot.commands.getReferenceLineAtPoint({
    hitToleranceCssPx: hitToleranceCssPx ?? hoverGesture.hitToleranceCssPx ?? 6,
    pointerCssX: event.host.x,
    pointerCssY: event.host.y,
  });
  return hit === null
    ? null
    : {
        detailsVisible: modifiersMatch(event.modifiers, hoverGesture.modifiers),
        hit,
      };
}

function createRectangleBrushRect(
  drag: RectangleZoomDrag,
  currentPointerCssX: number,
  currentPointerCssY: number,
) {
  return createFastScatterRectangleZoomFeedback({
    axisMode: drag.axisMode,
    axisModeStrategy: drag.axisModeStrategy,
    currentPointerCssX,
    currentPointerCssY,
    plotRect: drag.plotRect,
    startPointerCssX: drag.x,
    startPointerCssY: drag.y,
  });
}
