import {
  createDefaultHistogramBindings, createDefaultLineBindings, createDefaultMapBindings, createDefaultParallelBindings, createDefaultScatterBindings,
  createDefaultTableBindings, createHistogramStreamingPlot, createLineStreamingPlot, createMapStreamingPlot, createParallelStreamingPlot, createPlotLink,
  createScatterStreamingPlot, createTableStreamingPlot, readColumnBatches, type HistogramPlotInstance, type LinkablePlot, type ParallelFastPlotInstance, type PlotRenderer, type ScatterStreamingPlotOptions,
} from '@matthiaslettl/m-charts';
import { createHost } from './dataCore.browser';
import { createOperationColumns } from './operations.browser';

export interface StreamRequest {
  /** Rows in each batch. */
  batch: number;
  chart: 'histogram' | 'line' | 'map' | 'parallel' | 'scatter' | 'table';
  /** 16 bits for X and Y and 8 for Z, for as many rows as possible. */
  compact?: boolean;
  /** Zooms and hovers in every frame while rows arrive. */
  gestures?: boolean;
  /** Rows in the first batch, for new rows behind many old ones. */
  first?: number;
  /** Other charts of the same rows. Selected histogram bars and a brush on a parallel axis filter all charts. */
  linked?: readonly StreamRequest['chart'][];
  /** What a scatter plot shows, or whether a table sorts its rows. */
  look?: 'bubble' | 'heatmap' | 'points' | 'sorted';
  /** Rounds X and Y to so many steps, so that many rows share a place. */
  places?: number;
  /** Rows per second that the source sends. Without it the next batch is always ready. */
  pace?: number;
  /** Whether the source tells the number of rows at the start. */
  isCounted?: boolean;
  renderer: PlotRenderer;
  rows: number;
  /** Selects so many of the first rows before others follow. */
  selected?: number;
  /** Sends the next batch only when the last one shows, and measures each of them. */
  steps?: boolean;
  /** Three filters, two formulas, and a color, an opacity, a size and a shape for every single row. */
  styled?: boolean;
  /** Takes the rows from the response of a server instead of memory. */
  url?: string;
}

type Numbers = Float32Array | Float64Array | Uint8Array | Uint16Array;
interface Batch { amount: Numbers; count: number; kind: Uint8Array; ids?: readonly string[]; start: number; x: Numbers; y: Numbers; z: Numbers }

const field = (name: string) => ({ field: name, op: 'field' as const });
const ramp = (name: string, domain: [number, number], range: [string, string] | [number, number]) => ({ domain, field: name, op: 'continuous' as const, range });
const byKind = (values: readonly (number | string)[]) => ({ field: 'kind', op: 'categorical' as const, values: Object.fromEntries(values.entries()) });
const between = (name: string, min: number, max: number) => ({ field: name, max, min, op: 'between' as const });
const STYLED_STATE = {
  filters: [
    { id: 'range', predicate: between('level', 0.1, 0.9) },
    { id: 'kinds', predicate: { field: 'kind', op: 'in', values: [0, 1, 2, 3, 5, 6] } },
    { id: 'formula', predicate: { comparison: 'gt', left: { left: field('level'), op: 'add', right: field('amount') }, op: 'compare', right: { op: 'literal', value: 0.4 } } },
  ],
  styles: [
    { channels: {
      color: ramp('radius', [0.2, 1.2], ['#3b82f6', '#e11d48']), opacity: ramp('level', [0, 1], [0.3, 1]), shape: byKind([0, 1, 2, 3, 4, 0, 1, 2]), size: ramp('scaled', [0, 2], [2, 9]),
    }, id: 'all' },
    { channels: { color: byKind(['#16a34a', '#f59e0b', '#7c3aed', '#0ea5e9', '#dc2626', '#111827', '#db2777', '#65a30d']) }, id: 'some', when: between('amount', 0, 0.25) },
  ],
  transformations: [
    { expression: { input: { left: { left: field('level'), op: 'multiply', right: field('level') }, op: 'add', right: { left: field('amount'), op: 'multiply', right: field('amount') } }, op: 'sqrt' }, id: 'to radius', op: 'calculate', output: 'radius' },
    { factor: 2, id: 'to scaled', input: 'level', offset: 0.05, op: 'affine', output: 'scaled' },
  ],
} satisfies NonNullable<NonNullable<ScatterStreamingPlotOptions['clientView']>['state']>;

