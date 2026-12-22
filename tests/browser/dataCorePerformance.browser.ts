import { createSharedGpu, type ResolvedPlotRenderer } from '@matthiaslettl/m-charts';
import { createClusters, createDensityPlot, createLinkedPlots, frame, settle } from './dataCore.browser';

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
const round = (value: number) => Math.round(value * 10) / 10;

/** Time until the GPU has drawn everything that was submitted. */
async function finishGpu(plot: { hostElement: HTMLElement }) {
  if ('waitForGpuIdle' in plot) return (plot.waitForGpuIdle as () => Promise<void>)();
  const gl = plot.hostElement.querySelector('canvas')!.getContext('webgl2')!;
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

/** Runs `work` and reports its duration and the longest time in which the page could not react. */
async function measureBlocking(work: () => unknown) {
  let last = performance.now();
  let blocked = 0;
  let running = true;
  const { port1, port2 } = new MessageChannel();
  const beat = () => {
    const now = performance.now();
    blocked = Math.max(blocked, now - last);
    last = now;
    if (running) port2.postMessage(0);
  };
  port1.onmessage = beat;
  port2.postMessage(0);
  await new Promise((done) => setTimeout(done, 20));
  blocked = 0;
  const start = performance.now();
  await work();
  const total = performance.now() - start;
  beat();
  running = false;
  port1.close();
  return { blocked, total };
}

async function repeat(count: number, work: (index: number) => unknown) {
  const runs: { blocked: number; total: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    runs.push(await measureBlocking(() => work(index)));
    await settle();
  }
  return {
    blockedMs: round(median(runs.map(({ blocked }) => blocked))),
    totalMs: round(median(runs.map(({ total }) => total))),
  };
}

/** A lasso around the middle with 200 corners. */
const lasso = (index: number) => ({
  plotId: 'y', yKey: 'y',
  points: Array.from({ length: 200 }, (_, corner) => {
    const angle = corner / 200 * Math.PI * 2;
    const radius = 0.3 + 0.05 * Math.sin(5 * angle + index);
    return { x: 0.5 + radius * Math.cos(angle), y: 0.5 + radius * Math.sin(angle) };
  }),
});

async function measureSelection(renderer: ResolvedPlotRenderer, rowCount: number) {
  const { host, plot } = await createDensityPlot(renderer, rowCount);
  try {
    // Compiles the shader.
    await plot.commands.selectLassoAsync(lasso(9));
    await settle();
    return {
      backgroundLasso: await repeat(7, (index) => plot.commands.selectLassoAsync(lasso(index))),
      blockingLasso: await repeat(7, (index) => plot.commands.selectLasso(lasso(index))),
    };
  } finally {
    plot.dispose();
    host.remove();
  }
}

async function measureLinked(renderer: ResolvedPlotRenderer, rowCount: number) {
  const plots = await createLinkedPlots(renderer, rowCount, {
    sharedGpu: renderer === 'webgpu' ? createSharedGpu() : undefined,
  });
  const { link, parallel } = plots;
  try {
    await settle();
    const interval = (index: number) => ({ x: [{ max: 0.5 + index / 50, min: 0.2 }] });
    // The first step prepares the histogram, the others only move the brush.
    const previewStart = await repeat(1, async () => {
      parallel.commands.previewBrushIntervals(interval(0));
      await frame();
    });
    const previewStep = await repeat(9, async (index) => {
      parallel.commands.previewBrushIntervals(interval(index + 1));
      await frame();
    });
    const commit = await repeat(5, async (index) => {
      parallel.commands.commitBrushIntervals(interval(index));
      await frame();
    });
    if (link.getCount() === rowCount) throw new Error('The brush selected every row.');
    return { commit, previewStart, previewStep };
  } finally {
    plots.dispose();
  }
}

async function measureOverview(renderer: ResolvedPlotRenderer, rowCount: number, overviewMode: 'density' | 'points') {
  const { frames, host, plot } = await createDensityPlot(renderer, rowCount, { overviewMode });
  const { submit } = GPUQueue.prototype;
  let submitted: number | undefined;
  GPUQueue.prototype.submit = function (buffers) {
    submitted ??= performance.now();
    submit.call(this, buffers);
  };
  try {
    const times: number[] = [];
    for (let index = 0; index < 11; index += 1) {
      const shift = index / 1000;
      plot.commands.setViewport({ x: { max: 1 + shift, min: shift }, yByPlot: { y: { max: 1, min: 0 } } });
      await settle();
      submitted = undefined;
      const start = performance.now();
      plot.commands.setViewport({ x: { max: 1 + shift, min: shift + 0.0005 }, yByPlot: { y: { max: 1, min: 0 } } });
      plot.commands.render();
      // WebGPU draws in the next animation frame, WebGL2 at once.
      if (renderer === 'webgpu') await frame();
      await finishGpu(plot);
      times.push(performance.now() - (submitted ?? start));
    }
    return { frameMs: round(median(times.slice(1))), overview: frames.overview };
  } finally {
    GPUQueue.prototype.submit = submit;
    plot.dispose();
    host.remove();
  }
}

/** Four plots of one table, with and without a shared device. */
async function measureSharing(rowCount: number) {
  const sharedGpu = createSharedGpu();
  const columns = createClusters(rowCount);
  const plots = await Promise.all([0, 1, 2, 3].map(() => createDensityPlot('webgpu', rowCount, { columns, sharedGpu })));
  const { columnBytes, savedBytes } = sharedGpu.getDiagnostics();
  for (const { host, plot } of plots) {
    plot.dispose();
    host.remove();
  }
  return { separateMB: Math.round((columnBytes + savedBytes) / 1e6), sharedMB: Math.round(columnBytes / 1e6) };
}

export async function measureDataCore(renderer: ResolvedPlotRenderer, rowCount: number) {
  return {
    ...await measureSelection(renderer, rowCount),
    ...await measureLinked(renderer, rowCount),
    density: await measureOverview(renderer, rowCount, 'density'),
    points: await measureOverview(renderer, rowCount, 'points'),
    sharing: renderer === 'webgpu' ? await measureSharing(rowCount) : undefined,
  };
}
