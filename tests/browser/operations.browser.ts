import {
  createHistogramClientDataView, createHistogramPlot, createLineClientDataView, createLinePlot, createMapClientDataView, createMapPlot,
  createParallelClientDataView, createParallelPlot, createParallelPlotBuffers, createPlotLink, createScatterClientDataView, createScatterPlot, createSharedGpu, createTableClientDataView,
  createTablePlot, type ClientDataViewState, type ResolvedPlotRenderer,
} from '@matthiaslettl/m-charts';
import { createHost, createIds, frame } from './dataCore.browser';

/** `axes` is a parallel plot with twelve axes. */
export type OperationsChart = 'axes' | 'histogram' | 'line' | 'linked' | 'map' | 'parallel' | 'scatter' | 'table';
/** Looks of a scatter plot, points or paths of a map, or how the rows of a line are ordered. */
export type OperationsMode = 'bubble' | 'density' | 'heatmap' | 'path' | 'points' | 'series' | 'tracks' | 'unsorted';

/** Without a new picture for so long, the last one was final. */
const QUIET_MS = 1500;
const unit = { max: 1, min: 0 };
const round = (value: number) => Math.round(value * 10) / 10;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Values in clusters, with a pattern between the columns. In shared memory, workers can read them as well. */
export function createOperationColumns(rowCount: number, isShared = false) {
  const create = () => new Float32Array(isShared ? new SharedArrayBuffer(rowCount * 4) as unknown as ArrayBuffer : new ArrayBuffer(rowCount * 4));
  const x = create();
  const y = create();
  const z = create();
  let seed = 7;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32;
  for (let row = 0; row < rowCount; row += 1) {
    const cluster = row & 7;
    x[row] = Math.min(1, Math.max(0, 0.1 + 0.11 * cluster + (random() + random() + random() - 1.5) * 0.2));
    y[row] = Math.min(1, Math.max(0, 0.5 + 0.35 * Math.sin(cluster) + (random() + random() - 1) * 0.2));
    z[row] = Math.min(1, Math.max(0, 0.6 * x[row]! + 0.4 * random()));
  }
  return { x, y, z };
}

/** Turns the columns into positions around Europe, in the same memory. */
function toPositions({ x, y }: { x: Float32Array; y: Float32Array }): void {
  for (let row = 0; row < x.length; row += 1) {
    x[row] = -10 + 40 * x[row]!;
    y[row] = 35 + 25 * y[row]!;
  }
}

/** An angle and a kind for each row, besides the columns of the chart. */
function createLooks(rowCount: number, isShared: boolean) {
  const create = (bytes: number) => (isShared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes)) as ArrayBuffer;
  const angle = new Float32Array(create(rowCount * 4));
  const kind = new Uint8Array(create(rowCount));
  for (let row = 0; row < rowCount; row += 1) {
    const random = Math.imul(row ^ (row >>> 15), 0x2c1b_3c6d) >>> 0;
    angle[row] = random / 2 ** 32 * 360;
    kind[row] = random & 7;
  }
  return { angle: { kind: 'numeric' as const, values: angle }, kind: { kind: 'categorical' as const, values: kind } };
}

const field = (name: string) => ({ field: name, op: 'field' as const });
const literal = (value: number) => ({ op: 'literal' as const, value });
const byKind = <Value extends number | string>(values: readonly Value[]) => ({ field: 'kind', op: 'categorical' as const, values: Object.fromEntries(values.map((value, kind) => [kind, value])) });

