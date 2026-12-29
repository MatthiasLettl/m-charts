import assert from 'node:assert/strict';

import type { ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { prepareMapBinding } from '../../packages/m-charts/src/m-map/engine/clientBinding.ts';
import { createMapEngine } from '../../packages/m-charts/src/m-map/engine/createMapEngine.ts';
import type { MapPlotOptions } from '../../packages/m-charts/src/m-map/engine/types.ts';
import { createHistogramPlot, type HistogramPlotOptions } from '../../packages/m-charts/src/m-histogram/engine/index.ts';
import { mountHistogramStream } from '../../packages/m-charts/src/m-histogram-webgpu/adapters/streaming.ts';
import { mountMapStream } from '../../packages/m-charts/src/m-map-webgpu/adapters/streaming.ts';
import { createFastScatterPlot, type FastScatterPlotOptions } from '../../packages/m-charts/src/m-scatter/engine/index.ts';
import { getStreamGate } from '../../packages/m-charts/src/client-data-view/core/streamGate.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { mountXyStream } from '../../packages/m-charts/src/xy-plot/engine/streaming.ts';

// The range that a live chart follows is the one of the rows so far, whatever the batches are and whatever its view changed on the way.

const rect = { bottom: 180, height: 180, left: 0, right: 320, top: 0, width: 320, x: 0, y: 0 };
const createElement = (): object => ({
  addEventListener() {}, append() {}, classList: { add() {}, remove() {} }, className: '', dataset: {}, getBoundingClientRect: () => rect, getContext: () => null, ownerDocument: document,
  remove() {}, removeEventListener() {}, setAttribute() {}, style: {},
});
const document = { createElement };
Object.assign(globalThis, { cancelAnimationFrame: clearTimeout, devicePixelRatio: 1, document, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), window: { addEventListener() {}, removeEventListener() {} } });
const renderer = new Proxy({}, { get: () => () => null });

const interactive = Promise.resolve();
const mountScatter = (host: HTMLElement, options: FastScatterPlotOptions) =>
  Object.assign(createFastScatterPlot(host, { ...options, rendererFactory: () => renderer as never }), { interactive });
const mountMap = (host: HTMLElement, options: MapPlotOptions) => {
  const binding = prepareMapBinding(options);
  const plot = createMapEngine(host, { ...options, columns: binding.columns }, {
    canvasClassName: '', canvasLabel: '', canvasRenderer: 'none', createRenderer: () => renderer as never, hostClassName: '',
  });
  binding.attach(plot);
  return Object.assign(plot, { interactive });
};

type Chart = 'line' | 'map' | 'scatter' | 'segments';
type State = Pick<ClientDataViewState, 'filters' | 'transformations'>;
/** Rows from `limit` on have no place, as the filter hides them before the formula. The other filter hides rows with a place. */
const createState = (factor: number, limit: number): State => ({
  filters: [
    { id: 'source', predicate: { field: 'number', op: 'lt', value: limit } },
    { id: 'shown', predicate: { field: 'place', op: 'lt', value: 1.5 * factor }, stage: 'transformed' },
  ],
  transformations: [{ factor, id: 'place', input: 'number', offset: 0, op: 'affine', output: 'place' }],
});

/** The numbers repeat, so that some rows have the same range as all. The last row has the largest one that the filter allows. */
const numberOf = (row: number, rows: number) => row === rows - 1 ? 2 : [0, 1, 1.75, 8][row % 4]!;

async function openStream(chart: Chart, rows: number, batch: number, state: State, hasXKey: boolean) {
  const isMap = chart === 'map' || chart === 'segments';
  async function* batches() {
    for (let start = 0; start < rows; start += batch) {
      const count = Math.min(batch, rows - start);
      const numbers = Float64Array.from({ length: count }, (_, index) => numberOf(start + index, rows));
      yield {
        columns: { ids: Array.from(numbers, (_, index) => String(start + index)), x: new Float64Array(count), ...hasXKey && { xKey: 'x' }, y: { end: numbers.slice(), y: numbers } },
        fields: { number: { kind: 'numeric' as const, values: numbers } },
      };
    }
  }
  const layer = chart === 'map' ? { type: 'point', yKey: 'y' } : { endXKey: 'end', endYKey: 'end', type: 'segment', yKey: 'y' };
  const plots = [{ id: 'a', label: 'A', yKey: 'y' }];
  const options = {
    clientView: { state, xField: 'place', ...chart !== 'scatter' && { yFieldByKey: { end: 'place', y: chart === 'line' ? 'number' : 'place' } } },
    dataSource: { batches: batches(), spec: isMap ? { layers: [layer] } : { plots, xLabel: 'X' } }, mode: 'pan',
  } as never;
  const host = createElement() as HTMLElement;
  const plot = isMap ? await mountMapStream(host, options, mountMap as never) : await mountXyStream(host, options, mountScatter as never, {
    getYKeys: ({ yKey }: { readonly yKey?: string }) => [yKey!], name: chart, needsX: chart === 'line',
  });
  await plot.streaming.done;
  return plot as unknown as { commands: { getStateSnapshot(): { viewport: unknown } }; dispose(): void; streaming: typeof plot.streaming };
}

