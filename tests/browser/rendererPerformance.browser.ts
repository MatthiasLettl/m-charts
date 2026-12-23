import { createScatterPlot } from '../../packages/m-charts/src/m-scatter/engine/index.js';
import { createScatterWebgpuPlot } from '../../packages/m-charts/src/m-scatter-webgpu/engine/index.js';
import { createLinePlot } from '../../packages/m-charts/src/m-line/engine/index.js';
import { createLineWebgpuPlot } from '../../packages/m-charts/src/m-line-webgpu/engine/index.js';
import { createMapPlot } from '../../packages/m-charts/src/m-map/engine/index.js';
import { createMapWebgpuPlot } from '../../packages/m-charts/src/m-map-webgpu/engine/index.js';
import { createHistogramPlot } from '../../packages/m-charts/src/m-histogram/engine/index.js';
import { createHistogramWebgpuPlot } from '../../packages/m-charts/src/m-histogram-webgpu/engine/index.js';
import { createParallelPlot } from '../../packages/m-charts/src/m-parallel/engine/index.js';
import { createParallelWebgpuPlot } from '../../packages/m-charts/src/m-parallel-webgpu/engine/index.js';
import { createParallelFastBuffers, createParallelWebgpuBuffers } from '../../packages/m-charts/src/m-parallel/core/index.js';

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export async function benchmark(
  chart: 'scatter' | 'line' | 'map' | 'histogram' | 'parallel',
  renderer: 'webgl2' | 'webgpu',
  rows: number,
) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const gpu = renderer === 'webgpu';
  const ids = new Array<string>(rows).fill('row');
  const x = Float32Array.from({ length: rows }, (_, i) => i / rows);
  const y = Float32Array.from(x, (_, i) => ((i * 73) % 1009) / 1009);
  const unit = { min: 0, max: 1 };

  function create() {
    if (chart === 'parallel') {
      const columns = { axisOrder: ['x', 'y'], valuesByAxis: { x, y }, ids };
      const plot = gpu
        ? createParallelWebgpuPlot(host, { buffers: createParallelWebgpuBuffers(columns) })
        : createParallelPlot(host, { buffers: createParallelFastBuffers(columns, {
            includeLineSeriesBuffers: false, includeWebglSegmentBuffers: true,
          }) });
      return { plot, move: (min: number) => plot.commands.setAxisViewports({ x: { min, max: 1 } }) };
    }
    if (chart === 'histogram') {
      const plot = (gpu ? createHistogramWebgpuPlot : createHistogramPlot)(host, {
        columns: { ids, valuesByParameter: { x } },
        spec: { mode: 'histogram', parameters: [{ key: 'x', kind: 'numeric', label: 'X', domain: unit }],
          subplots: [{ id: 'x', label: 'X', parameterKey: 'x' }] },
      });
      const { y } = plot.commands.getDataViewport().subplotById.x!;
      return { plot, move: (min: number) => plot.commands.setViewport({ subplotById: { x: { x: { min, max: 1 }, y } } }) };
    }
    if (chart === 'map') {
      const plot = (gpu ? createMapWebgpuPlot : createMapPlot)(host, {
        columns: { ids, x, y: { y } }, spec: { layers: [{ type: 'line', yKey: 'y' }, { type: 'point', yKey: 'y' }] },
        viewport: { center: { x: 0.5, y: 0.5 }, zoom: 9 },
      });
      return { plot, move: (min: number) => plot.commands.setViewport({ center: { x: 0.5 + min, y: 0.5 }, zoom: 9 }) };
    }
    // Points and lines take the same data and views.
    const create = (chart === 'line' ? gpu ? createLineWebgpuPlot : createLinePlot
      : gpu ? createScatterWebgpuPlot : createScatterPlot) as typeof createScatterPlot;
    const plot = create(host, {
      columns: { ids, x, y: { y } }, spec: { xLabel: 'X', plots: [{ id: 'y', label: 'Y', yKey: 'y' }] },
      mode: 'select', axisMode: 'xy', viewport: { x: unit, yByPlot: { y: unit } },
    });
    return { plot, move: (min: number) => plot.commands.setViewport({ x: { min, max: 1 }, yByPlot: { y: unit } }) };
  }

  const start = performance.now();
  const { plot, move } = create();
  const ready = plot as typeof plot & { ready?: Promise<void>; waitForGpuIdle?(): Promise<void> };
  async function settle() {
    await frame();
    await frame();
    if (gpu) await ready.waitForGpuIdle!();
    else host.querySelectorAll('canvas').forEach((canvas) => canvas.getContext('webgl2')?.finish());
    const snapshot = plot.commands.getRenderSnapshot();
    if (snapshot.renderState !== 'ready') throw new Error(snapshot.renderStateMessage ?? snapshot.renderState);
  }
  try {
    await ready.ready;
    await settle();
    const startupMs = performance.now() - start;
    const interactions = [];
    for (let i = 1; i <= 20; i++) {
      const before = performance.now();
      move(i / 50);
      await settle();
      interactions.push(performance.now() - before);
    }
    return { startupMs, p95Ms: interactions.sort((a, b) => a - b)[18]! };
  } finally {
    plot.dispose();
  }
}
