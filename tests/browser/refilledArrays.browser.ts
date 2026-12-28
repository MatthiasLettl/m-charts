import {
  createHistogramClientDataView, createHistogramPlot, createLineClientDataView, createLinePlot, createMapClientDataView, createMapPlot, createParallelClientDataView, createParallelPlot,
  createParallelPlotBuffers, createScatterClientDataView, createScatterPlot, createTableClientDataView, createTablePlot, type ClientDataView,
} from '@matthiaslettl/m-charts/plots';
import type { ClientDataField, ClientDataViewState } from '@matthiaslettl/m-charts/client-data-view';

const factories = {
  histogram: [createHistogramClientDataView, createHistogramPlot], line: [createLineClientDataView, createLinePlot], map: [createMapClientDataView, createMapPlot],
  parallel: [createParallelClientDataView, createParallelPlot], paths: [createMapClientDataView, createMapPlot], scatter: [createScatterClientDataView, createScatterPlot],
  table: [createTableClientDataView, createTablePlot],
};
type Chart = keyof typeof factories;
export interface RefillOptions {
  readonly chart: Chart; readonly mode?: string; readonly renderer?: string; readonly rows: number;
  /** Only the steps that change all columns. */
  readonly isShort?: boolean;
}

const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/** Numbers from 0 to 100 that both ends have, so that charts of other rows show the same range. */
function createData(rows: number, seed: number) {
  const random = () => ((seed = Math.imul(seed, 48_271) >>> 0) / 2 ** 32);
  const make = (get: (row: number) => number) => Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : get(row));
  const bend = random() * 9;
  const x = make(() => random() * 100);
  const kind = Uint8Array.from(x, () => random() * 6);
  return {
    amount: make(() => random() * 100), color: Uint32Array.from(x, () => Math.floor(random() * 2 ** 24) * 256 + 255), kind, name: Array.from(kind, (_, row) => row === 0 ? 'n0' : `n${Math.floor(random() * 3)}`),
    otherX: make((row) => x[row]! * 0.6 + random() * 40), otherY: make(() => 100 * random() ** 2), shape: Uint8Array.from(x, () => random() * 5),
    size: Float32Array.from(x, () => 2 + random() * 6), x, y: make((row) => 50 + 30 * Math.sin(x[row]! / 9 + bend) + random() * 15),
  };
}
type Data = ReturnType<typeof createData>;

const state = {
  filters: [
    { id: 'range', predicate: { field: 'amount', max: 80, min: 10, op: 'between' } }, { id: 'names', predicate: { field: 'name', op: 'in', values: ['n0', 'n2'] } },
  ],
  styles: [{
    channels: {
      color: { domain: [10, 80], field: 'amount', op: 'continuous', range: ['#3b82f6', '#e11d48'] }, shape: { field: 'kind', op: 'categorical', values: { 0: 0, 1: 1, 2: 2 } },
      size: { domain: [0, 200], field: 'double', op: 'continuous', range: [2, 7] },
    }, id: 'all',
  }, { channels: { color: { op: 'constant', value: '#16a34a' } }, id: 'some', when: { field: 'kind', max: 4, min: 3, op: 'between' } }],
  transformations: [{ factor: 2, id: 'double', input: 'amount', offset: 3, op: 'affine', output: 'double' }],
} as unknown as Partial<ClientDataViewState>;

const createFields = ({ amount, kind, name, otherX, otherY }: Data): Record<string, ClientDataField> => ({
  amount: { kind: 'numeric', values: amount }, kind: { kind: 'categorical', values: kind }, name: { kind: 'categorical', values: name }, otherX: { kind: 'numeric', values: otherX },
  otherY: { kind: 'numeric', values: otherY },
});

/** Which columns of the view a chart shows. */
type Mapping = 'other' | 'own';