const starts = [createState(10, 3), createState(10, 9), createState(-4, 3)];
for (const chart of ['scatter', 'line', 'map', 'segments'] as const) {
  for (const hasXKey of [false, true]) {
    const expected: unknown[] = [];
    for (const rows of [300, KERNEL_ROWS + 500]) {
      for (const batch of [rows, Math.ceil(rows / 2.3), rows - 1]) {
        for (const [index, state] of starts.entries()) {
          const plot = await openStream(chart, rows, batch, state, hasXKey);
          const name = `${chart}${hasXKey ? ' with a key' : ''}, ${rows} rows in batches of ${batch}`;
          const bounds = plot.streaming.getBounds() as { x: object };
          expected[index] ??= bounds;
          assert.deepEqual(bounds, expected[index], `${name}, start ${index}`);
          // Another formula or filter gives the rows other places, also when no batch comes any more.
          const viewports = new Set([JSON.stringify(plot.commands.getStateSnapshot().viewport)]);
          for (const next of [(index + 1) % starts.length, (index + 2) % starts.length, index]) {
            plot.streaming.view!.replaceState({ ...plot.streaming.view!.exportState(), ...starts[next]! });
            if (expected[next] !== undefined) assert.deepEqual(plot.streaming.getBounds(), expected[next], `${name}, change from ${index} to ${next}`);
            viewports.add(JSON.stringify(plot.commands.getStateSnapshot().viewport));
          }
          assert.equal(viewports.size, 3, `${name}: the chart follows`);
          plot.streaming.setViewportFollowing(false);
          const last = plot.commands.getStateSnapshot().viewport;
          plot.streaming.view!.updateTransformation('place', { ...starts[0]!.transformations[0]!, factor: 7 } as never);
          assert.deepEqual(plot.commands.getStateSnapshot().viewport, last, `${name}: nothing moves after a pause`);
          assert.notDeepEqual(plot.streaming.getBounds(), expected[index], name);
          plot.dispose();
        }
      }
    }
    if (chart === 'map') assert.deepEqual(expected.map((bounds) => (bounds as { x: object }).x), [{ max: 20, min: 0 }, { max: 80, min: 0 }, { max: 0, min: -8 }]);
    // With some space around them.
    if (chart !== 'map' && chart !== 'segments') assert.deepEqual((expected[0] as { x: object }).x, { max: 21, min: -1 });
  }
}