/** The largest value of X, Y and Z. */
const getScale = ({ compact = false }: Pick<StreamRequest, 'compact'>) => (compact ? { x: 65_535, y: 65_535, z: 255 } : { x: 1, y: 1, z: 1 });
const range = (min: number, size: number) => ({ max: min + size, min });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value: number) => Math.round(value * 10) / 10;

/** Linked charts have the same values. */
let pool: { readonly kinds: Uint8Array; readonly x: Numbers; readonly y: Numbers; readonly z: Numbers } | undefined;

/** Batches of the same few million values again and again. X grows with the rows for lines. */
function createSource({ batch, chart, compact, first = batch, pace, places, rows }: StreamRequest, isShown?: () => Promise<void>) {
  const isGrowing = chart === 'line';
  const poolRows = Math.max(first, Math.ceil(Math.min(rows, 4_000_000) / batch) * batch);
  if (pool?.x.length !== poolRows) {
    const columns = createOperationColumns(poolRows);
    if (places !== undefined) for (const values of [columns.x, columns.y]) values.forEach((value, row) => { values[row] = Math.floor(value * places) / places; });
    const kinds = Uint8Array.from(columns.x, (value) => value * 8);
    pool = compact
      ? { kinds, x: Uint16Array.from(columns.x, (value) => value * 65_535), y: Uint16Array.from(columns.y, (value) => value * 65_535), z: Uint8Array.from(columns.z, (value) => value * 255) }
      : { ...columns, kinds };
  }
  const { kinds, x, y, z } = pool;
  const sent = { at: 0, batches: 0, rows: 0 };
  async function* read(): AsyncGenerator<Batch> {
    const startedAt = performance.now();
    while (sent.rows < rows) {
      const start = sent.rows;
      const count = Math.min(rows - start, start === 0 ? first : batch);
      const from = start === 0 ? 0 : (sent.batches * batch) % Math.max(batch, poolRows - batch + 1);
      const part = (values: Numbers) => values.subarray(from, from + count);
      if (pace !== undefined && start > 0) {
        const wait = startedAt + (start - first) / pace * 1000 - performance.now();
        if (wait > 1) await sleep(wait);
      }
      if (start > 0) await isShown?.();
      let ownX: Batch['x'] = part(x);
      if (isGrowing) {
        ownX = new Float64Array(count);
        for (let row = 0; row < count; row += 1) ownX[row] = start + row;
      }
      sent.batches += 1;
      sent.rows += count;
      sent.at = performance.now();
      yield { amount: part(x), count, kind: kinds.subarray(from, from + count), start, x: ownX, y: part(y), z: part(z) };
    }
  }
  return { read, sent };
}

async function* map<T, R>(source: AsyncIterable<T>, change: (value: T) => R): AsyncGenerator<R> {
  for await (const value of source) yield change(value);
}

/** The same values from a server, in blocks as large as a batch. */
function createServerSource({ batch, chart, pace, rows, url }: StreamRequest) {
  const sent = { at: 0, batches: 0, rows: 0 };
  async function* read(): AsyncGenerator<Batch> {
    const { body } = await fetch(`${url}?${new URLSearchParams({ batch: String(batch), rows: String(rows), ...(pace !== undefined && { pace: String(pace) }) })}`);
    const batches = readColumnBatches(body!, { columns: { x: Float32Array, y: Float32Array, z: Float32Array }, rowsPerBlock: batch });
    for await (const { columns: { x, y, z }, count, ids } of batches) {
      const start = sent.rows;
      sent.batches += 1;
      sent.rows += count;
      sent.at = performance.now();
      yield { amount: x, count, ids, kind: Uint8Array.from(x, (value) => value * 8), start, x: chart === 'line' ? Float64Array.from(x, (_, row) => start + row) : x, y, z };
    }
  }
  return { read, sent };
}

