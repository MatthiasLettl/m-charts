import {
  createHistogramClientDataView, createHistogramPlot, createHistogramStreamingPlot, createLineClientDataView, createLinePlot, createLineStreamingPlot, createMapClientDataView, createMapPlot, createMapStreamingPlot,
  createParallelClientDataView, createParallelPlot, createParallelPlotBuffers, createParallelStreamingPlot, createScatterClientDataView, createScatterPlot, createScatterStreamingPlot,
  createTableClientDataView, createTablePlot, createTableStreamingPlot,
} from '@matthiaslettl/m-charts/plots';

export const factories = {
  histogram: [createHistogramClientDataView, createHistogramPlot, createHistogramStreamingPlot],
  line: [createLineClientDataView, createLinePlot, createLineStreamingPlot],
  map: [createMapClientDataView, createMapPlot, createMapStreamingPlot],
  parallel: [createParallelClientDataView, createParallelPlot, createParallelStreamingPlot],
  paths: [createMapClientDataView, createMapPlot, createMapStreamingPlot],
  scatter: [createScatterClientDataView, createScatterPlot, createScatterStreamingPlot],
  table: [createTableClientDataView, createTablePlot, createTableStreamingPlot],
};
export type Chart = keyof typeof factories;
type State = NonNullable<Parameters<typeof createScatterClientDataView>[0]['state']>;

const host = document.querySelector<HTMLElement>('#host')!;
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

function createData(rows: number, isSorted: boolean) {
  let seed = 7;
  const random = () => ((seed = Math.imul(seed, 48_271) >>> 0) / 2 ** 32);
  const x = new Float32Array(rows);
  const y = new Float32Array(rows);
  const amount = new Float32Array(rows);
  const kind = new Uint8Array(rows);
  const name: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    x[row] = isSorted ? row / rows * 100 : random() * 100;
    y[row] = 50 + 30 * Math.sin(x[row]! / 9) + random() * 15;
    amount[row] = random() * 100;
    kind[row] = random() * 8;
    name.push(`n${kind[row]! % 3}`);
  }
  const fields = { amount: { kind: 'numeric', values: amount }, kind: { kind: 'categorical', values: kind }, name: { kind: 'categorical', values: name } };
  return { fields, x, y };
}

/** Columns with every kind of value, also one that the stream calculates. */
const TABLE_SPEC = { columns: ['x', 'y', 'name', 'kind', 'double', 'place'].map((key) => ({ key })) };

const between = (field: string, min: number, max: number) => ({ field, max, min, op: 'between' as const });
type Position = 'difference' | 'formula' | 'source';
/** Three filters, formulas, and a look for every single row. Few colors are the same for many rows. */
export const createState = (shift: number, position: Position, hasFewColors: boolean): State => ({
  filters: [
    { id: 'range', predicate: between('amount', 10 + shift, 90) },
    { id: 'names', predicate: { field: 'name', op: 'in', values: ['n0', 'n2'] } },
    { id: 'formula', predicate: { comparison: 'gt', left: { left: { field: 'x', op: 'field' }, op: 'add', right: { field: 'amount', op: 'field' } }, op: 'compare', right: { op: 'literal', value: 40 } } },
  ],
  styles: [
    hasFewColors ? { channels: { color: { field: 'kind', op: 'categorical', values: { 0: '#3b82f6', 1: '#e11d48', 2: '#f59e0b', 3: '#7c3aed', 5: '#0ea5e9', 6: shift === 0 ? '#111827' : '#65a30d' } } }, id: 'all' } : { channels: {
      color: { domain: [20 + shift, 200], field: 'double', op: 'continuous', range: ['#3b82f6', '#e11d48'] },
      opacity: { domain: [0, 100], field: 'amount', op: 'continuous', range: [0.4, 1] },
      shape: { field: 'kind', op: 'categorical', values: { 0: 0, 1: 1, 2: 2, 3: 3 } },
      size: { domain: [0, 200], field: 'double', op: 'continuous', range: [2, 7] },
    }, id: 'all' },
    { channels: { color: { op: 'constant', value: '#16a34a' } }, id: 'some', when: between('kind', 3, 4) },
  ],
  transformations: [
    { factor: 2, id: 'double', input: 'amount', offset: 3, op: 'affine', output: 'double' },
    ...position === 'formula' ? [{ factor: 0.5, id: 'place', input: 'y', offset: 20, op: 'affine', output: 'place' }] : [],
    ...position === 'difference' ? [{ direction: 'backward', id: 'place', input: 'y', op: 'difference', order: 'x', output: 'place' }] : [],
  ],
}) as State;