// The range of a histogram also has the height of its bars, for which the counts of many rows can come later.
{
  const parameters = [{ key: 'y', kind: 'numeric', label: 'Y' }];
  const mount = (host: HTMLElement, options: HistogramPlotOptions) =>
    Object.assign(createHistogramPlot(host, { ...options, rendererFactory: () => renderer as never }), { interactive });
  const expected: unknown[] = [];
  for (const rows of [300, KERNEL_ROWS + 500]) {
    for (const batch of [rows, rows - 1]) {
      for (const [index, state] of starts.entries()) {
        async function* batches() {
          for (let start = 0; start < rows; start += batch) {
            const numbers = Float64Array.from({ length: Math.min(batch, rows - start) }, (_, at) => numberOf(start + at, rows));
            yield { columns: { ids: Array.from(numbers, (_, at) => String(start + at)), valuesByParameter: { y: numbers } }, fields: { number: { kind: 'numeric' as const, values: numbers } } };
          }
        }
        const plot = await mountHistogramStream(createElement() as HTMLElement, {
          clientView: { fieldByParameter: { y: 'place' }, state }, dataSource: { batches: batches(), spec: { mode: 'histogram', parameters, subplots: [{ id: 'a', label: 'A', parameterKey: 'y' }] } },
        } as never, mount as never);
        await plot.streaming.done;
        const readRange = () => plot.streaming.getBounds().subplotById.a!.x;
        const name = `histogram, ${rows} rows in batches of ${batch}`;
        expected[index] ??= readRange();
        assert.deepEqual(readRange(), expected[index], `${name}, start ${index}`);
        for (const next of [(index + 1) % starts.length, (index + 2) % starts.length, index]) {
          plot.streaming.view!.replaceState({ ...plot.streaming.view!.exportState(), ...starts[next]! });
          await new Promise((resolve) => { setTimeout(resolve, 0); });
          assert.deepEqual(plot.streaming.getBounds(), plot.commands.getDataViewport(), `${name}, change from ${index} to ${next}`);
          if (expected[next] !== undefined) assert.deepEqual(readRange(), expected[next], `${name}, change from ${index} to ${next}`);
          const { max, min } = plot.commands.getStateSnapshot().viewport.subplotById.a!.x;
          assert.ok(max >= readRange().max && min <= readRange().min, `${name}: the chart follows`);
        }
        plot.dispose();
      }
    }
  }
  assert.equal(new Set(expected.map((range) => JSON.stringify(range))).size, 3);
}

type Axes = Record<string, { domain?: { max: number; min: number } }>;
/** One batch for each of `parts`. Its encoding has the range of its own rows, unless `axes` says otherwise. */
async function openPlain(parts: readonly (readonly number[])[], { axes, chart = 'line', domain, state, wait }: {
  readonly axes?: (part: readonly number[], index: number) => Axes | undefined; readonly chart?: 'line' | 'scatter'; readonly domain?: object; readonly state?: Partial<ClientDataViewState>; readonly wait?: () => Promise<void>;
} = {}) {
  const describe = (part: readonly number[]): Axes => Object.fromEntries(['x', 'y'].map((key) => [key, {
    columnKey: key, domain: { max: Math.max(...part), min: Math.min(...part) }, kind: 'numeric', parameterName: key, title: key,
  }]));
  async function* batches() {
    let start = 0;
    for (const [index, part] of parts.entries()) {
      if (index > 0) await wait?.();
      const axisByColumn = axes === undefined ? describe(part) : axes(part, index);
      yield { columns: {
        ids: part.map((_, row) => String(start + row)), x: Float64Array.from(part), xKey: 'x', y: { y: Float64Array.from(part) }, ...axisByColumn && { axisByColumn },
      } };
      start += part.length;
    }
  }
  const plot = await mountXyStream(createElement() as HTMLElement, {
    ...state && { clientView: { state } }, dataSource: { batches: batches(), domain, spec: { plots: [{ id: 'a', label: 'A', yKey: 'y' }], xLabel: 'X' } }, mode: 'pan',
  } as never, mountScatter as never, { getYKeys: ({ yKey }: { readonly yKey?: string }) => [yKey!], name: chart });
  return plot as unknown as { commands: { getNavigatorWindowPixels(width: number): unknown; getStateSnapshot(): { viewport: unknown } }; dispose(): void; streaming: typeof plot.streaming };
}
/** Some space around the numbers, once. */
const pad = (min: number, max: number) => ({ max: max + (max - min) * 0.05, min: min - (max - min) * 0.05 });
const assertRange = (found: { max: number; min: number }, expected: { max: number; min: number }, name: string) => {
  for (const key of ['max', 'min'] as const) assert.ok(Math.abs(found[key] - expected[key]) <= 1e-9 * Math.max(1, Math.abs(expected[key])), `${name}: ${JSON.stringify(found)} instead of ${JSON.stringify(expected)}`);
};
const readBounds = (plot: Awaited<ReturnType<typeof openPlain>>) => plot.streaming.getBounds() as { x: { max: number; min: number }; yByPlot: { a: { max: number; min: number } } };

