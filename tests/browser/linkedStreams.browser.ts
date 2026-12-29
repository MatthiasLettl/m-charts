import {
  createHistogramClientDataView, createHistogramPlot, createHistogramStreamingPlot, createLineClientDataView, createLinePlot, createLineStreamingPlot, createMapClientDataView, createMapPlot,
  createMapStreamingPlot, createParallelClientDataView, createParallelPlot, createParallelPlotBuffers, createParallelStreamingPlot, createPlotLink, createScatterClientDataView, createScatterPlot,
  createScatterStreamingPlot, createTableClientDataView, createTablePlot, createTableStreamingPlot, type HistogramViewport, type ResolvedPlotRenderer,
} from '@matthiaslettl/m-charts/plots';

const WIDTH = 300;
const HEIGHT = 240;
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const range = { max: 100, min: 0 };
const xySpec = { plots: [{ id: 'a', label: 'A', yKey: 'y' }], xLabel: 'X' };
const xyViewport = { x: range, yByPlot: { a: range } };

/** The same rows for six charts. `fields` are the ones that no chart shows by itself. */
function createData(rows: number) {
  let seed = 7;
  const random = () => ((seed = Math.imul(seed, 48_271) >>> 0) / 2 ** 32);
  const [x, y, z, time] = [0, 1, 2, 3].map(() => new Float32Array(rows)) as [Float32Array, Float32Array, Float32Array, Float32Array];
  const kind = new Uint8Array(rows);
  for (let row = 0; row < rows; row += 1) {
    time[row] = row / rows * 100;
    x[row] = random() * 100;
    y[row] = 50 + 40 * Math.sin(x[row]! / 9) * random();
    z[row] = random() * 100;
    // New kinds arrive late.
    kind[row] = random() * (row < rows / 3 ? 3 : 6);
  }
  return { kind, time, x, y, z };
}

type Data = ReturnType<typeof createData>;

const styles = [{ channels: { color: { domain: [0, 100], field: 'z', op: 'continuous', range: ['#3b82f6', '#e11d48'] } }, id: 'all' }] as const;
const ownFilter = [{ id: 'own', predicate: { field: 'kind', op: 'ne', value: 1 } }] as const;
const histogramSpec = {
  mode: 'histogram', parameters: [{ domain: { max: 230, min: 0 }, key: 'z', kind: 'numeric', label: 'Z' }, { key: 'name', kind: 'categorical', label: 'Name' }],
  subplots: [{ id: 'z', label: 'Z', parameterKey: 'z' }, { id: 'name', label: 'Name', parameterKey: 'name' }],
} as const;
const mapSpec = { layers: [{ id: 'a', label: 'A', type: 'point', yKey: 'y' }] } as const;
const tableSpec = { columns: ['x', 'y', 'z'].map((key) => ({ key })) };
const domain = { ...range, span: 100 };
const domainsByAxis = { x: domain, y: domain, z: { max: 230, min: 0, span: 230 } };

/** What each chart needs of the rows from `start` to `end`, and what its view calculates. */
const charts = {
  histogram: {
    read: ({ kind, z }: Data, start: number, end: number) => ({ valuesByParameter: { name: Array.from(kind.subarray(start, end), (value) => `n${value}`), z: z.slice(start, end) } }),
    state: { styles, transformations: [{ factor: 2, id: 'double', input: 'z', offset: 10, op: 'affine', output: 'double' }] },
  },
  line: { read: ({ time, y }: Data, start: number, end: number) => ({ x: time.slice(start, end), y: { y: y.slice(start, end) } }), state: {} },
  // New points of a map can be above the others, which only one color hides.
  map: { read: ({ x, y }: Data, start: number, end: number) => ({ x: x.slice(start, end), y: { y: y.slice(start, end) } }), state: {} },
  parallel: {
    read: ({ x, y, z }: Data, start: number, end: number) => ({ axisOrder: ['x', 'y', 'z'], valuesByAxis: { x: x.slice(start, end), y: y.slice(start, end), z: z.slice(start, end) } }),
    state: { transformations: [{ factor: 2, id: 'double', input: 'z', offset: 10, op: 'affine', output: 'double' }] },
  },
  scatter: { read: ({ x, y }: Data, start: number, end: number) => ({ x: x.slice(start, end), y: { y: y.slice(start, end) } }), state: { filters: ownFilter, styles } },
  table: { read: ({ x, y, z }: Data, start: number, end: number) => ({ values: { x: x.slice(start, end), y: y.slice(start, end), z: z.slice(start, end) } }), state: { filters: ownFilter } },
};
type Name = keyof typeof charts;
const NAMES = Object.keys(charts) as Name[];

function readBatch(data: Data, name: Name, start: number, end: number) {
  const fields = { ...name !== 'histogram' && { z: { kind: 'numeric', values: data.z.slice(start, end) } }, kind: { kind: 'categorical', values: data.kind.slice(start, end) } };
  if (name === 'parallel' || name === 'table') delete (fields as { z?: unknown }).z;
  return { columns: { ids: Array.from({ length: end - start }, (_, row) => String(start + row)), ...charts[name].read(data, start, end) }, fields };
}

