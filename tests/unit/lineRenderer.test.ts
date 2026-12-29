import assert from 'node:assert/strict';

import { LineRenderer, type LineDrawMetrics } from '../../packages/m-charts/src/m-line/core/lineRenderer.ts';

// Time only passes where this test says so, and frames and timers wait for it.
let now = 1_000;
let nextId = 1;
const waiting = new Map<number, { readonly at: number; readonly isFrame: boolean; readonly run: (time: number) => void }>();
const wait = (at: number, isFrame: boolean, run: (time: number) => void) => {
  waiting.set(nextId, { at, isFrame, run });
  return nextId++;
};
const FRAME_MS = 1000 / 60;
const { cancelAnimationFrame, clearTimeout, requestAnimationFrame, setTimeout } = globalThis;
performance.now = () => now;
Object.assign(globalThis, {
  cancelAnimationFrame: (id: number) => waiting.delete(id),
  clearTimeout: (id: number) => waiting.delete(id),
  requestAnimationFrame: (run: (time: number) => void) => wait((Math.floor(now / FRAME_MS + 1e-6) + 1) * FRAME_MS, true, run),
  setTimeout: (run: () => void, ms: number) => wait(now + ms, false, run),
});

/** Draws nothing, but knows when a GPU would be done. */
class TestRenderer extends LineRenderer {
  readonly frames: { readonly at: number; readonly points: number }[] = [];
  /** When the GPU is done with each frame. */
  private readonly ends: number[] = [];

  constructor(private readonly pointsPerMs: number, seriesCount = 1_600, rowCount = 100) {
    const count = seriesCount * rowCount;
    super({
      canvas: { height: 0, width: 0 } as HTMLCanvasElement,
      columns: {
        ids: [], series: Uint16Array.from({ length: count }, (_, row) => row % seriesCount), x: Float64Array.from({ length: count }, (_, row) => Math.floor(row / seriesCount)),
        y: { a: Float32Array.from({ length: count }, (_, row) => (row % seriesCount) / seriesCount * 8 + Math.sin(row)) },
      },
      navigatorCssPx: 0, spec: { plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }] }], xLabel: 'X' }, viewport: getViewport(0),
    });
    this.resize(900, 700, 1);
  }

  get busyUntil(): number {
    return this.ends.at(-1) ?? 0;
  }

  protected countPendingFrames(): number {
    return this.ends.filter((end) => end > now).length;
  }

  protected drawFrame(): LineDrawMetrics {
    const points = this.scene.pointCount;
    this.frames.push({ at: now, points });
    this.ends.push(Math.max(now, this.busyUntil) + points / this.pointsPerMs);
    return { drawCalls: 1, uploadBytes: 0 };
  }

  protected release(): void {}
}

function getViewport(step: number) {
  return { x: { max: 80 + step / 50, min: 20 + step / 50 }, yByPlot: { p: { max: 10, min: -2 } } };
}

/** Lets time pass. Some browsers hold the next frame back until the GPU is done with the last one. */
function passTime(renderer: TestRenderer, ms: number, isHeldBack: boolean, pageMs = 0): void {
  const end = now + ms;
  for (;;) {
    const getTime = ({ at, isFrame }: { readonly at: number; readonly isFrame: boolean }) => isFrame && isHeldBack ? Math.max(at, renderer.busyUntil) : at;
    const next = [...waiting].sort(([, a], [, b]) => getTime(a) - getTime(b))[0];
    if (next === undefined || getTime(next[1]) > end) break;
    waiting.delete(next[0]);
    now = Math.max(now, getTime(next[1]));
    next[1].run(now);
    // The page has other work after each frame.
    if (next[1].isFrame) now += pageMs;
  }
  now = Math.max(now, end);
}

for (const isHeldBack of [false, true]) {
  for (const [name, pointsPerMs, pageMs] of [['fast GPU', 80_000, 0], ['busy page', 80_000, 45], ['slow GPU', 1_600, 0]] as const) {
    const renderer = new TestRenderer(pointsPerMs);
    passTime(renderer, 1_000, isHeldBack);
    const all = renderer.frames.at(-1)!.points;
    assert.ok(all > 20_000, `${all} points`);
    for (let step = 1; step <= 120; step += 1) {
      renderer.updateViewport(getViewport(step), { phase: 'preview' });
      passTime(renderer, FRAME_MS, isHeldBack, pageMs);
    }
    // What the last second of the gesture shows.
    const last = renderer.frames.filter(({ at }) => at > now - 1_000);
    const message = `${name}, ${isHeldBack ? 'held back' : 'free'}: ${last.length} frames of ${last.map(({ points }) => points).join()} of ${all} points`;
    if (name === 'slow GPU') {
      assert.ok(last.length > 35, message);
      assert.ok(last.every(({ points }) => points > all * 0.1 && points < all * 0.6), message);
    } else assert.ok(last.every(({ points }) => points > all * 0.9), message);
    renderer.updateViewport(getViewport(120), { phase: 'commit' });
    passTime(renderer, 1_000, isHeldBack);
    assert.ok(renderer.frames.at(-1)!.points > all * 0.9, `${name}: every line is there at rest`);
    renderer.dispose();
  }
}

// A few lines stay whole, however slow the GPU is.
{
  const renderer = new TestRenderer(100, 7, 20_000);
  const getView = (step: number) => ({ x: { max: 15_000 + step * 5, min: 5_000 + step * 5 }, yByPlot: { p: { max: 10, min: -2 } } });
  renderer.updateViewport(getView(0), { phase: 'commit' });
  passTime(renderer, 3_000, false);
  const all = renderer.frames.at(-1)!.points;
  assert.ok(all > 16_000, `${all} points`);
  for (let step = 1; step <= 120; step += 1) {
    renderer.updateViewport(getView(step), { phase: 'preview' });
    passTime(renderer, FRAME_MS, false);
  }
  const last = renderer.frames.slice(-5).map(({ points }) => points);
  assert.ok(last.every((points) => points > all * 0.9), `${last.join()} of ${all} points`);
  renderer.dispose();
}

// Other tests can follow in this process.
Object.assign(globalThis, { cancelAnimationFrame, clearTimeout, requestAnimationFrame, setTimeout });
Reflect.deleteProperty(performance, 'now');

console.log('line renderer tests passed');
