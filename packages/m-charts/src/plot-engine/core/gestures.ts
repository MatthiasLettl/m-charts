import type { BrushPhase } from './brush.js';
import type { InputModifiers, NormalizedKeyEvent, NormalizedPointerEvent } from './events.js';

export type GestureModifier = 'alt' | 'ctrl' | 'meta' | 'shift';

/** A gesture, alone or with one or two held modifiers, for example `'ctrl+wheel'`. */
export type WithGestureModifiers<T extends string> =
  | T
  | `${GestureModifier}+${T}`
  | `${GestureModifier}+${GestureModifier}+${T}`;

/** Presses that move. The first three belong to the mouse buttons, the others to one finger. */
export type DragGesture = 'drag' | 'middle-drag' | 'right-drag' | 'touch-drag' | 'touch-hold-drag';
/** Presses that end where they began. */
export type PressGesture =
  | 'click' | 'double-click' | 'middle-click' | 'right-click' | 'touch-double-tap' | 'touch-tap';
/** Two fingers that move together, apart or towards each other. */
export type PinchGesture = 'touch-pinch';
/** The key as in `KeyboardEvent.key`, in lower case, and `'key:space'` for the space bar. */
export type KeyGesture = `key:${string}`;
export type GestureName = WithGestureModifiers<
  DragGesture | KeyGesture | PinchGesture | PressGesture | 'move' | 'wheel'
>;

/** `'event'` only emits the `gesture` event of the plot. `false` turns the gesture off. */
export type GestureAction<TAction> = TAction | 'event' | false;

/**
 * What each gesture does. Gestures that are left out keep their default. The
 * entry with the most held modifiers wins, so `'drag'` also covers Alt while
 * nothing is set for `'alt+drag'`.
 */
export type GestureMap<TDrag, TPress, TWheel, TPinch, TKey> =
  & { readonly [K in WithGestureModifiers<DragGesture>]?: GestureAction<TDrag> }
  & { readonly [K in WithGestureModifiers<PressGesture>]?: GestureAction<TPress> }
  & { readonly [K in WithGestureModifiers<'move'>]?: GestureAction<'inspect'> }
  & { readonly [K in WithGestureModifiers<'wheel'>]?: GestureAction<TWheel> }
  & { readonly [K in WithGestureModifiers<PinchGesture>]?: GestureAction<TPinch> }
  & { readonly [K in WithGestureModifiers<KeyGesture>]?: GestureAction<TKey> };

export interface GesturePoint {
  readonly xCssPx: number;
  readonly yCssPx: number;
}

/** A gesture that is mapped to `'event'`. Drags and pinches have phases, all others only `commit`. */
export interface PlotGestureEvent {
  /** Wheel movement, as in `WheelEvent`. */
  readonly delta?: { readonly mode: number; readonly x: number; readonly y: number };
  /** Name without modifiers, for example `'touch-tap'` or `'key:f'`. */
  readonly gesture: string;
  /** Modifier keys held during the gesture. */
  readonly modifiers: InputModifiers;
  /** For example to call `preventDefault()`. */
  readonly originalEvent: Event;
  /** Start, movement, end or cancellation of a drag. */
  readonly phase: BrushPhase;
  /** The subplot or axis where the gesture began. Null outside of them and for keys. */
  readonly plotId: string | null;
  /** Position in the plot, between the fingers for a pinch. Missing for keys. */
  readonly point?: GesturePoint;
  /** Distance between two fingers, relative to the start of the pinch. */
  readonly scale?: number;
  /** Where a drag or pinch began. */
  readonly startPoint?: GesturePoint;
}

const MODIFIERS = { alt: 2, ctrl: 8, meta: 1, shift: 4 } as const;
const GESTURES =
  /^(?:(?:right-|middle-)?(?:click|drag)|double-click|move|wheel|touch-(?:drag|hold-drag|pinch|tap|double-tap)|key:.+)$/u;