function createSource(chart: Chart, { color, shape, size, x, y }: Data) {
  const colors = { color, colorFormat: 'rgba32' };
  const ids = { length: x.length } as unknown as string[];
  if (chart === 'parallel') return { buffers: createParallelPlotBuffers({ axisOrder: ['x', 'y'], color: new Uint8Array(color.buffer), colorFormat: 'rgba8', ids, valuesByAxis: { x, y } }) };
  if (chart === 'table') return { columns: { ...colors, ids, values: { x, y } }, spec: { columns: ['x', 'y'].map((key) => ({ key })) } };
  if (chart === 'histogram') {
    return { columns: { ...colors, ids, valuesByParameter: { x, y } }, spec: { mode: 'histogram', parameters: ['x', 'y'].map((key) => ({ key, label: key })), subplots: ['x', 'y'].map((key) => ({ id: key, label: key, parameterKey: key })) } };
  }
  const isXy = chart === 'line' || chart === 'scatter';
  return { columns: { ...colors, ids, shape, size, width: size, x, y: { y } }, spec: isXy ? { plots: [{ id: 'a', label: 'A', ...chart === 'line' ? { lines: [{ yKey: 'y' }] } : { yKey: 'y' } }], xLabel: 'X' }
    : { layers: [{ id: 'a', label: 'A', type: chart === 'map' ? 'point' : 'line', yKey: 'y' }] } };
}

interface Shown { readonly plot: { dispose(): void; update(options: object): void }; readonly source: ReturnType<typeof createSource>; readonly view: ClientDataView | undefined }

/** Whether the last frame was a preview that a complete one follows, as with paths on a slow computer. */
let isCoarse = false;

async function show({ chart, mode, renderer }: RefillOptions, data: Data, mapping: Mapping, hasView = true): Promise<Shown> {
  const [createView, createPlot] = factories[chart] as unknown as [(options: object) => ClientDataView, (host: Element, options: object) => Promise<Shown['plot']>];
  const source = createSource(chart, data);
  const view = hasView ? createView({ ...source, fields: createFields(data), state }) : undefined;
  const isXy = chart === 'line' || chart === 'scatter';
  const isMap = chart === 'map' || chart === 'paths';
  const others = { x: 'otherX', y: 'otherY' };
  const binding = mapping === 'own' ? { view } : { fieldByAxis: others, fieldByKey: others, fieldByParameter: others, view, xField: 'otherX', yFieldByKey: { y: 'otherY' } };
  const range = { max: 100, min: 0 };
  const counts = { max: data.x.length / 20, min: 0 };
  isCoarse = false;
  const plot = await createPlot(document.querySelector('#host')!, {
    ...source, mode: 'pan', onMetrics: ({ detail = '{}', phase }: { readonly detail?: string; readonly phase: string }) => {
      if (phase === 'render') isCoarse = (JSON.parse(detail) as { readonly coarse?: boolean }).coarse === true;
    }, renderer, ...hasView && { clientView: binding }, ...isMap && { viewport: { center: { x: 50, y: 40 }, zoom: 1.2 } },
    ...chart === 'histogram' && { viewport: { subplotById: { x: { x: range, y: counts }, y: { x: range, y: counts } } } },
    ...isXy && { axisMode: 'xy', viewport: { x: range, yByPlot: { a: range } }, visualizationMode: mode }, ...chart === 'table' && { sort: [{ columnId: 'y', direction: 'ascending' }] },
  });
  return { plot, source, view };
}