/** Calls back for every draw call, also for those that a chart does not report. */
function watchDrawing(onDraw: (target: object) => void): void {
  const watch = <T extends object>(prototype: T | undefined, names: readonly (keyof T)[]) => {
    for (const name of prototype ? names : []) {
      const draw = prototype![name] as (...args: unknown[]) => unknown;
      prototype![name] = function call(this: T, ...args: unknown[]) {
        onDraw(this);
        return draw.apply(this, args);
      } as T[keyof T];
    }
  };
  watch(globalThis.WebGL2RenderingContext?.prototype, ['drawArrays', 'drawArraysInstanced', 'drawElements', 'drawElementsInstanced']);
  watch((globalThis as { GPUCanvasContext?: { prototype: { getCurrentTexture(): unknown } } }).GPUCanvasContext?.prototype, ['getCurrentTexture']);
}

/** Creates a chart for the stream. `move` shows a part of the data that depends on a number from 0 to 1. */
async function mount(
  { batch, chart, compact, first = batch, isCounted = true, linked = [], look = 'points', renderer, rows, styled = false }: StreamRequest, batches: AsyncIterable<Batch>, onMetrics: (metric: object) => void,
) {
  const host = linked.length === 0 ? createHost(1200, 800) : createHost(600, 400);
  if (linked.length > 0) host.style.display = 'inline-block';
  // Sources that know their rows by number need no texts.
  const idsByCount = new Map<number, readonly string[]>();
  const getIds = (count: number) => idsByCount.get(count) ?? idsByCount.set(count, new Array<string>(count).fill('')).get(count)!;
  const count = isCounted ? { expectedCount: rows } : {};
  const scale = getScale({ compact });
  const clientView = (styled || linked.length > 0) && { clientView: { state: styled ? STYLED_STATE : {} } };
  const shared = { onMetrics, renderer, ...clientView };
  const getFields = ({ amount, kind, z }: Batch) => styled && { fields: {
    amount: { kind: 'numeric', values: amount }, kind: { kind: 'categorical', values: kind }, level: { kind: 'numeric', values: z },
  } as const };
  if (chart === 'scatter' || chart === 'line') {
    const create = (chart === 'line' ? createLineStreamingPlot : createScatterStreamingPlot) as typeof createScatterStreamingPlot;
    const plot = await create(host, {
      ...shared, axisMode: 'xy', mode: 'zoom', ...(chart === 'scatter' && look !== 'sorted' && { visualizationMode: look }),
      dataSource: {
        ...count, batches: map(batches, (part) => ({ ...getFields(part), columns: { ids: part.ids ?? getIds(part.count), x: part.x, y: { y: part.y } } })), idAt: String,
        spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
      },
    });
    plot.use(chart === 'line' ? createDefaultLineBindings() as never : createDefaultScatterBindings());
    const width = chart === 'line' ? rows : scale.x;
    return {
      host, plot,
      move: (offset: number) => plot.commands.setViewport({ x: range(0.1 * offset * width, (0.6 - 0.3 * offset) * width), yByPlot: { y: range(offset / 4 * scale.y, 0.7 * scale.y) } }, 'drag', 'preview'),
    };
  }
  if (chart === 'map') {
    const plot = await createMapStreamingPlot(host, {
      ...shared,
      dataSource: {
        ...count, batches: map(batches, (part) => ({ ...getFields(part), columns: { ids: part.ids ?? getIds(part.count), x: part.x, y: { y: part.y } } })), idAt: String,
        spec: { layers: [{ opacity: 0.5, size: 1.5, type: 'point', yKey: 'y' }] },
      },
    });
    plot.use(createDefaultMapBindings());
    return {
      host, plot,
      move: (offset: number) => plot.commands.setViewport({ bearing: 0, center: { x: (0.5 + offset * 0.1) * scale.x, y: 0.5 * scale.y }, pitch: 0, zoom: 9 + offset - Math.log2(scale.x) }, 'drag', 'preview'),
    };
  }
  if (chart === 'histogram') {
    const plot = await createHistogramStreamingPlot(host, {
      ...shared,
      dataSource: {
        ...count, idAt: String, batches: map(batches, (part) => ({ ...getFields(part), columns: { ids: part.ids ?? getIds(part.count), valuesByParameter: { z: part.z } } })),
        spec: { mode: 'histogram', parameters: [{ domain: range(0, scale.z), key: 'z', kind: 'numeric', label: 'Z' }], subplots: [{ id: 'z', label: 'Z', parameterKey: 'z' }] },
      },
    });
    plot.use(createDefaultHistogramBindings());
    return {
      host, plot,
      move: (offset: number) => plot.commands.setViewport({ subplotById: { z: { x: range((0.1 + offset / 4) * scale.z, 0.6 * scale.z), y: plot.commands.getDataViewport().subplotById.z!.y } } }, 'drag'),
    };
  }
  if (chart === 'parallel') {
    const plot = await createParallelStreamingPlot(host, {
      ...shared,
      dataSource: {
        ...count, idAt: String, batches: map(batches, (part) => ({ ...getFields(part), columns: { axisOrder: ['x', 'y', 'z'], ids: part.ids ?? getIds(part.count), valuesByAxis: { x: part.x, y: part.y, z: part.z } } })),
        domainsByAxis: Object.fromEntries(Object.entries(scale).map(([axis, max]) => [axis, { max, min: 0, span: max }])),
      },
    });
    plot.use(createDefaultParallelBindings());
    return { host, plot, move: (offset: number) => plot.commands.setAxisViewports({ y: range((0.1 + offset / 4) * scale.y, 0.6 * scale.y) }, { phase: 'preview' }) };
  }
  const plot = await createTableStreamingPlot(host, {
    ...clientView,
    dataSource: {
      ...count, batches: map(batches, (part) => ({ ...getFields(part), columns: { values: { x: part.x, y: part.y, z: part.z } } })),
      ...(styled && { spec: { columns: ['x', 'y', 'z', 'radius', 'scaled'].map((key) => ({ key })) } }),
    }, viewportPolicy: 'expand',
    ...(look === 'sorted' && { sort: [{ columnId: 'y', direction: 'descending' }] }),
  });
  plot.on('metrics', onMetrics);
  plot.use(createDefaultTableBindings());
  return { host, plot, move: (offset: number) => plot.commands.setViewport({ top: offset * first / 2 }, 'scroll', 'preview') };
}

