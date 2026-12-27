import {
  addEventListenerDisposable,
  createDomInputAdapter,
  createLatestRafScheduler,
  normalizeBrushNumericRange,
  normalizePointerEvent,
  snapshotBrushModifiers,
  toDisposable,
  type Disposable,
  type DomInputAdapter,
  type InputModifiers,
  type NormalizedKeyEvent,
  type NormalizedPointerEvent,
  type NormalizedWheelEvent,
} from '../../plot-engine/core/index.js';
import {
  capturePointer,
  changesPlot,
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
  type GestureMap,
  type GestureResolver,
  type ResolvedGestureAction,
} from '../../plot-engine/core/gestures.js';
import { createTouchGestures, type TouchPinch } from '../../plot-engine/core/touch.js';
import {
  findNearestParallelRecordByIndexedPoint,
  findNearestParallelRecordByPoint,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  parallelDisplayValueToRenderedNormalizedValue,
  type NumericRange,
  type ParallelBrushIntervals,
  type ParallelHoverIndex,
  type ParallelParameter,
} from '../core/index.js';
import { extendInspection } from '../core/inspection.js';
import type { ParallelFastBinding, ParallelFastPlotInstance } from './types.js';
import { createParallelInspectionScheduler } from './inspectionScheduler.js';
import type {
  ParallelFastBrushChangeReason,
  ParallelFastBrushDefaultAction,
  ParallelFastBrushEvent,
} from './parallelEvents.js';

export type ParallelFastBrushDragKind = 'create' | 'max' | 'min' | 'move';

export interface ParallelFastAxisBounds {
  height: number;
  top: number;
}

export interface ParallelFastBrushHit {
  axis: ParallelParameter;
  axisBounds: ParallelFastAxisBounds;
  axisRangeIndex?: number;
  kind: ParallelFastBrushDragKind;
}

export type ParallelFastBrushHitTest = (
  event: NormalizedPointerEvent,
  plot: ParallelFastPlotInstance,
) => ParallelFastBrushHit | null;

export interface ParallelFastInspectionOptions {
  explicitHoverModeActive?: () => boolean;
  getHoverIndex?: () => ParallelHoverIndex | null;
  maxDistancePx?: number;
  smallDatasetFallbackRecordLimit?: number;
}

export interface DefaultParallelBindingsOptions {
  /**
   * Older name of `brushHitTest`.
   * @deprecated Use brushHitTest. This alias is kept for one compatibility cycle.
   */
  axisHitTest?: ParallelFastBrushHitTest | null;
  /** Your own lookup of the axis or range under the pointer. */
  brushHitTest?: ParallelFastBrushHitTest | null;
  /** Extra modifier and button combinations that draw a range on an axis. */
  axisBrushGestures?: readonly ParallelFastAxisBrushGesture[];
  /** Element that pointer positions are measured from. Defaults to the chart's host. */
  coordinateTarget?: HTMLElement;
  /**
   * What each mouse, keyboard and touch gesture does, on top of the defaults.
   * `'event'` only emits the `gesture` event, `false` turns a gesture off.
   */
  gestures?: ParallelGestureMap;
  /** Return `true` to ignore keys pressed in an element, such as a text field. */
  ignoreKeyboardTarget?: (target: EventTarget | null) => boolean;
  /** Your own source of pointer, wheel and key events. */
  inputAdapter?: DomInputAdapter;
  /** Element that receives pointer, touch and keyboard input. Defaults to the chart's host. */
  inputElement?: HTMLElement;
  /** How the row under the pointer is looked up. */
  inspection?: ParallelFastInspectionOptions;
  /** Element that receives keyboard shortcuts. */
  keyboardTarget?: EventTarget;
  /**
   * Vertical swipes over the plot scroll the page. One finger then drags after
   * a hold. Default false: the plot takes every swipe.
   */
  pageScroll?: boolean;
  /** Return `false` to turn keyboard shortcuts off for a moment. */
  shortcutGate?: () => boolean;
}

/**
 * `zoom` and `pan` change the nearest axis. `select` and `brush` draw a range
 * on an axis, a finger also next to it. `brush` only reports the range.
 */
export type ParallelDragAction =
  | 'brush' | 'pan' | 'select' | 'zoom'
  | { readonly action: 'select'; readonly kind?: 'append' | 'replace' };
export type ParallelPressAction = 'clear' | 'inspect' | 'undo';
/** `adjust` changes the line opacity. `zoom` and `pan` change the nearest axis. */
export type ParallelWheelAction = 'adjust' | 'pan' | 'zoom';
/** Both change the nearest axis. `zoom` also pans with the fingers, `pan` keeps the scale. */
export type ParallelPinchAction = 'pan' | 'zoom';
/** `increase`, `decrease` and `reset` change the line opacity. */
export type ParallelKeyAction = 'clear' | 'decrease' | 'increase' | 'reset' | 'undo';
/** Keys only react to held Alt, Ctrl and Meta keys that their entry names. */
export type ParallelGestureMap = GestureMap<
  ParallelDragAction, ParallelPressAction, ParallelWheelAction, ParallelPinchAction, ParallelKeyAction
>;

const DEFAULT_GESTURES: ParallelGestureMap & Readonly<Record<string, unknown>> = {
  'ctrl+right-drag': { action: 'select', kind: 'append' },
  drag: 'zoom',
  'key:+': 'increase',
  'key:,': 'decrease',
  'key:-': 'decrease',
  'key:.': 'increase',
  'key:0': 'reset',
  'key:escape': 'clear',
  'middle-click': 'undo',
  'middle-drag': 'pan',
  'right-drag': 'select',
  'shift+move': 'inspect',
  'touch-double-tap': 'undo',
  'touch-drag': 'zoom',
  'touch-hold-drag': 'select',
  'touch-pinch': 'zoom',
  'touch-tap': 'inspect',
};

export interface ParallelFastAxisBrushGesture {
  button: 0 | 2;
  defaultAction: Extract<ParallelFastBrushDefaultAction, 'none'>;
  modifiers?: Partial<InputModifiers>;
}

interface ParallelFastBrushDragState {
  axis: ParallelParameter;
  axisBounds: ParallelFastAxisBounds;
  axisRangeIndex: number;
  currentRange: NumericRange;
  defaultAction: ParallelFastBrushDefaultAction;
  domain: { max: number; min: number; span: number };
  kind: ParallelFastBrushDragKind;
  modifiers: NormalizedPointerEvent['modifiers'];
  originalRange: NumericRange | null;
  pointerId: number;
  startRawValue: number;
}

interface PendingParallelBrushUpdate {
  axis: ParallelParameter;
  axisRangeIndex: number;
  modifiers: NormalizedPointerEvent['modifiers'];
  range: NumericRange;
  reason: ParallelFastBrushChangeReason;
}

interface ParallelFastBrushClickState {
  axis: ParallelParameter;
  axisRangeIndex: number;
  timeStamp: number;
}

interface ParallelFastViewportDragState {
  axisIndex: number;
  currentY: number;
  gesture: string;
  /** `event` reports the drag to the application, `press` can only become a click. */
  kind: 'event' | 'pan' | 'press' | 'zoom';
  pointerId: number;
  startViewports: import('../core/index.js').ParallelAxisViewports;
  startX: number;
  startY: number;
}

