/** Holding the space bar turns a selection into a free shape, as on the page of the scatter plot. */
let isHeld = false;

window.addEventListener('keydown', ({ code }) => { if (code === 'Space') isHeld = true; }, true);
window.addEventListener('keyup', ({ code }) => { if (code === 'Space') isHeld = false; }, true);
window.addEventListener('blur', () => { isHeld = false; });

export const isLassoKeyHeld = () => isHeld;
