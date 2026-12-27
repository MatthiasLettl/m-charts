import { useSyncExternalStore } from 'react';

import { createFrameMeter, isNewPicture, type DrawMetrics } from './frameMeter.ts';

/** How the charts of a page keep up with the visitor. */
export interface LiveNumbers {
  /** How long the page could not react during the last step. */
  readonly blockedMs: number | null;
  readonly fps: number;
  /** Whether a chart drew a moment ago. At rest it draws nothing. */
  readonly isMoving: boolean;
  /** From the last input until its picture was on the screen. */
  readonly stepMs: number | null;
}

/** Parallel plots tell the time of a drawing only. */
type Drawing = DrawMetrics | { readonly rendererRedrawMs?: number | null };

/** What the visitor did. It is over with the picture that it leads to. */
interface Step {
  readonly at: number;
  blockedMs: number;
}

const ON_KEY = 'm-charts-live-numbers';
const PUBLISH_MS = 250;
/** Moves of a drag follow each other, so only the latest one can be behind a picture. */
const MOVE_MS = 100;
/** Filters of a billion rows take a while. After that, a picture has another cause. */
const ACTION_MS = 10_000;
const MOVES = ['pointermove', 'wheel'];
const ACTIONS = ['change', 'click', 'input', 'keydown', 'pointerup'];
const NONE: LiveNumbers = { blockedMs: null, fps: 0, isMoving: false, stepMs: null };

const listeners = new Set<() => void>();
const meter = createFrameMeter();
let isOn = readIsOn();
let numbers = NONE;
let isMeasuring = false;
let action: Step | null = null;
let move: Step | null = null;
/** The last action, until a histogram has counted for it. Before that, it draws its old bars once more. */
let counting: Step | null = null;
let hasCounted = false;
let isAwaitingFrame = false;
/** When the page could last react. */
let lastFree = 0;

function readIsOn(): boolean {
  try {
    return sessionStorage.getItem(ON_KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether a move led to no picture. */
const isOver = ({ at, blockedMs }: Step, now: number) => now - at > MOVE_MS + blockedMs;

/** The next picture answers this, for changes that come from no input, such as the steps of an animation. */
export function beginStep(at = performance.now()) {
  if (isMeasuring) counting = action = { at, blockedMs: 0 };
}

/** A chart drew. Several charts on one page need a name each. */
export function noteDrawing(drawing: Drawing, chart?: string) {
  if (!isMeasuring) return;
  const event = 'phase' in drawing ? drawing : { durationMs: drawing.rendererRedrawMs ?? undefined, phase: drawing.rendererRedrawMs == null ? '' : 'render' };
  meter.metrics(event, chart);
  if (event.phase === 'aggregation') hasCounted = true;
  if (!isNewPicture(event)) return;
  const now = performance.now();
  if (move !== null && isOver(move, now)) move = null;
  if (action !== null && now - action.at > ACTION_MS) action = null;
  if (counting !== null && now - counting.at > ACTION_MS) counting = null;
  const counted = hasCounted ? counting : null;
  if (hasCounted) counting = null;
  hasCounted = false;
  // The end of a drag starts a step of its own, and the moves before it have led to no picture.
  const step = counted ?? (action !== null && action.at >= (move?.at ?? 0) ? action : move);
  if (step === null || isAwaitingFrame) return;
  if (step === action) action = null;
  move = null;
  isAwaitingFrame = true;
  // The screen shows the picture with the next frame.
  requestAnimationFrame((at) => {
    isAwaitingFrame = false;
    numbers = { ...numbers, blockedMs: Math.max(step.blockedMs, performance.now() - lastFree), stepMs: Math.max(0, at - step.at) };
  });
}

/** Measures until the returned function is called. */
export function startLiveNumbers(): () => void {
  isMeasuring = true;
  const events = new AbortController();
  const options = { capture: true, passive: true, signal: events.signal };
  for (const type of ACTIONS) window.addEventListener(type, ({ timeStamp }) => beginStep(timeStamp), options);
  // Bars that change during a drag are no answer to the action before.
  window.addEventListener('pointerdown', () => { counting = null; }, options);
  for (const type of MOVES) {
    window.addEventListener(type, ({ timeStamp }) => {
      if (move === null || isOver(move, timeStamp)) move = { at: timeStamp, blockedMs: 0 };
      if (type === 'wheel') counting = move;
    }, options);
  }
  // A page that can react answers this chain every few milliseconds.
  const { port1, port2 } = new MessageChannel();
  lastFree = performance.now();
  let timer = 0;
  port1.onmessage = () => {
    const now = performance.now();
    for (const step of [action, move, counting]) if (step !== null) step.blockedMs = Math.max(step.blockedMs, now - lastFree);
    lastFree = now;
    timer = window.setTimeout(() => port2.postMessage(null));
  };
  port2.postMessage(null);
  const publishing = window.setInterval(() => {
    const { fps, isMoving } = meter.getStats();
    numbers = { ...numbers, fps, isMoving };
    for (const listener of listeners) listener();
  }, PUBLISH_MS);
  return () => {
    isMeasuring = false;
    events.abort();
    clearInterval(publishing);
    clearTimeout(timer);
    port1.close();
    meter.reset();
    [action, move, counting, numbers] = [null, null, null, NONE];
  };
}

function setIsOn(next: boolean) {
  isOn = next;
  try {
    sessionStorage.setItem(ON_KEY, next ? '1' : '0');
  } catch {
    // The switch then only holds for this page.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const useLiveNumbersSwitch = () => [useSyncExternalStore(subscribe, () => isOn), setIsOn] as const;

export const useLiveNumbers = () => useSyncExternalStore(subscribe, () => numbers);