interface ParallelPress {
  action: ResolvedGestureAction;
  gesture: string;
  pointerId: number;
  x: number;
  y: number;
}

const DOUBLE_CLICK_MAX_DELAY_MS = 500;
const VIEWPORT_DRAG_MIN_CSS_PX = 4;
const WHEEL_COMMIT_DELAY_MS = 80;
const WHEEL_LINE_CSS_PX = 16;
const WHEEL_ZOOM_SENSITIVITY = 0.0015;
const NO_MODIFIERS: InputModifiers = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

export function createDefaultParallelBindings(
  options: DefaultParallelBindingsOptions = {},
): ParallelFastBinding {
  return (plot) => {
    const disposables: Disposable[] = [];
    const inputElement = options.inputElement ?? plot.commands.getHostElement();
    const coordinateTarget = options.coordinateTarget ?? plot.commands.getHostElement();
    const brushHitTest = options.brushHitTest ?? options.axisHitTest ?? null;
    const inputAdapter =
      options.inputAdapter ??
      createDomInputAdapter(inputElement, {
        coordinateTarget,
      });
    if (!options.inputAdapter) {
      disposables.push(inputAdapter);
    }

    let dragState: ParallelFastBrushDragState | null = null;
    let viewportDragState: ParallelFastViewportDragState | null = null;
    let currentBrushIntervals = plot.commands.getStateSnapshot().brush.brushIntervals;
    let latestBrushUpdate: PendingParallelBrushUpdate | null = null;
    let latestInspectionActive = plot.commands.getStateSnapshot().inspection !== null;
    let lastBrushClick: ParallelFastBrushClickState | null = null;
    const gestures = createGestureResolver(DEFAULT_GESTURES, options.gestures);
    let press: ParallelPress | null = null;
    let pressedByTouch = false;
    /** Distance from a finger to the brush end that it holds. */
    let grabOffsetY = 0;
    // A click or tap that shows a line keeps it until a gesture does something else.
    let keepInspection = false;
    let handledKey: Event | null = null;
    const viewportOverlay = coordinateTarget.ownerDocument.createElement('div');
    viewportOverlay.className = 'parallel-fast-axis-viewport-box';
    Object.assign(viewportOverlay.style, {
      background: 'rgba(15, 118, 110, 0.18)',
      border: '1px solid rgba(15, 118, 110, 0.72)',
      borderRadius: '4px',
      boxSizing: 'border-box',
      display: 'none',
      pointerEvents: 'none',
      position: 'absolute',
      transform: 'translateX(-50%)',
      width: '2.3rem',
      zIndex: '4',
    });
    viewportOverlay.setAttribute('aria-hidden', 'true');
    plot.commands.getHostElement().append(viewportOverlay);
    disposables.push(toDisposable(() => viewportOverlay.remove()));

    const applyBrushUpdate = (update: PendingParallelBrushUpdate) => {
      currentBrushIntervals = updateAxisBrushInterval(
        currentBrushIntervals,
        update.axis,
        update.axisRangeIndex,
        update.range,
      );
      plot.commands.previewBrushIntervals(currentBrushIntervals, {
        modifiers: update.modifiers,
        reason: update.reason,
        source: 'pointer',
      });
    };
    const flushLatestBrushUpdate = () => {
      const update = latestBrushUpdate;
      latestBrushUpdate = null;
      if (update !== null) {
        applyBrushUpdate(update);
      }
    };
    const pendingBrush = createLatestRafScheduler<PendingParallelBrushUpdate>(() => {
      flushLatestBrushUpdate();
    });
    const pendingInspection = createParallelInspectionScheduler<NormalizedPointerEvent>(
      (event, isCurrent) => {
        const result = resolveInspection(plot, event, options.inspection, isCurrent);
        const updateActive = () => {
          if (isCurrent()) {
            latestInspectionActive =
              plot.commands.getStateSnapshot().inspection !== null;
          }
        };
        if (result === undefined) updateActive();
        else return result.then(updateActive);
      },
      (error) => console.error('Parallel hover lookup failed.', error),
    );
    // View changes invalidate results computed against the previous geometry.
    disposables.push(toDisposable(plot.on('axisviewportchange', () => {
      pendingInspection.cancel();
    })));
    disposables.push(toDisposable(plot.on('axisviewportpreview', () => {
      pendingInspection.cancel();
    })));
    const scheduleBrushDragMove = (event: NormalizedPointerEvent) => {
      if (dragState === null) {
        return;
      }
      event.originalEvent.preventDefault();
      const rawValue = rawValueFromClientY(
        event.client.y,
        dragState.axisBounds,
        dragState.domain,
      );
      dragState.modifiers = event.modifiers;
      const update = {
        axis: dragState.axis,
        axisRangeIndex: dragState.axisRangeIndex,
        modifiers: event.modifiers,
        range: createDraggedBrushRange(rawValue, dragState),
        reason: brushReasonForDragKind(dragState.kind),
      };
      dragState.currentRange = update.range;
      if (dragState.defaultAction === 'none') {
        emitTransientParallelBrushEvent(plot, dragState, 'preview', event);
        return;
      }
      latestBrushUpdate = update;
      pendingBrush.schedule(update);
    };
    const takeClick = (event: NormalizedPointerEvent, kind?: string): ParallelPress | null => {
      const pressed = press;
      // Undo with the middle button always accepted presses that pan sideways or come back.
      const mayMove = kind === 'pan' && pressed?.gesture === 'middle-click' && pressed.action.action === 'undo';
      press = null;
      return pressed !== null && event.type === 'pointerup' && pressed.pointerId === event.pointerId &&
        Math.abs(event.host.y - pressed.y) < VIEWPORT_DRAG_MIN_CSS_PX &&
        (mayMove || Math.abs(event.host.x - pressed.x) < VIEWPORT_DRAG_MIN_CSS_PX)
        ? pressed
        : null;
    };
    const hideInspection = () => {
      keepInspection = false;
      pendingInspection.cancel();
      if (latestInspectionActive) clearInspection(plot);
      latestInspectionActive = false;
    };
    const endHover = () => {
      if (!keepInspection) hideInspection();
    };
    const releaseInspection = () => {
      if (keepInspection) hideInspection();
    };
    const runPressAction = (gesture: string, action: ResolvedGestureAction | null, event: NormalizedPointerEvent) => {
      if (changesPlot(action) && action.action !== 'inspect') releaseInspection();
      switch (action?.action) {
        case 'clear':
          plot.commands.clearBrushes({ source: 'pointer' });
          return;
        case 'event':
          plot.commands.emitGesture(createGestureEvent(gesture, 'commit', nearestAxis(plot, event.host.x), event));
          return;
        case 'inspect':
          keepInspection = true;
          pendingInspection.schedule(event);
          return;
        case 'undo':
          plot.commands.undoAxisViewport({ source: 'pointer' });
      }
    };
    const finishBrushDrag = (event?: NormalizedPointerEvent) => {
      if (dragState === null) {
        return;
      }
      const click = event === undefined ? null : takeClick(event);
      if (event !== undefined && click !== null) {
        // The press did not move, so its drag never happened.
        finishBrushDrag({ ...event, type: 'pointercancel' });
        runPressAction(click.gesture, click.action, event);
        return;
      }
      if (event?.type === 'pointercancel') {
        pendingBrush.cancel();
        if (dragState.defaultAction === 'none') {
          plot.commands.clearOverlays('color-rule-brush');
          plot.commands.emitBrushEvent({
            ...createTransientParallelBrushEvent(dragState, 'preview', event),
            phase: 'cancel',
          });
        } else {
          plot.commands.cancelBrushPreview({ modifiers: event.modifiers, source: 'pointer' });
        }
        dragState = null;
        latestBrushUpdate = null;
        return;
      }
      if (dragState.defaultAction === 'none') {
        if (event !== undefined) {
          dragState.modifiers = event.modifiers;
        }
        emitTransientParallelBrushEvent(plot, dragState, 'commit', event);
        dragState = null;
        latestBrushUpdate = null;
        return;
      }
      if (latestBrushUpdate !== null) {
        pendingBrush.cancel();
        flushLatestBrushUpdate();
      }
      plot.commands.commitBrushIntervals(currentBrushIntervals, {
        modifiers: dragState.modifiers,
        reason: brushReasonForDragKind(dragState.kind),
        source: 'pointer',
      });
      dragState = null;
      latestBrushUpdate = null;
    };
    const emitDrag = (
      phase: 'cancel' | 'commit' | 'preview' | 'start',
      drag: ParallelFastViewportDragState,
      event: NormalizedPointerEvent,
    ) => {
      plot.commands.emitGesture(createGestureEvent(
        drag.gesture, phase, plot.commands.getStateSnapshot().buffers.axisOrder[drag.axisIndex] ?? null, event,
        { startPoint: { xCssPx: drag.startX, yCssPx: drag.startY } },
      ));
    };
    const moveViewportDrag = (event: NormalizedPointerEvent) => {
      if (
        viewportDragState === null ||
        event.pointerId !== viewportDragState.pointerId
      ) {
        return;
      }
      event.originalEvent.preventDefault();
      viewportDragState.currentY = event.host.y;
      if (viewportDragState.kind === 'event') emitDrag('preview', viewportDragState, event);
      else updateViewportOverlay(plot, viewportOverlay, viewportDragState);
    };
    const finishViewportDrag = (event: NormalizedPointerEvent) => {
      if (
        viewportDragState === null ||
        event.pointerId !== viewportDragState.pointerId
      ) {
        return;
      }
      const completed = viewportDragState;
      viewportDragState = null;
      viewportOverlay.style.display = 'none';
      const click = takeClick(event, completed.kind);
      if (completed.kind === 'event') {
        emitDrag(click === null && event.type === 'pointerup' ? 'commit' : 'cancel', completed, event);
      }
      if (click !== null) {
        runPressAction(click.gesture, click.action, event);
        return;
      }
      if (event.type === 'pointercancel' || (completed.kind !== 'pan' && completed.kind !== 'zoom')) {
        return;
      }
      completed.currentY = event.host.y;
      if (Math.abs(completed.currentY - completed.startY) < VIEWPORT_DRAG_MIN_CSS_PX) {
        return;
      }
      plot.commands.setAxisViewports(
        createDraggedAxisViewports(plot, completed),
        {
          phase: 'commit',
          reason: completed.kind,
          source: 'pointer',
        },
      );
    };
    const startTransientBrush = (hit: ParallelFastBrushHit, event: NormalizedPointerEvent) => {
      event.originalEvent.preventDefault();
      capturePointer(event.originalEvent, event.pointerId);
      startBrushDrag(plot, { ...hit, axisRangeIndex: undefined, kind: 'create' }, event, 'none', false, (next) => {
        dragState = next;
        emitTransientParallelBrushEvent(plot, next, 'preview', event);
      });
    };
    const startSelection = (hit: ParallelFastBrushHit, event: NormalizedPointerEvent, append: boolean) => {
      event.originalEvent.preventDefault();
      const isExistingBrushHit =
        hit.axisRangeIndex !== undefined && hit.axisRangeIndex >= 0;
      if (
        isExistingBrushHit &&
        lastBrushClick !== null &&
        lastBrushClick.axis === hit.axis &&
        lastBrushClick.axisRangeIndex === hit.axisRangeIndex &&
        event.timeStamp - lastBrushClick.timeStamp <= DOUBLE_CLICK_MAX_DELAY_MS
      ) {
        plot.commands.removeBrushInterval(hit.axis, hit.axisRangeIndex, {
          reason: 'remove',
          source: 'pointer',
        });
        lastBrushClick = null;
        return;
      }
      lastBrushClick = isExistingBrushHit
        ? {
            axis: hit.axis,
            axisRangeIndex: hit.axisRangeIndex ?? -1,
            timeStamp: event.timeStamp,
          }
        : null;
      capturePointer(event.originalEvent, event.pointerId);
      currentBrushIntervals =
        hit.kind === 'create' && !append
          ? clearAxisBrushIntervals(
              plot.commands.getStateSnapshot().brush.brushIntervals,
              hit.axis,
            )
          : plot.commands.getStateSnapshot().brush.brushIntervals;
      startBrushDrag(
        plot,
        hit,
        event,
        'select',
        append,
        (nextDragState, initialRange) => {
          dragState = nextDragState;
          currentBrushIntervals = updateAxisBrushInterval(
            currentBrushIntervals,
            nextDragState.axis,
            nextDragState.axisRangeIndex,
            initialRange,
          );
          plot.commands.previewBrushIntervals(currentBrushIntervals, {
            modifiers: event.modifiers,
            reason: brushReasonForDragKind(nextDragState.kind),
            source: 'pointer',
          });
        },
      );
    };
    /** Whether `action` started with this press. `hit` is the axis or brush to draw on. */
    const startDrag = (
      event: NormalizedPointerEvent,
      gesture: string,
      action: ResolvedGestureAction | null,
      hit: ParallelFastBrushHit | null,
    ): boolean => {
      if (action === null) return false;
      if (action.action === 'brush' || action.action === 'select') {
        if (hit === null) return false;
        if (action.action === 'brush') startTransientBrush(hit, event);
        else startSelection(hit, event, action.kind === 'append');
        return true;
      }
      if (isInteractivePointerTarget(event.originalEvent.target)) return false;
      event.originalEvent.preventDefault();
      capturePointer(event.originalEvent, event.pointerId);
      const state = plot.commands.getStateSnapshot();
      const axisIndex = nearestAxisIndex(plot, event.host.x);
      viewportDragState = {
        axisIndex,
        currentY: event.host.y,
        gesture,
        kind: action.action as ParallelFastViewportDragState['kind'],
        pointerId: event.pointerId,
        startViewports: {
          ...state.axisViewports,
        },
        startX: event.host.x,
        startY: event.host.y,
      };
      if (viewportDragState.kind === 'event') {
        emitDrag('start', viewportDragState, event);
        return true;
      }
      viewportOverlay.dataset.axis =
        state.buffers.axisOrder[axisIndex] ?? '';
      viewportOverlay.dataset.interaction = viewportDragState.kind;
      updateViewportOverlay(plot, viewportOverlay, viewportDragState);
      return true;
    };
    disposables.push(pendingBrush, pendingInspection);
    disposables.push(
      toDisposable(inputAdapter.on('pointer', (event) => {
        if (event.type === 'pointerdown') pressedByTouch = event.pointerType === 'touch';
        if (event.pointerType === 'touch') return;
        if (event.type === 'pointerdown') {
          pendingInspection.cancel();
          const hit = brushHitTest?.(event, plot) ?? null;
          const dragGesture = MOUSE_DRAGS[event.button];
          if (dragGesture !== undefined) {
            // Brushes of the application come before the gestures.
            const brush = hit !== null && hasAxisBrushGesture(event, options.axisBrushGestures);
            const dragAction = brush ? { action: 'brush' } : gestures(dragGesture, event.modifiers);
            if (changesPlot(dragAction) && !reportsClick(gestures, event)) releaseInspection();
            const started = startDrag(event, dragGesture, dragAction, hit);
            if (started) press = null;
            const gesture = MOUSE_CLICKS[event.button]!;
            const action = gestures(gesture, event.modifiers);
            if (action !== null && (started || startDrag(event, gesture, { action: 'press' }, null))) {
              press = { action, gesture, pointerId: event.pointerId, x: event.host.x, y: event.host.y };
            }
          }
          if (dragState !== null || viewportDragState !== null) return;
        }

        // A drag that returns to its start is no click.
        if (
          event.type === 'pointermove' && press !== null &&
          (viewportDragState?.kind !== 'pan' || press.gesture !== 'middle-click' || press.action.action !== 'undo') &&
          Math.max(Math.abs(event.host.x - press.x), Math.abs(event.host.y - press.y)) >= VIEWPORT_DRAG_MIN_CSS_PX
        ) press = null;
        if (press === null && (dragState !== null || viewportDragState?.kind === 'pan' || viewportDragState?.kind === 'zoom')) {
          releaseInspection();
        }

        if (
          event.type === 'pointermove' &&
          viewportDragState !== null &&
          event.pointerId === viewportDragState.pointerId
        ) {
          moveViewportDrag(event);
          return;
        }

        if (
          (event.type === 'pointerup' || event.type === 'pointercancel') &&
          viewportDragState !== null &&
          event.pointerId === viewportDragState.pointerId
        ) {
          finishViewportDrag(event);
          return;
        }

        if (
          event.type === 'pointermove' &&
          dragState !== null &&
          event.pointerId === dragState.pointerId
        ) {
          scheduleBrushDragMove(event);
          return;
        }

        if (
          (event.type === 'pointerup' || event.type === 'pointercancel') &&
          dragState !== null &&
          event.pointerId === dragState.pointerId
        ) {
          finishBrushDrag(event);
          return;
        }

        if (event.type === 'pointermove') {
          const move = gestures('move', event.modifiers);
          if (move?.action === 'event') {
            plot.commands.emitGesture(createGestureEvent('move', 'commit', nearestAxis(plot, event.host.x), event));
          }
          if (
            move?.action === 'inspect' ||
            options.inspection?.explicitHoverModeActive?.() === true
          ) {
            keepInspection = false;
            pendingInspection.schedule(event);
          } else if (move?.action !== 'event') endHover();
        }
      })),
    );
    const pinchAxis = createAxisPinch(plot);
    // A pinch keeps its action when a held key is released.
    let pinchAction: ResolvedGestureAction | null = null;
    const isBrushAction = (gesture: string, modifiers: InputModifiers) => {
      const action = gestures(gesture, modifiers)?.action;
      return action === 'brush' || action === 'select';
    };
    disposables.push(createTouchGestures(inputElement, {
      begin(event) {
        pendingInspection.cancel();
        const hit = brushHitTest?.(event, plot) ?? null;
        if (hit?.axisRangeIndex !== undefined && hit.axisRangeIndex >= 0) return 'object';
        return isInteractivePointerTarget(event.originalEvent.target) ? null : 'plot';
      },
      drag(event) {
        if (viewportDragState !== null) {
          if (event.type === 'pointermove') moveViewportDrag(event);
          else finishViewportDrag(event);
        } else if (event.type === 'pointermove') {
          scheduleBrushDragMove(moveClientY(event, grabOffsetY));
        } else finishBrushDrag(event);
      },
      dragStart(gesture, event) {
        press = null;
        grabOffsetY = 0;
        const hit = brushHitTest?.(event, plot) ?? null;
        if (gesture === 'object') {
          hideInspection();
          if (hit === null) return;
          grabOffsetY = brushEndOffsetY(plot, hit, event);
          // Two quick drags of a brush are not a double tap.
          lastBrushClick = null;
          startSelection(hit, moveClientY(event, grabOffsetY), false);
          return;
        }
        // A brush on the plain left button also belongs to one finger.
        const brush = gesture === 'touch-drag' && options.gestures?.[gesture] === undefined &&
          hit !== null && hasAxisBrushGesture(event, options.axisBrushGestures);
        const action = brush ? { action: 'brush' } : gestures(gesture, event.modifiers);
        if (changesPlot(action)) hideInspection();
        startDrag(event, gesture, action, brushHitTest === null ? null : hit ?? nearestAxisHit(plot, event));
      },
      pinch(phase, pinch, event) {
        if (phase === 'start') {
          pinchAction = gestures('touch-pinch', event.modifiers);
          if (changesPlot(pinchAction)) hideInspection();
        }
        pinchAxis(phase, pinch, event, pinchAction);
      },
      tap(gesture, event) {
        if (gesture === 'touch-double-tap') {
          const hit = brushHitTest?.(event, plot) ?? null;
          if (hit?.axisRangeIndex !== undefined && hit.axisRangeIndex >= 0) {
            hideInspection();
            plot.commands.removeBrushInterval(hit.axis, hit.axisRangeIndex, { reason: 'remove', source: 'pointer' });
            return;
          }
        }
        // Removing brushes may be the only use of the double tap.
        const name = gestures(gesture, event.modifiers) === null ? 'touch-tap' : gesture;
        runPressAction(name, gestures(name, event.modifiers), event);
      },
    }, {
      coordinateTarget,
      // Drags along an axis are vertical, like the swipes that scroll the page.
      isOn: (gesture, modifiers = NO_MODIFIERS) => (gesture === 'touch-double-tap' && brushHitTest !== null) || (
        gestures(gesture, modifiers) !== null &&
        (gesture !== 'touch-drag' || options.pageScroll !== true) &&
        (brushHitTest !== null || !isBrushAction(gesture, modifiers))
      ),
      pageScroll: options.pageScroll === true,
    }));

    let wheelTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    disposables.push(toDisposable(() => globalThis.clearTimeout(wheelTimer)));
    disposables.push(toDisposable(inputAdapter.on('wheel', (event) => {
      const action = gestures('wheel', event.modifiers);
      if (action === null) return;
      if (action.action === 'event') {
        plot.commands.emitGesture(createGestureEvent('wheel', 'commit', nearestAxis(plot, event.host.x), event, {
          delta: { mode: event.deltaMode, x: event.deltaX, y: event.deltaY },
        }));
        return;
      }
      if (event.deltaY === 0) return;
      releaseInspection();
      event.originalEvent.preventDefault();
      if (action.action === 'adjust') {
        plot.commands.requestLineOpacityAdjustment(event.deltaY < 0 ? 'increase' : 'decrease', { source: 'pointer' });
        return;
      }
      const reason = action.action === 'pan' ? 'pan' : 'zoom';
      const next = moveAxisWithWheel(plot, event, reason);
      if (next === null) return;
      plot.commands.setAxisViewports(next, { phase: 'preview', reason, source: 'pointer' });
      // One undo step for the whole scroll movement.
      globalThis.clearTimeout(wheelTimer);
      wheelTimer = globalThis.setTimeout(() => {
        plot.commands.setAxisViewports(
          plot.commands.getStateSnapshot().axisViewports, { phase: 'commit', reason, source: 'pointer' },
        );
      }, WHEEL_COMMIT_DELAY_MS);
    })));
    disposables.push(
      toDisposable(inputAdapter.on('key', (event) => {
        if (event.type === 'keyup' && event.key === 'Shift') {
          if (options.inspection?.explicitHoverModeActive?.() === true) {
            return;
          }
          endHover();
          return;
        }
        if (event.type === 'keydown') handledKey = event.originalEvent;
        handleKey(plot, event, gestures, options);
      })),
    );
    disposables.push(
      addEventListenerDisposable(inputElement, 'dblclick', (event) => {
        // Browsers add a double click to a double tap.
        if (pressedByTouch) return;
        const action = event.button === 0 && !isInteractivePointerTarget(event.target)
          ? gestures('double-click', event)
          : null;
        if (action !== null) {
          event.preventDefault();
          runPressAction('double-click', action, normalizePointerEvent(coordinateTarget, event, 'pointermove'));
        }
        if (brushHitTest === null) {
          return;
        }
        if (event.button !== 2) {
          return;
        }
        const pointerEvent = normalizePointerEvent(
          coordinateTarget,
          event,
          'pointerdown',
        );
        const hit = brushHitTest(pointerEvent, plot);
        if (
          hit === null ||
          hit.axisRangeIndex === undefined ||
          hit.axisRangeIndex < 0
        ) {
          return;
        }
        event.preventDefault();
        plot.commands.removeBrushInterval(hit.axis, hit.axisRangeIndex, {
          reason: 'remove',
          source: 'pointer',
        });
      }),
    );
    disposables.push(
      addEventListenerDisposable(inputElement, 'pointerleave', (event) => {
        if (!isTouchEvent(event)) endHover();
      }),
    );
    const inputWindow = inputElement.ownerDocument.defaultView;
    if (inputWindow != null) {
      disposables.push(
        addEventListenerDisposable(inputWindow, 'keyup', (event) => {
          if (event.key !== 'Shift') {
            return;
          }
          if (options.inspection?.explicitHoverModeActive?.() === true) {
            return;
          }
          endHover();
        }),
      );
      disposables.push(
        addEventListenerDisposable(inputWindow, 'pointermove', (event) => {
          if ((dragState === null && viewportDragState === null) || isTouchEvent(event)) {
            return;
          }
          if (eventStartedInsideInputTarget(event, inputElement)) {
            return;
          }
          const normalized = normalizePointerEvent(
            coordinateTarget,
            event,
            'pointermove',
          );
          if (viewportDragState !== null) {
            moveViewportDrag(normalized);
          } else {
            scheduleBrushDragMove(normalized);
          }
        }),
      );
      const handleWindowPointerEnd = (event: PointerEvent | MouseEvent) => {
        if ((dragState === null && viewportDragState === null) || isTouchEvent(event)) {
          return;
        }
        const normalized = normalizePointerEvent(
          coordinateTarget,
          event,
          event.type === 'pointercancel' ? 'pointercancel' : 'pointerup',
        );
        normalized.originalEvent.preventDefault();
        if (viewportDragState !== null) {
          if (
            'pointerId' in event &&
            normalized.pointerId !== viewportDragState.pointerId &&
            event.type !== 'mouseup'
          ) {
            return;
          }
          finishViewportDrag(normalized);
        } else if (dragState !== null) {
          if (
            'pointerId' in event &&
            normalized.pointerId !== dragState.pointerId &&
            event.type !== 'mouseup'
          ) {
            return;
          }
          finishBrushDrag(normalized);
        }
      };
      disposables.push(
        addEventListenerDisposable(inputWindow, 'pointerup', handleWindowPointerEnd),
      );
      disposables.push(
        addEventListenerDisposable(
          inputWindow,
          'pointercancel',
          handleWindowPointerEnd,
        ),
      );
      disposables.push(
        addEventListenerDisposable(inputWindow, 'mouseup', handleWindowPointerEnd),
      );
    }
    if (options.keyboardTarget !== undefined) {
      disposables.push(
        addEventListenerDisposable(options.keyboardTarget, 'keydown', (event) => {
          // Keys pressed inside the plot were handled there.
          if (event !== handledKey) handleKey(plot, normalizeExternalKeyEvent(event), gestures, options);
        }),
      );
    }

    return toDisposable(() => {
      for (const disposable of disposables) {
        disposable.dispose();
      }
    });
  };
}

