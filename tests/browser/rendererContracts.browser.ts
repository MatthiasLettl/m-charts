import {
  createHistogramPlot,
  createHistogramClientDataView,
  createHistogramStreamingPlot,
  createParallelClientDataView,
  createParallelPlot,
  createParallelPlotBuffers,
  createParallelStreamingPlot,
  createScatterClientDataView,
  createScatterPlot,
  createScatterStreamingPlot,
  type AggregationBackend,
  type PlotRenderer,
  type RendererOptions,
  type ResolvedPlotRenderer,
} from 'm-charts/plots';

import { createParallelFastBuffers } from '../../packages/m-charts/src/m-parallel/core/index.js';
import { createParallelPlot as createLegacyParallel } from '../../packages/m-charts/src/m-parallel/engine/index.js';
import { createFastScatterPlot as createLegacyScatter } from '../../packages/m-charts/src/m-scatter/engine/index.js';

const host = document.querySelector<HTMLElement>('#host')!;
const unit = { min: 0, max: 1 };
const domain = { ...unit, span: 1 };
const ids = ['zero', 'first', 'second', 'last'];
const x = new Float32Array([0, 0.25, 0.25, 1]);
const y = new Float32Array([0, 0.5, 0.5, 1]);
const scatterSpec = { xLabel: 'X', plots: [{ id: 'y', yKey: 'y', label: 'Y' }] };
const scatter = {
  columns: { ids, x, y: { y } }, mode: 'select' as const, axisMode: 'xy' as const, spec: scatterSpec,
  viewport: { x: unit, yByPlot: { y: unit } },
};
const histogramSpec = {
  mode: 'histogram' as const, parameters: [{ key: 'x', label: 'X', kind: 'numeric' as const, domain: unit }],
  subplots: [{ id: 'x', label: 'X', parameterKey: 'x' }],
};
const histogram = { columns: { ids, valuesByParameter: { x }, parameters: histogramSpec.parameters }, spec: histogramSpec };
const parallel = { buffers: createParallelPlotBuffers({ axisOrder: ['x', 'y'], valuesByAxis: { x, y }, ids }) };
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

function checkGL(renderer: ResolvedPlotRenderer) {
  if (renderer !== 'webgl2') return;
  for (const canvas of Array.from(host.querySelectorAll('canvas'))) {
    const gl = canvas.getContext('webgl2');
    if (!gl) throw new Error('Expected an active WebGL2 context.');
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error('WebGL2 error ' + error + ' on ' + canvas.className);
  }
}

export const plots = {
  scatter: (settings: RendererOptions) => createScatterPlot(host, { ...settings, ...scatter }),
  histogram: (settings: RendererOptions) => createHistogramPlot(host, { ...settings, ...histogram }),
  parallel: (settings: RendererOptions) => createParallelPlot(host, { ...settings, ...parallel }),
};

export async function startup(chart: keyof typeof plots, renderer?: PlotRenderer) {
  const plot = await plots[chart]({ renderer });
  try {
    await frame();
    checkGL(plot.renderer);
    return {
      renderer: plot.renderer, fallbackReason: plot.fallbackReason, state: plot.commands.getRenderSnapshot().renderState,
      canvases: host.querySelectorAll('canvas').length,
    };
  } finally {
    plot.dispose();
  }
}

