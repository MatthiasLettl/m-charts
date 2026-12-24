import { addEventListenerDisposable, DisposableStack, type Disposable } from './disposable.js';
import type { InputModifiers, NormalizedPointerEvent } from './events.js';
import type { Point } from './geometry.js';
import { normalizePointerEvent } from './input.js';
import { createLatestRafScheduler } from './scheduler.js';

const TOUCH_ACTION = '--m-charts-touch-action';
/** iOS selects the text around a held finger without asking `selectstart`. */
const TEXT_SELECTION = ['user-select', '-webkit-user-select', '-webkit-touch-callout'];
const HOLD_MS = 400;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_MAX_CSS_PX = 32;
/** A finger that moves less still taps or holds. Browsers wait longer before they scroll. */
const SLOP_CSS_PX = 8;
/** Closer fingers would turn a pixel into a large zoom. */
const MIN_FINGER_DISTANCE_CSS_PX = 24;

export interface TouchPinch {
  readonly center: Point;
  /** False until a finger moved. */
  readonly moved: boolean;
  /** Degrees that the fingers turned clockwise since the start, from -180 to 180. */
  readonly rotation: number;
  readonly scale: number;
  readonly startCenter: Point;
}

export interface TouchGestureHandlers {
  /**
   * Called for the first finger. `object` is something under it that every drag
   * moves, like a handle. Null leaves the touch to the page.
   */
  begin(event: NormalizedPointerEvent): 'object' | 'plot' | null;
  /** Moves, ends or cancels the drag that `dragStart` began. */
  drag(event: NormalizedPointerEvent): void;
  dragStart(gesture: 'object' | 'touch-drag' | 'touch-hold-drag', event: NormalizedPointerEvent): void;
  pinch(phase: 'start' | 'preview' | 'commit', pinch: TouchPinch, event: NormalizedPointerEvent): void;
  tap(gesture: 'touch-double-tap' | 'touch-tap', event: NormalizedPointerEvent): void;
}

export interface TouchGestureOptions {
  readonly coordinateTarget: HTMLElement;
  /** Whether a gesture does anything. The page keeps the others, for example to scroll. */
  isOn(
    gesture: 'touch-double-tap' | 'touch-drag' | 'touch-hold-drag' | 'touch-pinch',
    modifiers?: InputModifiers,
  ): boolean;
  /** Vertical swipes scroll the page. One finger then drags sideways or after a hold. */
  readonly pageScroll: boolean;
}

/**
 * Tells taps, drags, holds and pinches apart. The browser only keeps a touch
 * that belongs to a gesture from scrolling or zooming the page.
 */
