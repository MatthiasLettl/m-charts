/** A place in a picture without a distorted side: its middle, and how much of it is visible from top to bottom. */
export interface Place { readonly span: number; readonly x: number; readonly y: number }
interface Rect { readonly heightCssPx: number; readonly widthCssPx: number }

/** Both axes in the same scale, whatever shape the chart has. */
export function toViewport({ span, x, y }: Place, { heightCssPx, widthCssPx }: Rect, plotId: string) {
  const halfWidth = span * widthCssPx / Math.max(1, heightCssPx) / 2;
  return { x: { max: x + halfWidth, min: x - halfWidth }, yByPlot: { [plotId]: { max: y + span / 2, min: y - span / 2 } } };
}

/** The place that shows all of a viewport, also of one that someone drew in another shape than the picture. */
export function toPlace({ x, yByPlot }: ReturnType<typeof toViewport>, { heightCssPx, widthCssPx }: Rect, plotId: string): Place {
  const y = yByPlot[plotId]!;
  return { span: Math.max(y.max - y.min, (x.max - x.min) * heightCssPx / Math.max(1, widthCssPx)), x: (x.min + x.max) / 2, y: (y.min + y.max) / 2 };
}

/** Shows a circle of this radius completely, on wide and on narrow screens. */
export const fitSpan = (radius: number, { heightCssPx, widthCssPx }: Rect) => 2 * radius * Math.max(1, heightCssPx / Math.max(1, widthCssPx));

/** How far the stars reach to the left and right, and up and down. */
const SKY = { x: 4.95, y: 2.475 } as const;
/** The largest picture without an end of the sky in it. */
export const getFarthestSpan = (home: number, { heightCssPx, widthCssPx }: Rect) => (
  Math.max(home, Math.min(home * 2.5, 2 * SKY.y, 2 * SKY.x * heightCssPx / Math.max(1, widthCssPx)))
);
/** The closest place that shows nothing but sky. */
export function stayInSky({ span, x, y }: Place, home: number, rect: Rect): Place {
  const next = Math.min(span, getFarthestSpan(home, rect));
  const clamp = (value: number, room: number) => Math.max(-Math.max(0, room), Math.min(Math.max(0, room), value));
  return { span: next, x: clamp(x, SKY.x - next * rect.widthCssPx / Math.max(1, rect.heightCssPx) / 2), y: clamp(y, SKY.y - next / 2) };
}

export const easeInOut = (share: number) => (share < 0.5 ? 4 * share ** 3 : 1 - (2 - 2 * share) ** 3 / 2);

/** Where a flight is after a share of its time. The target keeps its direction, so it never leaves the picture on the way in. */
export function getFlightPlace(from: Place, to: Place, share: number): Place {
  if (share >= 1) return to;
  const span = from.span * (to.span / from.span) ** share;
  const rest = Math.abs(from.span - to.span) < 1e-3 * from.span ? 1 - share : (span - to.span) / (from.span - to.span);
  return { span, x: to.x + (from.x - to.x) * rest, y: to.y + (from.y - to.y) * rest };
}

export const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Calls `step` once per frame with the share of the time that has passed. Stops with the signal, also while the page is hidden and has no frames. */
export function animate(durationMs: number, signal: AbortSignal, step: (share: number) => void): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let startedAt: number | null = null;
    let frame = 0;
    signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame);
      resolve(false);
    }, { once: true });
    const tick = (now: number) => {
      startedAt ??= now;
      const share = durationMs <= 0 ? 1 : Math.min(1, (now - startedAt) / durationMs);
      step(share);
      if (share >= 1) resolve(true);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });
}

/** Resolves early when the signal aborts. */
export const wait = (durationMs: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (signal.aborted) {
    resolve();
    return;
  }
  const timer = setTimeout(resolve, durationMs);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    resolve();
  }, { once: true });
});