// A formula for X changes nothing about the encoded range of Y, whatever the batches are.
const small = [0, 0.001, 0.002, 0.003];
const doubled: Partial<ClientDataViewState> = { transformations: [{ factor: 2, id: 'x', input: 'x', offset: 0, op: 'affine', output: 'x' }] };
for (const parts of [[small], [small.slice(0, 1), small.slice(1)], small.map((value) => [value])]) {
  for (const axes of [undefined, (part: readonly number[], index: number) => index === 0 ? { x: { domain: { max: part[0]!, min: part[0]! }, kind: 'numeric' }, y: { domain: { max: part[0]!, min: part[0]! }, kind: 'numeric' } } as Axes : undefined]) {
    const name = `${parts.length} batches${axes ? ', only the first with an encoding' : ''}`;
    for (const state of [undefined, {}, doubled]) {
      if (axes !== undefined && parts.length === 1) continue;
      const plot = await openPlain(parts, { axes, state });
      await plot.streaming.done;
      const { x, yByPlot: { a: y } } = readBounds(plot);
      assertRange(y, pad(0, 0.003), `${name}, Y`);
      assertRange(x, state === doubled ? pad(0, 0.006) : pad(0, 0.003), `${name}, X`);
      plot.dispose();
    }
  }
}

// A batch without an encoding has the categories of the one before it.
for (const kind of ['boolean', 'categorical']) {
  const categories = [0, 1, 2].map((encoded) => ({ encoded, label: `${encoded}`, value: `${encoded}` }));
  const domain = { max: 2, min: 0 };
  const axes = (_: readonly number[], index: number) => index > 0 ? undefined : { x: { categories, domain, kind }, y: { domain, kind: 'numeric' } } as Axes;
  const sameY: Partial<ClientDataViewState> = { transformations: [{ factor: 1, id: 'y', input: 'y', offset: 0, op: 'affine', output: 'y' }] };
  for (const parts of [[[0, 1, 2, 0, 1, 2]], [[0, 1, 2], [0, 1, 2]], [[0, 1, 2], [0], [1, 2]]]) {
    for (const state of [undefined, {}, sameY]) {
      const plot = await openPlain(parts, { axes, chart: 'scatter', state });
      await plot.streaming.done;
      const { x, yByPlot: { a: y } } = readBounds(plot);
      assertRange(x, { max: 2.5, min: -0.5 }, `${kind}, ${parts.length} batches, X`);
      assertRange(y, pad(0, 2), `${kind}, ${parts.length} batches, Y`);
      plot.dispose();
    }
  }
}

// Rows that wait for another chart do not count, also when a batch describes its range.
for (const axes of [undefined, () => undefined]) {
  let admitted = 1;
  let next = () => {};
  const plot = await openPlain([[1], [2, 3, 1_000_000], [5]], { axes, state: {}, wait: () => new Promise((resolve) => { next = resolve; }) });
  const gate = getStreamGate(plot)!;
  gate.setHost({ admit: () => ({ mask: null, rowCount: Math.min(admitted, gate.receivedCount) }), grow() {} });
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
  const received = async () => { await settle(); next(); await settle(); };
  await received();
  assert.equal(plot.streaming.getProgress().loadedCount, 4);
  const start = readBounds(plot);
  assert.ok(start.x.max < 10, JSON.stringify(start));
  admitted = 3;
  void gate.showLater();
  await settle();
  assertRange(readBounds(plot).x, pad(1, 3), 'a part of a batch');
  await received();
  assertRange(readBounds(plot).x, pad(1, 3), 'another batch that waits');
  admitted = 5;
  void gate.showLater();
  await plot.streaming.done;
  assertRange(readBounds(plot).x, pad(1, 1_000_000), 'all rows');
  plot.dispose();
}

// The range that a source gives stays, whatever the view does.
{
  const domain = { x: { max: 200, min: -100 }, yByPlot: { a: { max: 200, min: -100 } } };
  const seen: unknown[] = [];
  const plot = await openPlain([[0, 1], [2, 3]], { domain, state: {} });
  await plot.streaming.done;
  const read = () => [plot.streaming.getBounds(), plot.commands.getNavigatorWindowPixels(100)];
  const start = read();
  for (const change of [
    () => plot.streaming.view!.replaceState({ ...plot.streaming.view!.exportState(), filters: [{ id: 'f', predicate: { field: 'x', op: 'lt', value: 2 } }] }),
    () => plot.streaming.view!.replaceState({ ...plot.streaming.view!.exportState(), ...doubled } as never),
  ]) {
    change();
    seen.push(read());
  }
  assert.deepEqual(start[0], domain);
  assert.deepEqual(seen, [start, start]);
  plot.dispose();
}

console.log('Ranges of live charts follow their formulas and filters.');