/** Three filters, two formulas, and a color, size, shape, opacity and direction of its own for every row. */
const STYLED: Pick<ClientDataViewState, 'filters' | 'styles' | 'transformations'> = {
  filters: [
    { id: 'angle', predicate: { field: 'angle', max: 340, min: 10, op: 'between' } },
    { id: 'kinds', predicate: { field: 'kind', op: 'in', values: [0, 1, 2, 3, 5, 6] } },
    { id: 'formula', predicate: { comparison: 'gt', left: { left: field('z'), op: 'add', right: field('turn') }, op: 'compare', right: literal(0.3) }, stage: 'transformed' },
  ],
  styles: [
    { channels: {
      color: { domain: [0.1, 1.2], field: 'radius', op: 'continuous', range: ['#3b82f6', '#e11d48'] }, opacity: { domain: [0, 1], field: 'z', op: 'continuous', range: [0.3, 1] },
      rotation: { domain: [0, 360], field: 'angle', op: 'continuous', range: [0, 2 * Math.PI] }, shape: byKind([0, 1, 2, 3, 4, 0, 1, 2]), size: { domain: [0, 1], field: 'turn', op: 'continuous', range: [2, 9] },
    }, id: 'all' },
    { channels: { color: byKind(['#16a34a', '#f59e0b', '#7c3aed', '#0ea5e9', '#dc2626', '#111827', '#db2777', '#65a30d']) }, id: 'kind', when: { field: 'angle', max: 90, min: 0, op: 'between' } },
  ],
  transformations: [
    { factor: 1 / 360, id: 'turn', input: 'angle', offset: 0, op: 'affine', output: 'turn' },
    { expression: { input: { left: { left: field('turn'), op: 'multiply', right: field('turn') }, op: 'add', right: { left: field('z'), op: 'multiply', right: field('z') } }, op: 'sqrt' }, id: 'radius', op: 'calculate', output: 'radius' },
  ],
};

const TRACKS = 1000;

/** Turns the columns into trips around Europe, one after the other, whose rows are close to each other. */
function toTracks({ x, y, z }: { x: Float32Array; y: Float32Array; z: Float32Array }): Uint16Array {
  toPositions({ x, y });
  const series = new Uint16Array(x.length);
  const size = Math.ceil(x.length / TRACKS);
  let seed = 5;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32 - 0.5;
  for (let start = 0, track = 0; start < x.length; start += size, track += 1) {
    let [longitude, latitude, speed, heading] = [x[start]!, y[start]!, z[start]!, random() * 6];
    for (let row = start; row < Math.min(x.length, start + size); row += 1) {
      heading += random() * 0.3;
      speed = Math.min(1, Math.max(0, speed + random() * 0.02));
      longitude += Math.cos(heading) * 0.0005 * speed;
      latitude += Math.sin(heading) * 0.0003 * speed;
      [x[row], y[row], z[row], series[row]] = [longitude, latitude, speed, track];
    }
  }
  return series;
}

/** Times for a line: ascending, the same ones for each of 100 series, or in no order. */
function createTimes(rowCount: number, mode: OperationsMode, isShared: boolean) {
  const times = new Float64Array(isShared ? new SharedArrayBuffer(rowCount * 8) as unknown as ArrayBuffer : new ArrayBuffer(rowCount * 8));
  const series = mode === 'series' ? new Uint8Array(rowCount) : undefined;
  for (let row = 0; row < rowCount; row += 1) {
    times[row] = (mode === 'series' ? Math.floor(row / 100) * 100 : mode === 'unsorted' ? (Math.imul(row, 0x9e37_79b1) >>> 0) / 2 ** 32 * rowCount : row) / rowCount;
    if (series) series[row] = row % 100;
  }
  return { series, times };
}

/** The last frame of a map or a line chart can still show a sample after this time. */
const MAX_WAIT_MS = 30_000;

/** The page works on something when it does not answer for this long. */
const BUSY_MS = 7;

