import {
  createHistogramPlot,
  createHistogramClientDataView,
  createHistogramStreamingPlot,
  createDefaultLineBindings,
  createLineClientDataView,
  createLinePlot,
  createLineStreamingPlot,
  createMapPlot,
  createMapStreamingPlot,
  createParallelClientDataView,
  createParallelPlot,
  createParallelPlotBuffers,
  createParallelStreamingPlot,
  createScatterClientDataView,
  createScatterJsonRecordBatchSource,
  createScatterPlot,
  createScatterStreamingPlot,
  createScatterStreamSourceFromRecordBatches,
  type encodeScatterSchemaRows,
  normalizeHistogramBarSeries,
  type AggregationBackend,
  type LinePlotOptions,
  type PlotRenderer,
  type RendererOptions,
  type ResolvedPlotRenderer,
} from '@matthiaslettl/m-charts/plots';

import { createHistogramPlot as createLegacyHistogram } from '../../packages/m-charts/src/m-histogram/engine/index.js';
import { LineScene } from '../../packages/m-charts/src/m-line/core/lineScene.js';
import { createParallelFastBuffers, ParallelWebgl2SegmentRenderer } from '../../packages/m-charts/src/m-parallel/core/index.js';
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
const mapSpec = { layers: [{ type: 'line' as const, yKey: 'y' }, { type: 'point' as const, yKey: 'y' }] };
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
  line: (settings: RendererOptions) => createLinePlot(host, { ...settings, ...scatter }),
  map: (settings: RendererOptions) => createMapPlot(host, { ...settings, columns: scatter.columns, spec: mapSpec }),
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

/** Loses the graphics card of a chart some times after its picture, or each time before there is one. Tells what the chart reports. */
export async function loseDevices(chart: keyof typeof plots, when: 'afterPicture' | 'atPicture' | 'atStart') {
  const { requestDevice } = GPUAdapter.prototype;
  const { getCurrentTexture } = GPUCanvasContext.prototype;
  let isLosing = false;
  let lose = () => {};
  GPUAdapter.prototype.requestDevice = async function (options) {
    const device = await requestDevice.call(this, options);
    // A device that a page destroys itself counts as given up, so this one tells of a real loss.
    const lost = new Promise<GPUDeviceLostInfo>((resolve) => {
      lose = () => {
        device.destroy();
        resolve({ message: 'No memory', reason: 'unknown' } as GPUDeviceLostInfo);
      };
    });
    Object.defineProperty(device, 'lost', { value: lost });
    if (isLosing && when === 'atStart') lose();
    return device;
  };
  GPUCanvasContext.prototype.getCurrentTexture = function () {
    const texture = getCurrentTexture.call(this);
    if (isLosing && when === 'atPicture') setTimeout(lose);
    return texture;
  };
  const plot = await plots[chart]({ renderer: 'webgpu' }) as Awaited<ReturnType<typeof plots.scatter>>;
  const events: string[] = [];
  try {
    await plot.ready;
    plot.on('contextlost', () => { events.push('lost'); });
    plot.on('contextrestored', () => { events.push('restored'); });
    plot.on('renderstate', ({ message, state }) => { if (state === 'error') events.push(message!); });
    if (when === 'afterPicture') {
      for (let count = 0; count < 5; count += 1) {
        lose();
        while (events.length < count * 2 + 2) await frame();
        // Until the chart has drawn again.
        for (let left = 0; left < 5; left += 1) await frame();
      }
    } else {
      isLosing = true;
      lose();
      while (plot.commands.getRenderSnapshot().renderState !== 'error' && events.length < 40) await frame();
    }
    return { events, state: plot.commands.getRenderSnapshot().renderState };
  } finally {
    plot.dispose();
    Object.assign(GPUAdapter.prototype, { requestDevice });
    Object.assign(GPUCanvasContext.prototype, { getCurrentTexture });
  }
}