function updateViewportOverlay(
  plot: ParallelFastPlotInstance,
  overlay: HTMLDivElement,
  drag: ParallelFastViewportDragState,
): void {
  if (drag.kind !== 'pan' && drag.kind !== 'zoom') return;
  const state = plot.commands.getStateSnapshot();
  const rect = plot.commands.getHostElement().getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const normalAxis = getParallelNormalAxisGeometry(rect.height);
  const axisX = parallelAxisPosition(drag.axisIndex, width, state.buffers.axisCount);
  overlay.style.display = 'block';
  overlay.style.left = `${axisX}px`;
  if (drag.kind === 'pan') {
    const deltaY = drag.currentY - drag.startY;
    overlay.style.borderStyle = 'dashed';
    overlay.style.height = `${normalAxis.height}px`;
    overlay.style.top = `${normalAxis.top + deltaY}px`;
    return;
  }
  const firstY = clampNumber(drag.startY, normalAxis.top, normalAxis.bottom);
  const secondY = clampNumber(drag.currentY, normalAxis.top, normalAxis.bottom);
  const top = Math.min(firstY, secondY);
  overlay.style.borderStyle = 'solid';
  overlay.style.top = `${top}px`;
  overlay.style.height = `${Math.abs(secondY - firstY)}px`;
}

