import {
  createHistogramPlot, createLinePlot, createMapPlot, createParallelPlot, createParallelPlotBuffers, createScatterPlot, createTablePlot,
  type ResolvedPlotRenderer,
} from '@matthiaslettl/m-charts/plots';

const createIds = (count: number) => Array.from({ length: count }, (_, row) => String(row));
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const range = { max: 10, min: 0 };
const parameters = [{ domain: range, key: 'a', kind: 'numeric' as const, label: 'A' }];

function createValues(count: number) {
  return [3, 7].map((factor) => Float64Array.from({ length: count }, (_, row) => row * factor % 1_000 / 100)) as [Float64Array, Float64Array];
}

const charts = {
  histogram: {
    create: (host: HTMLElement, columns: object, renderer: ResolvedPlotRenderer) => createHistogramPlot(host, { ...columns, renderer, spec: { mode: 'histogram', parameters, subplots: [{ id: 'a', label: 'A', parameterKey: 'a' }] } } as never),
    read: (a: Float64Array) => ({ columns: { ids: createIds(a.length), parameters, valuesByParameter: { a } } }),
  },
  // Several lines are in prepared pictures.
  line: {
    create: (host: HTMLElement, columns: object, renderer: ResolvedPlotRenderer) => createLinePlot(host, {
      ...columns, axisMode: 'xy', mode: 'pan', renderer, spec: { plots: [{ id: 'b', label: 'B', lines: [{ yKey: 'b' }] }], xLabel: 'A' }, viewport: { x: range, yByPlot: { b: range } },
    } as never),
    read: (a: Float64Array, b: Float64Array) => ({ columns: { ids: createIds(a.length), series: Uint8Array.from(a, (_, row) => row % 40), x: a, y: { b } } }),
  },
  // The points are in an image with the ones that others do not hide.
  map: {
    create: (host: HTMLElement, columns: object, renderer: ResolvedPlotRenderer) => createMapPlot(host, {
      ...columns, renderer, spec: { layers: [{ type: 'line', yKey: 'b' }, { type: 'point', yKey: 'b' }] }, viewport: { center: { x: 5, y: 5 }, zoom: 5 },
    } as never),
    read: (a: Float64Array, b: Float64Array) => ({ columns: { ids: createIds(a.length), series: Uint8Array.from(a, (_, row) => row % 40), x: a, y: { b } } }),
  },
  parallel: {
    create: (host: HTMLElement, columns: object, renderer: ResolvedPlotRenderer) => createParallelPlot(host, { ...columns, renderer } as never),
    read: (a: Float64Array, b: Float64Array) => ({ buffers: createParallelPlotBuffers({ axisOrder: ['a', 'b'], ids: createIds(a.length), valuesByAxis: { a, b } }) }),
  },
  scatter: {
    create: (host: HTMLElement, columns: object, renderer: ResolvedPlotRenderer) => createScatterPlot(host, {
      ...columns, axisMode: 'xy', mode: 'pan', renderer, spec: { plots: [{ id: 'b', label: 'B', yKey: 'b' }], xLabel: 'A' }, viewport: { x: range, yByPlot: { b: range } },
    } as never),
    read: (a: Float64Array, b: Float64Array) => ({ columns: { ids: createIds(a.length), x: a, y: { b } } }),
  },
  table: {
    create: (host: HTMLElement, columns: object, renderer: ResolvedPlotRenderer) => createTablePlot(host, { ...columns, renderer, spec: { columns: [{ key: 'a' }, { key: 'b' }] } } as never),
    read: (a: Float64Array, b: Float64Array) => ({ columns: { ids: createIds(a.length), values: { a, b } } }),
  },
};
export type Chart = keyof typeof charts;

let first: readonly WeakRef<object>[] = [];

/** Shows many rows, and then only a few others. */
export async function replaceColumns(chart: Chart, renderer: ResolvedPlotRenderer): Promise<void> {
  const { create, read } = charts[chart];
  const plot = await (async () => {
    const values = createValues(200_000);
    const source = read(...values);
    first = [...values, 'buffers' in source ? source.buffers : source.columns].map((value) => new WeakRef(value));
    return create(document.querySelector<HTMLElement>('#host')!, source, renderer);
  })();
  await wait(500);
  (plot as { update(options: object): void }).update(read(...createValues(100)));
  await wait(300);
  Object.assign(window, { plot });
}

export const countKept = (): number => first.filter((value) => value.deref() !== undefined).length;