/** Default shortcuts also follow the position of the key on other keyboard layouts. */
const KEY_CODES: Readonly<Record<string, string>> = {
  Comma: ',', Digit0: '0', Equal: '+', Escape: 'escape', KeyQ: 'q', Minus: '-', Numpad0: '0', Period: '.', Space: 'space',
};

/** Any action as an object. `'pan'` and `{ action: 'pan' }` mean the same. */
export type ResolvedGestureAction = { readonly action: string } & Readonly<Record<string, unknown>>;

interface PressedKey {
  readonly action: ResolvedGestureAction;
  readonly gesture: string;
  /** The application assigned the key. */
  readonly own: boolean;
}

export interface GestureResolver {
  /** The action of a gesture with the held modifiers. Null when it is off. */
  (gesture: string, modifiers: InputModifiers): ResolvedGestureAction | null;
  /**
   * Keys of the application only match the held Alt, Ctrl and Meta keys that they
   * name, so `'key:f'` leaves Ctrl+F to the browser. `strict` does the same for the defaults.
   */
  key(event: NormalizedKeyEvent, strict?: boolean): PressedKey | null;
}

const maskOf = (held: InputModifiers): number =>
  (held.altKey ? MODIFIERS.alt : 0) + (held.ctrlKey ? MODIFIERS.ctrl : 0) +
  (held.metaKey ? MODIFIERS.meta : 0) + (held.shiftKey ? MODIFIERS.shift : 0);
const countOf = (mask: number): number =>
  Object.values(MODIFIERS).reduce((count, bit) => count + (mask & bit ? 1 : 0), 0);

/** Reads the defaults of a chart and the map of the application on top of them. */
export function createGestureResolver(
  ...maps: readonly (Readonly<Record<string, unknown>> | undefined)[]
): GestureResolver {
  const entries = new Map<string, { action: ResolvedGestureAction | null; mask: number; own: boolean }[]>();
  for (const [index, map] of maps.entries()) {
    for (const [name, value] of Object.entries(map ?? {})) {
      if (value === undefined) continue;
      let gesture = name;
      let mask = 0;
      for (let match; (match = /^(alt|ctrl|meta|shift)\+(?=.)/u.exec(gesture)) !== null;) {
        mask |= MODIFIERS[match[1] as GestureModifier];
        gesture = gesture.slice(match[0].length);
      }
      if (!GESTURES.test(gesture)) throw new TypeError(`Unknown gesture "${name}".`);
      if (gesture.startsWith('key:')) gesture = gesture.toLowerCase();
      const action = value === false
        ? null
        : (typeof value === 'string' ? { action: value } : value) as ResolvedGestureAction;
      const others = (entries.get(gesture) ?? []).filter((entry) => entry.mask !== mask);
      entries.set(gesture, [...others, { action, mask, own: index > 0 }]
        .sort((left, right) => countOf(right.mask) - countOf(left.mask) || right.mask - left.mask));
    }
  }
  const find = (gesture: string, modifiers: InputModifiers, strict = false) => {
    const held = maskOf(modifiers);
    return entries.get(gesture)?.find(({ mask, own }) =>
      (mask & held) === mask && (!(strict || (own && gesture.startsWith('key:'))) || (held & ~mask & ~MODIFIERS.shift) === 0));
  };
  return Object.assign(
    (gesture: string, modifiers: InputModifiers) => find(gesture, modifiers)?.action ?? null,
    {
      key(event: NormalizedKeyEvent, strict = false) {
        // Browsers send key events without a key, for example when they fill in a form.
        const label = (event.key as string | undefined)?.toLowerCase();
        const name = label === ' ' || label === 'spacebar' ? 'space' : label;
        for (const key of [name, KEY_CODES[event.code]]) {
          const entry = key === undefined ? undefined : find(`key:${key}`, event.modifiers, strict);
          // Keys of the application go by their label alone.
          if (entry !== undefined && (key === name || !entry.own)) {
            // What users type into a field near the plot stays there.
            if (entry.own && isEditableTarget(event.originalEvent?.target ?? null)) return null;
            return entry.action && { action: entry.action, gesture: `key:${key}`, own: entry.own };
          }
        }
        return null;
      },
    },
  );
}