function createDraggedAxisViewports(
  plot: ParallelFastPlotInstance,
  drag: ParallelFastViewportDragState,
): import('../core/index.js').ParallelAxisViewports {
  const state = plot.commands.getStateSnapshot();
  const { buffers } = state;
  const rect = plot.commands.getHostElement().getBoundingClientRect();
  const normalAxis = getParallelNormalAxisGeometry(rect.height);
  const startViewports = drag.startViewports;
  const next = { ...startViewports };
  const axis = buffers.axisOrder[drag.axisIndex];
  const domain = axis === undefined ? undefined : buffers.domainsByAxis[axis];
  if (axis === undefined || domain === undefined || domain.span <= 0) return next;
  const initial = startViewports[axis] ?? domain;
  const span = initial.max - initial.min;
  if (drag.kind === 'zoom') {
    const first =
      initial.max -
      clamp01((drag.startY - normalAxis.top) / normalAxis.height) * span;
    const second =
      initial.max -
      clamp01((drag.currentY - normalAxis.top) / normalAxis.height) * span;
    const min = Math.min(first, second);
    const max = Math.max(first, second);
    if (max > min) next[axis] = { max, min };
    return next;
  }
  const delta = ((drag.currentY - drag.startY) / normalAxis.height) * span;
  next[axis] = shiftIntoDomain({ max: initial.max + delta, min: initial.min + delta }, domain);
  return next;
}

