import {
  createDefaultLineAxes, createDefaultLineBindings, createLineStreamingPlot, type LineStreamBatch,
} from '@matthiaslettl/m-charts';

import { type Measurements, SENSOR_KEYS, SENSOR_RANGE as SHOWN } from '../../data/lab/sensors.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { getLineTheme } from '../../theme/plotTheme.ts';
import { isNewPicture, type FrameMeter } from '../../state/frameMeter.ts';
import { fitTicks, moveRange, stayInside, type Steering } from './steering.ts';
import { reportLoss, type PlotInfo } from './useLabRun.ts';

/** From the first sensor at the top to the last one at the bottom. */
export const SENSOR_COLORS = {
  dark: [[255, 112, 140], [255, 178, 90], [94, 226, 166], [84, 182, 255], [172, 138, 255]],
  light: [[206, 28, 84], [204, 88, 8], [4, 128, 84], [18, 92, 206], [106, 56, 206]],
} as const satisfies Record<ThemeMode, readonly (readonly [number, number, number])[]>;

const ID = 'sensors';
const BATCH_MS = 100;
export const WINDOW_SECONDS = 5;

export interface Stream {
  readonly dispose: () => void;
  /** With null it stays where it is. */
  readonly follow: (what: 'all' | 'latest' | null) => void;
  readonly getRowCount: () => number;
  readonly info: PlotInfo;
  /** The times at the axis follow the language. */
  readonly redrawAxes: () => void;
  readonly steering: Steering;
}

/** Rows that keep coming until the memory for them is full. */
async function* receive(rowsPerSecond: number, maxRows: number, signal: AbortSignal): AsyncGenerator<LineStreamBatch> {
  const worker = new Worker(new URL('../../data/lab/sensors.worker.ts', import.meta.url), { type: 'module' });
  const read = (count: number) => new Promise<Measurements>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Measurements>) => resolve(data);
    worker.onerror = ({ message }) => reject(new Error(message));
    worker.postMessage({ count, rowsPerSecond });
  });
  let startedAt = performance.now();
  let sent = 0;
  try {
    while (sent < maxRows && !signal.aborted) {
      // What was due while the page was busy or hidden comes in one piece, but only the last second of it.
      const late = performance.now() - startedAt + BATCH_MS - sent / rowsPerSecond * 1000;
      if (late > 1000) startedAt += late - 1000;
      const due = Math.floor((performance.now() - startedAt + BATCH_MS) / 1000 * rowsPerSecond);
      const count = Math.min(maxRows - sent, Math.max(1, due - sent));
      const { time, values } = await read(count);
      sent += count;
      yield { columns: { ids: new Array<string>(count).fill(''), x: time, y: values } };
      await new Promise((resolve) => setTimeout(resolve, BATCH_MS));
    }
  } finally {
    worker.terminate();
  }
}