/** Whether a canvas loses its picture in a frame that does not draw it again, while the size of the plot changes. */
export async function resizePlot(chart: keyof typeof plots | 'heatmap', renderer: ResolvedPlotRenderer) {
  const isHeatmap = chart === 'heatmap';
  const createHeatmap = (rows: number) => {
    const values = Float32Array.from({ length: rows }, (_, row) => row * 0.618 % 1);
    return { ...scatter, columns: { ids: { length: rows } as unknown as string[], x: values, y: { y: values } }, visualizationMode: 'heatmap' as const };
  };
  const plot = isHeatmap ? await createScatterPlot(host, { renderer, ...createHeatmap(1_000) }) : await plots[chart]({ renderer });
  await plot.ready;
  await new Promise((resolve) => setTimeout(resolve, 300));
  // Counting this many rows takes several frames.
  if (isHeatmap) (plot as { update(options: object): void }).update(createHeatmap(8_000_000));
  const canvas = host.querySelector('canvas')!;
  let draws = 0;
  const methods = renderer === 'webgpu' ? [[GPUQueue.prototype, 'submit']] as const
    : (['drawArrays', 'drawArraysInstanced', 'drawElements', 'drawElementsInstanced'] as const).map((name) => [WebGL2RenderingContext.prototype, name] as const);
  const restore = methods.map(([owner, name]) => {
    const method = Reflect.get(owner, name) as (...values: unknown[]) => unknown;
    Reflect.set(owner, name, function count(this: unknown, ...values: unknown[]) { draws += 1; return method.apply(this, values); });
    return () => Reflect.set(owner, name, method);
  });
  const { cssText } = host.style;
  const widths = [canvas.width];
  let empty = 0;
  // Runs after the observer of the plot and before the browser shows the frame.
  const observer = new ResizeObserver(() => { if (canvas.width !== widths.at(-1) && draws === 0) empty += 1; });
  observer.observe(host);
  for (let step = 1; step <= 6; step += 1) {
    await frame();
    draws = 0;
    widths.push(canvas.width);
    host.style.width = `${600 - step * 20}px`;
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  const result = { empty, expected: Math.floor(480 * devicePixelRatio), width: canvas.width };
  observer.disconnect();
  restore.forEach((action) => action());
  plot.dispose();
  host.style.cssText = cssText;
  return result;
}

/** Loses the WebGL2 contexts of a plot, like when the graphics card starts again. Whether it looks the same afterwards. */
export async function loseContexts(chart: keyof typeof plots, onlyHover = false) {
  const { capture } = window as unknown as { capture(): Promise<string> };
  const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const empty = await capture();
  const plot = await plots[chart]({ renderer: 'webgl2' });
  await plot.ready;
  await wait(300);
  const idle = await capture();
  if (onlyHover) (plot as Awaited<ReturnType<typeof plots.parallel>>).commands.setHoverState({ dimBackground: false, sourceIndex: 1 });
  await wait(100);
  const before = await capture();
  const contexts = Array.from(host.querySelectorAll('canvas')).slice(onlyHover ? 1 : 0).flatMap((canvas) => canvas.getContext('webgl2') ?? []);
  const extensions = contexts.map((context) => context.getExtension('WEBGL_lose_context')!);
  extensions.forEach((extension) => extension.loseContext());
  await wait(100);
  extensions.forEach((extension) => extension.restoreContext());
  await wait(500);
  const after = await capture();
  plot.dispose();
  return { count: contexts.length, hovered: idle !== before, isEmpty: before === empty, isSame: after === before };
}

export async function exerciseParallel(
  renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend, renderMode?: 'density',
) {
  const view = createParallelClientDataView(parallel);
  const plot = await createParallelPlot(host, {
    ...parallel, clientView: { view }, renderer, aggregationBackend, preserveDrawingBuffer: true,
    selectedVisualUpdateDelayMs: 0, renderMode,
  });
  if (renderMode && plot.getDiagnostics().renderMode !== renderMode) throw new Error('Density mode did not start.');
  const commands = plot.commands;
  const inspect = (normalizedValue: number, isCurrent?: () => boolean) => commands.resolveInspectionAtPoint({
    isCurrent, axisPosition: 0.5, normalizedValue, maxDistancePx: 20, plotHeightPx: 400, plotWidthPx: 800,
  });
  const result = async () => {
    const initial = await inspect(0.375);
    if (await inspect(0.375, () => false)) throw new Error('Cancelled inspection returned a stale result.');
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

export async function removeParallelMask(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const { buffers } = parallel;
  const plot = await createParallelPlot(host, {
    renderer, aggregationBackend, buffers: { ...buffers, activeMask: Uint32Array.of(0b0010) },
  });
  try {
    const select = (action: () => void) => new Promise<number[]>((resolve) => {
      const stop = plot.on('selectionchange', ({ sourceIndices }) => {
        stop();
        resolve([...sourceIndices]);
      });
      action();
    });
    const brush = () => plot.commands.commitBrushIntervals({ x: { min: 0.2, max: 0.3 } });
    const masked = await select(brush);
    const restored = await select(() => plot.update({ buffers }));
    const repeated = await select(brush);
    return { masked, restored, repeated, backend: plot.getDiagnostics().aggregationBackend };
  } finally { plot.dispose(); }
}

export async function filterLargeBin(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const count = 250_000;
  const parameters = [{ key: 'active', kind: 'boolean' as const, label: 'Active', categories: [
    { encoded: 0, label: 'No', value: false }, { encoded: 1, label: 'Yes', value: true },
  ] }];
  const active = Uint8Array.from({ length: count }, (_, i) => Number(i % 5 !== 0));
  const columns = { ids: new Array<string>(count).fill('id'), parameters, valuesByParameter: { active } };
  const view = createHistogramClientDataView({ columns, fields: {
    sourceRow: { kind: 'numeric', values: Uint32Array.from({ length: count }, (_, i) => i) },
  } });
  const plot = await createHistogramPlot(host, {
    columns, renderer, aggregationBackend, clientView: { view },
    spec: { mode: 'histogram', parameters, subplots: [{ id: 'active', label: 'Active', parameterKey: 'active' }] },
  });
  const { commands } = plot;
  try {
    const rect = commands.getPlotRectAtPoint(400, 200)!;
    const x = rect.xCssPx + rect.widthCssPx * 0.75;
    const y = rect.yCssPx + rect.heightCssPx / 2;
    const rectangle = { subplotId: 'active', bounds: { minX: x - 10, maxX: x + 10, minY: y - 10, maxY: y + 10 } };
    const pending = commands.selectRectangle(rectangle);
    const ids = commands.materializeSelectionSourceIndices()!.sourceIndices;
    const kept = [];
    for (const op of ['in', 'notIn'] as const) {
      view.addFilter({ id: 'selection', predicate: { field: 'sourceRow', op, values: Array.from(ids) } });
      kept.push(commands.getRenderSnapshot().aggregation.subplots[0]!.bins.map((bin) => bin.totalCount));
      view.removeFilter('selection');
    }
    const selected = commands.selectBins({ subplotId: 'active', binIndices: [1] });
    const all = commands.selectBins({ kind: 'append', subplotId: 'active', binIndices: [0, 1] });
    // Append the complementary bin while the original rectangle is still deferred.
    commands.selectRectangle(rectangle);
    const appended = commands.selectBins({ kind: 'append', subplotId: 'active', binIndices: [0] })!;
    const union = commands.materializeSelectionSourceIndices()!.sourceIndices;
    return {
      appended: [appended.selectedBinCount, appended.selectedSourceCount, appended.sourceIndicesStatus],
      union: [union.length, union[0], union.at(-1), union.every((id, i) => id === i)],
      status: pending?.sourceIndicesStatus, ids: [ids.length, ids[0], ids.at(-1)], kept,
      selected: selected?.selectedSourceCount, all: all?.selectedSourceCount,
    };
  } finally { plot.dispose(); view.dispose(); }
}

export async function hoverGrowingBin(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => { resume = resolve; });
  async function* batches() {
    yield { columns: { ids: ids.slice(0, 2), valuesByParameter: { x: Float64Array.of(0.1, 0.2) } } };
    await wait;
    yield { columns: { ids: ids.slice(2), valuesByParameter: { x: Float64Array.of(0.3, 0.4) } } };
  }
  const plot = await createHistogramStreamingPlot(host, {
    renderer, aggregationBackend,
    viewport: { subplotById: { x: { x: unit, y: { min: 0, max: 5 } } } },
    binSizes: [{ subplotId: 'x', parameterKey: 'x', mode: 'continuous', binSize: 0.5 }],
    dataSource: { batches: batches(), initialCapacity: 4, spec: histogramSpec },
  });
  try {
    const { commands } = plot;
    const events: (number | null)[] = [];
    plot.on('hoverchange', (event) => events.push(event?.candidateCount ?? null));
    const rect = commands.getPlotRectAtPoint(400, 200)!;
    const hover = () => commands.hoverAtPoint({
      source: 'shift-hover', pointerCssX: rect.xCssPx + rect.widthCssPx / 4,
      pointerCssY: rect.yCssPx + rect.heightCssPx * 0.8,
    })?.candidateCount;
    const before = hover();
    resume();
    await plot.streaming.done;
    const after = hover();
    hover();
    return { before, after, events, snapshot: commands.getStateSnapshot().hover?.candidateCount };
  } finally { resume(); plot.dispose(); }
}

export async function inspectHistogramWindow(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const view = createHistogramClientDataView(histogram);
  const viewport = (min: number) => ({ subplotById: { x: { x: { min, max: 1 }, y: { min: 0, max: 4 } } } });
  const events: (number | null)[] = [];
  const callbacks: (number | null)[] = [];
  const plot = await createHistogramPlot(host, {
    ...histogram, renderer, aggregationBackend, clientView: { view }, viewport: viewport(0),
    binSizes: [{ subplotId: 'x', parameterKey: 'x', mode: 'continuous', binSize: 0.5 }],
    onHoverChange: (event) => callbacks.push(event?.candidateCount ?? null),
  });
  try {
    const { commands } = plot;
    plot.on('hoverchange', (event) => events.push(event?.candidateCount ?? null));
    const rect = commands.getPlotRectAtPoint(400, 200)!;
    const hover = () => commands.hoverAtPoint({
      source: 'shift-hover', pointerCssX: rect.xCssPx + rect.widthCssPx / 4,
      pointerCssY: rect.yCssPx + rect.heightCssPx * 0.9,
    })?.candidateCount;
    const cleared = () => !commands.getStateSnapshot().hover && !commands.getRenderSnapshot().hoverBin;
    const inspect = () => ({
      cleared: cleared(), count: hover(), snapshot: commands.getStateSnapshot().hover?.candidateCount,
    });
    const initial = hover();
    // Clip one row while retaining the same bin descriptor.
    plot.update({ viewport: viewport(0.125) });
    const clipped = inspect();
    commands.setViewport(viewport(0));
    const restored = inspect();
    view.addFilter({ id: 'keep', predicate: { field: 'x', op: 'eq', value: 0.25 } });
    const filtered = { cleared: cleared(), eventCount: events.length };
    plot.update({ hoverSourceIndex: null }); // A host echo must not consume the pending dismissal.
    commands.clearHover();
    commands.clearHover();
    hover();
    view.removeFilter('keep');
    const unfiltered = { cleared: cleared(), eventCount: events.length };
    const miss = () => commands.hoverAtPoint({ source: 'shift-hover', pointerCssX: 0, pointerCssY: 0 });
    miss();
    commands.clearHover();
    hover();
    // Controlled hosts can reset the source in the same update as the zoom.
    plot.update({ viewport: viewport(0.125), hoverSourceIndex: null });
    const combined = { cleared: cleared(), eventCount: events.length };
    miss();
    commands.clearHover();
    checkGL(renderer);
    return { initial, clipped, restored, filtered, unfiltered, combined, events, callbacks };
  } finally { plot.dispose(); view.dispose(); }
}

export async function selectStreamedBins(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => { resume = resolve; });
  async function* batches() {
    yield { columns: { ids, valuesByParameter: { x: Float64Array.of(1, 1.5, 5, 9) } } };
    await wait;
    // The arriving row also belongs to the first bin, but wasn't in the brush.
    yield { columns: { ids: ['new'], valuesByParameter: { x: Float64Array.of(1.5) } } };
  }
  const viewport = (min: number, max: number) => ({
    subplotById: { x: { x: { min, max }, y: { min: 0, max: 4 } } },
  });
  const plot = await createHistogramStreamingPlot(host, {
    renderer, aggregationBackend, viewport: viewport(0, 10),
    binSizes: [{ subplotId: 'x', parameterKey: 'x', mode: 'continuous', binSize: 2 }],
    dataSource: {
      batches: batches(), initialCapacity: 4,
      spec: { ...histogramSpec, parameters: [{ ...histogramSpec.parameters[0]!, domain: { min: 0, max: 10 } }] },
    },
  });
  try {
    const { commands } = plot;
    commands.setViewport(viewport(0, 8), 'wheel');
    const queried = commands.selectBins({ subplotId: 'x', binIndices: [0] })!;
    commands.clearSelection();
    commands.setViewport(viewport(0, 10), 'wheel');
    const rect = commands.getPlotRectAtPoint(400, 200)!;
    const px = rect.xCssPx + rect.widthCssPx * 0.1;
    const py = rect.yCssPx + rect.heightCssPx * 0.75;
    let changes = 0;
    plot.on('selectionchange', () => { changes++; });
    const pending = commands.selectRectangle({
      subplotId: 'x', bounds: { minX: px - 3, minY: py - 3, maxX: px + 3, maxY: py + 3 },
    })!;
    commands.setViewport(viewport(6, 10), 'drag', 'preview');
    commands.setViewport(viewport(6, 10), 'drag', 'commit');
    const lazy = commands.getStateSnapshot().selectedSourceIndices.length;
    resume();
    await plot.streaming.done;
    const combined = commands.selectBins({ kind: 'append', sourceIndices: [3] })!;
    let highlighted: number | undefined;
    plot.on('metrics', (event) => {
      if (event.phase === 'render') highlighted = event.selectedSourceCount;
    });
    commands.setViewport(viewport(0, 10), 'wheel');
    const firstBin = commands.getStateSnapshot().aggregation.subplots[0]!.bins[0]!;
    return {
      queried: [...queried.sourceIndices], status: pending.sourceIndicesStatus, lazy, changes,
      combined: [...combined.sourceIndices], samples: combined.sampleIds, available: combined.sourceIndicesAvailable,
      current: [firstBin.totalCount, firstBin.selectedCount], highlighted,
    };
  } finally { resume(); plot.dispose(); }
}

export async function inspectPendingBins(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const viewport = (min: number) => ({
    subplotById: { x: { x: { min, max: 8 }, y: { min: 0, max: 4 } } },
  });
  const sizes = (binSize: number) => [{ subplotId: 'x', parameterKey: 'x', mode: 'continuous' as const, binSize }];
  const plot = await createHistogramPlot(host, {
    renderer, aggregationBackend, viewport: viewport(1.25), binSizes: sizes(2),
    columns: { ids, valuesByParameter: { x: Float64Array.of(1, 1.5, 5, 9) } },
    spec: { ...histogramSpec, parameters: [{ ...histogramSpec.parameters[0]!, domain: { min: 0, max: 10 } }] },
  });
  try {
    const c = plot.commands;
    let changes = 0;
    let marked: number | undefined;
    plot.on('selectionchange', () => { changes++; });
    plot.on('metrics', (e) => { if (e.phase === 'render') marked = e.selectedSourceCount; });
    const inspect = () => {
      c.render();
      return marked;
    };
    const rect = c.getPlotRectAtPoint(400, 200)!;
    const px = rect.xCssPx + rect.widthCssPx * 0.25 / 6.75;
    const py = rect.yCssPx + rect.heightCssPx * 0.875;
    const brush = () => c.selectRectangle({
      subplotId: 'x', bounds: { minX: px - 2, maxX: px + 2, minY: py - 2, maxY: py + 2 },
    })!;
    const first = brush();
    const visible = [inspect()];
    c.setViewport(viewport(0), 'wheel');
    visible.push(inspect());
    plot.update({ viewport: viewport(0), selectedSourceIndices: first.sourceIndices });
    visible.push(inspect());
    c.clearSelection();
    visible.push(inspect());
    c.setViewport(viewport(1.25), 'wheel');
    brush();
    c.setBinSizes({ binSizes: sizes(4), materializeMembership: false });
    visible.push(inspect());
    plot.update({ viewport: viewport(0), binSizes: sizes(1) });
    visible.push(inspect());
    const deferred = c.getStateSnapshot().selectedSourceIndices.length;
    const exported = [...c.materializeSelectionSourceIndices()!.sourceIndices];
    visible.push(inspect());
    checkGL(renderer);
    return { visible, changes, deferred, exported };
  } finally { plot.dispose(); }
}

export async function inspectSharedBinWidth(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const width = (binSize: number) => [
    { parameterKey: 'x', subplotId: '', mode: 'continuous' as const, binSize },
    { parameterKey: 'x', subplotId: 'fixed', mode: 'continuous' as const, binSize: 0.2 },
  ];
  const plot = await createHistogramPlot(host, {
    renderer, aggregationBackend, binSizes: width(0.2),
    columns: { ids, sourceIndex: Uint32Array.of(13, 10, 12, 11), valuesByParameter: { x: Float64Array.of(0.1, 0.3, 0.5, 0.7) } },
    spec: { ...histogramSpec, subplots: [...histogramSpec.subplots, { id: 'fixed', label: 'Fixed', parameterKey: 'x' }] },
  });
  try {
    const c = plot.commands;
    const limits = () => {
      c.render();
      const { x, fixed } = c.getStateSnapshot().viewport.subplotById;
      return [x!.y.max, fixed!.y.max];
    };
    const initial = limits();
    c.setBinSizes({ binSizes: width(1), materializeMembership: false });
    const combined = limits();
    const chosen = c.selectBins({ subplotId: 'x', binIndices: [0] })!;
    plot.update({ binSizes: width(0.2) });
    const restored = limits();
    checkGL(renderer);
    return { initial, combined, restored, indices: [...chosen.sourceIndices], samples: chosen.sampleIds };
  } finally { plot.dispose(); }
}

export async function inspectHistogramRefill(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const columns = {
    ids, sourceIndex: Uint32Array.of(13, 10, 12, 11),
    valuesByParameter: { x: Float64Array.of(0.1, 0.3, 0.5, 0.7) },
    activeMask: Uint32Array.of(15), color: new Uint32Array(4).fill(0xff0000ff), colorFormat: 'rgba32' as const,
  };
  const plot = await createHistogramPlot(host, {
    renderer, aggregationBackend, columns, spec: histogramSpec,
    binSizes: [{ parameterKey: 'x', subplotId: 'x', mode: 'continuous', binSize: 0.2 }],
  });
  try {
    const first = () => {
      plot.update({ columns: { ...columns }, selectedSourceIndices: [] });
      const bin = plot.commands.getStateSnapshot().aggregation.subplots[0]!.bins[0]!;
      const selection = plot.commands.selectBins({ subplotId: 'x', binIndices: [0] });
      return [bin.totalCount, bin.stack[0]?.color, selection?.sourceIndices[0], selection?.sampleIds?.[0]];
    };
    columns.sourceIndex.set([11, 12, 13, 10]);
    const remapped = first();
    columns.valuesByParameter.x.reverse();
    const reversed = first();
    columns.color[3] = 0x00ff00ff;
    const recolored = first();
    columns.activeMask[0] = 7;
    const hidden = first()[0];
    checkGL(renderer);
    return { remapped, reversed, recolored, hidden };
  } finally { plot.dispose(); }
}

export async function inspectSparseAggregates(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const columns = {
    ids: ['beta', 'alpha'], sourceIndex: Uint32Array.of(100, 99),
    x: Float64Array.of(0.5, 0.5), y: { y: Float64Array.of(0.5, 0.5) },
  };
  const plot = await createScatterPlot(host, { ...scatter, columns, renderer, aggregationBackend });
  try {
    const result = [];
    for (const visualizationMode of ['points', 'bubble', 'heatmap'] as const) {
      plot.update({ visualizationMode });
      plot.commands.render();
      await frame();
      for (const end = performance.now() + 10_000; performance.now() < end && visualizationMode !== 'points' &&
        plot.commands.getAggregation()?.kind !== visualizationMode;) await frame();
      const p = plot.commands.getPlotRectAtPoint(400, 200)!;
      const hit = plot.commands.hoverAtPoint({
        pointerCssX: p.xCssPx + p.widthCssPx / 2, pointerCssY: p.yCssPx + p.heightCssPx / 2,
        source: 'shift-hover',
      });
      result.push([hit?.point.id, hit?.point.sourceIndex, hit?.aggregate?.kind, hit?.aggregate?.sampleIds]);
    }
    return result;
  } finally { plot.dispose(); }
}

/** An app may fit the bars as soon as it hears of new ones, which is in the middle of drawing them. */
export async function redrawDuringUpload(renderer: ResolvedPlotRenderer) {
  const plot = await createHistogramPlot(host, { ...histogram, renderer });
  const zoomTo = (max: number) => plot.commands.setViewport({ subplotById: { x: { x: { min: 0, max }, y: unit } } });
  try {
    zoomTo(0.1);
    const drawn: (number | undefined)[] = [];
    let isNested = false;
    plot.on('metrics', ({ phase, visibleBinCount }) => {
      if (phase === 'render') drawn.push(visibleBinCount);
      if (phase !== 'buffer-upload' || isNested) return;
      isNested = true;
      zoomTo(0.1);
    });
    zoomTo(1);
    checkGL(renderer);
    return drawn;
  } finally { plot.dispose(); }
}

export async function inspectBarComputation(renderer: ResolvedPlotRenderer) {
  const bars = {
    aggregation: normalizeHistogramBarSeries({
      parameterKey: 'x', subplotId: 'x', bins: [{ min: 0, max: 1, count: 8 }],
    }),
    spec: { ...histogramSpec, mode: 'bar' as const },
  };
  const plot = await createHistogramPlot(host, { ...bars, renderer });
  try {
    const initial = plot.getDiagnostics().aggregationBackend;
    plot.update(histogram);
    const raw = plot.getDiagnostics().aggregationBackend;
    plot.update(bars);
    const restored = plot.getDiagnostics().aggregationBackend;
    checkGL(renderer);
    return { initial, raw, restored };
  } finally { plot.dispose(); }
}

export async function exerciseHistogram(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const view = createHistogramClientDataView(histogram);
  const plot = await createHistogramPlot(host, { ...histogram, renderer, aggregationBackend, clientView: { view } });
  try {
    const totals = () => plot.commands.getStateSnapshot().aggregation.subplots[0]!.bins.reduce((n, bin) => n + bin.totalCount, 0);
    const initial = totals();
    view.addFilter({ id: 'middle', predicate: { field: 'x', op: 'eq', value: 0.25 } });
    const rect = plot.commands.getPlotRectAtPoint(400, 200)!;
    const center = plot.commands.getStateSnapshot().aggregation.subplots[0]!.bins.find((bin) => bin.totalCount > 0)!.descriptor.center;
    plot.commands.hoverAtPoint({
      source: 'shift-hover', pointerCssX: rect.xCssPx + rect.widthCssPx * center,
      pointerCssY: rect.yCssPx + rect.heightCssPx * 0.9,
    });
    view.addStyle({ id: 'red', channels: { color: { op: 'constant', value: '#ff0000' } } });
    plot.commands.render();
    const filtered = totals();
    const color = plot.commands.getStateSnapshot().aggregation.subplots[0]!.bins.flatMap((bin) => bin.stack)[0]?.color;
    const hoverColor = plot.commands.getStateSnapshot().hover?.bin.stack[0]?.color;
    view.replaceState({ ...view.exportState(), filters: [], styles: [] });
    plot.commands.render();
    checkGL(renderer);
    return {
      initial, filtered, color, hoverColor, restored: totals(), hover: plot.commands.getStateSnapshot().hover,
      backend: plot.getDiagnostics().aggregationBackend,
    };
  } finally { plot.dispose(); }
}

export async function exerciseScatter(renderer: ResolvedPlotRenderer, aggregationBackend: AggregationBackend) {
  const view = createScatterClientDataView(scatter);
  const changes: number[] = [];
  const plot = await createScatterPlot(host, {
    // The graphics card gets sizes of the rows themselves as they are, also without WebAssembly.
    ...scatter, columns: { ...scatter.columns, size: Float32Array.of(4, 5, 6, 7) }, renderer, aggregationBackend, clientView: { view }, preserveDrawingBuffer: true,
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
    for (const end = performance.now() + 10_000; performance.now() < end && commands.getAggregation()?.kind !== 'heatmap';) await frame();
    const heatmap = commands.getAggregation();
    const total = heatmap?.kind === 'heatmap' ? heatmap.subplots[0]!.counts.reduce((n, value) => n + value, 0) : -1;
    checkGL(renderer);
    return {
      changes, value: commands.getReferenceLines()[0]?.value, changed, selection: [...selection?.sourceIndices ?? []],
      total, backend: plot.getDiagnostics().aggregationBackend,
    };
  } finally { plot.dispose(); }
}

/** Rows of a shape right after a change that a chart still counts for, next to those it finds later. */
export async function selectWhileCounting(renderer: ResolvedPlotRenderer) {
  const rows = 3_000_000;
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const x = Float64Array.from({ length: rows }, random);
  const y = Float64Array.from({ length: rows }, random);
  const columns = { ids: new Array<string>(rows).fill('row'), x, y: { y } };
  const view = createScatterClientDataView({ ...scatter, columns });
  const plot = await createScatterPlot(host, {
    ...scatter, columns, renderer, clientView: { view }, selectedSourceIndices: Uint32Array.of(1, 2, 3), visualizationMode: 'heatmap',
  });
  try {
    const { commands } = plot;
    const bounds = { x: { max: 0.61, min: 0.13 }, y: { max: 0.7, min: 0.2 }, yKey: 'y' };
    const select = () => commands.selectRectangle({ bounds, plotId: 'y' })!.sourceIndices;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 700));
    const compare = async (change: () => void) => {
      await settle();
      change();
      const early = select();
      await settle();
      const late = select();
      return { count: early.length, same: early.length === late.length && early.every((row, index) => row === late[index]) };
    };
    const filtered = await compare(() => view.addFilter({ id: 'left', predicate: { field: 'x', op: 'lt', value: 0.5 } }));
    const zoomed = await compare(() => commands.setViewport({ x: { max: 0.7, min: 0.1 }, yByPlot: { y: unit } }));
    await settle();
    const shown = select().length;
    host.style.display = 'none';
    commands.resize();
    await settle();
    const hidden = select().length === shown;
    host.style.display = '';
    commands.resize();
    await settle();
    // Cells that the app brings along take the place of those that are still counted.
    const counted = commands.getAggregation();
    if (counted?.kind !== 'heatmap') throw new Error('The heatmap has no cells.');
    const cells = counted.subplots[0]!;
    const own = { ...counted, subplots: [{ ...cells, counts: new Uint32Array(cells.cellCount), populatedCellCount: 0 }] };
    commands.setViewport({ x: { max: 0.71, min: 0.1 }, yByPlot: { y: unit } });
    for (let frame = 0; frame < 2; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
    plot.update({ aggregation: own });
    const external = [select().length, (await commands.selectRectangleAsync({ bounds, plotId: 'y' }))!.sourceIndices.length];
    await settle();
    external.push(select().length);
    plot.update({ visualizationMode: 'bubble' });
    const early = commands.getAggregation()?.kind ?? null;
    const bubbles = select();
    let inside = 0;
    for (let row = 0; row < rows; row++) if (x[row]! < 0.5 && x[row]! >= 0.13 && y[row]! >= 0.2 && y[row]! <= 0.7) inside++;
    return { bubbles: bubbles.length === inside, early, external, filtered, hidden, zoomed };
  } finally {
    host.style.display = '';
    plot.dispose();
  }
}

const lineRange = { min: 0, max: 10 };
const lineSpec = {
  xLabel: 'X',
  plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }, { id: 'second', label: 'Second', yKey: 'b' }] }],
};
const createLineOptions = (): Omit<LinePlotOptions, 'renderer'> => {
  const rows = Array.from({ length: 11 }, (_, row) => row);
  return {
    axisMode: 'xy', mode: 'select', spec: lineSpec,
    columns: {
      ids: rows.map(String), x: Float64Array.from(rows), y: { a: Float64Array.from(rows), b: new Float32Array(11).fill(2) },
    },
    viewport: { x: lineRange, yByPlot: { p: lineRange } },
  };
};