/** Moves a range back into the domain and keeps its span if it fits. */
function shiftIntoDomain({ max, min }: NumericRange, domain: { max: number; min: number }): NumericRange {
  if (min < domain.min) {
    max += domain.min - min;
    min = domain.min;
  }
  if (max > domain.max) {
    min -= max - domain.max;
    max = domain.max;
  }
  return { max, min };
}

function nearestAxisIndex(plot: ParallelFastPlotInstance, hostX: number): number {
  const width = Math.max(1, plot.commands.getHostElement().getBoundingClientRect().width);
  return closestParallelAxisIndex(hostX, width, plot.commands.getStateSnapshot().buffers.axisCount);
}

function nearestAxis(plot: ParallelFastPlotInstance, hostX: number): ParallelParameter | null {
  return plot.commands.getStateSnapshot().buffers.axisOrder[nearestAxisIndex(plot, hostX)] ?? null;
}

/** Fingers can start a brush next to an axis. */
function nearestAxisHit(
  plot: ParallelFastPlotInstance,
  event: NormalizedPointerEvent,
): ParallelFastBrushHit | null {
  const axis = nearestAxis(plot, event.host.x);
  const { height, top } = plot.commands.getHostElement().getBoundingClientRect();
  return axis === null ? null : { axis, axisBounds: { height, top }, kind: 'create' };
}

