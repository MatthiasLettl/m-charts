import type { ThemeMode } from '../../../state/themeMode.ts';
import type { PlotRenderer } from '@matthiaslettl/m-charts';

import { createLazyIndexedArray } from '../../../data/identity.ts';
import { loadLabRows } from '../../../data/lab/loadLabRows.ts';
import { animate, getFlightPlace, wait, type Place } from '../camera.ts';
import { createFrameMeter, median, quantile, type FrameMeter } from '../frameMeter.ts';
import { createSky, getSkyTheme, type Sky } from '../skyPlot.ts';
import type { Step, StepResult } from './runDeviceTest.ts';

const WARM_UP_MS = 700;
const FLIGHT_MS = 2200;
/** Lets the browser return the memory of the last level. */
const REST_MS = 250;
const MANY_GAPS = 2000;

const nextFrame = () => new Promise<number>((resolve) => { requestAnimationFrame(resolve); });

/** Milliseconds between two pictures of this screen, without any chart. */
export async function measureScreen(signal: AbortSignal): Promise<number> {
  const gaps: number[] = [];
  let last = await nextFrame();
  while (gaps.length < 45 && !signal.aborted) {
    const now = await nextFrame();
    gaps.push(now - last);
    last = now;
  }
  return median(gaps);
}

/** Waits until the graphics card has done all it was asked for. */
async function drain({ plot }: Sky, host: HTMLElement) {
  if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
  if (plot.renderer !== 'webgl2') return;
  for (const canvas of host.querySelectorAll('canvas')) {
    const gl = canvas.getContext('webgl2');
    gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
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
export async function measureStep({ count, isOtherRenderer = false, isSmall = false }: Step, { looks, meter, renderer, signal, stage, themeMode }: {
  looks: 'density' | 'points';
  /** Also shows the running level to the visitor. */
  meter: FrameMeter;
  renderer: Exclude<PlotRenderer, 'auto'>;
  signal: AbortSignal;
  stage: HTMLElement;
  themeMode: ThemeMode;
}): Promise<StepResult> {
  const rows = await loadLabRows({ count, isDark: themeMode === 'dark', kind: 'swarm' }, signal);
  const host = document.createElement('div');
  // Half the width and height, enlarged to the same size.
  host.style.cssText = isSmall ? 'width:50%;height:50%;transform:scale(2);transform-origin:0 0' : 'width:100%;height:100%';
  stage.replaceChildren(host);
  const own = createFrameMeter(MANY_GAPS);
  let sky: Sky | null = null;
  try {
    const startedAt = performance.now();
    sky = await createSky(host, {
      canvasLabel: '', columns: { color: rows.color, colorFormat: 'rgba32', ids: createLazyIndexedArray(count, String), x: rows.x, y: { y: rows.y } },
      meter: { ...own, draw() { own.draw(); meter.draw(); }, metrics(event) { own.metrics(event); meter.metrics(event); } },
      opacityScale: looks === 'points' ? 0.5 : 1, overviewMode: looks, pointSizeScale: 0.35, radius: 1,
      renderer: isOtherRenderer ? (renderer === 'webgpu' ? 'webgl2' : 'webgpu') : renderer, signal, theme: getSkyTheme(themeMode),
    });
    await sky.plot.ready;
    await drain(sky, host);
    const startMs = performance.now() - startedAt;

    const { show } = sky;
    const trip = getTrip(sky.home());
    await animate(WARM_UP_MS, signal, (share) => show(trip(share * 0.3)));
    own.reset();
    const flownAt = performance.now();
    await animate(FLIGHT_MS, signal, (share) => show(trip(share)));
    const flownMs = performance.now() - flownAt;
    const gaps = [...own.gaps];

    const committedAt = performance.now();
    show(trip(0));
    await nextFrame();
    await drain(sky, host);
    const completeMs = performance.now() - committedAt;
    const { drawnPoints } = own.readNow();

    const selectedAt = performance.now();
    await sky.plot.commands.selectLassoAsync({ kind: 'replace', plotId: sky.plotId, points: LASSO, signal, yKey: 'y' });
    const selectMs = performance.now() - selectedAt;
    signal.throwIfAborted();
    return {
      completeMs, count, drawnPoints, isOtherRenderer, isSmall, renderer: sky.plot.renderer, selectMs, startMs,
      // Too slow for a single pair of pictures.
      fps: gaps.length === 0 ? 1000 / flownMs : 1000 * gaps.length / gaps.reduce((sum, gap) => sum + gap, 0),
      slowestMs: gaps.length === 0 ? flownMs : quantile(gaps, 0.95),
    };
  } finally {
    sky?.dispose();
    own.reset();
    host.remove();
    await wait(REST_MS, signal);
  }
}

/** A ring through the arms, with about a third of all points in it. */
const LASSO = Array.from({ length: 24 }, (_, corner) => {
  const angle = corner / 24 * 2 * Math.PI;
  return { x: 0.15 + 0.3 * Math.cos(angle), y: 0.1 + 0.3 * Math.sin(angle) };
});