export async function exerciseParallel(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const view = createParallelClientDataView(parallel);
  const plot = await createParallelPlot(host, {
    ...parallel, clientView: { view }, renderer, aggregationBackend, preserveDrawingBuffer: true,
    selectedVisualUpdateDelayMs: 0,
  });
  const commands = plot.commands;
  const inspect = (normalizedValue: number) => commands.resolveInspectionAtPoint({
    axisPosition: 0.5, normalizedValue, maxDistancePx: 20, plotHeightPx: 400, plotWidthPx: 800,
  });
  const result = async () => {
    const initial = await inspect(0.375);
    const canvas = commands.getCanvas();
    const before = renderer === 'webgl2' ? canvas.toDataURL() : '';
    commands.setAxisViewports({ x: { min: 0, max: 0.5 } });
    commands.render();
    const moved = renderer !== 'webgl2' || canvas.toDataURL() !== before;
    await frame();
    const stale = await inspect(0.375);
    const zoomed = await inspect(0.5);
    if (!zoomed) throw new Error('Zoomed lines were not pickable.');
    let dimmedWithoutRedraw = false;
    const stopHover = plot.on('hovervisualchange', ({ hoverMetrics }) => {
      dimmedWithoutRedraw = hoverMetrics?.baseRedrawMs === null;
    });
    commands.setInspection({ ...zoomed, source: 'local-nearest-segment' });
    stopHover();
    const overlap = commands.getStateSnapshot().hover.sourceIndices;
    const hoverCanvas = commands.getHoverCanvas();
    const highlighted = renderer === 'webgl2' ? hoverCanvas.toDataURL() : '';
    const selected = new Promise<number[]>((resolve) => {
      const stop = plot.on('selectionchange', (event) => {
        stop();
        resolve([...event.sourceIndices]);
      });
    });
    commands.commitBrushIntervals({ x: { min: 0.2, max: 0.3 } });
    const selection = await selected;
    const backend = plot.getDiagnostics().aggregationBackend;
    const filtered = new Promise<number[]>((resolve) => {
      const stop = plot.on('selectionchange', (event) => {
        stop();
        resolve([...event.sourceIndices]);
      });
    });
    view.addFilter({ id: 'none', predicate: { field: 'x', op: 'gt', value: 1 } });
    const remaining = await filtered;
    await frame();
    const empty = await inspect(0.5);
    const cleared = !canvas.style.opacity && !commands.getStateSnapshot().hover.dimBackground &&
      (renderer !== 'webgl2' || hoverCanvas.toDataURL() !== highlighted);
    commands.undoAxisViewport();
    const restored = commands.getStateSnapshot().axisViewports.x == null;
    checkGL(renderer);
    return {
      initial: [...initial?.sourceIndices ?? []], moved, stale, overlap: [...overlap ?? []], selection, backend,
      remaining, empty, cleared, restored, dimmedWithoutRedraw,
    };
  };
  try { return await result(); } finally { plot.dispose(); }
}

export async function exerciseHistogram(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const view = createHistogramClientDataView(histogram);
  const plot = await createHistogramPlot(host, { ...histogram, renderer, aggregationBackend, clientView: { view } });
  try {
    const totals = () => plot.commands.getStateSnapshot().aggregation.subplots[0]!.bins.reduce((n, bin) => n + bin.totalCount, 0);
    const initial = totals();
    view.addFilter({ id: 'middle', predicate: { field: 'x', op: 'eq', value: 0.25 } });
    view.addStyle({ id: 'red', channels: { color: { op: 'constant', value: '#ff0000' } } });
    plot.commands.render();
    const filtered = totals();
    const color = plot.commands.getStateSnapshot().aggregation.subplots[0]!.bins.flatMap((bin) => bin.stack)[0]?.color;
    view.replaceState({ ...view.exportState(), filters: [], styles: [] });
    plot.commands.render();
    checkGL(renderer);
    return { initial, filtered, color, restored: totals(), backend: plot.getDiagnostics().aggregationBackend };
  } finally { plot.dispose(); }
}

export async function exerciseScatter(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const view = createScatterClientDataView(scatter);
  const changes: number[] = [];
  const plot = await createScatterPlot(host, {
    ...scatter, renderer, aggregationBackend, clientView: { view }, preserveDrawingBuffer: true,
    onReferenceLineChange: ({ value }) => changes.push(value),
    referenceLines: [{ axis: 'x', id: 'threshold', value: 0.25 }],
  });
  try {
    const { commands } = plot;
    commands.setReferenceLineValue({ id: 'threshold', value: 0.75, emit: true });
    const before = renderer === 'webgl2' ? plot.canvas.toDataURL() : '';
    view.addFilter({ id: 'middle', predicate: { field: 'x', op: 'eq', value: 0.25 } });
    view.addStyle({ id: 'red', channels: { size: { op: 'constant', value: 16 }, color: { op: 'constant', value: '#ff0000' } } });
    await frame();
    commands.render();
    const changed = renderer !== 'webgl2' || plot.canvas.toDataURL() !== before;
    const selection = commands.selectRectangle({ bounds: { x: unit, y: unit, yKey: 'y' }, plotId: 'y' });
    plot.update({ visualizationMode: 'heatmap' });
    for (let i = 0; i < 100 && commands.getAggregation()?.kind !== 'heatmap'; i++) await frame();
    const heatmap = commands.getAggregation();
    const total = heatmap?.kind === 'heatmap' ? heatmap.subplots[0]!.counts.reduce((n, value) => n + value, 0) : -1;
    checkGL(renderer);
    return {
      changes, value: commands.getReferenceLines()[0]?.value, changed, selection: [...selection?.sourceIndices ?? []],
      total, backend: plot.getDiagnostics().aggregationBackend,
    };
  } finally { plot.dispose(); }
}