export async function exerciseLine(renderer: ResolvedPlotRenderer) {
  const options = createLineOptions();
  const view = createLineClientDataView(options);
  const plot = await createLinePlot(host, { ...options, renderer, clientView: { view } });
  const requests: unknown[] = [];
  const hovered: (string | undefined)[] = [];
  try {
    const { commands } = plot;
    plot.on('linewidthadjustrequest', ({ delta, lineWidthScale, source }) => requests.push([delta, lineWidthScale, source]));
    plot.on('hoverchange', (hover) => hovered.push(hover?.line.lineId));
    const bindings = plot.use(createDefaultLineBindings());
    const { heightCssPx, widthCssPx, xCssPx, yCssPx } = commands.getPlotRectAtPoint(400, 200)!;
    const at = (x: number, y: number) => ({
      pointerCssX: xCssPx + widthCssPx * x / 10, pointerCssY: yCssPx + heightCssPx * (1 - y / 10), source: 'shift-hover' as const,
    });
    host.dispatchEvent(new WheelEvent('wheel', { bubbles: true, clientX: 400, clientY: 200, deltaY: -100 }));
    await frame();
    bindings.dispose();
    const both = commands.selectRectangle({ bounds: { x: { min: 1, max: 6 }, y: { min: 1.5, max: 3.5 } }, plotId: 'p' });
    const first = commands.selectRectangle({ bounds: { x: { min: 1, max: 6 }, y: { min: 1.5, max: 3.5 }, yKey: 'a' }, plotId: 'p' });
    const hover = commands.hoverAtPoint(at(6.1, 2.2));
    commands.hoverAtPoint(at(6, 5.8));
    view.addFilter({ id: 'gap', predicate: { field: 'x', op: 'notIn', values: [6] } });
    const next = commands.hoverAtPoint(at(6.1, 2.2));
    commands.setHoverSourceIndex(3);
    commands.clearHover();
    await frame();
    checkGL(renderer);
    return {
      both: [...both!.sourceIndices], first: [...first!.sourceIndices], hovered, next: next?.point.sourceIndex, requests,
      state: commands.getStateSnapshot().visualizationMode,
      values: hover?.values.map(({ label, lineId, y }) => [label, lineId, y]),
    };
  } finally { plot.dispose(); view.dispose(); }
}