export function createTouchGestures(
  target: HTMLElement,
  handlers: TouchGestureHandlers,
  { coordinateTarget, isOn, pageScroll }: TouchGestureOptions,
): Disposable {
  const disposables = new DisposableStack();
  const view = ([target.ownerDocument.defaultView, globalThis.window]
    .find((candidate) => typeof candidate?.addEventListener === 'function') ?? target) as Window;
  const fingers = new Map<number, NormalizedPointerEvent>();
  // `idle` also covers fingers that belong to the page or to a gesture that ended.
  let mode: 'drag' | 'held' | 'idle' | 'pending' | 'pinch' = 'idle';
  let start: NormalizedPointerEvent | null = null;
  let onObject = false;
  let pinchStart: { angle: number; center: Point; distance: number } | null = null;
  let pinched = false;
  let holdTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  let lastTap: NormalizedPointerEvent | null = null;
  // Keeps the rest of a touch from the page, also the finger that stays down after a pinch.
  let ownsTouch = false;
  let allowSelection: (() => void) | null = null;

  const { style } = target;
  const preventSelection = () => {
    const previous = TEXT_SELECTION.map((name) => style.getPropertyValue(name));
    for (const name of TEXT_SELECTION) style.setProperty(name, 'none');
    allowSelection = () => {
      TEXT_SELECTION.forEach((name, index) => style.setProperty(name, previous[index]!));
      allowSelection = null;
    };
  };
  const distance = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);
  const moved = (event: NormalizedPointerEvent) => distance(event.client, start!.client) > SLOP_CSS_PX;
  const measure = () => {
    const [first, second] = [...fingers.values()].map(({ host }) => host) as [Point, Point];
    return {
      angle: Math.atan2(second.y - first.y, second.x - first.x) * 180 / Math.PI,
      center: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
      distance: Math.max(MIN_FINGER_DISTANCE_CSS_PX, distance(first, second)),
    };
  };
  const readPinch = (): TouchPinch => {
    const current = measure();
    const turned = current.angle - pinchStart!.angle;
    return {
      center: current.center,
      moved: pinched,
      rotation: turned - 360 * Math.round(turned / 360),
      scale: current.distance / pinchStart!.distance,
      startCenter: pinchStart!.center,
    };
  };
  const pinchPreview = createLatestRafScheduler<NormalizedPointerEvent>((event) => {
    if (mode === 'pinch') handlers.pinch('preview', readPinch(), event);
  });
  const stop = () => {
    globalThis.clearTimeout(holdTimer);
    pinchPreview.cancel();
    mode = 'idle';
  };
  const cancelDrag = (event: NormalizedPointerEvent) => {
    const dragging = mode === 'drag' || mode === 'held';
    stop();
    if (dragging) handlers.drag({ ...event, pointerId: start!.pointerId, type: 'pointercancel' });
  };
  disposables.defer(() => {
    stop();
    allowSelection?.();
  });

  const down = (event: NormalizedPointerEvent, isPrimary: boolean) => {
    if (isPrimary && fingers.size > 0) {
      // The browser never reported the end of the last touch.
      cancelDrag(event);
      fingers.clear();
    }
    if (fingers.size === 0) {
      ownsTouch = false;
      fingers.set(event.pointerId, event);
      const kind = handlers.begin(event);
      if (kind === null) return;
      if (allowSelection === null) preventSelection();
      start = event;
      onObject = kind === 'object';
      mode = 'pending';
      if (!onObject && isOn('touch-hold-drag', event.modifiers)) {
        holdTimer = globalThis.setTimeout(() => {
          mode = 'held';
          handlers.dragStart('touch-hold-drag', start!);
        }, HOLD_MS);
      }
      return;
    }
    const first = fingers.size === 1 && (mode === 'pending' || mode === 'held' || mode === 'drag');
    fingers.set(event.pointerId, event);
    if (!first) return;
    cancelDrag(event);
    if (!isOn('touch-pinch', event.modifiers)) return;
    mode = 'pinch';
    pinched = false;
    pinchStart = measure();
    handlers.pinch('start', readPinch(), event);
  };

  const move = (event: NormalizedPointerEvent) => {
    if (mode === 'pinch') {
      pinched = true;
      pinchPreview.schedule(event);
    } else if (mode === 'pending' && moved(event)) {
      globalThis.clearTimeout(holdTimer);
      const { x, y } = event.client;
      const scrolls = pageScroll && Math.abs(y - start!.client.y) > Math.abs(x - start!.client.x);
      if (!onObject && (scrolls || !isOn('touch-drag', start!.modifiers))) {
        mode = 'idle';
        return;
      }
      mode = 'drag';
      handlers.dragStart(onObject ? 'object' : 'touch-drag', start!);
      handlers.drag(event);
    } else if (mode === 'drag' || (mode === 'held' && moved(event))) {
      if (mode === 'held') mode = 'drag';
      handlers.drag(event);
    }
  };

  const end = (event: NormalizedPointerEvent) => {
    const ended = mode;
    if (ended === 'pinch') {
      // The view stays where the fingers left it, also when the browser takes over.
      const pinch = readPinch();
      stop();
      ownsTouch = true;
      handlers.pinch('commit', pinch, event);
      return;
    }
    if (event.type === 'pointercancel') {
      cancelDrag(event);
      return;
    }
    if (ended === 'held') {
      // Nothing was dragged. The held finger must not count as a tap either.
      ownsTouch = true;
      cancelDrag(event);
      return;
    }
    stop();
    if (ended === 'drag') {
      ownsTouch = true;
      handlers.drag(event);
    } else if (ended === 'pending') {
      const isDouble = lastTap !== null && isOn('touch-double-tap', event.modifiers) &&
        event.timeStamp - lastTap.timeStamp <= DOUBLE_TAP_MS &&
        distance(event.client, lastTap.client) <= DOUBLE_TAP_MAX_CSS_PX;
      lastTap = isDouble ? null : event;
      // Otherwise the browser zooms the page and adds a double click.
      ownsTouch = isDouble;
      handlers.tap(isDouble ? 'touch-double-tap' : 'touch-tap', event);
    }
  };

  if (pageScroll || !isOn('touch-drag')) {
    // Layers over the plot read this, since `touch-action: none` would stop the page.
    const previous = style.getPropertyValue(TOUCH_ACTION);
    style.setProperty(TOUCH_ACTION, pageScroll ? 'pan-y' : 'pan-x pan-y');
    disposables.defer(() => style.setProperty(TOUCH_ACTION, previous));
  }

  const isTouch = (event: PointerEvent) => event.pointerType === 'touch';
  disposables.add(addEventListenerDisposable(target, 'pointerdown', (event) => {
    if (isTouch(event)) down(normalizePointerEvent(coordinateTarget, event, 'pointerdown'), event.isPrimary);
  }));
  // On the window, since an overlay that is redrawn can remove the touched element.
  for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) {
    disposables.add(addEventListenerDisposable(view, type, (event) => {
      if (!isTouch(event) || !fingers.has(event.pointerId)) return;
      const normalized = normalizePointerEvent(coordinateTarget, event, type);
      if (mode === 'pinch' && ![...fingers.keys()].slice(0, 2).includes(event.pointerId)) {
        if (type !== 'pointermove') fingers.delete(event.pointerId);
        return;
      }
      fingers.set(event.pointerId, normalized);
      if (type === 'pointermove') move(normalized);
      else {
        if (mode === 'pinch' || event.pointerId === start?.pointerId) end(normalized);
        fingers.delete(event.pointerId);
        if (fingers.size === 0) allowSelection?.();
      }
    }, { capture: true }));
  }

  const keep = (event: Event) => {
    if (event.cancelable) event.preventDefault();
  };
  disposables.add(addEventListenerDisposable(target, 'touchmove', (event) => {
    if (mode === 'pending' ? onObject || (!pageScroll && isOn('touch-drag', start!.modifiers)) : mode !== 'idle' || ownsTouch) keep(event);
  }, { passive: false }));
  disposables.add(addEventListenerDisposable(target, 'touchend', (event) => {
    if (ownsTouch) keep(event);
  }, { passive: false }));
  // A long press would select text or open a menu.
  for (const type of ['contextmenu', 'selectstart'] as const) {
    disposables.add(addEventListenerDisposable(target, type, (event) => {
      if (mode !== 'idle') keep(event);
    }));
  }
  return disposables;
}
