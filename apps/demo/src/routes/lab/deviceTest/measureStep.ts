import type { ThemeMode } from '../../../state/themeMode.ts';
import type { PlotRenderer } from '@matthiaslettl/m-charts';

import { loadSwarm } from '../../../data/lab/loadLabRows.ts';
import { SWARM_GRID } from '../../../data/lab/swarm.ts';
import { animate, getFlightPlace, wait, type Place } from '../camera.ts';
import { getGaps, isNewPicture, isPicture, median, quantile, type DrawMetrics, type FrameMeter } from '../../../state/frameMeter.ts';
import { AXES, createSky, getSkyTheme, type Sky } from '../skyPlot.ts';
import type { PlotInfo } from '../useLabRun.ts';
import { describeSwarm } from './describeSwarm.ts';
import type { Step, StepResult } from './runDeviceTest.ts';

const WARM_UP_MS = 700;
const FLIGHT_MS = 2200;
/** Lets the browser return the memory of the last level. */
const REST_MS = 250;
/** No chart needs that long. Something went wrong without a word. */
const NO_PICTURE_MS = 20_000;

/** The driver or the browser took the graphics card away, usually because it had too much to do or to hold. */
export class GraphicsLostError extends Error {}

/** Ends with the signal, even when the work itself never does, as frames do not come while the page is hidden. */
export const until = <T,>(work: Promise<T>, signal: AbortSignal) => new Promise<T>((resolve, reject) => {
  const stop = () => reject(signal.reason);
  if (signal.aborted) {
    stop();
    return;
  }
  signal.addEventListener('abort', stop, { once: true });
  work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
});

/** Milliseconds between two pictures of this screen, without any chart. */
export async function measureScreen(signal: AbortSignal): Promise<number> {
  const times: number[] = [];
  await until(new Promise<void>((resolve) => {
    requestAnimationFrame(function tick(now) {
      times.push(now);
      if (times.length > 45 || signal.aborted) resolve();
      else requestAnimationFrame(tick);
    });
  }), signal).catch(() => {});
  const gaps = times.slice(1).map((time, index) => time - times[index]!);
  // Some clocks only know whole milliseconds, so one gap says little, and long ones are pictures that the browser left out.
  const usual = median(gaps);
  const near = gaps.filter((gap) => Math.abs(gap - usual) <= usual * 0.3);
  return near.reduce((sum, gap) => sum + gap, 0) / Math.max(1, near.length);
}

/** All pictures, and those with new points. The others only move the last one. */
function countPictures() {
  const all: number[] = [];
  const times: number[] = [];
  let isCounted = false;
  let onNext = () => {};
  return {
    all,
    metrics(event: DrawMetrics) {
      if (!isPicture(event)) return;
      const now = performance.now();
      // A new picture may replace a moved one before the screen shows it.
      if (!isCounted) {
        all.push(now);
        isCounted = true;
        requestAnimationFrame(() => { isCounted = false; });
      }
      if (!isNewPicture(event)) return;
      times.push(now);
      onNext();
    },
    next: (signal: AbortSignal) => until(new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The chart drew nothing.')), NO_PICTURE_MS);
      onNext = () => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    }), signal),
    times,
  };
}

/** Asks now and then. Reading a pixel would stop the page until the graphics card is done, and with it the button to cancel. */
export async function waitForWebgl(gl: WebGL2RenderingContext, signal: AbortSignal) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  while (fence !== null && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
    await wait(0, signal);
    signal.throwIfAborted();
  }
  gl.deleteSync(fence);
}

/** Waits until the graphics card has done all it was asked for. */
async function drain({ plot }: Sky, host: HTMLElement, signal: AbortSignal) {
  if ('waitForGpuIdle' in plot) await until((plot.waitForGpuIdle as () => Promise<void>)(), signal);
  if (plot.renderer !== 'webgl2') return;
  for (const canvas of host.querySelectorAll('canvas')) {
    const gl = canvas.getContext('webgl2');
    if (gl === null) continue;
    await waitForWebgl(gl, signal);
    // WebGL2 says so only when asked, and goes on with an empty buffer.
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new RangeError('The graphics card is out of memory.');
  }
}

/** The same trip for every level: into an arm, along it, and out again. */
function getTrip(home: Place): (share: number) => Place {
  const stops: readonly Place[] = [home, { span: home.span * 0.3, x: 0.35, y: 0.25 }, { span: home.span * 0.3, x: -0.3, y: 0.3 }, home];
  return (share) => {
    const at = Math.min(0.9999, share) * (stops.length - 1);
    const stop = Math.floor(at);
    return getFlightPlace(stops[stop]!, stops[stop + 1]!, at - stop);
  };
}