/** `offset` moves the data to where 32-bit numbers have no digits left. */
export async function mountLine(renderer: ResolvedPlotRenderer, options: Partial<LinePlotOptions> = {}, offset = 0) {
  const { columns, viewport, ...rest } = createLineOptions();
  const plot = await createLinePlot(host, {
    ...rest, renderer,
    columns: { ...columns, x: columns.x.map((value) => value + offset) as Float64Array },
    viewport: { ...viewport, x: { min: offset, max: offset + 10 } },
    ...options,
  });
  plot.commands.render();
  if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
  await frame();
  checkGL(renderer);
  return plot;
}

/** Lines in a moved and zoomed view, from a prepared picture or from every segment in the view. */
export async function mountManyLines(renderer: ResolvedPlotRenderer, look: 'area' | 'gaps' | 'opaque' | 'selected' | 'transparent', isReference: boolean) {
  const [seriesCount, rowCount] = [600, 200];
  const count = seriesCount * rowCount;
  const levels = new Float64Array(seriesCount);
  let state = 5;
  const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
  const y = Float32Array.from({ length: count }, (_, row) => {
    const series = row % seriesCount;
    levels[series]! += random() - 0.5;
    return look === 'gaps' && random() < 0.1 ? Number.NaN : levels[series]! + (random() - 0.5) * 4;
  });
  const scene = LineScene.prototype as unknown as { countPoints(): number };
  const { countPoints } = scene;
  // Few points are drawn without a picture.
  if (isReference) scene.countPoints = () => 0;
  try {
    const plot = await createLinePlot(host, {
      columns: {
        ids: [], series: Uint16Array.from({ length: count }, (_, row) => row % seriesCount),
        x: Float64Array.from({ length: count }, (_, row) => Math.floor(row / seriesCount)), y: { y },
      },
      ...(look === 'area' && { visualizationMode: 'area' }), ...(look === 'transparent' && { opacityScale: 0.2 }),
      ...(look === 'selected' && { selectedSourceIndices: Uint32Array.from({ length: 2_000 }, (_, index) => 30_000 + index * 7) }),
      axisMode: 'xy', mode: 'pan', renderer, spec: { plots: [{ id: 'p', label: 'Y', lines: [{ yKey: 'y' }] }], xLabel: 'X' },
      viewport: { x: { min: 20, max: 160 }, yByPlot: { p: { min: -12, max: 12 } } },
    });
    await frame();
    const views = [[20, 160, -12, 12], [20.7, 160.7, -12, 12], [35.3, 175.3, -10.6, 13.4], [71.2, 141.2, -7, 6]] as const;
    for (const [xMin, xMax, yMin, yMax] of views) {
      plot.update({ viewport: { x: { min: xMin, max: xMax }, yByPlot: { p: { min: yMin, max: yMax } } } });
      await frame();
    }
    plot.commands.render();
    if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
    await frame();
    checkGL(renderer);
    return plot;
  } finally { scene.countPoints = countPoints; }
}

export async function mountShiftedScatter(
  renderer: ResolvedPlotRenderer,
  visualizationMode: 'points' | 'bubble' | 'heatmap',
  shifted: boolean,
) {
  const xStart = shifted ? 1_700_000_000_000 : 0;
  const yStart = shifted ? 1_700_000_000 : 0;
  const values = [1, 3, 5, 7, 9];
  const plot = await createScatterPlot(host, {
    ...scatter, renderer, visualizationMode, selectedSourceIndices: Uint32Array.of(2),
    columns: {
      ids: values.map(String),
      x: Float64Array.from(values, (value) => xStart + value),
      y: { y: Uint32Array.from(values, (value) => yStart + value) },
      size: new Float32Array(values.length).fill(12),
    },
  });
  // Applications can fit the loaded series after the first frame.
  await frame();
  plot.update({ viewport: {
    x: { min: xStart, max: xStart + 10 },
    yByPlot: { y: { min: yStart, max: yStart + 10 } },
  } });
  await frame();
  plot.commands.render();
  await frame();
  await frame();
  checkGL(renderer);
  return plot;
}

export async function mountMappedScatter(renderer: ResolvedPlotRenderer, sparse: boolean) {
  const columns = {
    ids: ['two', 'zero', 'one', 'target', 'end'],
    x: Float32Array.of(0.75, 0, 0.25, 0.5, 1),
    y: { y: new Float32Array(5).fill(0.5) },
    size: new Float32Array(5).fill(7),
    sourceIndex: sparse ? Uint32Array.of(14, 99, 12, 21, 22) : undefined,
  };
  const plot = await createScatterPlot(host, { ...scatter, columns, renderer, preserveDrawingBuffer: true });
  const { commands } = plot;
  await frame();
  return {
    async select() {
      plot.update({ selectedSourceIndices: Uint32Array.of(sparse ? 21 : 3) });
      commands.render();
      await frame();
      await frame();
      checkGL(renderer);
      return [...commands.getStateSnapshot().selectedSourceIndices];
    },
    inspect() {
      const rect = commands.getPlotRectAtPoint(400, 200)!;
      const hit = commands.hoverAtPoint({
        pointerCssX: rect.xCssPx + 0.75 * rect.widthCssPx,
        pointerCssY: rect.yCssPx + 0.5 * rect.heightCssPx,
        source: 'shift-hover',
      });
      const hover = commands.getStateSnapshot().hoverSourceIndex;
      const marker = commands.togglePointMarker({ sourceIndex: 14 });
      commands.setHoverSourceIndex(21);
      const programmatic = commands.getStateSnapshot().hoverSourceIndex;
      const selection = commands.selectRectangle({
        plotId: 'y', bounds: { x: { min: 0.74, max: 0.76 }, y: unit, yKey: 'y' },
      });
      return { hit: hit?.point.sourceIndex, hover, marker, programmatic, selection: [...selection?.sourceIndices ?? []] };
    },
    dispose: () => plot.dispose(),
  };
}

export async function mountMaskedScatter(renderer: ResolvedPlotRenderer) {
  const columns = {
    x: Float64Array.of(0.2, 0.5, 0.8), y: { y: Float32Array.of(0.5, 0.5, 0.5) },
    ids: ['one', 'two', 'three'], size: Float32Array.of(16, 16, 16), activeMask: Uint32Array.of(1),
  };
  const mount = () => createScatterPlot(host, { ...scatter, columns, renderer });
  let plot = await mount();
  return {
    move() {
      columns.x[0] = 0.4;
      plot.update({ columns: { ...columns } });
    },
    async remount(showAll: boolean) {
      plot.dispose();
      if (showAll) columns.activeMask[0] = 7;
      plot = await mount();
    },
    dispose: () => plot.dispose(),
  };
}