export async function exerciseStream(chart: keyof typeof plots, renderer: PlotRenderer) {
  const progress: number[] = [];
  let reads = 0;
  let closed = 0;
  const settings = { renderer, onStreamProgress: ({ loadedCount }: { loadedCount: number }) => progress.push(loadedCount) };
  function source<T>(batch: (offset: number) => T) {
    return (async function* () {
      try {
        for (const offset of [0, 2]) {
          reads++;
          yield batch(offset);
        }
      } finally { closed++; }
    })();
  }
  const subset = (i: number) => ({ ids: ids.slice(i, i + 2), x: x.slice(i, i + 2), y: y.slice(i, i + 2) });
  const plot = chart === 'parallel' ? await createParallelStreamingPlot(host, {
    ...settings, brushIntervals: { x: { min: 0.2, max: 0.3 } },
    dataSource: {
      initialCapacity: 2, domainsByAxis: { x: domain, y: domain },
      batches: source((i) => {
        const { ids, x, y } = subset(i);
        return { columns: { ids, axisOrder: ['x', 'y'], valuesByAxis: { x, y } } };
      }),
    },
  }) : chart === 'histogram' ? await createHistogramStreamingPlot(host, {
    ...settings, dataSource: {
      spec: histogramSpec, initialCapacity: 2, batches: source((i) => {
        const { ids, x } = subset(i);
        return { columns: { ids, valuesByParameter: { x } } };
      }),
    },
  }) : await createScatterStreamingPlot(host, {
    ...settings, mode: 'select', axisMode: 'xy', dataSource: {
      initialCapacity: 2, spec: scatterSpec, batches: source((i) => {
        const { ids, x, y } = subset(i);
        return { columns: { ids, x, y: { y } }, packedStyles: new Uint32Array(2).fill((31 | (15 << 16) | (3 << 29)) >>> 0) };
      }),
    },
  });
  try {
    await plot.streaming.done;
    await frame();
    checkGL(plot.renderer);
    const controller = plot.streaming;
    const data = 'getBuffers' in controller ? controller.getBuffers() : controller.getColumns();
    const state = plot.commands.getStateSnapshot();
    return {
      renderer: plot.renderer, reads, closed, progress, ids: Array.from(data.ids), complete: controller.getProgress().complete,
      selected: [...state.selectedSourceIndices],
      colors: 'color' in data && data.color instanceof Uint32Array ? [...data.color] : [],
    };
  } finally { plot.dispose(); }
}

export function legacyScatterAggregation() {
  const colors = new Uint32Array([0xffffeeee, 0xff123456, 0xff654321, 0xffabcdef]);
  const plot = createLegacyScatter(host, {
    ...scatter, columns: { ...scatter.columns, color: colors, colorFormat: 'rgba32' }, visualizationMode: 'bubble',
  });
  try {
    plot.commands.render();
    const bubbles = plot.commands.getAggregation();
    if (bubbles?.kind !== 'bubble') throw new Error('Expected bubble aggregation.');
    const saved = bubbles.subplots[0]!;
    plot.update({ viewport: { ...scatter.viewport, x: { min: 0.9, max: 1 } } });
    plot.commands.render();
    checkGL('webgl2');
    return { colors: [...saved.representativeColor], members: [...saved.sourceIndices], counts: [...saved.counts] };
  } finally { plot.dispose(); }
}

export async function abortStream(chart: keyof typeof plots, atStartup: boolean) {
  const controller = new AbortController();
  const settings = { renderer: 'webgl2' as const, signal: controller.signal };
  let reads = 0;
  let closed = 0;
  let stalled!: () => void;
  const waiting = new Promise<void>((resolve) => { stalled = resolve; });
  function source<T>(value: T): AsyncIterable<T> {
    return { [Symbol.asyncIterator]() {
      return {
        async next() {
          reads++;
          if (!atStartup && reads === 1) return { value, done: false as const };
          stalled();
          return new Promise<IteratorResult<T>>(() => {});
        },
        async return() {
          closed++;
          throw new Error('cleanup should not mask the abort');
        },
      };
    } };
  }
  const starting = chart === 'parallel' ? createParallelStreamingPlot(host, {
    ...settings, dataSource: {
      domainsByAxis: { x: domain, y: domain },
      batches: source({ columns: { ids, axisOrder: ['x', 'y'], valuesByAxis: { x, y } } }),
    },
  }) : chart === 'histogram' ? createHistogramStreamingPlot(host, {
    ...settings, dataSource: { spec: histogramSpec, batches: source({ columns: histogram.columns }) },
  }) : createScatterStreamingPlot(host, {
    ...settings, mode: 'select', axisMode: 'xy', dataSource: { spec: scatterSpec, batches: source({ columns: scatter.columns }) },
  });
  const result = starting.then(async (plot) => {
    try { await plot.streaming.done; } finally { plot.dispose(); }
  }).then(() => 'unexpected success', (error: Error) => error.name);
  await Promise.race([waiting, result]);
  controller.abort();
  return { outcome: await result, reads, closed };
}