/** Distance from the pointer to the end of the brush that it holds. */
function brushEndOffsetY(
  plot: ParallelFastPlotInstance,
  hit: ParallelFastBrushHit,
  event: NormalizedPointerEvent,
): number {
  if (hit.kind !== 'max' && hit.kind !== 'min') return 0;
  const { axisViewports, brush, buffers } = plot.commands.getStateSnapshot();
  const domain = axisViewports[hit.axis] ?? buffers.domainsByAxis[hit.axis];
  const range = getBrushRangesForAxis(brush.brushIntervals, hit.axis)[hit.axisRangeIndex ?? -1];
  if (domain === undefined || range === undefined || domain.max <= domain.min) return 0;
  const span = domain.max - domain.min;
  const value = rawValueFromClientY(event.client.y, hit.axisBounds, { max: domain.max, min: domain.min, span });
  return (value - range[hit.kind]) / span * getParallelNormalAxisGeometry(hit.axisBounds.height).height;
}

function moveClientY(event: NormalizedPointerEvent, offset: number): NormalizedPointerEvent {
  return offset === 0 ? event : { ...event, client: { x: event.client.x, y: event.client.y + offset } };
}

/** The viewports with one axis zoomed and moved from `start` to `current`. Null when nothing can move. */
function moveAxis(
  plot: ParallelFastPlotInstance,
  axis: ParallelParameter,
  viewports: import('../core/index.js').ParallelAxisViewports,
  { current, scale, start }: { current: number; scale: number; start: number },
): import('../core/index.js').ParallelAxisViewports | null {
  const domain = plot.commands.getStateSnapshot().buffers.domainsByAxis[axis];
  if (domain === undefined || domain.span <= 0) return null;
  const { bottom, top } = getParallelNormalAxisGeometry(
    plot.commands.getHostElement().getBoundingClientRect().height,
  );
  const moved = moveAxisRange(viewports[axis] ?? domain, { current, from: bottom, scale, start, to: top });
  const next = { ...viewports };
  if (moved.max - moved.min >= domain.max - domain.min) delete next[axis];
  else next[axis] = shiftIntoDomain(moved, domain);
  return next;
}

function moveAxisWithWheel(
  plot: ParallelFastPlotInstance,
  event: NormalizedWheelEvent,
  action: 'pan' | 'zoom',
): import('../core/index.js').ParallelAxisViewports | null {
  const axis = nearestAxis(plot, event.host.x);
  if (axis === null) return null;
  const pixels = event.deltaY * (event.deltaMode === 0 ? 1 : event.deltaMode === 1
    ? WHEEL_LINE_CSS_PX
    : plot.commands.getHostElement().getBoundingClientRect().height);
  return moveAxis(plot, axis, plot.commands.getStateSnapshot().axisViewports, action === 'pan'
    ? { current: -pixels, scale: 1, start: 0 }
    : { current: event.host.y, scale: Math.exp(-pixels * WHEEL_ZOOM_SENSITIVITY), start: event.host.y });
}

function createAxisPinch(plot: ParallelFastPlotInstance) {
  let origin: { axis: ParallelParameter; viewports: import('../core/index.js').ParallelAxisViewports } | null = null;
  return (
    phase: 'start' | 'preview' | 'commit',
    { center, moved, scale, startCenter: start }: TouchPinch,
    event: NormalizedPointerEvent,
    action: ResolvedGestureAction | null,
  ): void => {
    if (phase === 'start') {
      const axis = nearestAxis(plot, start.x);
      origin = axis === null ? null : { axis, viewports: { ...plot.commands.getStateSnapshot().axisViewports } };
    }
    if (origin === null || action === null) return;
    if (action.action === 'event') {
      plot.commands.emitGesture(createGestureEvent('touch-pinch', phase, origin.axis, { ...event, host: center }, {
        scale, startPoint: { xCssPx: start.x, yCssPx: start.y },
      }));
      return;
    }
    if (phase === 'start' || !moved) return;
    const reason = action.action === 'pan' ? 'pan' : 'zoom';
    const next = moveAxis(plot, origin.axis, origin.viewports, {
      current: center.y, scale: reason === 'zoom' ? scale : 1, start: start.y,
    });
    if (next !== null) plot.commands.setAxisViewports(next, { phase, reason, source: 'pointer' });
  };
}

function getParallelNormalAxisGeometry(plotHeight: number): {
  bottom: number;
  height: number;
  top: number;
} {
  const height = Math.max(1, plotHeight);
  const top = height * (1 - PARALLEL_AXIS_MAX_DISPLAY_VALUE);
  const bottom = height * (1 - PARALLEL_AXIS_MIN_DISPLAY_VALUE);
  return {
    bottom,
    height: Math.max(1, bottom - top),
    top,
  };
}

function parallelAxisPosition(
  axisIndex: number,
  width: number,
  axisCount: number,
): number {
  if (axisCount <= 1) return width / 2;
  return (axisIndex / (axisCount - 1)) * width;
}