export async function inspectReusedColumns(renderer: ResolvedPlotRenderer, mode: 'plain' | 'mask' | 'remount') {
  const columns = {
    x: Float64Array.of(0, 0.5, 1), y: { y: Float32Array.of(0.5, 0.5, 0.5) },
    ids: ['first', 'second', 'last'], sourceIndex: Uint32Array.of(10, 11, 12),
    activeMask: mode === 'mask' ? Uint32Array.of(7) : undefined,
  };
  const mount = () => createScatterPlot(host, { ...scatter, columns, renderer });
  let plot = await mount();
  const select = () => plot.commands.selectRectangle({
    plotId: 'y', bounds: { x: { min: 0.99, max: 1 }, y: unit, yKey: 'y' },
  });
  try {
    const initial = select();
    // A caller can reuse backing storage while replacing the columns object.
    if (mode === 'remount') plot.dispose();
    columns.x.set([1, 0, 0.5]);
    columns.sourceIndex.set([12, 10, 11]);
    if (mode === 'remount') plot = await mount();
    else plot.update({ columns: { ...columns } });
    const updated = select();
    columns.x.set([0.5, 1, 0]);
    plot.update({ columns: { ...columns } });
    const reordered = select();
    return [initial, updated, reordered].map((event) => [event?.sourceIndices[0], event?.sampleIds?.[0]]);
  } finally { plot.dispose(); }
}

export async function liveWebglPreviews() {
  const frames: number[] = [];
  const batch = (n: number) => ({
    columns: { ids: new Array<string>(n).fill('id'), x: new Float32Array(n), y: { y: new Float32Array(n) } },
  });
  let previews: number[] = [];
  async function* batches() {
    yield batch(64);
    yield batch(1);
    // Let the first scheduled frame draw, then keep appending below the
    // geometric preview threshold and faster than the preview interval.
    await frame();
    await frame();
    for (let i = 0; i < 12; i++) {
      yield batch(1);
      await new Promise((resolve) => setTimeout(resolve, 32));
    }
    previews = frames.filter((count) => count > 65);
  }
  const plot = await createScatterStreamingPlot(host, {
    renderer: 'webgl2', mode: 'select', axisMode: 'xy', viewportPolicy: 'preserve',
    dataSource: { spec: scatterSpec, batches: batches(), domain: scatter.viewport },
    onMetrics(event) {
      if (event.phase === 'render' && event.pointCount !== undefined) frames.push(event.pointCount);
    },
  });
  try {
    await plot.streaming.done;
    await frame();
    return { previews, finalCount: frames.at(-1) };
  } finally { plot.dispose(); }
}

export async function expandStaggeredAxes(renderer: ResolvedPlotRenderer) {
  const values = (min: number) => Float64Array.of(min, min + 20);
  async function* batches() {
    // X grows before Y has any observations. Its placeholder isn't a Y sample.
    for (const [x, y] of [[NaN, NaN], [100, NaN], [200, -500]] as const) {
      yield { columns: { ids: ['a', 'b'], x: values(x), y: { y: values(y) } } };
    }
  }
  const plot = await createScatterStreamingPlot(host, {
    renderer, mode: scatter.mode, axisMode: scatter.axisMode,
    dataSource: { spec: scatterSpec, batches: batches() },
    viewport: { x: { min: 90, max: 125 }, yByPlot: { y: { min: -600, max: -400 } } },
    viewportPolicy: 'expand',
  });
  try {
    await plot.streaming.done;
    return { bounds: plot.streaming.getBounds(), viewport: plot.commands.getStateSnapshot().viewport };
  } finally { plot.dispose(); }
}

export async function streamTypedRecords(renderer: ResolvedPlotRenderer, grow: boolean) {
  const dataSource = createScatterStreamSourceFromRecordBatches({
    batches: (async function* () {
      yield [{ x: null, y: 'North' }];
      yield [{ x: '1717200000000000001', y: 'South' }, { x: '1717200000000000002', y: 'North' }];
    })(),
    schema: {
      version: 1,
      columns: [{ key: 'x', role: 'x', axisType: 'datetime-ns' }, { key: 'y', role: 'y', axisType: 'categorical' }],
      x: { column: 'x' }, plots: [{ id: 'y', y: { column: 'y' } }],
    },
    ...(grow ? {} : { count: 3 }),
  });
  const plot = await createScatterStreamingPlot(host, {
    renderer, mode: 'select', axisMode: 'xy', dataSource: grow ? { ...dataSource, initialCapacity: 1 } : dataSource,
  });
  try {
    await plot.streaming.done;
    const columns = plot.streaming.getColumns();
    const { x, y } = (columns as ReturnType<typeof encodeScatterSchemaRows>['columns']).axisByColumn;
    if (x?.kind !== 'datetime-ns' || y?.kind !== 'categorical') throw new Error('Missing stream axes');
    const selected = plot.commands.selectRectangle({
      plotId: 'y', bounds: { x: { min: -1e-8, max: 1e-8 }, y: { min: 0.75, max: 1.25 }, yKey: 'y' },
    });
    return {
      ids: [...columns.ids], times: [...x.epochNsValues], categories: y.categories.map((category) => category.label),
      values: [...columns.y.y!], selected: [...selected!.sourceIndices], bounds: plot.streaming.getBounds(),
    };
  } finally { plot.dispose(); }
}

export async function streamSingletonRecords(renderer: ResolvedPlotRenderer, explicit: boolean, constant = false) {
  const start = 1_700_000_000_000;
  const dataSource = createScatterStreamSourceFromRecordBatches({
    batches: (async function* () {
      for (let i = 0; i < 3; i++) {
        const offset = constant ? 0 : i;
        yield [{ id: String(i), x: start + offset, y: start - offset }];
      }
    })(),
    schema: {
      version: 1,
      columns: [{ key: 'id', role: 'id' }, { key: 'x', role: 'x' }, { key: 'y', role: 'y' }],
      x: { column: 'x' }, plots: [{ id: 'y', y: { column: 'y' } }],
    },
    numericStorage: 'float64',
  });
  const range = { min: start - 5, max: start + 5 };
  const plot = await createScatterStreamingPlot(host, {
    renderer, mode: scatter.mode, axisMode: scatter.axisMode, dataSource, viewportPolicy: 'expand',
    viewport: explicit ? { x: range, yByPlot: { y: range } } : undefined,
  });
  try {
    await plot.streaming.done;
    return { bounds: plot.streaming.getBounds(), viewport: plot.commands.getStateSnapshot().viewport };
  } finally { plot.dispose(); }
}

export async function lateCoordinates(
  renderer: ResolvedPlotRenderer, grow: boolean, start: number, known: boolean, singleton = false,
) {
  const range = { min: start - 0.5, max: start + 10.5 };
  async function* batches() {
    // Missing batches can also arrive after the first finite coordinates.
    const batches = singleton
      ? [[0], [3, 5, 7, 10], [NaN, NaN, NaN]]
      : [[NaN], [NaN], [0, 3, 5, 7, 10], [NaN]];
    for (const values of batches) {
      const coordinates = Float64Array.from(values, (value) => start + value);
      yield { columns: { ids: values.map(String), x: coordinates, y: { y: coordinates } } };
    }
  }
  const plot = await createScatterStreamingPlot(host, {
    renderer, mode: scatter.mode, axisMode: scatter.axisMode,
    dataSource: {
      spec: scatterSpec, batches: batches(),
      domain: known ? { x: range, yByPlot: { y: range } } : undefined,
      ...(grow ? { initialCapacity: 2 } : { expectedCount: 8 }),
    },
  });
  try {
    await plot.streaming.done;
    plot.commands.render();
    await frame();
    await frame();
    return plot;
  } catch (error) {
    plot.dispose();
    throw error;
  }
}

export async function measureWebglStream(grow: boolean) {
  const pageSize = 128;
  const pages = 24;
  const total = pageSize * pages;
  let uploaded = 0;
  const options = {
    axisMode: scatter.axisMode, mode: scatter.mode, renderer: 'webgl2' as const,
    viewport: scatter.viewport, preserveDrawingBuffer: true,
  };
  async function* batches() {
    for (let start = 0; start < total; start += pageSize) {
      const row = (index: number) => start + index;
      yield {
        columns: {
          x: Float64Array.from({ length: pageSize }, (_, i) => row(i) / total),
          y: { y: Float32Array.from({ length: pageSize }, (_, i) => 0.1 + (row(i) % 17) / 20) },
          ids: Array.from({ length: pageSize }, (_, i) => String(row(i))),
        },
        packedStyles: new Uint32Array(pageSize).fill(((start % 31) | (15 << 16) | (3 << 29)) >>> 0),
      };
    }
  }
  const plot = await createScatterStreamingPlot(host, {
    ...options,
    dataSource: {
      spec: scatterSpec, batches: batches(),
      ...(grow ? { initialCapacity: pageSize } : { expectedCount: total }),
    },
    onMetrics(event) {
      if (event.phase === 'buffer-upload') uploaded += JSON.parse(event.detail ?? '{}').uploadBytes ?? 0;
    },
  });
  const selectedSourceIndices = Uint32Array.of(12, 2900);
  try {
    plot.update({ selectedSourceIndices });
    await plot.streaming.done;
    plot.commands.render();
    checkGL('webgl2');
    const actual = plot.canvas.toDataURL();
    const columns = plot.streaming.getColumns();
    const viewport = plot.commands.getStateSnapshot().viewport;
    plot.dispose();
    const reference = await createScatterPlot(host, {
      ...options, viewport, selectedSourceIndices, spec: scatterSpec, columns,
    });
    try {
      reference.commands.render();
      checkGL('webgl2');
      return { equal: actual === reference.canvas.toDataURL(), total: columns.x.length, uploaded };
    } finally { reference.dispose(); }
  } finally { plot.dispose(); }
}

