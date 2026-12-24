import { addEventListenerDisposable, DisposableStack } from '../../plot-engine/core/disposable.js';
import { capturePointer } from '../../plot-engine/core/gestures.js';
import { SCROLLBAR_SIZE } from '../core/layout.js';

const MIN_THUMB_CSS_PX = 32;

interface ScrollState {
  /** Size of everything and of the visible part, in any unit. */
  readonly content: number;
  readonly position: number;
  readonly visible: number;
}

export interface TableScrollbar {
  readonly element: HTMLDivElement;
  dispose(): void;
  /** Marks along the bar, from 0 for nothing to 1. */
  drawMarks(shares: Float32Array | null, color: string): void;
  layout(rect: { readonly height: number; readonly left: number; readonly top: number; readonly width: number } | null): void;
  update(state: ScrollState): void;
}

/** A scrollbar for more rows than the browser can scroll. An element cannot be higher than some million pixels. */
export function createTableScrollbar(
  document: Document, axis: 'x' | 'y', onScroll: (position: number, phase: 'commit' | 'preview') => void,
): TableScrollbar {
  const element = document.createElement('div');
  element.className = `table-plot-scrollbar table-plot-scrollbar-${axis}`;
  // The keyboard scrolls the rows themselves.
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, { overflow: 'hidden', position: 'absolute' });
  const marks = axis === 'y' ? document.createElement('canvas') : null;
  if (marks !== null) {
    Object.assign(marks.style, { inset: '0', pointerEvents: 'none', position: 'absolute' });
    element.append(marks);
  }
  const thumb = document.createElement('div');
  thumb.className = 'table-plot-scrollbar-thumb';
  Object.assign(thumb.style, { boxSizing: 'border-box', left: '0', position: 'absolute', top: '0' });
  element.append(thumb);
  const disposables = new DisposableStack();
  disposables.defer(() => element.remove());
  let length = 0;
  let state: ScrollState = { content: 0, position: 0, visible: 0 };
  let drag: { readonly grip: number; readonly pointerId: number } | null = null;

  const getThumb = () => {
    const share = state.content <= 0 ? 1 : Math.min(1, state.visible / state.content);
    const size = Math.min(length, Math.max(MIN_THUMB_CSS_PX, share * length));
    const range = Math.max(0, state.content - state.visible);
    return { range, size, start: range === 0 ? 0 : state.position / range * (length - size) };
  };
  const getOffset = (event: PointerEvent) => {
    const rect = element.getBoundingClientRect();
    return axis === 'y' ? event.clientY - rect.top : event.clientX - rect.left;
  };
  const moveTo = (offset: number, phase: 'commit' | 'preview') => {
    const { range, size } = getThumb();
    if (length <= size) return;
    onScroll(Math.min(1, Math.max(0, (offset - drag!.grip) / (length - size))) * range, phase);
  };
  disposables.add(addEventListenerDisposable(element, 'pointerdown', (event) => {
    if (drag !== null || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    event.stopPropagation();
    capturePointer(event, event.pointerId);
    const offset = getOffset(event);
    const { size, start } = getThumb();
    const isOnThumb = offset >= start && offset <= start + size;
    drag = { grip: isOnThumb ? offset - start : size / 2, pointerId: event.pointerId };
    thumb.dataset.active = '';
    if (!isOnThumb) moveTo(offset, 'preview');
  }));
  disposables.add(addEventListenerDisposable(element, 'pointermove', (event) => {
    if (event.pointerId === drag?.pointerId) moveTo(getOffset(event), 'preview');
  }));
  for (const type of ['pointerup', 'pointercancel'] as const) {
    disposables.add(addEventListenerDisposable(element, type, (event) => {
      if (event.pointerId !== drag?.pointerId) return;
      if (type === 'pointerup') moveTo(getOffset(event), 'commit');
      else onScroll(state.position, 'commit');
      drag = null;
      delete thumb.dataset.active;
    }));
  }

  return {
    element,
    dispose: () => disposables.dispose(),
    drawMarks(shares, color) {
      if (marks === null) return;
      marks.width = SCROLLBAR_SIZE;
      marks.height = Math.max(1, shares?.length ?? 1);
      marks.style.width = '100%';
      marks.style.height = '100%';
      const context = marks.getContext('2d');
      if (context === null || shares === null) return;
      context.fillStyle = color;
      shares.forEach((share, y) => {
        if (share === 0) return;
        context.globalAlpha = 0.4 + 0.6 * share;
        context.fillRect(0, y, SCROLLBAR_SIZE, 2);
      });
    },
    layout(rect) {
      element.hidden = rect === null;
      element.style.display = rect === null ? 'none' : '';
      if (rect === null) return;
      length = axis === 'y' ? rect.height : rect.width;
      for (const key of ['height', 'left', 'top', 'width'] as const) element.style[key] = `${rect[key]}px`;
    },
    update(next) {
      state = next;
      const { range, size, start } = getThumb();
      thumb.style.display = range <= 0 ? 'none' : '';
      thumb.style[axis === 'y' ? 'height' : 'width'] = `${size}px`;
      thumb.style[axis === 'y' ? 'width' : 'height'] = '100%';
      thumb.style.transform = axis === 'y' ? `translateY(${start}px)` : `translateX(${start}px)`;
    },
  };
}