function createCells() {
  document.querySelector('#host')!.replaceChildren();
  return Object.fromEntries(NAMES.map((name, index) => {
    const cell = document.createElement('div');
    Object.assign(cell.style, { height: `${HEIGHT}px`, left: `${index % 3 * WIDTH}px`, position: 'absolute', top: `${Math.floor(index / 3) * HEIGHT}px`, width: `${WIDTH}px` });
    document.querySelector('#host')!.append(cell);
    return [name, cell];
  })) as unknown as Record<Name, HTMLElement>;
}

async function readPictures() {
  const { takePicture } = window as unknown as { takePicture(): Promise<string> };
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${await takePicture()}`)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  return Object.fromEntries(NAMES.map((name, index) =>
    [name, context.getImageData(index % 3 * WIDTH, Math.floor(index / 3) * HEIGHT, WIDTH, HEIGHT).data])) as Record<Name, Uint8ClampedArray>;
}

const comparePictures = (left: Uint8ClampedArray, right: Uint8ClampedArray) =>
  left.reduce((count, value, index) => count + Number(Math.abs(value - right[index]!) > 24), 0) / left.length;

/** The options that charts with and without a stream have in common. */
function getOptions(renderer: ResolvedPlotRenderer) {
  return {
    histogram: { renderer }, line: { axisMode: 'xy', mode: 'select', renderer, viewport: xyViewport }, map: { mode: 'select', renderer, viewport: { center: { x: 50, y: 50 }, zoom: 0.8 } },
    parallel: { renderer }, scatter: { axisMode: 'xy', mode: 'select', renderer, viewport: xyViewport }, table: { renderer },
  };
}
const mappings: Partial<Record<Name, object>> = { histogram: { fieldByParameter: { name: 'kind', z: 'double' } }, parallel: { fieldByAxis: { z: 'double' } } };
const specs: Partial<Record<Name, object>> = { histogram: histogramSpec, line: xySpec, map: mapSpec, scatter: xySpec, table: tableSpec };

type Plots = Awaited<ReturnType<typeof createStreams>>;

function createStreams(data: Data, cells: Record<Name, HTMLElement>, renderer: ResolvedPlotRenderer, rows: number, batch: number, isPaused: () => boolean) {
  const stream = (name: Name, index: number) => {
    async function* batches() {
      // No stream has the speed of another one.
      const size = Math.round(batch * (1 + index / 7));
      for (let start = 0; start < rows; start += size) {
        yield readBatch(data, name, start, Math.min(rows, start + size));
        await wait(start === 0 ? 100 + index * 20 : 10 + index * 3);
        while (isPaused()) await wait(5);
      }
    }
    return {
      ...getOptions(renderer)[name], clientView: { state: charts[name].state, ...mappings[name] },
      dataSource: { batches: batches(), expectedCount: rows, ...name === 'parallel' ? { domainsByAxis } : { spec: specs[name] } },
    } as never;
  };
  return Promise.all([
    createHistogramStreamingPlot(cells.histogram, stream('histogram', 0)), createLineStreamingPlot(cells.line, stream('line', 1)), createMapStreamingPlot(cells.map, stream('map', 2)),
    createParallelStreamingPlot(cells.parallel, stream('parallel', 3)), createScatterStreamingPlot(cells.scatter, stream('scatter', 4)), createTableStreamingPlot(cells.table, stream('table', 5)),
  ]);
}

function createComplete(data: Data, cells: Record<Name, HTMLElement>, renderer: ResolvedPlotRenderer, rows: number, viewport: HistogramViewport) {
  const get = (name: Name, createView: (options: never) => unknown) => {
    const { columns, fields } = readBatch(data, name, 0, rows);
    const source = name === 'parallel' ? { buffers: createParallelPlotBuffers(columns as never, { preparedDomainsByAxis: domainsByAxis }) } : { columns, spec: specs[name] };
    const view = createView({ ...source, fields, state: charts[name].state } as never);
    return { ...getOptions(renderer)[name], ...source, clientView: { view, ...mappings[name] }, ...name === 'histogram' && { viewport } } as never;
  };
  return Promise.all([
    createHistogramPlot(cells.histogram, get('histogram', createHistogramClientDataView)), createLinePlot(cells.line, get('line', createLineClientDataView)),
    createMapPlot(cells.map, get('map', createMapClientDataView)), createParallelPlot(cells.parallel, get('parallel', createParallelClientDataView)),
    createScatterPlot(cells.scatter, get('scatter', createScatterClientDataView)), createTablePlot(cells.table, get('table', createTableClientDataView)),
  ]);
}

const BINS = [5, 6, 7, 8, 9, 10];
const KINDS = [0, 2, 4];
/** Adds the bars of some kinds, which are in the order in which the chart has seen them. */
function selectKinds({ commands }: Pick<Plots[0], 'commands'>) {
  const { bins } = commands.getStateSnapshot().aggregation.subplots[1]!;
  const binIndices = [...bins.keys()].filter((bin) => KINDS.includes(Number(bins[bin]!.descriptor.category!.value)));
  commands.selectBins({ binIndices, kind: 'append', subplotId: 'name' });
}

/** Streams linked charts while their selections change, and compares them with linked charts of all rows. */
export async function streamLinked({ batch, renderer, rows }: { batch: number; renderer: ResolvedPlotRenderer; rows: number }) {
  const data = createData(rows);
  let isPaused = false;
  const cells = createCells();
  const streams: Plots = await createStreams(data, cells, renderer, rows, batch, () => isPaused);
  const [histogram, , , parallel, scatter] = streams;
  const link = createPlotLink();
  for (const [index, name] of NAMES.entries()) {
    link.connect(name, streams[index]!);
    await wait(10);
  }
  const counts = () => streams.map(({ streaming }) => streaming.view!.dataset.rowCount);
  const next = async (share: number) => { while (Math.min(...counts()) < rows * share) await wait(4); };
  await next(0.15);
  histogram.commands.selectBins({ binIndices: BINS, subplotId: 'z' });
  // The edges change with the range of the rows, but not those of a selection.
  const bins = histogram.commands.getStateSnapshot().aggregation.subplots[0]!.bins.map(({ descriptor }) => descriptor);
  const [left, right] = [bins[BINS[0]!]!.min, bins[BINS.at(-1)!]!.max];
  await next(0.25);
  parallel.commands.commitBrushIntervals({ z: [{ max: 180, min: 40 }] });
  await next(0.35);
  scatter.commands.selectRectangle({ bounds: { x: { max: 90, min: 5 }, y: { max: 95, min: 10 }, yKey: 'y' }, plotId: 'a' });
  const listed = link.getSelection('scatter')!;
  // New rows are none of these.
  const known = new Set(listed);
  await next(0.45);
  selectKinds(histogram);
  await next(0.55);
  let aheadCount = 0;
  for (let step = 0; step < 20; step += 1) {
    parallel.commands.previewBrushIntervals({ x: [{ max: 60 + step, min: 10 }], z: [{ max: 180, min: 40 }] });
    await wait(10);
    // An application gets the rows that the chart shows, and not those that wait for the other charts.
    aheadCount += Number(parallel.streaming.getBuffers().recordCount !== parallel.streaming.view!.dataset.rowCount);
  }
  parallel.commands.commitBrushIntervals({ x: [{ max: 80, min: 10 }], z: [{ max: 180, min: 40 }] });
  // Without new rows for a moment, all charts have the same.
  await next(0.75);
  isPaused = true;
  await wait(400);
  const isLevel = new Set(counts()).size === 1;
  isPaused = false;
  await Promise.all(streams.map(({ streaming }) => streaming.done));
  await wait(600);
  const { viewport } = histogram.commands.getStateSnapshot();
  const expected: Record<string, (row: number) => boolean> = {
    histogram: (row) => data.z[row]! * 2 + 10 >= left && data.z[row]! * 2 + 10 < right || KINDS.includes(data.kind[row]!),
    parallel: (row) => data.z[row]! * 2 + 10 >= 40 && data.z[row]! * 2 + 10 <= 180 && data.x[row]! >= 10 && data.x[row]! <= 80,
    scatter: (row) => known.has(row),
  };
  const wrong: Record<string, number> = {};
  for (const [id, test] of Object.entries(expected)) {
    const marks = new Uint8Array(rows);
    for (const row of link.getSelection(id)!) marks[row] = 1;
    wrong[id] = marks.reduce((count, mark, row) => count + Number((mark === 1) !== test(row)), 0);
  }
  const selected = link.getSelection('histogram')!;
  const visible = streams.map(({ streaming }) => streaming.view!.evaluate().metrics.activeRowCount);
  const pictures = await readPictures();
  link.dispose();
  for (const plot of streams) plot.dispose();

  const complete = await createComplete(data, createCells(), renderer, rows, viewport);
  const again = createPlotLink();
  for (const [index, name] of NAMES.entries()) again.connect(name, complete[index]!);
  again.setSelection('histogram', selected);
  complete[3].commands.commitBrushIntervals({ x: [{ max: 80, min: 10 }], z: [{ max: 180, min: 40 }] });
  again.setSelection('scatter', listed);
  await wait(800);
  const references = await readPictures();
  const different = Object.fromEntries(NAMES.map((name) => [name, comparePictures(pictures[name], references[name])]));
  const shown = NAMES.map((name) => again.getCount(name));
  again.dispose();
  for (const plot of complete) plot.dispose();
  return { aheadCount, different, isLevel, listed: listed.length, shown, visible, wrong };
}