/** Whether the plot itself reacts. Gestures that are off or only reported leave it alone. */
export function changesPlot(action: ResolvedGestureAction | null): action is ResolvedGestureAction {
  return action !== null && action.action !== 'event';
}

/** Movement up to this distance still counts as a click. */
const CLICK_MAX_MOVE_CSS_PX = 3;
export const MOUSE_DRAGS = ['drag', 'middle-drag', 'right-drag'] as const;
export const MOUSE_CLICKS = ['click', 'middle-click', 'right-click'] as const;

/** The defaults of plots with two axes. */
export const XY_GESTURES: Readonly<Record<string, unknown>> = {
  'alt+shift+drag': { action: 'zoom', axisMode: 'xy' },
  'alt+wheel': { action: 'zoom', axisMode: 'x' },
  'ctrl+alt+shift+drag': false,
  'ctrl+right-drag': { action: 'select', kind: 'append' },
  'ctrl+shift+right-drag': 'measure',
  'ctrl+wheel': { action: 'zoom', axisMode: 'xy' },
  drag: 'zoom',
  'key:escape': 'clear',
  'key:q': 'undo',
  'key:space': 'lasso',
  'meta+alt+shift+drag': false,
  'middle-click': 'undo',
  'middle-drag': 'pan',
  'right-drag': 'select',
  'shift+drag': false,
  'shift+middle-click': false,
  'shift+middle-drag': false,
  'shift+move': 'inspect',
  'shift+right-drag': 'measure',
  'shift+wheel': { action: 'zoom', axisMode: 'y' },
  'touch-double-tap': 'undo',
  'touch-drag': 'zoom',
  'touch-hold-drag': 'select',
  'touch-pinch': 'zoom',
  'touch-tap': 'inspect',
  wheel: 'adjust',
};

/** Whether the button of a press only reports clicks. Details then stay until the press really drags. */
export function reportsClick(gestures: GestureResolver, event: NormalizedPointerEvent): boolean {
  const click = MOUSE_CLICKS[event.button];
  return click !== undefined && gestures(click, event.modifiers)?.action === 'event';
}

interface Click {
  readonly action: ResolvedGestureAction;
  readonly event: NormalizedPointerEvent;
  readonly gesture: string;
}

/** Tells a click from the drag that begins with the same press. */
export function createClickTracker() {
  let pressed: Click | null = null;
  return {
    /** Whether the press can still become a click. */
    isPending: () => pressed !== null,
    press(event: NormalizedPointerEvent, gesture: string, action: ResolvedGestureAction): void {
      pressed = { action, event, gesture };
    },
    /** The click that this event completes. */
    take(event: NormalizedPointerEvent): Click | null {
      if (pressed === null || event.pointerId !== pressed.event.pointerId) return null;
      const { x, y } = pressed.event.host;
      const click = pressed;
      if (event.type !== 'pointermove' || Math.hypot(event.host.x - x, event.host.y - y) > CLICK_MAX_MOVE_CSS_PX) {
        pressed = null;
      }
      return event.type === 'pointerup' && Math.hypot(event.host.x - x, event.host.y - y) <= CLICK_MAX_MOVE_CSS_PX
        ? click
        : null;
    },
  };
}