export async function exerciseStream(chart: keyof typeof plots, renderer: PlotRenderer, initialCapacity = 2) {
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
  let selectedPointCount = -1;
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
  }) : chart === 'map' ? await createMapStreamingPlot(host, {
    ...settings, dataSource: {
      initialCapacity, spec: mapSpec, batches: source((i) => {
        const { ids, x, y } = subset(i);
        return { columns: { ids, series: Uint8Array.of(0, 0), x, y: { y } } };
      }),
    },
  }) : chart === 'line' ? await createLineStreamingPlot(host, {
    ...settings, mode: 'select', axisMode: 'xy', selectedSourceIndices: Uint32Array.of(0, 3),
    dataSource: {
      initialCapacity, spec: scatterSpec, batches: source((i) => {
        const { ids, x, y } = subset(i);
        return { columns: { ids, series: Uint8Array.of(0, 0), x, y: { y } } };
      }),
    },
  }) : await createScatterStreamingPlot(host, {
    ...settings, mode: 'select', axisMode: 'xy',
    selectedSourceIndices: Uint32Array.of(0, 3),
    onMetrics(event) {
      if (event.phase === 'render' && event.pointCount === 4) {
        selectedPointCount = event.selectedPointCount ?? JSON.parse(event.detail ?? '{}').selectedOverlay?.selectedPointCount;
      }
    },
    dataSource: {
      initialCapacity, spec: scatterSpec, batches: source((i) => {
        const { ids, x, y } = subset(i);
        return { columns: { ids, x, y: { y } }, packedStyles: new Uint32Array(2).fill((31 | (15 << 16) | (3 << 29)) >>> 0) };
      }),
    },
  });
  try {
    await plot.streaming.done;
    await frame();
    for (let i = 0; chart === 'scatter' && i < 30 && selectedPointCount < 0; i++) await frame();
    checkGL(plot.renderer);
    const controller = plot.streaming;
    const data = 'getBuffers' in controller ? controller.getBuffers() : controller.getColumns();
    const state = plot.commands.getStateSnapshot();
    return {
      renderer: plot.renderer, reads, closed, progress, ids: Array.from(data.ids), complete: controller.getProgress().complete,
      selected: [...state.selectedSourceIndices], selectedPointCount,
      colors: 'color' in data && data.color instanceof Uint32Array ? [...data.color] : [],
    };
  } finally { plot.dispose(); }
}

/** The largest visible Y of a stream with a row that has no place on X. */
/** The hovered row after the first line is gone, then with a hover of its own, then after a line of the table is gone. */
export async function hoverAfterLineChanges() {
  const x = Float64Array.of(1, 2, 3);
  const columns = { ids: ['a', 'b', 'c'], series: Uint8Array.of(0, 0, 0), x, y: { a: x, b: x } };
  const createSpec = (...yKeys: string[]) => ({ plots: [{ id: 'p', label: 'P', lines: yKeys.map((yKey) => ({ yKey })) }], xLabel: 'X' });
  const plot = await createLinePlot(host, {
    axisMode: 'xy', columns, mode: 'select', renderer: 'webgl2', spec: createSpec('a', 'b'),
    viewport: { x: { max: 4, min: 0 }, yByPlot: { p: { max: 4, min: 0 } } },
  });
  try {
    const read = () => plot.commands.getStateSnapshot().hoverSourceIndex;
    const seen: (number | null)[] = [];
    plot.update({ hoverSourceIndex: 0 });
    plot.update({ spec: createSpec('a', 'b') });
    seen.push(read());
    plot.update({ spec: createSpec('b') });
    seen.push(read());
    plot.update({ hoverSourceIndex: 1, spec: createSpec('a') });
    seen.push(read());
    plot.update({ columns: { ...columns, series: Uint8Array.of(0, 0, 1) } });
    seen.push(read());
    return seen;
  } finally { plot.dispose(); }
}

/** What listeners hear while the data below a hover changes. */
export async function hoverAfterDataChanges() {
  const x = Float64Array.of(1, 2, 3);
  const columns = { ids: ['a', 'b', 'c'], x, y: { a: Float64Array.of(1, 2, Number.NaN), b: x } };
  const plot = await createLinePlot(host, {
    axisMode: 'xy', columns, mode: 'select', renderer: 'webgl2',
    spec: { plots: [{ id: 'p', label: 'P', yKey: 'a' }, { id: 'q', label: 'Q', yKey: 'b' }], xLabel: 'X' },
    viewport: { x: { max: 4, min: 0 }, yByPlot: { p: { max: 4, min: 0 }, q: { max: 4, min: 0 } } },
  });
  try {
    const events: (number[] | null)[] = [];
    plot.on('hoverchange', (hover) => events.push(hover && hover.values.map(({ y }) => y)));
    // The first subplot has no value in this row.
    plot.commands.setHoverSourceIndex(2);
    plot.commands.setHoverSourceIndex(1);
    const next = { ...columns, y: { ...columns.y, b: Float64Array.of(1, 4, 3) } };
    plot.update({ columns: next });
    // The same values again are no news.
    plot.update({ columns: { ...next } });
    plot.update({ columns: { ...next, activeMask: Uint32Array.of(0b101) } });
    return { events, index: plot.commands.getStateSnapshot().hoverSourceIndex };
  } finally { plot.dispose(); }
}

export async function getLineStreamMaximum(encoded: boolean, hasPoints: boolean) {
  const rows = [{ id: 'a', x: 1, y: hasPoints ? 2 : null }, { id: 'b', x: null, y: 1e8 }, { id: 'c', x: 2, y: hasPoints ? 3 : null }];
  const plot = await createLineStreamingPlot(host, {
    axisMode: 'xy', mode: 'select', renderer: 'webgl2',
    dataSource: encoded ? createScatterStreamSourceFromRecordBatches({
      batches: (async function* () {
        yield rows;
      })(),
      schema: {
        version: 1,
        columns: [{ key: 'id', role: 'id' }, { key: 'x', role: 'x' }, { key: 'y', role: 'y' }],
        x: { column: 'x' }, plots: [{ id: 'y', y: { column: 'y' } }],
      },
    }) : { spec: scatterSpec, batches: (async function* () {
      yield { columns: {
        ids: rows.map(({ id }) => id), x: Float64Array.from(rows, ({ x }) => x ?? Number.NaN),
        y: { y: Float64Array.from(rows, ({ y }) => y ?? Number.NaN) },
      } };
    })() },
  });
  try {
    await plot.streaming.done;
    return Object.values(plot.commands.getStateSnapshot().viewport.yByPlot)[0]!.max;
  } finally { plot.dispose(); }
}

export function exerciseLegacyDefaults() {
  const bins = createLegacyHistogram(host, histogram);
  try {
    bins.commands.render();
    checkGL('webgl2');
  } finally { bins.dispose(); }
  const lines = createLegacyParallel(host, parallel);
  try {
    lines.commands.commitBrushIntervals({ x: { min: 0.2, max: 0.3 } });
    checkGL('webgl2');
    return [...lines.commands.getStateSnapshot().selectedSourceIndices];
  } finally { lines.dispose(); }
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
  }) : chart === 'map' ? createMapStreamingPlot(host, {
    ...settings, dataSource: { spec: mapSpec, batches: source({ columns: scatter.columns }) },
  }) : (chart === 'line' ? createLineStreamingPlot : createScatterStreamingPlot)(host, {
    ...settings, mode: 'select', axisMode: 'xy', dataSource: { spec: scatterSpec, batches: source({ columns: scatter.columns }) },
  });
  const result = starting.then(async (plot) => {
    try { await plot.streaming.done; } finally { plot.dispose(); }
  }).then(() => 'unexpected success', (error: Error) => error.name);
  await Promise.race([waiting, result]);
  controller.abort();
  return { outcome: await result, reads, closed };
}

export async function abortJsonReader(renderer: ResolvedPlotRenderer, mode: 'startup' | 'abort' | 'dispose') {
  let cancelled = 0;
  let stalled!: () => void;
  const waiting = new Promise<void>((resolve) => { stalled = resolve; });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const first = mode === 'startup' ? '' : '{"x":1,"y":2},';
      controller.enqueue(new TextEncoder().encode('{"records":[' + first));
    },
    pull() { stalled(); },
    cancel() {
      cancelled++;
      return new Promise<void>(() => {}); // The transport never acknowledges cleanup.
    },
  }, { highWaterMark: 0 });
  const controller = new AbortController();
  const source = createScatterJsonRecordBatchSource(body, {
    batchSize: 1,
    schema: {
      version: 1, x: { column: 'x' }, plots: [{ id: 'y', y: { column: 'y' } }],
      columns: [{ key: 'x', role: 'x', axisType: 'numeric' }, { key: 'y', role: 'y', axisType: 'numeric' }],
    },
  });
  const starting = createScatterStreamingPlot(host, {
    renderer, axisMode: 'xy', mode: 'select', signal: controller.signal,
    dataSource: createScatterStreamSourceFromRecordBatches(source),
  });
  const result = starting.then(async (plot) => {
    try {
      await waiting;
      if (mode === 'dispose') plot.dispose();
      else plot.streaming.abort();
      await plot.streaming.done;
    } finally { plot.dispose(); }
  }).then(() => 'unexpected success', (error: Error) => error.name);
  if (mode === 'startup') {
    await waiting;
    controller.abort();
  }
  const outcome = await result;
  return { outcome, cancelled, locked: body.locked };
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
    const overlay = legacy.commands.getHoverCanvas();
    const clear = overlay.toDataURL();
    legacy.commands.setHoverSourceIndex(0);
    if (overlay.toDataURL() !== clear) throw new Error('Legacy hover drew a missing endpoint absent from the base.');
    legacy.commands.setHoverSourceIndex(null);
    legacy.commands.setAxisViewports({ x: { min: 0, max: 0.5 } });
    legacy.commands.render();
    legacy.commands.setHoverSourceIndex(0);
    if (overlay.toDataURL() === clear) throw new Error('Zoomed hover did not draw the visible missing-value route.');
    checkGL('webgl2');
  } finally { legacy.dispose(); }

  const plot = await createParallelPlot(host, { ...options, renderer: 'webgl2' });
  try {
    await frame();
    const hit = await plot.commands.resolveInspectionAtPoint({
      axisPosition: 0, normalizedValue: 0, plotWidthPx: 800, plotHeightPx: 400, maxDistancePx: 3,
    });
    const overlay = plot.commands.getHoverCanvas();
    const clear = overlay.toDataURL();
    plot.commands.setHoverSourceIndex(0);
    if (overlay.toDataURL() === clear) throw new Error('Neutral hover did not draw the visible missing-value route.');
    checkGL(plot.renderer);
    return {
      expanded: buffers.webglSegmentBuffers?.segmentCount,
      drawn: plot.commands.getStateSnapshot().bufferStats.webglSegmentCount,
      visible: plot.commands.getCanvas().toDataURL() !== blank,
      sources: [...(hit?.sourceIndices ?? [])],
    };
  } finally { plot.dispose(); }
}

