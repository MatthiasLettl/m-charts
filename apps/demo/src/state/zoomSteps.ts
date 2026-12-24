/** All charts except parallel coordinates report every zoom, and the page keeps the steps. */
export function trackZoom<View>(home: View, start: View, show: (view: View) => void, onZoom: (zoomed: boolean) => void) {
  const steps: View[] = start === home ? [] : [home];
  let current = start;
  onZoom(steps.length > 0);
  let wheelAt = -Infinity;
  return {
    /** Undefined while everything is visible. */
    get: () => (steps.length > 0 ? current : undefined),
    change({ phase, reason }: { phase: string; reason: string }, view: View) {
      if (phase === 'commit' && (reason === 'stream' || reason === 'fit')) {
        // A growing table shows all of its rows, which is where the next zoom starts.
        wheelAt = -Infinity;
        steps.length = 0;
        current = view;
        onZoom(false);
        return;
      }
      // Scrolling a table or jumping to a row is no step. Going back returns to where the zoom began.
      if (phase === 'commit' && ['programmatic', 'resize', 'rows', 'scroll', 'sort'].includes(reason)) current = view;
      if (phase !== 'commit' || !['drag', 'navigator', 'rectangle-zoom', 'rotate', 'wheel', 'zoom'].includes(reason)) return;
      // Turning the wheel is one step, not one per notch.
      const isWheel = reason === 'wheel' || reason === 'zoom';
      const goesOn = isWheel && performance.now() - wheelAt < 500;
      wheelAt = isWheel ? performance.now() : -Infinity;
      if (!goesOn) steps.push(current);
      current = view;
      onZoom(true);
    },
    reset() {
      wheelAt = -Infinity;
      steps.length = 0;
      current = home;
      show(home);
      onZoom(false);
    },
    undo() {
      wheelAt = -Infinity;
      const view = steps.pop();
      if (view === undefined) return;
      current = view;
      show(view);
      onZoom(steps.length > 0);
    },
  };
}
