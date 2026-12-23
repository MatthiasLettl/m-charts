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

export function onLassoKeyChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