/** Links other charts to the one that is measured, each with a stream of its own. */
async function linkOthers(request: StreamRequest, plot: LinkablePlot) {
  const link = createPlotLink();
  link.connect(request.chart, plot);
  const plots: Awaited<ReturnType<typeof mount>>[] = [];
  for (const chart of request.linked!) {
    const other = await mount({ ...request, chart }, createSource({ ...request, chart }).read(), () => {});
    link.connect(chart, other.plot);
    plots.push(other);
    if (chart === 'histogram') (other.plot as HistogramPlotInstance).commands.selectBins({ binIndices: Array.from({ length: 20 }, (_, bin) => bin + 5), subplotId: 'z' });
    if (chart === 'parallel') (other.plot as ParallelFastPlotInstance).commands.commitBrushIntervals({ x: [{ max: 0.8, min: 0.1 }] });
  }
  return {
    done: Promise.all(plots.map((other) => other.plot.streaming.done)),
    dispose() {
      link.dispose();
      for (const { host, plot: other } of plots) {
        other.dispose();
        host.remove();
      }
    },
  };
}

/** Sends rows to a chart and measures how fast it shows them, and whether the page answers meanwhile. */
export async function measureStream(request: StreamRequest) {
  let isShown: (() => Promise<void>) | undefined;
  const { read, sent } = request.url === undefined ? createSource(request, async () => { await isShown?.(); }) : createServerSource(request);
  const heap = () => ((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 2 ** 20;
  await sleep(300);
  const heapBefore = heap();
  let [firstAt, lastAt, pictures, highestHeap] = [0, 0, 0, 0];
  const onMetrics = (metric: object) => {
    if (!('phase' in metric && metric.phase === 'render') && !('rendererRedrawMs' in metric)) return;
    lastAt = performance.now();
    firstAt ||= lastAt;
    pictures += 1;
  };

  let isRunning = true;
  let isArriving = true;
  let blocked = 0;
  const { port1, port2 } = new MessageChannel();
  let answeredAt = performance.now();
  port1.onmessage = () => {
    const now = performance.now();
    blocked = Math.max(blocked, now - answeredAt);
    answeredAt = now;
    if (isRunning) setTimeout(() => port2.postMessage(0));
  };
  port2.postMessage(0);
  const startedAt = answeredAt = performance.now();
  const [draws, firstPictures, lastPictures]: [number[], number[], number[]] = [[], [], []];
  let sentStep = false;
  let blockedSteps = 0;
  let context: object | undefined;
  if (request.steps) watchDrawing((target) => { [context, lastAt] = [target, performance.now()]; });
  const mounting = mount(request, read(), onMetrics);
  if (request.steps) {
    isShown = async () => {
      const { plot } = await mounting;
      const from = sent.at;
      const finish = async () => {
        if (context instanceof WebGL2RenderingContext) context.finish();
        if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
      };
      while (lastAt < from) await sleep(0);
      const draw = lastAt - from;
      await finish();
      const first = performance.now() - from;
      let last = first;
      for (let known = lastAt; performance.now() - lastAt < 250;) {
        await sleep(2);
        if (known === lastAt) continue;
        known = lastAt;
        await finish();
        last = performance.now() - from;
      }
      if (sentStep) {
        draws.push(draw);
        firstPictures.push(first);
        lastPictures.push(last);
        blockedSteps = Math.max(blockedSteps, blocked);
      }
      sentStep = true;
      blocked = 0;
    };
  }
  const mounted = await mounting;
  const { host, move, plot } = mounted;
  const others = request.linked && linkOthers(request, plot);
  const frames: number[] = [];
  const onFrame = (at: number) => {
    if (!isArriving) return;
    frames.push(at);
    highestHeap = Math.max(highestHeap, heap());
    if (request.gestures) {
      const offset = 0.5 - 0.5 * Math.cos((performance.now() - startedAt) / 1000 * Math.PI);
      move(offset);
      const { left, top } = host.getBoundingClientRect();
      const event = { bubbles: true, clientX: left + 200 + 700 * offset, clientY: top + 300, pointerId: 1, pointerType: 'mouse' };
      document.elementFromPoint(event.clientX, event.clientY)?.dispatchEvent(new PointerEvent('pointermove', event));
    }
    requestAnimationFrame(onFrame);
  };
  requestAnimationFrame(onFrame);
  if (request.selected !== undefined) {
    while (plot.streaming.getProgress().loadedCount === 0) await sleep(1);
    plot.update({ selectedSourceIndices: Uint32Array.from({ length: request.selected }, (_, index) => index * 7) } as never);
  }
  let error: string | undefined;
  await Promise.all([plot.streaming.done, others?.then(({ done }) => done)]).catch((reason) => { error = String(reason).slice(0, 200); });
  const arrivedAt = performance.now();
  isArriving = false;
  if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
  const idleAt = performance.now();
  // Charts draw in several steps. The last one counts.
  while (performance.now() - Math.max(lastAt, idleAt) < 400) await sleep(20);
  isRunning = false;
  port1.close();
  const doneAt = Math.max(lastAt, arrivedAt);
  const seen = frames.filter((at) => at >= firstAt && at <= arrivedAt);
  const gaps = seen.slice(1).map((at, index) => at - seen[index]!);
  const { loadedCount } = plot.streaming.getProgress();
  (await others)?.dispose();
  plot.dispose();
  host.remove();
  if (request.steps) {
    const middle = (values: readonly number[]) => round([...values].sort((a, b) => a - b)[values.length >> 1]!);
    return {
      drawMs: middle(draws), stepMs: middle(firstPictures), slowestStepMs: round(Math.max(...firstPictures)), settledMs: middle(lastPictures),
      blockedMs: round(blockedSteps), steps: lastPictures.length, ...(error && { error }),
    };
  }
  return {
    millionRowsPerSecond: round(loadedCount / (doneAt - startedAt) / 1000),
    doneMs: Math.round(doneAt - startedAt),
    firstMs: Math.round(firstAt - startedAt),
    /** From the last batch until its rows show. */
    lagMs: Math.round(doneAt - sent.at),
    blockedMs: Math.round(blocked),
    framesPerSecond: Math.round(seen.length / Math.max(1, arrivedAt - firstAt) * 1000),
    longestFrameMs: Math.round(Math.max(0, ...gaps)),
    pictures,
    heapMb: Math.round(highestHeap - heapBefore),
    ...(loadedCount !== request.rows && { loadedCount }),
    ...(error && { error }),
  };
}