export function createGestureEvent(
  gesture: string,
  phase: BrushPhase,
  plotId: string | null,
  event: Pick<NormalizedPointerEvent, 'modifiers' | 'originalEvent'> & Partial<Pick<NormalizedPointerEvent, 'host'>>,
  details: Pick<PlotGestureEvent, 'delta' | 'scale' | 'startPoint'> = {},
): PlotGestureEvent {
  const { host, modifiers, originalEvent } = event;
  return {
    gesture, modifiers: { ...modifiers }, originalEvent, phase, plotId,
    ...(host && { point: { xCssPx: host.x, yCssPx: host.y } }),
    ...details,
  };
}

/** Whether a press belongs to a control on top of the plot, like a button of the application. */
export function isInteractivePointerTarget(target: EventTarget | null): boolean {
  return typeof (target as Element | null)?.closest === 'function' &&
    (target as Element).closest('a,button,input,select,textarea,[contenteditable="true"],[role="button"]') !== null;
}

/**
 * The range that keeps the value under the start position below the current one.
 * `from` and `to` are the pixels of `min` and `max`.
 */
export function moveAxisRange(
  range: { readonly max: number; readonly min: number },
  { current, from, scale, start, to }: {
    readonly current: number; readonly from: number; readonly scale: number; readonly start: number; readonly to: number;
  },
): { max: number; min: number } {
  const span = range.max - range.min;
  const anchor = range.min + (start - from) / (to - from) * span;
  const nextSpan = Math.max(span / scale, Math.min(span, 1e-9));
  const min = anchor - (current - from) / (to - from) * nextSpan;
  return Number.isFinite(min) ? { max: min + nextSpan, min } : { max: range.max, min: range.min };
}

export function capturePointer(event: Event | undefined, pointerId: number): void {
  const target = event?.currentTarget;
  if (
    target !== null &&
    target !== undefined &&
    'setPointerCapture' in target &&
    typeof target.setPointerCapture === 'function'
  ) {
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Some browser targets reject capture for synthetic or already-ended pointers.
    }
  }
}

export function consumeNativeInteraction(event: Event | undefined): void {
  event?.preventDefault();
  event?.stopPropagation();
  event?.stopImmediatePropagation();
}

export function eventStartedInsideInputTarget(event: Event, inputTarget: HTMLElement): boolean {
  const target = event.target;
  const NodeCtor = inputTarget.ownerDocument.defaultView?.Node ?? globalThis.Node;
  return (
    target !== null &&
    typeof NodeCtor !== 'undefined' &&
    target instanceof NodeCtor &&
    inputTarget.contains(target)
  );
}

export function modifiersMatch(
  actual: InputModifiers,
  expected: Partial<InputModifiers> | undefined,
): boolean {
  const normalizedExpected = expected ?? {};
  return (
    actual.altKey === (normalizedExpected.altKey ?? false) &&
    actual.ctrlKey === (normalizedExpected.ctrlKey ?? false) &&
    actual.metaKey === (normalizedExpected.metaKey ?? false) &&
    actual.shiftKey === (normalizedExpected.shiftKey ?? false)
  );
}

export function isTouchEvent(event: Event): boolean {
  return (event as PointerEvent).pointerType === 'touch';
}

export function withHeldShiftModifier(
  event: NormalizedPointerEvent,
  shiftHeld: boolean,
): NormalizedPointerEvent {
  if (!shiftHeld || event.modifiers.shiftKey) {
    return event;
  }

  return {
    ...event,
    modifiers: {
      ...event.modifiers,
      shiftKey: true,
    },
  };
}

/** Whether keys belong to a form field or editable text. */
export function isEditableTarget(target: EventTarget | null): boolean {
  let current: unknown = target;
  while (current !== null && typeof current === 'object') {
    const element = current as {
      readonly isContentEditable?: boolean;
      readonly parentElement?: unknown;
      readonly tagName?: string;
    };
    const tagName = element.tagName?.toLowerCase();
    if (
      element.isContentEditable === true ||
      tagName === 'input' ||
      tagName === 'select' ||
      tagName === 'textarea'
    ) {
      return true;
    }
    current = element.parentElement ?? null;
  }
  return false;
}