/** The first and the last row draw the same line, and a zoom uploads no column of the data. */
export function checkParallelLastRow() {
  const count = 4097;
  const draw = (row: number) => {
    const values = new Float32Array(count);
    values[2] = 1;
    values[row] = 0.25;
    const buffers = createParallelPlotBuffers({
      axisOrder: ['x', 'y', 'z'], valuesByAxis: { x: values, y: values, z: values },
      ids: Array.from({ length: count }, (_, i) => String(i)),
    });
    const canvas = host.appendChild(document.createElement('canvas'));
    canvas.style.cssText = 'width:300px;height:150px';
    const renderer = new ParallelWebgl2SegmentRenderer(canvas, buffers, { preserveDrawingBuffer: true });
    const gl = canvas.getContext('webgl2')!;
    const upload = gl.texSubImage2D;
    let uploads = 0;
    gl.texSubImage2D = new Proxy(upload, {
      apply(target, context, args) {
        // Pictures of the lines, which the CPU draws without a graphics card.
        if (args[7] !== gl.FLOAT) uploads++;
        return Reflect.apply(target, context, args);
      },
    });
    try {
      renderer.draw();
      const original = canvas.toDataURL();
      renderer.updateAxisViewports({ y: { min: 0, max: 0.5 } });
      renderer.draw();
      const zoomed = canvas.toDataURL();
      renderer.updateSelectedSourceIndices(buffers, new Uint32Array([row]));
      renderer.draw();
      const selected = canvas.toDataURL();
      checkGL('webgl2');
      return { original, zoomed, selected, uploads };
    } finally {
      gl.texSubImage2D = upload;
      renderer.dispose();
      canvas.remove();
    }
  };
  const first = draw(0);
  const last = draw(count - 1);
  return {
    identical: first.original === last.original && first.zoomed === last.zoomed && first.selected === last.selected,
    moved: last.original !== last.zoomed,
    highlighted: last.zoomed !== last.selected,
    uploads: last.uploads,
  };
}

/** One large up-pointing triangle in the middle of the plot, for orientation checks. */
export async function mountTriangle(renderer: ResolvedPlotRenderer) {
  const columns = {
    ids: ['tip'], x: Float32Array.of(0.5), y: { y: Float32Array.of(0.5) },
    size: Float32Array.of(40), shape: Uint8Array.of(2), color: Uint32Array.of(0xff0000ff), colorFormat: 'rgba32' as const,
  };
  const plot = await createScatterPlot(host, { ...scatter, columns, renderer, preserveDrawingBuffer: true });
  await frame();
  await frame();
  const rect = plot.commands.getPlotRectAtPoint(400, 200)!;
  const box = plot.canvas.getBoundingClientRect();
  return {
    center: { x: box.left + rect.xCssPx + rect.widthCssPx / 2, y: box.top + rect.yCssPx + rect.heightCssPx / 2 },
    dispose: () => plot.dispose(),
  };
}

/**
 * One red circle of size 24 at the plot center. `fillers` blue points with
 * other distinct sizes come first, so ten distinct sizes exceed the WebGPU
 * size codes and the 24 px point needs an exact per-point size.
 */
export async function mountSizedPoint(
  renderer: ResolvedPlotRenderer,
  source: 'columns' | 8 | 12,
  { fillers = 0, growth, pointSizeScale, selected = false }: {
    fillers?: number; growth?: number; pointSizeScale?: number; selected?: boolean;
  } = {},
) {
  const count = fillers + 1;
  const sizes = Float32Array.from({ length: count }, (_, i) => (i < fillers ? 1.5 + i : 24));
  const colors = Uint32Array.from({ length: count }, (_, i) => (i < fillers ? 0x0000ffff : 0xff0000ff));
  const x = Float32Array.from({ length: count }, (_, i) => (i < fillers ? 0.1 : 0.5));
  const y = Float32Array.from({ length: count }, (_, i) => (i < fillers ? 0.1 : 0.5));
  const ids = Array.from({ length: count }, (_, i) => `p${i}`);
  const base = { ids, x, y: { y } };
  let options;
  if (source === 'columns') {
    options = { columns: { ...base, size: sizes, shape: new Uint8Array(count), color: colors, colorFormat: 'rgba32' as const } };
  } else {
    const words = source / 4;
    const data = new Uint32Array(count * words);
    const floats = new Float32Array(data.buffer);
    for (let i = 0; i < count; i++) {
      // Little-endian RGBA bytes, full opacity, circle, zero rotation.
      const rgba = colors[i]!;
      data[i * words] = ((rgba >>> 24) | (((rgba >>> 16) & 0xff) << 8) | (((rgba >>> 8) & 0xff) << 16) | ((rgba & 0xff) << 24)) >>> 0;
      data[i * words + 1] = source === 8
        ? (255 | (512 << 11) | (Math.round(sizes[i]! * 4) << 21)) >>> 0
        : (255 | (32768 << 16)) >>> 0;
      if (source === 12) floats[i * words + 2] = sizes[i]!;
    }
    options = { columns: base, packedStyles: { data, maxPointSize: 24, styleStrideBytes: source } };
  }
  const plot = await createScatterPlot(host, {
    ...scatter, ...options, renderer, preserveDrawingBuffer: true, pointSizeScale,
  });
  if (selected) {
    plot.commands.selectRectangle({
      bounds: { x: { min: 0.4, max: 0.6 }, y: { min: 0.4, max: 0.6 }, yKey: 'y' }, plotId: 'y',
    });
  }
  for (let i = 0; i < 6; i++) await frame();
  if (growth !== undefined) {
    plot.update({ theme: {
      backgroundColor: [1, 1, 1, 1], defaultPointColor: [0, 0, 0, 255], selectedOverlayColor: [0.98, 0.72, 0.08, 0.95],
      selectedPointGrowth: growth, subplotBackgroundColor: [1, 1, 1, 1],
    } });
    for (let i = 0; i < 6; i++) await frame();
  }
  const rect = plot.commands.getPlotRectAtPoint(400, 200)!;
  const box = plot.canvas.getBoundingClientRect();
  return {
    center: { x: box.left + rect.xCssPx + rect.widthCssPx / 2, y: box.top + rect.yCssPx + rect.heightCssPx / 2 },
    dispose: () => plot.dispose(),
  };
}