async function readScreen() {
  const { capture } = window as unknown as { capture(): Promise<string> };
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${await capture()}`)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return new Uint32Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
}

/** Share of the pixels that differ. Points that are drawn on top of others in two steps can be rounded twice. */
export function compare(left: Uint32Array, right: Uint32Array) {
  const isOther = (one: number, other: number) => [0, 8, 16].some((shift) => Math.abs((one >>> shift & 255) - (other >>> shift & 255)) > 4);
  return left.reduce((count, value, index) => count + Number(value !== right[index] && isOther(value, right[index]!)), 0) / left.length;
}

/** Milliseconds as an exact time. */
const toTime = (value: number) => 1_766_000_000_123_456_789n + BigInt(Math.round(value * 1e6));

/** The screen once nothing changes any more. */
export async function readRest() {
  await wait(500);
  for (let last = await readScreen(); ;) {
    await wait(200);
    const next = await readScreen();
    if (next.every((value, index) => value === last[index])) return next;
    last = next;
  }
}

/** Streams rows into a client view, changes it on the way, and compares each result with a complete chart. */
export async function streamView({ batch, brush, chart, comparesOpen = true, hasFewColors = false, hasTimes = false, isSorted = false, keepsStyles = false, mode, position = 'source', renderer, rows, selected = 0, sort, viewport }: {
  sort?: string; viewport?: object;
  batch: number; brush?: { max: number; min: number }; chart: Chart; comparesOpen?: boolean; hasFewColors?: boolean; /** Axes with times and with categories that arrive one after the other. */ hasTimes?: boolean; isSorted?: boolean; keepsStyles?: boolean; mode?: string; position?: Position; renderer: 'webgl2' | 'webgpu'; rows: number; selected?: number;
}) {
  const [createView, createPlot, createStream] = factories[chart] as unknown as [
    typeof createScatterClientDataView, typeof createScatterPlot, typeof createScatterStreamingPlot,
  ];
  const isMap = chart === 'map' || chart === 'paths';
  const { fields, x, y } = createData(rows, isSorted || chart === 'line' || chart === 'paths');
  // The others are columns of the table.
  const shownFields = chart === 'table' ? { amount: fields.amount } : hasTimes ? { ...fields, x: { kind: 'numeric', values: x } } : fields;
  const isHistogram = chart === 'histogram';
  const isParallel = chart === 'parallel';
  const isTable = chart === 'table';
  const spec = isTable ? TABLE_SPEC : isHistogram ? { mode: 'histogram', parameters: ['x', 'y'].map((key) => ({ key, label: key })), subplots: ['x', 'y'].map((key) => ({ id: key, label: key, parameterKey: key })) } : isMap ? { layers: [{ id: 'a', label: 'A', type: chart === 'map' ? 'point' : 'line', yKey: 'y' }] } : chart === 'line' ? { plots: [{ id: 'a', label: 'A', lines: [{ yKey: 'y' }] }], xLabel: 'X' } : { plots: [{ id: 'a', label: 'A', yKey: 'y' }], xLabel: 'X' };
  const range = { max: 105, min: -5 };
  const options = {
    ...sort !== undefined && { sort: [{ columnId: sort, direction: 'descending' }] },
    ...!isMap && !isHistogram && !isParallel && !isTable && { axisMode: 'xy', visualizationMode: mode }, mode: 'pan', renderer, viewport: isTable ? viewport : isHistogram || isParallel ? undefined : isMap ? { center: { x: 50, y: 50 }, zoom: 1.2 } : { x: range, yByPlot: { a: position === 'difference' ? { max: 20, min: -20 } : range } },
    ...brush && { brushIntervals: { x: brush } },
    ...selected > 0 && { selectedSourceIndices: Uint32Array.from({ length: selected }, (_, index) => index * Math.floor(rows / selected)) },
  };
  const mapping = position === 'source' || isTable ? {} : { [isHistogram ? 'fieldByParameter' : isParallel ? 'fieldByAxis' : 'yFieldByKey']: { y: 'place' } };
  const createColumns = (start: number, end: number) => {
    const [ids, ...values] = [Array.from({ length: end - start }, (_, row) => String(start + row)), x.slice(start, end), y.slice(start, end)] as const;
    if (hasTimes) return {
      axes: [{ key: 'time', kind: 'datetime-ns' }, { key: 'group', kind: 'categorical' }], axisOrder: ['time', 'y', 'group'], ids, valuesByAxis: {
        group: Float64Array.from(ids, (_, row) => 10 * Math.min(Number(fields.kind!.values[start + row]), 1 + Math.floor((start + row) / rows * 8))),
        time: BigInt64Array.from(values[0], toTime), y: values[1],
      },
    };
    if (isParallel) return { axisOrder: ['x', 'y', 'kind'], ids, valuesByAxis: { kind: fields.kind!.values.slice(start, end), x: values[0], y: values[1] } };
    if (isTable) return { ids, values: { kind: fields.kind!.values.slice(start, end), name: fields.name!.values.slice(start, end), x: values[0], y: values[1] } };
    return isHistogram ? { ids, valuesByParameter: { x: values[0], y: values[1] } } : { ids, x: values[0], y: { y: values[1] } };
  };
  const domainsByAxis: Record<string, { max: number; min: number; span: number }> = hasTimes ? { group: { max: 7.5, min: -0.5, span: 8 }, time: { max: 105 - x[0]!, min: -5 - x[0]!, span: 110 }, y: { ...range, span: 110 } } : { kind: { max: 7, min: 0, span: 7 }, x: { ...range, span: 110 }, y: { ...range, span: 110 } };
  let open: Uint32Array | undefined;
  let change = () => {};
  async function* batches() {
    for (let start = 0; start < rows; start += batch) {
      const end = Math.min(rows, start + batch);
      if (start >= batch * 4) change();
      yield {
        columns: createColumns(start, end),
        fields: Object.fromEntries(Object.entries(shownFields).map(([key, { kind, values }]) => [key, { kind, values: values.slice(start, end) }])),
      };
      await wait(start === 0 ? 500 : 40);
    }
    await wait(700);
    open = comparesOpen ? await readFinished(pixels) : pixels;
  }
  const errors: string[] = [];
  const first = createState(0, position, hasFewColors);
  const last = hasTimes ? { ...first, filters: [...first.filters!, { id: 'late', predicate: { field: 'time', op: 'gt' as const, value: String(toTime(30)) } }] } : first;
  // A histogram drops its selection when a filter of the view changes.
  const state = { ...createState(5, position, hasFewColors), ...(isHistogram && selected > 0 || hasTimes) && { filters: last.filters }, ...keepsStyles && { styles: last.styles } };
  const columns = createColumns(0, rows);
  const source = isParallel ? { buffers: createParallelPlotBuffers(columns as never, { preparedDomainsByAxis: domainsByAxis }) } : { columns, spec };
  const complete = createView({ ...source, fields: shownFields, state: last } as never);
  const expected = await createPlot(host, { ...options, clientView: { view: complete, ...mapping }, ...source } as never);
  const pixels = await readRest();
  // Styles that a heat map did not show have to be there for the points.
  if (mode !== undefined) expected.update({ visualizationMode: 'points' } as never);
  const expectedPoints = mode === undefined ? pixels : await readRest();
  const expectedCount = complete.evaluate().metrics.activeRowCount;
  expected.dispose();
  // Points of a map that are almost at the same place can change their order.
  const tolerance = chart === 'map' ? 1e-3 : 1e-4;
  /** Looks until the screen shows the same, for as long as a slow computer may need. The last points of a map get their places when a stream pauses. */
  const readFinished = async (all: Uint32Array) => {
    for (const endsAt = performance.now() + 10_000; ; await wait(200)) {
      const shown = await readScreen();
      if (compare(shown, all) < tolerance || performance.now() > endsAt) return shown;
    }
  };

  const streamOptions = { ...options, clientView: { onListenerError: (error: unknown) => errors.push(String(error)), state, ...mapping }, dataSource: { batches: batches(), ...isParallel ? { domainsByAxis } : { spec } }, viewportPolicy: isHistogram ? 'expand' : 'preserve' };
  const plot = await createStream(host, streamOptions as never);
  const { view } = plot.streaming;
  change = () => {
    change = () => {};
    if (state.filters !== last.filters) view!.updateFilter('range', last.filters![0]!);
    view!.updateStyle('all', last.styles![0]!);
  };
  await plot.streaming.done;
  // It must not become wrong either.
  await wait(500);
  const finished = await readFinished(pixels);
  if (mode !== undefined) plot.update({ visualizationMode: 'points' } as never);
  const points = mode === undefined ? finished : await readFinished(expectedPoints);
  const { activeRowCount, rowCount } = view!.evaluate().metrics;
  plot.dispose();
  return {
    active: activeRowCount - expectedCount, colorCount: new Set(pixels).size, errors, finished: compare(finished, pixels), open: compare(open!, pixels),
    points: compare(points, expectedPoints), rowCount, tolerance,
  };
}
