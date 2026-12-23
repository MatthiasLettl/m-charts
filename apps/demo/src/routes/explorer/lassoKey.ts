/** Holding the space bar turns a drag into a free shape, as on the page of the scatter plot. */
let isHeld = false;
let isKeyDown = false;
let isPressed = false;
const listeners = new Set<() => void>();

/** A drag ends as what it started as. */
function update(): void {
  if (isPressed || isHeld === isKeyDown) return;
  isHeld = isKeyDown;
  for (const listener of listeners) listener();
}

function setKey(isDown: boolean): void {
  isKeyDown = isDown;
  update();
}

// The plots handle the end of a drag first.
const release = () => setTimeout(() => {
  isPressed = false;
  update();
});

window.addEventListener('keydown', ({ code }) => { if (code === 'Space') setKey(true); }, true);
window.addEventListener('keyup', ({ code }) => { if (code === 'Space') setKey(false); }, true);
window.addEventListener('blur', () => setKey(false));
window.addEventListener('pointerdown', () => { isPressed = true; }, true);
window.addEventListener('pointerup', release, true);
window.addEventListener('pointercancel', release, true);

export const isLassoKeyHeld = () => isHeld;

/** Over the chart, the key neither scrolls the page nor presses the button that has the focus. */
export function watchLassoKey(chart: HTMLElement, listener: () => void): () => void {
  const watch = new AbortController();
  // A press that was over the chart belongs to it until its end, which is what a button reacts to.
  let isOurs = false;
  const keep = (event: KeyboardEvent) => {
    if (event.code !== 'Space') return;
    isOurs = chart.matches(':hover') || (isOurs && (event.repeat || event.type === 'keyup'));
    if (isOurs) event.preventDefault();
  };
  for (const type of ['keydown', 'keyup'] as const) window.addEventListener(type, keep, { capture: true, signal: watch.signal });
  listeners.add(listener);
  return () => {
    watch.abort();
    listeners.delete(listener);
  };
}