/** Runs an operation and reports when its first and its last picture were there, and how long the page did not answer. */
function createMeter(pictures: { first: number; isCoarse: boolean; last: number }, finishGpu: () => Promise<unknown> | void) {
  const results: Record<string, { blockedMs: number; doneMs: number; error?: string; firstMs: number | null }> = {};
  return {
    results,
    async run(name: string, work: () => unknown) {
      const { profileStep } = globalThis as { profileStep?: (name: string, isStart: boolean) => Promise<void> };
      await profileStep?.(name, true);
      let last = performance.now();
      let blocked = 0;
      let busy = 0;
      let running = true;
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        const now = performance.now();
        blocked = Math.max(blocked, now - last);
        if (now - last > BUSY_MS) busy = now;
        last = now;
        if (running) setTimeout(() => port2.postMessage(0));
      };
      port2.postMessage(0);
      await sleep(30);
      blocked = 0;
      pictures.first = 0;
      const start = last = performance.now();
      pictures.first = 0;
      let error: string | undefined;
      try { await work(); } catch (reason) {
        // Without a chart, no other step can run.
        if (name === 'start') throw reason;
        error = String(reason).slice(0, 120);
      }
      await finishGpu();
      const returned = performance.now();
      // Charts count and draw in several steps. The last picture counts. Some browsers pause again and again without a reason.
      const isOpen = (now: number) => {
        const quiet = now - Math.max(pictures.last, returned);
        return quiet < QUIET_MS || (quiet < QUIET_MS * 2 && now - busy < QUIET_MS) || (pictures.isCoarse && now - returned < MAX_WAIT_MS);
      };
      while (isOpen(performance.now())) await sleep(20);
      running = false;
      port1.close();
      results[name] = {
        blockedMs: round(blocked), firstMs: pictures.first === 0 ? null : round(pictures.first - start),
        doneMs: round(Math.max(pictures.last, returned) - start), ...(error && { error }),
      };
      await profileStep?.(name, false);
    },
  };
}

const lasso = (shift = 0) => ({
  plotId: 'y', yKey: 'y',
  points: Array.from({ length: 200 }, (_, corner) => {
    const angle = corner / 200 * Math.PI * 2;
    const radius = 0.3 + 0.05 * Math.sin(5 * angle + shift);
    return { x: 0.5 + radius * Math.cos(angle), y: 0.5 + radius * Math.sin(angle) };
  }),
});

/** Moves something in every frame for a second. `followed` counts how often another view got new rows. */
async function drag(move: (step: number) => void, follower?: { on(event: 'change', listener: () => void): () => void }) {
  let followed = 0;
  const stop = follower?.on('change', () => { followed += 1; });
  const times: number[] = [];
  for (let step = 0; step < 60; step += 1) {
    await frame();
    times.push(performance.now());
    move(step);
  }
  stop?.();
  const gaps = times.slice(1).map((time, index) => time - times[index]!).sort((left, right) => left - right);
  return { ...(follower && { followed }), medianMs: round(gaps[gaps.length >> 1]!), slowestMs: round(gaps.at(-1)!) };
}