export async function exerciseStylePages() {
  const data = new Uint32Array([0xffff, 0x1f, 0x7e0, 0xf800]).map((rgb) => rgb | (15 << 16) | (6 << 29));
  const options = { ...scatter, preserveDrawingBuffer: true };
  const expected = await createScatterPlot(host, {
    ...options, renderer: 'webgl2', packedStyles: { data, maxPointSize: 8 },
  });
  const image = expected.canvas.toDataURL();
  expected.dispose();
  let reads = 0;
  const plot = await createScatterPlot(host, {
    ...options,
    packedStyles: {
      maxPointSize: 8, pointCount: 4,
      async *createPages() {
        reads++;
        yield { startPoint: 0, data: data.subarray(0, 2) };
        yield { startPoint: 2, data: data.subarray(2) };
      },
    },
  });
  try {
    checkGL(plot.renderer);
    return { renderer: plot.renderer, same: plot.canvas.toDataURL() === image, reads };
  } finally { plot.dispose(); }
}

export async function abortStylePages(renderer: ResolvedPlotRenderer) {
  const controller = new AbortController();
  let closed = 0;
  const result = await createScatterPlot(host, {
    ...scatter, signal: controller.signal, renderer,
    packedStyles: {
      maxPointSize: 8, pointCount: 4,
      createPages: () => ({
        [Symbol.asyncIterator]() {
          return {
            next() {
              queueMicrotask(() => controller.abort());
              return new Promise<never>(() => {});
            },
            async return() { closed++; return { done: true, value: undefined }; },
          };
        },
      }),
    },
  }).then((plot) => plot.dispose(), (error: Error) => error.name);
  await frame();
  return { result, closed };
}

export async function growParallelStream(renderer: ResolvedPlotRenderer) {
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  const plot = await createParallelStreamingPlot(host, {
    renderer, selectedVisualUpdateDelayMs: 0,
    dataSource: {
      initialCapacity: 2,
      domainsByAxis: { x: domain, y: domain },
      batches: (async function* () {
        for (const i of [0, 2]) {
          if (i) await paused;
          yield { columns: {
            ids: ids.slice(i, i + 2), axisOrder: ['x', 'y'],
            valuesByAxis: { x: x.slice(i, i + 2), y: y.slice(i, i + 2) },
          } };
        }
      })(),
    },
  });
  try {
    const { commands } = plot;
    commands.setAxisViewports({ x: { min: 0, max: 0.75 } });
    commands.setAxisViewports({ x: { min: 0, max: 0.5 } });
    commands.setSelectedSourceIndices(new Uint32Array([1]));
    const events: number[][] = [];
    plot.on('selectionchange', ({ sourceIndices }) => events.push([...sourceIndices]));
    resume();
    await plot.streaming.done;
    const { axisViewports, buffers, selectedSourceIndices } = commands.getStateSnapshot();
    commands.undoAxisViewport();
    const previous = commands.getStateSnapshot().axisViewports.x?.max;
    checkGL(renderer);
    return {
      rows: buffers.recordCount, selected: [...selectedSourceIndices],
      lostSelection: events.some((value) => !value.length), current: axisViewports.x?.max, previous,
    };
  } finally { plot.dispose(); }
}

export async function inspectExpandedMissingValues() {
  const buffers = createParallelFastBuffers({
    ids: ['a', 'b'], axisOrder: ['x', 'y'],
    valuesByAxis: { x: new Float32Array([0, 1]), y: new Float32Array([NaN, NaN]) },
  }, { includeLineSeriesBuffers: false, includeWebglSegmentBuffers: true });
  const options = { buffers, preserveDrawingBuffer: true };
  const legacy = createLegacyParallel(host, options);
  let blank: string;
  try {
    await frame();
    blank = legacy.commands.getCanvas().toDataURL();
    legacy.commands.setAxisViewports({ x: { min: 0, max: 0.5 } });
    legacy.commands.render();
    checkGL('webgl2');
  } finally { legacy.dispose(); }

  const plot = await createParallelPlot(host, { ...options, renderer: 'webgl2' });
  try {
    await frame();
    const hit = await plot.commands.resolveInspectionAtPoint({
      axisPosition: 0, normalizedValue: 0, plotWidthPx: 800, plotHeightPx: 400, maxDistancePx: 3,
    });
    checkGL(plot.renderer);
    return {
      expanded: buffers.webglSegmentBuffers?.segmentCount,
      drawn: plot.commands.getStateSnapshot().bufferStats.webglSegmentCount,
      visible: plot.commands.getCanvas().toDataURL() !== blank,
      sources: [...(hit?.sourceIndices ?? [])],
    };
  } finally { plot.dispose(); }
}