/** Draws one level on `stage` and takes the times. Leaves the stage empty. */
export async function measureStep({ count, isOtherRenderer = false, isSmall = false }: Step, { looks, meter, onStart, renderer, signal: testSignal, stage, themeMode }: {
  looks: 'density' | 'points';
  /** Shows the running level to the visitor. */
  meter: FrameMeter;
  /** What the running level draws with. */
  onStart: (info: PlotInfo) => void;
  renderer: Exclude<PlotRenderer, 'auto'>;
  signal: AbortSignal;
  stage: HTMLElement;
  themeMode: ThemeMode;
}): Promise<StepResult> {
  meter.reset();
  const swarm = describeSwarm(await loadSwarm(count, testSignal), themeMode === 'dark');
  const host = document.createElement('div');
  // Half the width and height, enlarged to the same size. The room for the axes stays as it is, and out of sight.
  host.style.cssText = isSmall ? `width:calc(50% + ${(AXES.left + AXES.right) / 2}px);height:calc(50% + ${(AXES.top + AXES.bottom) / 2}px);transform:translate(${-AXES.left}px,${-AXES.top}px) scale(2);transform-origin:0 0`
    : 'width:100%;height:100%';
  stage.replaceChildren(host);
  const level = new AbortController();
  const { signal } = level;
  const stop = () => level.abort(testSignal.reason);
  testSignal.addEventListener('abort', stop, { once: true });
  const pictures = countPictures();
  let sky: Sky | null = null;
  try {
    const startedAt = performance.now();
    sky = await createSky(host, {
      ...swarm, canvasLabel: '', meter, onMetrics: pictures.metrics, opacityScale: looks === 'points' ? 0.5 : 1, overviewMode: looks, pointSizeScale: 0.35, radius: 1,
      renderer: isOtherRenderer ? (renderer === 'webgpu' ? 'webgl2' : 'webgpu') : renderer, signal, theme: getSkyTheme(themeMode),
    });
    const { plot, plotId, show } = sky;
    onStart(plot.getDiagnostics());
    plot.on('contextlost', () => level.abort(new GraphicsLostError('The graphics card is gone.')));
    if (pictures.times.length === 0) await pictures.next(signal);
    await drain(sky, host, signal);
    const startMs = performance.now() - startedAt;

    const trip = getTrip(sky.home());
    /** Resolves once the last place is on the screen, with all points that belong there. */
    const showAll = async (share: number) => {
      const drawn = pictures.next(signal);
      show(trip(share));
      await drawn;
      await drain(sky!, host, signal);
    };
    await animate(WARM_UP_MS, signal, (share) => show(trip(share * 0.3)));
    signal.throwIfAborted();
    pictures.all.length = pictures.times.length = 0;
    const flownAt = performance.now();
    await animate(FLIGHT_MS, signal, (share) => show(trip(share)));
    signal.throwIfAborted();
    const landedAt = performance.now();
    const gaps = getGaps(pictures.all, flownAt, landedAt);
    const newGaps = getGaps(pictures.times, flownAt, landedAt);

    const committedAt = performance.now();
    await showAll(0.05);
    const completeMs = performance.now() - committedAt;
    await showAll(0);

    const selectedAt = performance.now();
    await until(plot.commands.selectLassoAsync({ kind: 'replace', plotId, points: LASSO, signal, yKey: 'y' }), signal);
    return {
      completeMs, count, fps: getRate(gaps), isOtherRenderer, isSmall, newPointsMs: quantile(newGaps, 0.95), newPointsPerSecond: getRate(newGaps),
      selectMs: performance.now() - selectedAt, slowestMs: quantile(gaps, 0.95), startMs,
    };
  } finally {
    testSignal.removeEventListener('abort', stop);
    sky?.dispose();
    swarm.clientView.view.dispose();
    host.remove();
    await wait(REST_MS, testSignal);
  }
}

const getRate = (gaps: readonly number[]) => 1000 * gaps.length / gaps.reduce((sum, gap) => sum + gap, 0);

/** A ring through the arms, with about a third of all points in it. */
const LASSO = Array.from({ length: 24 }, (_, corner) => {
  const { middle, steps } = SWARM_GRID;
  const angle = corner / 24 * 2 * Math.PI;
  return { x: middle + steps * (0.15 + 0.3 * Math.cos(angle)), y: middle + steps * (0.1 + 0.3 * Math.sin(angle)) };
});