/** Bounding box (in screenshot pixels) of red and of selected-overlay orange pixels. */
export async function measureGlyphs(pngBase64: string) {
  const blob = await (await fetch(`data:image/png;base64,${pngBase64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  const bounds = () => ({ minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, count: 0 });
  const red = bounds();
  const selected = bounds();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const [r, g, b] = [data[offset]!, data[offset + 1]!, data[offset + 2]!];
      const target = r > 160 && g < 110 && b < 110 ? red : r > 200 && g > 130 && g < 230 && b < 110 ? selected : null;
      if (target === null) continue;
      target.count++;
      target.minX = Math.min(target.minX, x);
      target.maxX = Math.max(target.maxX, x);
      target.minY = Math.min(target.minY, y);
      target.maxY = Math.max(target.maxY, y);
    }
  }
  const size = (box: ReturnType<typeof bounds>) => ({
    count: box.count,
    width: box.count === 0 ? 0 : box.maxX - box.minX + 1,
    height: box.count === 0 ? 0 : box.maxY - box.minY + 1,
  });
  return { red: size(red), selected: size(selected) };
}

/** Counts strongly red pixels in the upper and lower half of a screenshot. */
export async function countRedHalves(pngBase64: string) {
  const blob = await (await fetch(`data:image/png;base64,${pngBase64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  let top = 0;
  let bottom = 0;
  const lowest = new Int32Array(width).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (data[offset]! > 160 && data[offset + 1]! < 110 && data[offset + 2]! < 110) {
        lowest[x] = y;
        if (y < height / 2) top++;
        else bottom++;
      }
    }
  }
  // Height difference of the bottom edge 30 px left and right of the center.
  return { top, bottom, tilt: Math.abs(lowest[width / 2 - 30]! - lowest[width / 2 + 30]!) };
}

/** Mounts a histogram without a color column and never calls `render()`. */
export async function mountUncoloredHistogram(renderer: ResolvedPlotRenderer) {
  const plot = await createHistogramPlot(host, { ...histogram, renderer });
  await frame();
  await frame();
  const box = plot.canvas.getBoundingClientRect();
  return {
    box: { x: box.left, y: box.top, width: box.width, height: box.height },
    dispose: () => plot.dispose(),
    // Neither call is followed by commands.render(): the plot must redraw itself.
    recolor: async () => {
      plot.update({ theme: { defaultBarColor: [0.9, 0.1, 0.1, 1] } });
      await frame();
      await frame();
    },
    rebin: async () => {
      // Four wide bins instead of the default 64.
      plot.commands.setBinSizes({ binSizes: [{ binSize: 0.25, mode: 'continuous', parameterKey: 'x', subplotId: 'x' }] });
      await frame();
      await frame();
    },
  };
}

/** Counts pixels close to the default histogram bar blue in a screenshot. */
export async function countDefaultBarPixels(pngBase64: string) {
  const blob = await (await fetch(`data:image/png;base64,${pngBase64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  let count = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset]! < 90 && data[offset + 1]! > 80 && data[offset + 1]! < 150 && data[offset + 2]! > 140) count++;
  }
  return count;
}

/** Mounts 2000 crossing parallel rows and brushes axis `c` to [20, 60]. */
export async function mountBrushedParallel(renderer: ResolvedPlotRenderer, renderMode?: 'density' | 'direct' | 'hybrid') {
  const count = 2000;
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const valuesByAxis = { a: new Float32Array(count), b: new Float32Array(count), c: new Float32Array(count) };
  for (let row = 0; row < count; row++) {
    valuesByAxis.a[row] = random() * 100;
    valuesByAxis.b[row] = random() * 100;
    valuesByAxis.c[row] = random() * 100;
  }
  for (const values of Object.values(valuesByAxis)) {
    values[0] = 0;
    values[1] = 100;
  }
  const buffers = createParallelPlotBuffers({
    axisOrder: ['a', 'b', 'c'], valuesByAxis, ids: Array.from({ length: count }, (_, row) => String(row)),
  });
  // Hybrid is automatic: it starts once rows exceed the direct segment limit.
  const modeOptions = renderMode === 'hybrid' ? { directSegmentLimit: 1000 } : { renderMode };
  const plot = await createParallelPlot(host, { renderer, buffers, ...modeOptions });
  plot.commands.commitBrushIntervals({ c: { min: 20, max: 60 } });
  for (let i = 0; i < 20; i++) await frame();
  const box = host.querySelector('canvas')!.getBoundingClientRect();
  return {
    box: { x: box.left, y: box.top, width: box.width, height: box.height },
    // The middle of the a-to-b segments, where selected and unselected rows cross densely.
    band: { x: box.left + box.width * 0.15, y: box.top + box.height * 0.25, width: box.width * 0.2, height: box.height * 0.5 },
    renderMode: plot.getDiagnostics().renderMode,
    dispose: () => plot.dispose(),
  };
}

let densityInput: Parameters<typeof createParallelPlotBuffers>[0];
type DensityParallelPlot = Awaited<ReturnType<typeof createParallelPlot>>;

/**
 * Mounts five axes of deterministic rows with a small direct limit, so `auto`
 * selects hybrid density. Axis `c` holds seven clusters, `e` nine evenly
 * spaced categories on bin boundaries, and every 97th `d` value is missing.
 * The plot stays on `window.densityParallel`, its client view on
 * `window.densityView`.
 */
export async function mountDensityParallel(
  renderer: ResolvedPlotRenderer,
  options: { rows: number; renderMode?: 'density' | 'direct'; directSegmentLimit?: number; missingExtension?: string; clientView?: boolean; constantAxis?: boolean },
) {
  const axes = ['a', 'b', 'c', 'd', 'e', ...options.constantAxis ? ['f'] : []];
  let seed = 3;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const valuesByAxis: Record<string, Float32Array> = {};
  for (const axis of axes) {
    const values = new Float32Array(options.rows);
    for (let row = 0; row < options.rows; row++) {
      values[row] = axis === 'c' ? (row % 7) * 10 + random() * 4
        : axis === 'e' ? row % 9 : axis === 'f' ? 7
        : (random() + random() + random()) * 33;
    }
    valuesByAxis[axis] = values;
  }
  for (let row = 0; row < options.rows; row += 97) valuesByAxis.d![row] = Number.NaN;
  densityInput = { axisOrder: axes, valuesByAxis, ids: Array.from({ length: options.rows }, (_, row) => String(row)) };
  const buffers = createParallelPlotBuffers(densityInput);
  const view = createParallelClientDataView({ buffers });
  const getExtension = WebGL2RenderingContext.prototype.getExtension;
  if (options.missingExtension !== undefined) {
    WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string) {
      return name === options.missingExtension ? null : Reflect.apply(getExtension, this, [name]);
    } as typeof getExtension;
  }
  let plot: DensityParallelPlot;
  try {
    plot = await createParallelPlot(host, {
      renderer, buffers, renderMode: options.renderMode, directSegmentLimit: options.directSegmentLimit,
      clientView: options.clientView ? { view } : undefined,
    });
  } finally {
    WebGL2RenderingContext.prototype.getExtension = getExtension;
  }
  Object.assign(window, { densityParallel: plot, densityView: view });
  await settleDensityParallel();
  const box = host.querySelector('canvas')!.getBoundingClientRect();
  return {
    box: { x: box.left, y: box.top, width: box.width, height: box.height },
    diagnostics: plot.getDiagnostics(),
    density: plot.getDensityDiagnostics?.(),
  };
}

export async function settleDensityParallel() {
  const plot = (window as unknown as { densityParallel: DensityParallelPlot }).densityParallel;
  for (let i = 0; i < 6; i++) await frame();
  if (plot.renderer === 'webgpu') await (plot as unknown as { waitForGpuIdle(): Promise<void> }).waitForGpuIdle();
  // Hybrid representatives arrive asynchronously and redraw on their own.
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (let i = 0; i < 2; i++) await frame();
}

/**
 * Adds per-record colors to an uncolored density plot, or drops them again.
 * Orange rows are 4% opaque, blue rows opaque and green rows fully transparent.
 */
export async function styleDensityParallel(styled: boolean) {
  const { densityView } = window as unknown as { densityView: ReturnType<typeof createParallelClientDataView> };
  const constant = (value: string | number) => ({ op: 'constant', value }) as const;
  if (styled) {
    densityView.addStyle({ id: 'faint', channels: { color: constant('#ff8800'), opacity: constant(0.04) } });
    densityView.addStyle({ id: 'opaque', when: { op: 'lt', field: 'a', value: 45 }, channels: { color: constant('#0044ff'), opacity: constant(1) } });
    densityView.addStyle({ id: 'hidden', when: { op: 'gt', field: 'a', value: 60 }, channels: { color: constant('#00cc00'), opacity: constant(0) } });
  } else {
    for (const id of ['hidden', 'opaque', 'faint']) densityView.removeStyle(id);
  }
  await settleDensityParallel();
}

/** Hides every row of a density plot with a client view. */
export async function hideDensityParallelRows() {
  const { densityView } = window as unknown as { densityView: ReturnType<typeof createParallelClientDataView> };
  densityView.addFilter({ id: 'none', predicate: { op: 'lt', field: 'a', value: -1 } });
  await settleDensityParallel();
}

/** Reverses the axis order and preselects every fifth row, with the brush cleared. */
export async function reorderDensityParallel() {
  const plot = (window as unknown as { densityParallel: DensityParallelPlot }).densityParallel;
  plot.commands.commitBrushIntervals({});
  plot.update({
    buffers: createParallelPlotBuffers({ ...densityInput, axisOrder: [...densityInput.axisOrder].reverse() }),
    brushIntervals: {},
    preselectedOverlayEnabled: true,
    preselectedSourceIndices: Uint32Array.from({ length: Math.ceil(densityInput.ids!.length / 5) }, (_, index) => index * 5),
    selectedSourceIndices: new Uint32Array(),
  });
  await settleDensityParallel();
  return plot.getDiagnostics();
}

async function readPng(pngBase64: string) {
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${pngBase64}`)).blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
}

/** Share of clearly orange, blue and green pixels on a light background. */
export async function countDensityColors(pngBase64: string) {
  const data = await readPng(pngBase64);
  const counts = { orange: 0, blue: 0, green: 0 };
  for (let offset = 0; offset < data.length; offset += 4) {
    const [red, green, blue] = [data[offset]!, data[offset + 1]!, data[offset + 2]!];
    if (red > blue + 60 && red > green + 20) counts.orange++;
    if (blue > red + 60) counts.blue++;
    if (green > red + 20 && green > blue + 20) counts.green++;
  }
  const pixels = data.length / 4;
  return { orange: counts.orange / pixels, blue: counts.blue / pixels, green: counts.green / pixels };
}

/** Mean absolute channel difference and share of pixels that differ by more than 64 in a channel. */
export async function comparePngs(firstBase64: string, secondBase64: string) {
  const [first, second] = await Promise.all([readPng(firstBase64), readPng(secondBase64)]);
  let total = 0;
  let strong = 0;
  let painted = 0;
  for (let offset = 0; offset < first.length; offset += 4) {
    let largest = 0;
    for (let channel = 0; channel < 3; channel++) {
      const difference = Math.abs(first[offset + channel]! - second[offset + channel]!);
      total += difference;
      largest = Math.max(largest, difference);
    }
    if (largest > 64) strong++;
    if (first[offset]! < 200) painted++;
  }
  const pixels = first.length / 4;
  return { mean: total / (pixels * 3), strong: strong / pixels, painted: painted / pixels };
}

/** Counts dark pixels, such as stacked selection outlines, and selected-orange pixels. */
export async function countDarkBlendPixels(pngBase64: string) {
  const blob = await (await fetch(`data:image/png;base64,${pngBase64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  let dark = 0;
  let orange = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    const red = data[offset]!;
    const green = data[offset + 1]!;
    const blue = data[offset + 2]!;
    if (red < 140 && green < 140 && blue < 170) dark++;
    if (red > 200 && green > 120 && blue < 110) orange++;
  }
  return { dark, orange, total: data.length / 4 };
}

/**
 * Mounts two stacked scatter plots with one red point in the middle of each.
 * `scenario` either clears a focus with `focusedPlotId: undefined` or mounts
 * without a navigator. The result holds the canvas box and the expected point
 * centers from `getLayout()`, so a screenshot can compare drawn and laid-out positions.
 */
export async function mountLayoutScatter(renderer: ResolvedPlotRenderer, scenario: 'clear-focus' | 'no-navigator') {
  const spec = { xLabel: 'X', plots: [{ id: 'a', yKey: 'a', label: 'A' }, { id: 'b', yKey: 'b', label: 'B' }] };
  const columns = {
    ids: ['middle'], x: Float32Array.of(0.5), y: { a: Float32Array.of(0.5), b: Float32Array.of(0.5) },
    size: Float32Array.of(12), color: Uint32Array.of(0xff0000ff), colorFormat: 'rgba32' as const,
  };
  const plot = await createScatterPlot(host, {
    ...scatter, spec, columns, renderer, preserveDrawingBuffer: true,
    viewport: { x: unit, yByPlot: { a: unit, b: unit } },
    ...(scenario === 'no-navigator' ? { navigatorCssPx: 0 } : { focusedPlotId: 'a' }),
  });
  for (let i = 0; i < 3; i++) await frame();
  if (scenario === 'clear-focus') {
    plot.update({ focusedPlotId: undefined });
    // No render() call: the update itself must redraw the cleared focus.
    for (let i = 0; i < 6; i++) await frame();
  }
  checkGL(renderer);
  const box = plot.canvas.getBoundingClientRect();
  const layout = plot.commands.getLayout();
  return {
    box: { x: box.left, y: box.top, width: box.width, height: box.height },
    focusedPlotId: layout.focusedPlotId,
    plotRects: layout.plotRects.map((rect) => ({
      x: rect.xCssPx, y: rect.yCssPx, width: rect.widthCssPx, height: rect.heightCssPx,
    })),
    dispose: () => plot.dispose(),
  };
}

/** Returns the red pixel count and centroid inside each CSS-pixel rect of a 1x screenshot. */
export async function locateRedPoints(
  pngBase64: string,
  rects: readonly { x: number; y: number; width: number; height: number }[],
) {
  const blob = await (await fetch(`data:image/png;base64,${pngBase64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data, width } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return rects.map((rect) => {
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    for (let y = Math.floor(rect.y); y < Math.ceil(rect.y + rect.height); y++) {
      for (let x = Math.floor(rect.x); x < Math.ceil(rect.x + rect.width); x++) {
        const offset = (y * width + x) * 4;
        if (data[offset]! > 160 && data[offset + 1]! < 110 && data[offset + 2]! < 110) {
          count++;
          sumX += x + 0.5;
          sumY += y + 0.5;
        }
      }
    }
    return count === 0 ? { count, x: Number.NaN, y: Number.NaN } : { count, x: sumX / count, y: sumY / count };
  });
}