export async function createStream(host: HTMLElement, { fail, formatTime, maxRows, meter, onFollow, renderer, rowsPerSecond, signal, themeMode }: {
  fail: (error: unknown) => void; formatTime: (seconds: number, digits: number) => string; maxRows: number; meter: FrameMeter; onFollow: (what: 'all' | 'latest' | null) => void;
  renderer: 'auto' | 'webgl2' | 'webgpu'; rowsPerSecond: number; signal: AbortSignal; themeMode: ThemeMode;
}): Promise<Stream> {
  const receiving = new AbortController();
  signal.addEventListener('abort', () => receiving.abort(signal.reason), { once: true });
  const colors = SENSOR_COLORS[themeMode];
  let following: 'all' | 'latest' | null = 'latest';
  let shownEnd = 0;
  const plot = await createLineStreamingPlot(host, {
    axisMode: 'x', canvasLabel: '',
    dataSource: {
      batches: receive(rowsPerSecond, maxRows, receiving.signal), expectedCount: maxRows, idAt: String,
      spec: { plots: [{ id: ID, label: '', lines: SENSOR_KEYS.map((yKey, index) => ({ color: [...colors[index]!, 255] as const, width: 1.25, yKey })) }], xLabel: '' },
    },
    mode: 'pan', navigatorCssPx: 0, renderer, requestTimestampQuery: true, signal, theme: getLineTheme(themeMode),
    viewport: { x: { max: WINDOW_SECONDS, min: 0 }, yByPlot: { [ID]: SHOWN } }, viewportPolicy: 'preserve',
  });
  plot.streaming.done.catch((error: unknown) => { if (!receiving.signal.aborted) fail(error); });
  let hasMoved = false;
  plot.on('viewportchange', () => { hasMoved = true; });
  // While the view stands still, the chart waits for some rows before it draws them. That is not slow.
  plot.on('metrics', (event) => {
    if (!hasMoved || !isNewPicture(event)) {
      meter.note(event);
      return;
    }
    hasMoved = false;
    meter.metrics(event);
  });
  reportLoss(plot, fail);
  const axes = createDefaultLineAxes({
    formatTick({ axis, value }) {
      if (axis === 'y') return '';
      const { max, min } = plot.commands.getStateSnapshot().viewport.x;
      return formatTime(value, Math.min(6, Math.max(0, Math.ceil(-Math.log10((max - min) / 5)) + 1)));
    },
    yTitle: false,
  });
  plot.use(axes);
  const stopFitting = fitTicks(host, axes, 6);
  const zoom = { action: 'zoom', axisMode: 'x' } as const;
  const pan = { action: 'pan', axisMode: 'x' } as const;
  plot.use(createDefaultLineBindings({
    gestures: {
      // The names of the sensors stay where they are, so nothing moves or stretches their lines up or down.
      'alt+shift+drag': false, 'alt+wheel': zoom, click: false, 'ctrl+right-drag': false, 'ctrl+shift+right-drag': false, 'ctrl+wheel': zoom, 'double-click': false, drag: pan,
      'key:escape': false, 'middle-drag': pan, move: false, 'right-drag': zoom, 'shift+right-drag': false, 'shift+wheel': zoom, 'touch-drag': pan, 'touch-hold-drag': false, 'touch-pinch': zoom, wheel: zoom,
    },
    inputElement: host, suppressContextMenu: true,
  }));
  plot.on('viewportchange', ({ reason }) => {
    if (reason === 'programmatic' || reason === 'stream' || following === null) return;
    following = null;
    onFollow(null);
  });
  const getEnd = () => plot.streaming.getProgress().loadedCount / rowsPerSecond;
  /** The first seconds may have room after them, but only next to rows. */
  const getLimits = (span: number) => ({ max: Math.max(getEnd(), Math.min(WINDOW_SECONDS, span)), min: 0, shortest: 20 / rowsPerSecond });
  stayInside(plot, ID, ({ max, min }) => ({ x: getLimits(max - min), y: SHOWN }));
  let frame = requestAnimationFrame(function step() {
    frame = requestAnimationFrame(step);
    const end = getEnd();
    if (following === null || end === 0) return;
    // Rows arrive in bundles. The picture glides after them.
    const rest = end - shownEnd;
    if (rest === 0) return;
    const next = rest > 2 || rest < 1e-3 ? end : shownEnd + rest * 0.12;
    shownEnd = next;
    const x = { max: Math.max(WINDOW_SECONDS, next), min: following === 'all' ? 0 : Math.max(0, next - WINDOW_SECONDS) };
    plot.commands.setViewport({ x, yByPlot: { [ID]: SHOWN } }, 'programmatic');
  });
  const follow = (what: 'all' | 'latest' | null) => {
    following = what;
    shownEnd = 0;
    onFollow(what);
  };
  const steer = (change: { by?: number; factor?: number }) => {
    follow(null);
    const { x: from } = plot.commands.getStateSnapshot().viewport;
    const x = moveRange(from, { ...change, limits: getLimits((from.max - from.min) * (change.factor ?? 1)) });
    plot.commands.setViewport({ x, yByPlot: { [ID]: SHOWN } }, 'programmatic');
  };
  return {
    dispose() {
      cancelAnimationFrame(frame);
      stopFitting();
      receiving.abort();
      plot.dispose();
    },
    follow,
    getRowCount: () => plot.streaming.getProgress().loadedCount,
    info: plot.getDiagnostics(),
    redrawAxes: axes.redraw,
    steering: { home: () => follow('all'), pan: (right) => steer({ by: right }), zoom: (factor) => steer({ factor }) },
  };
}