/** Every step of working with one chart, or with three linked ones. */
export async function measureOperations(chart: OperationsChart, renderer: ResolvedPlotRenderer, rowCount: number, mode: OperationsMode = 'points', isShared = false,
  linkOptions: Partial<Parameters<typeof createPlotLink>[0]> = {}, isStyled = false) {
  const { x, y, z } = createOperationColumns(rowCount, isShared);
  const looks = isStyled ? createLooks(rowCount, isShared) : undefined;
  const state = isStyled ? STYLED : undefined;
  const ids = createIds(rowCount);
  const pictures = { first: 0, isCoarse: false, last: 0 };
  const onMetrics = () => {
    pictures.last = performance.now();
    pictures.first ||= pictures.last;
  };
  const onSceneMetrics = ({ detail, phase }: { detail?: string; phase: string }) => {
    if (phase !== 'render') return;
    pictures.last = performance.now();
    pictures.first ||= pictures.last;
    pictures.isCoarse = (JSON.parse(detail!) as { coarse: boolean }).coarse;
  };
  // The charts with WebGL2 do not report the pictures that they draw between two frames.
  for (const name of ['drawArrays', 'drawArraysInstanced', 'drawElements'] as const) {
    const draw = WebGL2RenderingContext.prototype[name] as (...args: number[]) => void;
    WebGL2RenderingContext.prototype[name] = function (this: WebGL2RenderingContext, ...args: number[]) {
      onMetrics();
      draw.apply(this, args);
    };
  }
  // The ones with WebGPU report only some pictures, but each needs a new texture.
  if (typeof GPUCanvasContext !== 'undefined') {
    const { getCurrentTexture } = GPUCanvasContext.prototype;
    GPUCanvasContext.prototype.getCurrentTexture = function () {
      if (pictures.first === 0) pictures.first = performance.now();
      return getCurrentTexture.call(this);
    };
  }
  const plots: { dispose(): void; hostElement: HTMLElement }[] = [];
  const finishGpu = async () => {
    for (const plot of plots) if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
  };
  const { results, run } = createMeter(pictures, finishGpu);
  const size = chart === 'linked' ? [600, 400] as const : [1200, 800] as const;
  const sharedGpu = renderer === 'webgpu' && chart === 'linked' ? createSharedGpu() : undefined;
  const range = { id: 'z', predicate: { field: 'z', max: 0.7, min: 0.3, op: 'between' as const } };
  const rule = { channels: { color: { domain: [0, 1] as [number, number], field: 'z', op: 'continuous' as const, range: ['#3b82f6', '#e11d48'] as [string, string] } }, id: 'color' };

  const createScatter = async () => {
    const columns = { ids, x, y: { y } };
    const view = createScatterClientDataView({ columns, fields: { ...looks, z: { kind: 'numeric', values: z } }, state });
    const plot = await createScatterPlot(createHost(...size), {
      axisMode: 'xy', clientView: { view }, columns, mode: 'select', onMetrics, renderer, sharedGpu,
      ...(mode === 'density' ? { overviewMode: mode, visualizationMode: 'points' } : { visualizationMode: mode as 'points' }),
      spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
    });
    plots.push(plot);
    return { plot, view };
  };
  const createHistogram = async () => {
    const parameters = [{ domain: unit, key: 'z', kind: 'numeric' as const, label: 'Z' }];
    const columns = { ids, parameters, valuesByParameter: { z } };
    const view = createHistogramClientDataView({ columns, fields: { ...looks, x: { kind: 'numeric', values: x } }, state });
    const plot = await createHistogramPlot(createHost(...size), {
      clientView: { view }, columns, onMetrics, renderer, sharedGpu,
      spec: { mode: 'histogram', parameters, subplots: [{ id: 'z', label: 'Z', parameterKey: 'z' }] },
    });
    plots.push(plot);
    return { plot, view };
  };
  const createParallel = async (axisCount = 3) => {
    const axisOrder = ['x', 'y', 'z', ...Array.from({ length: axisCount - 3 }, (_, axis) => `axis ${axis}`)];
    const valuesByAxis = Object.fromEntries(axisOrder.map((axis, index) => [axis, index < 3 ? [x, y, z][index]! : [x, y, z][index % 3]!.slice().reverse()]));
    const buffers = createParallelPlotBuffers({ axisOrder, ids, valuesByAxis });
    const view = createParallelClientDataView({ buffers, fields: looks, state });
    const plot = await createParallelPlot(createHost(...size), { buffers, clientView: { view }, onMetrics, renderer, sharedGpu });
    plots.push(plot);
    return { plot, view };
  };

  const drags: Record<string, Awaited<ReturnType<typeof drag>>> = {};

  try {
    if (chart === 'scatter') {
      let scatter!: Awaited<ReturnType<typeof createScatter>>;
      await run('start', async () => { scatter = await createScatter(); });
      const { plot, view } = scatter;
      await run('zoomIn', () => plot.commands.setViewport({ x: { max: 0.55, min: 0.45 }, yByPlot: { y: { max: 0.6, min: 0.5 } } }));
      await run('zoomOut', () => plot.commands.setViewport({ x: unit, yByPlot: { y: unit } }));
      await run('selectBox', () => plot.commands.selectRectangle({ bounds: { x: { max: 0.6, min: 0.4 }, y: { max: 0.7, min: 0.3 }, yKey: 'y' }, plotId: 'y' }));
      await run('lassoAsync', () => plot.commands.selectLassoAsync(lasso()));
      await run('lassoAgain', () => plot.commands.selectLassoAsync(lasso(1)));
      await run('clear', () => plot.commands.clearSelection());
      await run('filter', () => view.addFilter(range));
      await run('filterAgain', () => view.updateFilter('z', { ...range, predicate: { ...range.predicate, max: 0.71 } }));
      await run('unfilter', () => view.removeFilter('z'));
      await run('color', () => view.addStyle(rule));
      await run('colorAgain', () => view.updateStyle('color', { ...rule, channels: { color: { ...rule.channels.color, domain: [0.2, 0.8] } } }));
    } else if (chart === 'histogram') {
      let histogram!: Awaited<ReturnType<typeof createHistogram>>;
      await run('start', async () => { histogram = await createHistogram(); });
      const { plot, view } = histogram;
      const axis = plot.commands.getDataViewport().subplotById.z!.y;
      await run('zoomIn', () => plot.commands.setViewport({ subplotById: { z: { x: { max: 0.55, min: 0.45 }, y: axis } } }));
      await run('zoomAgain', () => plot.commands.setViewport({ subplotById: { z: { x: { max: 0.56, min: 0.45 }, y: axis } } }));
      await run('selectBins', () => plot.commands.selectBins({ binIndices: [3, 4, 5, 6], subplotId: 'z' }));
      await run('clear', () => plot.commands.clearSelection());
      const widen = (binSize: number) => plot.commands.setBinSizes({ binSizes: [{ binSize, mode: 'continuous', parameterKey: 'z', subplotId: 'z' }] });
      await run('binWidth', () => widen(0.002));
      await run('binWidthNext', () => widen(0.0021));
      const between = { id: 'x', predicate: { field: 'x', max: 0.7, min: 0.3, op: 'between' as const } };
      await run('filter', () => view.addFilter(between));
      await run('filterAgain', () => view.updateFilter('x', { ...between, predicate: { ...between.predicate, max: 0.71 } }));
      await run('unfilter', () => view.removeFilter('x'));
      await run('color', () => view.addStyle({ ...rule, channels: { color: { ...rule.channels.color, field: 'x' } } }));
    } else if (chart === 'parallel' || chart === 'axes') {
      let parallel!: Awaited<ReturnType<typeof createParallel>>;
      await run('start', async () => { parallel = await createParallel(chart === 'axes' ? 12 : 3); });
      const { plot, view } = parallel;
      /** The plot looks for the rows of its brush again. */
      const select = (work: () => void) => new Promise<void>((resolve) => {
        const stop = plot.on('selectionchange', () => { stop(); resolve(); });
        work();
      });
      await run('zoomAxis', () => plot.commands.setAxisViewports({ y: { max: 0.6, min: 0.4 } }));
      await run('zoomAgain', () => plot.commands.setAxisViewports({ y: { max: 0.61, min: 0.4 } }));
      await run('brushFirst', () => plot.commands.previewBrushIntervals({ x: [{ max: 0.5, min: 0.2 }] }));
      await run('brushNext', () => plot.commands.previewBrushIntervals({ x: [{ max: 0.52, min: 0.2 }] }));
      await run('brushCommit', () => select(() => plot.commands.commitBrushIntervals({ x: [{ max: 0.52, min: 0.2 }] })));
      await run('brushMove', () => select(() => plot.commands.commitBrushIntervals({ x: [{ max: 0.53, min: 0.2 }] })));
      await run('filter', () => select(() => view.addFilter(range)));
      await run('filterAgain', () => select(() => view.updateFilter('z', { ...range, predicate: { ...range.predicate, max: 0.71 } })));
      await run('unfilter', () => select(() => view.removeFilter('z')));
      await run('color', () => select(() => view.addStyle(rule)));
      await run('colorAgain', () => select(() => view.updateStyle('color', { ...rule, channels: { color: { ...rule.channels.color, range: ['#0f766e', '#e11d48'] } } })));
      await run('brushClear', () => select(() => plot.commands.clearBrushes()));
    } else if (chart === 'map') {
      const series = mode === 'tracks' ? toTracks({ x, y, z }) : undefined;
      if (series === undefined) toPositions({ x, y });
      const columns = { ids, series, x, y: { y } };
      const view = createMapClientDataView({ columns, fields: { ...looks, z: { kind: 'numeric', values: z } }, state });
      const whole = { center: { x: 10, y: 48.5 }, zoom: 3.6 };
      let plot!: Awaited<ReturnType<typeof createMapPlot>>;
      await run('start', async () => {
        plot = await createMapPlot(createHost(...size), {
          clientView: { view }, columns, onMetrics: onSceneMetrics, renderer, spec: { layers: [{ type: mode === 'points' ? 'point' : 'line', yKey: 'y' }] }, viewport: whole,
        });
        plots.push(plot);
      });
      const { commands } = plot;
      const outline = (shift = 0) => ({ points: lasso(shift).points.map((point) => ({ x: -10 + 40 * point.x, y: 35 + 25 * point.y })) });
      await run('zoomIn', () => commands.setViewport({ center: { x: 10, y: 48.5 }, zoom: 8 }));
      await run('zoomOut', () => commands.setViewport(whole));
      drags.pan = await drag((step) => commands.setViewport({ ...whole, center: { x: 10 + step * 0.05, y: 48.5 } }, 'programmatic', 'preview'));
      await run('panEnd', () => commands.setViewport(whole));
      await run('hover', () => { commands.hoverAtPoint({ pointerCssX: 600, pointerCssY: 400, source: 'shift-hover' }); });
      await run('selectBox', () => { commands.selectRectangle({ bounds: { x: { max: 14, min: 6 }, y: { max: 52, min: 43 } } }); });
      await run('lassoAsync', () => commands.selectLassoAsync(outline()));
      await run('lassoAgain', () => commands.selectLassoAsync(outline(1)));
      await run('clear', () => { commands.clearSelection(); });
      await run('filter', () => view.addFilter(range));
      await run('filterAgain', () => view.updateFilter('z', { ...range, predicate: { ...range.predicate, max: 0.71 } }));
      await run('unfilter', () => view.removeFilter('z'));
      await run('color', () => view.addStyle(rule));
    } else if (chart === 'line') {
      const { series, times } = createTimes(rowCount, mode, isShared);
      const columns = { ids, series, x: times, y: { y } };
      const view = createLineClientDataView({ columns, fields: { ...looks, z: { kind: 'numeric', values: z } }, state });
      let plot!: Awaited<ReturnType<typeof createLinePlot>>;
      await run('start', async () => {
        plot = await createLinePlot(createHost(...size), {
          axisMode: 'xy', clientView: { view }, columns, mode: 'select', onMetrics: onSceneMetrics, renderer,
          spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
        });
        plots.push(plot);
      });
      const { commands } = plot;
      const look = (min: number, max: number) => ({ x: { max, min }, yByPlot: { y: unit } });
      await run('zoomIn', () => commands.setViewport(look(0.45, 0.55)));
      await run('zoomDeep', () => commands.setViewport(look(0.5, 0.5 + 2000 / rowCount)));
      await run('zoomOut', () => commands.setViewport(look(0, 1)));
      drags.pan = await drag((step) => commands.setViewport(look(0.2 + step * 0.002, 0.6 + step * 0.002)));
      await run('panEnd', () => commands.setViewport(look(0, 1)));
      await run('hover', () => { commands.hoverAtPoint({ pointerCssX: 600, pointerCssY: 400, source: 'shift-hover' }); });
      await run('selectBox', () => { commands.selectRectangle({ bounds: { x: { max: 0.6, min: 0.4 }, y: { max: 0.7, min: 0.3 }, yKey: 'y' }, plotId: 'y' }); });
      await run('lassoAsync', () => commands.selectLassoAsync(lasso()));
      await run('clear', () => { commands.clearSelection(); });
      await run('filter', () => view.addFilter(range));
      await run('filterAgain', () => view.updateFilter('z', { ...range, predicate: { ...range.predicate, max: 0.71 } }));
      await run('unfilter', () => view.removeFilter('z'));
      await run('color', () => view.addStyle(rule));
    } else if (chart === 'table') {
      const columns = { values: { ...(looks && { angle: looks.angle.values, kind: looks.kind.values }), x, y, z } };
      const view = createTableClientDataView({ columns, state });
      let plot!: Awaited<ReturnType<typeof createTablePlot>>;
      await run('start', async () => {
        plot = await createTablePlot(createHost(...size), { clientView: { view }, columns, onMetrics });
        plots.push(plot);
      });
      const { commands } = plot;
      await run('scroll', () => { commands.scrollBy({ rows: rowCount / 2 }); });
      await run('sort', () => commands.setSort([{ columnId: 'x', direction: 'ascending' }]));
      await run('sortDown', () => commands.setSort([{ columnId: 'x', direction: 'descending' }]));
      await run('sortOther', () => commands.setSort([{ columnId: 'y', direction: 'ascending' }]));
      await run('filterSorted', () => view.addFilter(range));
      await run('unfilterSorted', () => view.removeFilter('z'));
      await run('unsort', () => commands.setSort([]));
      await run('filter', () => view.addFilter(range));
      await run('filterAgain', () => view.updateFilter('z', { ...range, predicate: { ...range.predicate, max: 0.71 } }));
      await run('unfilter', () => view.removeFilter('z'));
      await run('color', () => view.addStyle(rule));
      await run('select', () => { commands.selectRows({ from: 1000, to: rowCount / 2 }); });
      await run('clear', () => { commands.clearSelection(); });
      await run('overview', () => { commands.showOverview(); });
    } else {
      let linked!: { histogram: Awaited<ReturnType<typeof createHistogram>>; parallel: Awaited<ReturnType<typeof createParallel>>; scatter: Awaited<ReturnType<typeof createScatter>> };
      await run('start', async () => { linked = { histogram: await createHistogram(), parallel: await createParallel(), scatter: await createScatter() }; });
      const { histogram, parallel, scatter } = linked;
      const link = createPlotLink({ rowCount, ...linkOptions });
      await run('connect', () => {
        link.connect('scatter', scatter.plot);
        link.connect('histogram', histogram.plot);
        link.connect('parallel', parallel.plot);
      });
      const interval = (max: number) => ({ x: [{ max, min: 0.2 }] });
      await run('brushFirst', () => parallel.plot.commands.previewBrushIntervals(interval(0.5)));
      await run('brushNext', () => parallel.plot.commands.previewBrushIntervals(interval(0.52)));
      await run('brushThird', () => parallel.plot.commands.previewBrushIntervals(interval(0.55)));
      drags.brushDrag = await drag((step) => parallel.plot.commands.previewBrushIntervals(interval(0.55 + step * 0.002)), scatter.view);
      await run('brushCommit', () => parallel.plot.commands.commitBrushIntervals(interval(0.55)));
      await run('lasso', () => scatter.plot.commands.selectLassoAsync(lasso()));
      await run('bins', () => histogram.plot.commands.selectBins({ binIndices: [3, 4, 5, 6, 7, 8], subplotId: 'z' }));
      await run('clear', () => link.clear());
      link.dispose();
    }
  } finally {
    for (const plot of plots) { plot.dispose(); plot.hostElement?.remove(); }
    await frame();
  }
  return { ...results, ...drags };
}