async function readScreen() {
  const { capture } = window as unknown as { capture(): Promise<string> };
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${await capture()}`)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return new Uint32Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
}

/** Share of the pixels that differ. */
function compare(left: Uint32Array, right: Uint32Array) {
  const isOther = (one: number, other: number) => [0, 8, 16].some((shift) => Math.abs((one >>> shift & 255) - (other >>> shift & 255)) > 4);
  return left.reduce((count, value, index) => count + Number(value !== right[index] && isOther(value, right[index]!)), 0) / left.length;
}

/** The screen once nothing changes any more, or as soon as it shows what is expected. */
async function readRest(expected?: Uint32Array) {
  await wait(250);
  const endsAt = performance.now() + (expected === undefined ? 0 : 3_000);
  // A slow computer shows an empty page for a while. A heatmap has only a few shades of gray.
  const isEmpty = (pixels: Uint32Array) => new Set(pixels).size < 8;
  // The screen can be behind the last frame, so that both pictures have to be from after it.
  for (let wasWhole = !isCoarse, last = await readScreen(); ;) {
    if (expected !== undefined && compare(last, expected) < 1e-3) return last;
    await wait(150);
    const isWhole = !isCoarse;
    const next = await readScreen();
    if (performance.now() > endsAt && wasWhole && isWhole && !isEmpty(next) && next.every((value, index) => value === last[index])) return next;
    [last, wasWhole] = [next, isWhole];
  }
}

const fill = (target: Data, from: Data, keys: readonly (keyof Data)[]) => {
  for (const key of keys) for (let row = 0; row < from[key].length; row += 1) (target[key] as (number | string)[])[row] = from[key][row]!;
};

const looks = ['amount', 'kind', 'name'] as const;
const others = ['otherX', 'otherY'] as const;
const axes = ['x', 'y'] as const;
const ownLooks = ['color', 'shape', 'size'] as const;

/**
 * An app writes other values into the arrays of a chart and says so. Returns the share of pixels that differ from a new chart after each step.
 * The ones for control tell how much the values change.
 */
export async function compareRefills(options: RefillOptions) {
  const [first, second] = [3, 77].map((seed) => createData(options.rows, seed)) as [Data, Data];
  const copy = (data: Data) => structuredClone(data);
  const picture = async (data: Data, mapping: Mapping, hasView = true) => {
    const { plot } = await show(options, copy(data), mapping, hasView);
    const pixels = await readRest();
    plot.dispose();
    return pixels;
  };
  const results: Record<string, number> = {};
  for (const [name, keys, mapping] of [['look', looks, 'own'], ['columns of the view', others, 'other'], ['everything', [...looks, ...others], 'other']] as const) {
    if (options.isShort && name !== 'everything') continue;
    const [before, after] = [await picture(first, mapping), await picture({ ...first, ...Object.fromEntries(keys.map((key) => [key, second[key]])) }, mapping)];
    results[`${name}, for control`] = compare(before, after);
    const data = copy(first);
    const { plot, view } = await show(options, data, mapping);
    await readRest(before);
    for (const [step, values, expected] of [['', second, after], [' and back', first, before]] as const) {
      fill(data, values, keys);
      const { fields } = view!.dataset;
      view!.updateFields(Object.fromEntries(keys.map((key) => [key, fields[key]!])));
      results[`${name}${step}`] = compare(await readRest(expected), expected);
    }
    plot.dispose();
  }
  for (const [name, hasView] of [['columns of the chart', false], ['columns of the chart with a view', true]] as const) {
    // The rules of the view paint over the looks of the chart.
    const keys = hasView ? axes : [...axes, ...ownLooks];
    const [before, after] = [await picture(first, 'own', hasView), await picture({ ...first, ...Object.fromEntries(keys.map((key) => [key, second[key]])) }, 'own', hasView)];
    results[`${name}, for control`] = compare(before, after);
    const data = copy(first);
    const { plot, source, view } = await show(options, data, 'own', hasView);
    await readRest(before);
    for (const [step, values, expected] of [['', second, after], [' and back', first, before]] as const) {
      fill(data, values, keys);
      const { fields } = view?.dataset ?? {};
      view?.updateFields({ x: fields!.x!, y: fields!.y! });
      if (view === undefined) plot.update(options.chart === 'parallel' ? createSource(options.chart, data) : { columns: { ...source.columns } });
      results[`${name}${step}`] = compare(await readRest(expected), expected);
    }
    plot.dispose();
  }
  // Another chart with the same arrays.
  const [before, after] = [await picture(first, 'other'), await picture(second, 'other')];
  const data = copy(first);
  for (const [step, values, expected] of [['first chart', first, before], ['next chart', second, after]] as const) {
    fill(data, values, [...looks, ...others, ...axes, ...ownLooks]);
    const { plot } = await show(options, data, 'other');
    results[step] = compare(await readRest(expected), expected);
    plot.dispose();
  }
  return results;
}
