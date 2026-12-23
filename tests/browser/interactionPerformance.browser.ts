import { createParallelWebgpuBuffers } from '../../packages/m-charts/src/m-parallel/core/index.js';
import {
  createHistogramPlot, createLinePlot, createParallelPlot, createScatterPlot, type PlotRenderer,
} from '../../packages/m-charts/src/plots/index.js';

export interface InteractionRequest {
  chart: 'histogram' | 'line' | 'parallel' | 'scatter';
  /** Side length of the drag path relative to the data. */
  distance?: number;
  /** Number of series that a line chart shares the rows between. */
  lines?: number;
  renderer: PlotRenderer;
  rows: number;
  seconds?: number;
}

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const unit = { max: 1, min: 0 };
const range = (min: number, size: number) => ({ max: min + size, min });

function createColumns(rows: number) {
  const x = new Float32Array(rows);
  const y = new Float32Array(rows);
  let seed = 1;
  const random = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0;
    return (seed >>> 0) / 2 ** 32;
  };
  for (let row = 0; row < rows; row += 1) {
    x[row] = row / rows;
    y[row] = 0.5 + 0.3 * Math.sin(row / rows * 20) + (random() + random() - 1) * 0.15;
  }
  return { x, y };
}

/** Moves a view like a drag for some seconds and counts the frames that appear. */
export async function measureInteraction({ chart, distance = 0.2, lines = 1, renderer, rows, seconds = 3 }: InteractionRequest) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const { x, y } = createColumns(rows);
  const ids = new Array<string>(rows).fill('row');
  const shown: number[] = [];
  const mount = async () => {
    if (chart === 'line' || chart === 'scatter') {
      const create = (chart === 'line' ? createLinePlot : createScatterPlot) as typeof createScatterPlot;
      const plot = await create(host, {
        axisMode: 'xy', mode: 'select', renderer,
        columns: { ids, x, y: { y }, ...(lines > 1 ? { series: Uint16Array.from({ length: rows }, (_, row) => row % lines) } : {}) },
        spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
        viewport: { x: range(0.1, 0.6), yByPlot: { y: unit } },
      });
      plot.on('viewportrender', () => shown.push(performance.now()));
      const view = (offset: number) => ({ x: range(0.1 + offset, 0.6), yByPlot: { y: range(offset / 2, 1) } });
      return {
        commit: (offset: number) => plot.commands.setViewport(view(offset), 'drag', 'commit'),
        move: (offset: number) => plot.commands.setViewport(view(offset), 'drag', 'preview'),
        plot,
      };
    }
    const metrics = (metric: object) => {
      if (('phase' in metric && metric.phase === 'render') || 'rendererRedrawMs' in metric) shown.push(performance.now());
    };
    if (chart === 'histogram') {
      const plot = await createHistogramPlot(host, {
        columns: { ids, valuesByParameter: { y } }, onMetrics: metrics, renderer,
        spec: {
          mode: 'histogram', parameters: [{ domain: unit, key: 'y', kind: 'numeric', label: 'Y' }],
          subplots: [{ id: 'y', label: 'Y', parameterKey: 'y' }],
        },
      });
      const axis = plot.commands.getDataViewport().subplotById.y!.y;
      const move = (offset: number) =>
        plot.commands.setViewport({ subplotById: { y: { x: range(0.1 + offset, 0.6), y: axis } } });
      return { commit: move, move, plot };
    }
    const plot = await createParallelPlot(host, {
      buffers: createParallelWebgpuBuffers({ axisOrder: ['x', 'y'], ids, valuesByAxis: { x, y } }), onMetrics: metrics, renderer,
    });
    const move = (offset: number) => plot.commands.setAxisViewports({ y: range(0.1 + offset, 0.6) });
    return { commit: move, move, plot };
  };

  const startedAt = performance.now();
  const { commit, move, plot } = await mount();
  await plot.ready;
  const startupMs = performance.now() - startedAt;
  const drain = async () => {
    const before = performance.now();
    if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
    for (const canvas of host.querySelectorAll('canvas')) {
      const gl = plot.renderer === 'webgl2' ? canvas.getContext('webgl2') : null;
      gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    return performance.now() - before;
  };
  try {
    await frame();
    await drain();
    shown.length = 0;
    const from = performance.now();
    let ticks = 0;
    while (performance.now() - from < seconds * 1000) {
      await frame();
      ticks += 1;
      move(distance * (0.5 - 0.5 * Math.cos((performance.now() - from) / 1000 * Math.PI)));
    }
    const drainMs = await drain();
    const elapsed = performance.now() - from;
    const frames = [...new Set(shown)];
    const gaps = frames.slice(1).map((time, index) => time - frames[index]!).sort((a, b) => a - b);
    const committedAt = performance.now();
    commit(0);
    await frame();
    await frame();
    await drain();
    return {
      chart, renderer: plot.renderer, rows, ...(chart === 'line' ? { lines } : {}),
      framesPerSecond: Math.round(frames.length / elapsed * 1000),
      browserFramesPerSecond: Math.round(ticks / elapsed * 1000),
      gapP95Ms: Math.round(gaps[Math.floor(gaps.length * 0.95)] ?? elapsed),
      drainMs: Math.round(drainMs),
      endMs: Math.round(performance.now() - committedAt),
      startupMs: Math.round(startupMs),
      ...(plot.fallbackReason === undefined ? {} : { fallbackReason: plot.fallbackReason }),
      diagnostics: plot.getDiagnostics(),
    };
  } finally {
    plot.dispose();
  }
}