function closestParallelAxisIndex(
  x: number,
  width: number,
  axisCount: number,
): number {
  if (axisCount <= 1) return 0;
  return Math.max(
    0,
    Math.min(axisCount - 1, Math.round(clamp01(x / width) * (axisCount - 1))),
  );
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function startBrushDrag(
  plot: ParallelFastPlotInstance,
  hit: ParallelFastBrushHit,
  event: NormalizedPointerEvent,
  defaultAction: ParallelFastBrushDefaultAction,
  append: boolean,
  setDragState: (
    dragState: ParallelFastBrushDragState,
    initialRange: NumericRange,
  ) => void,
): void {
  const fullState = plot.commands.getStateSnapshot();
  const currentRanges =
    hit.kind === 'create' && !append
      ? []
      : getBrushRangesForAxis(fullState.brush.brushIntervals, hit.axis);
  const effectiveAxisRangeIndex =
    defaultAction === 'none'
      ? 0
      : hit.kind === 'create'
        ? append
          ? currentRanges.length
          : 0
        : hit.axisRangeIndex ?? -1;
  const originalRange =
    effectiveAxisRangeIndex >= 0
      ? currentRanges[effectiveAxisRangeIndex] ?? null
      : null;
  const completeDomain = fullState.buffers.domainsByAxis[hit.axis];
  if (completeDomain === undefined) {
    return;
  }
  const viewport = fullState.axisViewports[hit.axis];
  const axisDomainValue =
    viewport === null || viewport === undefined
      ? completeDomain
      : {
          max: viewport.max,
          min: viewport.min,
          span: viewport.max - viewport.min,
        };
  const startRawValue = rawValueFromClientY(
    event.client.y,
    hit.axisBounds,
    axisDomainValue,
  );
  const dragState: ParallelFastBrushDragState = {
    axis: hit.axis,
    axisBounds: hit.axisBounds,
    axisRangeIndex: effectiveAxisRangeIndex,
    currentRange: normalizeRange({ max: startRawValue, min: startRawValue }),
    defaultAction,
    domain: axisDomainValue,
    kind: hit.kind,
    modifiers: event.modifiers,
    originalRange,
    pointerId: event.pointerId,
    startRawValue,
  };
  const initialRange =
    hit.kind === 'create'
      ? normalizeRange({ max: startRawValue, min: startRawValue })
      : createDraggedBrushRange(startRawValue, dragState);
  dragState.currentRange = initialRange;
  setDragState(dragState, initialRange);
}

function resolveInspection(
  plot: ParallelFastPlotInstance,
  event: NormalizedPointerEvent,
  options: ParallelFastInspectionOptions | undefined,
  isCurrent: () => boolean,
): void | Promise<void> {
  const buffers = getBuffersFromPlot(plot);
  const rect = plot.commands.getHostElement().getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  const startedAt = performance.now();
  const axisPosition =
    (event.host.x / width) * Math.max(0, buffers.axisCount - 1);
  const normalizedValue = parallelDisplayValueToRenderedNormalizedValue(
    1 - event.host.y / height,
  );
  const hoverIndex = options?.getHoverIndex?.() ?? null;
  const maxDistancePx = options?.maxDistancePx ?? 28;
  const fallbackLimit = options?.smallDatasetFallbackRecordLimit ?? 20_000;
  const rendererLookup = plot.commands.resolveInspectionAtPoint({
    axisPosition,
    isCurrent,
    maxDistancePx,
    normalizedValue,
    plotHeightPx: height,
    plotWidthPx: width,
  });
  if (rendererLookup !== null) {
    return rendererLookup.then((nearest) => {
      if (!isCurrent()) return;
      const resolveMs = performance.now() - startedAt;
      applyResolvedInspection(plot, nearest, resolveMs, 'index');
    });
  }
  const nearest =
    hoverIndex === null
      ? buffers.recordCount < fallbackLimit
        ? findNearestParallelRecordByPoint({
            axisPosition,
            buffers,
            maxDistancePx,
            normalizedValue,
            plotHeightPx: height,
            plotWidthPx: width,
          })
        : null
      : findNearestParallelRecordByIndexedPoint({
          axisPosition,
          buffers,
          index: hoverIndex,
          maxDistancePx,
          normalizedValue,
          plotHeightPx: height,
          plotWidthPx: width,
        });
  const resolveMs = performance.now() - startedAt;
  applyResolvedInspection(
    plot,
    nearest,
    resolveMs,
    hoverIndex === null
      ? buffers.recordCount < fallbackLimit
        ? 'fallback'
        : 'none'
      : 'index',
  );
}

function applyResolvedInspection(
  plot: ParallelFastPlotInstance,
  nearest: ReturnType<typeof findNearestParallelRecordByPoint>,
  resolveMs: number,
  lookupSource: 'fallback' | 'index' | 'none',
): void {
  plot.commands.setInspection(
    nearest === null ? null : extendInspection(nearest, { source: 'local-nearest-segment' as const }),
    {
      lookupSource,
      resolveMs,
      source: 'pointer',
    },
  );
}

function clearInspection(plot: ParallelFastPlotInstance): void {
  plot.commands.setHoverState({ dimBackground: false, sourceIndex: null });
  plot.commands.clearInspection({ lookupSource: 'none', source: 'pointer' });
}

function handleKey(
  plot: ParallelFastPlotInstance,
  event: NormalizedKeyEvent,
  gestures: GestureResolver,
  options: Pick<
    DefaultParallelBindingsOptions,
    'ignoreKeyboardTarget' | 'shortcutGate'
  > = {},
): void {
  if (event.type !== 'keydown') {
    return;
  }
  if (event.defaultPrevented) {
    return;
  }
  if (options.shortcutGate?.() === false) {
    return;
  }
  if (options.ignoreKeyboardTarget?.(event.originalEvent.target) === true) {
    return;
  }
  const pressed = gestures.key(event, true);
  const action = pressed?.action.action;
  switch (action) {
    case 'clear':
      // The default key only acts on brushes, a key of the application also on rows without them.
      if (event.repeat || (!pressed!.own && plot.commands.getStateSnapshot().brush.activeBrushes.length === 0)) {
        return;
      }
      event.originalEvent.preventDefault();
      plot.commands.clearBrushes({ source: 'keyboard' });
      return;
    case 'event':
      if (!event.repeat) plot.commands.emitGesture(createGestureEvent(pressed!.gesture, 'commit', null, event));
      return;
    case 'undo':
      if (event.repeat) return;
      event.originalEvent.preventDefault();
      plot.commands.undoAxisViewport({ source: 'keyboard' });
      return;
    case 'decrease':
    case 'increase':
    case 'reset':
      event.originalEvent.preventDefault();
      plot.commands.requestLineOpacityAdjustment(action, { source: 'keyboard' });
  }
}

function brushReasonForDragKind(
  kind: ParallelFastBrushDragKind,
): ParallelFastBrushChangeReason {
  if (kind === 'max') {
    return 'resize-max';
  }
  if (kind === 'min') {
    return 'resize-min';
  }
  return kind;
}

function createTransientParallelBrushEvent(
  dragState: ParallelFastBrushDragState,
  phase: 'preview' | 'commit',
  event: NormalizedPointerEvent | undefined,
): ParallelFastBrushEvent {
  const range = normalizeRange(dragState.currentRange);
  const value = normalizeBrushNumericRange(range);
  return {
    activeBrushes: [
      {
        axisRangeIndex: dragState.axisRangeIndex,
        max: value.max,
        min: value.min,
        parameter: dragState.axis,
      },
    ],
    brushIntervals: {
      [dragState.axis]: [
        {
          max: value.max,
          min: value.min,
        },
      ],
    },
    defaultAction: dragState.defaultAction,
    modifiers: snapshotBrushModifiers(event?.modifiers ?? dragState.modifiers),
    phase,
    range: {
      intervals: [
        {
          axis: dragState.axis,
          axisRangeIndex: dragState.axisRangeIndex,
          max: value.max,
          min: value.min,
          parameterKey: dragState.axis,
        },
      ],
      value,
    },
    reason: brushReasonForDragKind(dragState.kind),
    shape: 'axis-range',
    source: 'pointer',
    target: {
      axis: dragState.axis,
      axisRangeIndex: dragState.axisRangeIndex,
      parameterKey: dragState.axis,
    },
  };
}

function emitTransientParallelBrushEvent(
  plot: ParallelFastPlotInstance,
  dragState: ParallelFastBrushDragState,
  phase: 'preview' | 'commit',
  event: NormalizedPointerEvent | undefined,
): void {
  const brushEvent = createTransientParallelBrushEvent(dragState, phase, event);
  plot.commands.setOverlays([
    {
      activeBrushes: brushEvent.activeBrushes,
      brushIntervals: brushEvent.brushIntervals,
      id: 'color-rule-brush',
      kind: 'color-rule-brush',
    },
  ]);
  plot.commands.emitBrushEvent(brushEvent);
}

function hasAxisBrushGesture(
  event: NormalizedPointerEvent,
  gestures: readonly ParallelFastAxisBrushGesture[] | undefined,
): boolean {
  return gestures?.some(
    ({ button, modifiers }) => button === event.button && modifiersMatch(event.modifiers, modifiers),
  ) === true;
}

export interface ParallelDomBrushHitTestOptions {
  axisGuideSelector?: string;
  brushBandSelector?: string;
  brushHandleMaxSelector?: string;
  brushHandleMinSelector?: string;
  brushSelector?: string;
}

export function createParallelDomBrushHitTest(
  options: ParallelDomBrushHitTestOptions = {},
): ParallelFastBrushHitTest {
  const axisGuideSelector = options.axisGuideSelector ?? '.parallel-fast-axis-guide';
  const brushSelector = options.brushSelector ?? '.parallel-fast-axis-brush';
  const brushHandleMaxSelector =
    options.brushHandleMaxSelector ?? '.parallel-fast-axis-brush-handle-max';
  const brushHandleMinSelector =
    options.brushHandleMinSelector ?? '.parallel-fast-axis-brush-handle-min';
  const brushBandSelector = options.brushBandSelector ?? '.parallel-fast-axis-brush-band';

  return (event) => {
    const target =
      event.originalEvent.target instanceof Element
        ? event.originalEvent.target
        : null;
    const axisElement = target?.closest<HTMLElement>(axisGuideSelector);
    if (!axisElement) {
      return null;
    }
    const axis = axisElement.dataset.axis;
    if (!axis) {
      return null;
    }
    const brushElement = target?.closest<HTMLElement>(brushSelector);
    const axisRangeIndex = Number(brushElement?.dataset.axisRangeIndex ?? -1);
    const kind = target?.closest(brushHandleMaxSelector)
      ? 'max'
      : target?.closest(brushHandleMinSelector)
        ? 'min'
        : target?.closest(brushBandSelector)
          ? 'move'
          : 'create';
    const rect = axisElement.getBoundingClientRect();
    return {
      axis,
      axisBounds: { height: rect.height, top: rect.top },
      axisRangeIndex,
      kind,
    };
  };
}

function normalizeExternalKeyEvent(event: Event): NormalizedKeyEvent {
  const keyEvent = event as KeyboardEvent;
  return {
    code: keyEvent.code,
    defaultPrevented: event.defaultPrevented,
    key: keyEvent.key,
    modifiers: {
      altKey: keyEvent.altKey,
      ctrlKey: keyEvent.ctrlKey,
      metaKey: keyEvent.metaKey,
      shiftKey: keyEvent.shiftKey,
    },
    originalEvent: event,
    repeat: keyEvent.repeat,
    timeStamp: event.timeStamp,
    type: 'keydown',
  };
}

function getBuffersFromPlot(plot: ParallelFastPlotInstance) {
  return plot.commands.getStateSnapshot().buffers;
}

function updateAxisBrushInterval(
  currentBrushIntervals: ParallelBrushIntervals,
  parameter: ParallelParameter,
  axisRangeIndex: number,
  range: NumericRange,
): ParallelBrushIntervals {
  const currentRanges = getBrushRangesForAxis(currentBrushIntervals, parameter);
  const nextRanges = [...currentRanges];
  nextRanges[axisRangeIndex < 0 ? nextRanges.length : axisRangeIndex] =
    normalizeRange(range);
  return {
    ...currentBrushIntervals,
    [parameter]: nextRanges,
  };
}

function clearAxisBrushIntervals(
  currentBrushIntervals: ParallelBrushIntervals,
  parameter: ParallelParameter,
): ParallelBrushIntervals {
  if (currentBrushIntervals[parameter] === undefined) {
    return currentBrushIntervals;
  }
  const nextBrushIntervals = { ...currentBrushIntervals };
  delete nextBrushIntervals[parameter];
  return nextBrushIntervals;
}

function getBrushRangesForAxis(
  brushIntervals: ParallelBrushIntervals,
  parameter: ParallelParameter,
): NumericRange[] {
  const interval = brushIntervals[parameter];
  if (interval === null || interval === undefined) {
    return [];
  }
  return Array.isArray(interval)
    ? [...(interval as readonly NumericRange[])]
    : [interval as NumericRange];
}

function createDraggedBrushRange(
  rawValue: number,
  dragState: ParallelFastBrushDragState,
): NumericRange {
  if (dragState.kind === 'create' || dragState.originalRange === null) {
    return normalizeRange({
      max: rawValue,
      min: dragState.startRawValue,
    });
  }
  const originalRange = normalizeRange(dragState.originalRange);
  if (dragState.kind === 'max') {
    return clampRangeToDomain(
      { max: rawValue, min: originalRange.min },
      dragState.domain,
    );
  }
  if (dragState.kind === 'min') {
    return clampRangeToDomain(
      { max: originalRange.max, min: rawValue },
      dragState.domain,
    );
  }
  const delta = rawValue - dragState.startRawValue;
  const span = originalRange.max - originalRange.min;
  let nextMin = originalRange.min + delta;
  let nextMax = originalRange.max + delta;
  if (nextMin < dragState.domain.min) {
    nextMin = dragState.domain.min;
    nextMax = nextMin + span;
  }
  if (nextMax > dragState.domain.max) {
    nextMax = dragState.domain.max;
    nextMin = nextMax - span;
  }
  return clampRangeToDomain({ max: nextMax, min: nextMin }, dragState.domain);
}

function clampRangeToDomain(
  range: NumericRange,
  domain: { max: number; min: number },
): NumericRange {
  const normalizedRange = normalizeRange(range);
  return normalizeRange({
    max: clampNumber(normalizedRange.max, domain.min, domain.max),
    min: clampNumber(normalizedRange.min, domain.min, domain.max),
  });
}

function normalizeRange(range: NumericRange): NumericRange {
  return {
    max: Math.max(range.min, range.max),
    min: Math.min(range.min, range.max),
  };
}

function rawValueFromClientY(
  clientY: number,
  axisBounds: ParallelFastAxisBounds,
  domain: { max: number; min: number; span: number },
): number {
  if (axisBounds.height <= 0 || domain.span === 0) {
    return domain.min;
  }
  const normalized = clampNumber(
    parallelDisplayValueToRenderedNormalizedValue(
      1 - (clientY - axisBounds.top) / axisBounds.height,
    ),
    0,
    1,
  );
  return domain.min + normalized * domain.span;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
