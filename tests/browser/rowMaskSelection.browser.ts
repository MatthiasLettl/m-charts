import {
  createHistogramClientDataView, createHistogramPlot, createHistogramStreamingPlot, createLineClientDataView, createLinePlot, createLineStreamingPlot,
  createMapClientDataView, createMapPlot, createMapStreamingPlot, createParallelClientDataView, createParallelPlot, createParallelPlotBuffers,
  createParallelStreamingPlot, createRowMask, createScatterClientDataView, createScatterPlot, createScatterStreamingPlot, createTableClientDataView,
  createTablePlot, createTableStreamingPlot, getSelectedRowMask, selectRowMask,
} from '@matthiaslettl/m-charts';

const factories = {
  histogram: [createHistogramClientDataView, createHistogramPlot, createHistogramStreamingPlot],
  line: [createLineClientDataView, createLinePlot, createLineStreamingPlot],
  map: [createMapClientDataView, createMapPlot, createMapStreamingPlot],
  parallel: [createParallelClientDataView, createParallelPlot, createParallelStreamingPlot],
  scatter: [createScatterClientDataView, createScatterPlot, createScatterStreamingPlot],
  table: [createTableClientDataView, createTablePlot, createTableStreamingPlot],
};
type Chart = keyof typeof factories;
export type Rows = 'filtered' | 'other source rows' | 'plain' | 'streamed';
interface Selected { readonly sourceIndices: Uint32Array }
/** What the test needs of every chart. */
interface Plot {
  readonly commands: {
    commitBrushIntervals(intervals: object): void;
    getStateSnapshot(): { selectedSourceIndices: Uint32Array };
    selectAll(): void;
    selectBins(request: object): void;
    selectRectangle(request: object): void;
  };
  readonly streaming?: { readonly done: Promise<unknown> };
  dispose(): void;
  on(name: 'selectionchange', listener: (event: Selected) => void): void;
  update(options: { readonly selectedSourceIndices?: Uint32Array; readonly theme?: object }): void;
  waitForGpuIdle?(): Promise<void>;
}

const HEIGHT = 300;
/** The header of a table is text of the page, which looks different at another place. */
const HEADER = 40;
const range = { max: 105, min: -5 };
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

async function readScreen() {
  const { capture } = window as unknown as { capture(): Promise<string> };
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${await capture()}`)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const read = (top: number) => new Uint32Array(context.getImageData(0, top + HEADER, bitmap.width, HEIGHT - HEADER).data.buffer);
  return [read(0), read(HEIGHT)] as const;
}

/** Selects the same rows as a list and as a mask, and compares the pictures, the states and the events of both charts. */
export async function compareSelections({ chart, renderer, rows: kind, rowCount }: { chart: Chart; renderer: 'webgl2' | 'webgpu'; rowCount: number; rows: Rows }) {
  const [createView, createPlot, createStream] = factories[chart] as unknown as [
    (options: object) => object, (host: HTMLElement, options: object) => Promise<Plot>, (host: HTMLElement, options: object) => Promise<Plot>,
  ];
  let seed = 7;
  const random = () => ((seed = Math.imul(seed, 48_271) >>> 0) / 2 ** 32);
  const x = Float32Array.from({ length: rowCount }, (_, row) => chart === 'line' ? row / rowCount * 100 : random() * 100);
  const y = Float32Array.from(x, (value) => 50 + 30 * Math.sin(value / 9) + random() * 15);
  const amount = Float32Array.from(x, () => random() * 100);
  const isStream = kind === 'streamed';
  const [isHistogram, isParallel, isTable] = [chart === 'histogram', chart === 'parallel', chart === 'table'];
  // Source rows in another order.
  const sourceIndex = kind === 'other source rows' && !isParallel ? Uint32Array.from(x, (_, row) => rowCount - 1 - row) : undefined;
  const createColumns = (start: number, end: number) => {
    const ids = Array.from({ length: end - start }, (_, row) => String(start + row));
    const [ownX, ownY] = [x.slice(start, end), y.slice(start, end)];
    if (isParallel) return { axisOrder: ['x', 'y'], ids, valuesByAxis: { x: ownX, y: ownY } };
    return {
      ids, ...(sourceIndex && { sourceIndex }),
      ...(isTable ? { values: { x: ownX, y: ownY } } : isHistogram ? { valuesByParameter: { x: ownX, y: ownY } } : { x: ownX, y: { y: ownY } }),
    };
  };
  const spec = isTable ? { columns: [{ key: 'x' }, { key: 'y' }] }
    : isHistogram ? { mode: 'histogram', parameters: ['x', 'y'].map((key) => ({ domain: range, key, kind: 'numeric', label: key })), subplots: ['x', 'y'].map((key) => ({ id: key, label: key, parameterKey: key })) }
    : chart === 'map' ? { layers: [{ id: 'a', label: 'A', type: 'point', yKey: 'y' }] }
    : chart === 'line' ? { plots: [{ id: 'a', label: 'A', lines: [{ yKey: 'y' }] }], xLabel: 'X' } : { plots: [{ id: 'a', label: 'A', yKey: 'y' }], xLabel: 'X' };
  const base = {
    renderer,
    ...(!isHistogram && !isParallel && !isTable && { viewport: chart === 'map' ? { center: { x: 50, y: 50 }, zoom: 1.2 } : { x: range, yByPlot: { a: range } } }),
    ...((chart === 'scatter' || chart === 'line') && { axisMode: 'xy' }),
    ...(isTable && { viewport: { rowHeight: 0 } }),
  };
  const domainsByAxis = { x: { ...range, span: 110 }, y: { ...range, span: 110 } };
  const firstCount = Math.floor(rowCount / 3);
  const streams: (() => void)[] = [];
  const create = (index: number): Promise<Plot> => {
    const host = document.createElement('div');
    Object.assign(host.style, { height: `${HEIGHT}px`, left: '0', position: 'absolute', top: `${index * HEIGHT}px`, width: '800px' });
    document.querySelector('#host')!.append(host);
    if (isStream) {
      const goesOn = new Promise<void>((done) => { streams.push(done); });
      const batches = async function* () {
        yield { columns: createColumns(0, firstCount) };
        await goesOn;
        yield { columns: createColumns(firstCount, rowCount) };
      };
      return createStream(host, { ...base, dataSource: { batches: batches(), ...(isParallel ? { domainsByAxis } : { spec }) }, viewportPolicy: 'preserve' });
    }
    const columns = createColumns(0, rowCount);
    const source = isParallel ? { buffers: createParallelPlotBuffers(columns as never, { preparedDomainsByAxis: domainsByAxis }) } : { columns, spec };
    const view = kind === 'plain' ? {} : { clientView: { view: createView({
      ...source, fields: { amount: { kind: 'numeric', values: amount } },
      state: { filters: [{ id: 'own', predicate: { field: 'amount', op: 'lt', value: 60 } }], styles: [], transformations: [] },
    }) } };
    return createPlot(host, { ...base, ...source, ...view });
  };
  const plots = [await create(0), await create(1)] as const;
  const [listed, masked] = plots;
  const events: Selected[] = [];
  masked.on('selectionchange', (event) => events.push(event));
  const settle = async () => {
    await wait(350);
    for (const plot of plots) await plot.waitForGpuIdle?.();
  };
  const result = { different: [] as number[], events: 0, lists: 0, marked: 0 };
  const compare = async (expected: Uint32Array) => {
    await settle();
    const [top, bottom] = await readScreen();
    // Colors that lie on top of each other can be rounded in another way at another place.
    const isOther = (one: number, other: number) => [0, 8, 16].some((shift) => Math.abs((one >>> shift & 255) - (other >>> shift & 255)) > 2);
    result.different.push(top.reduce((count, value, index) => count + Number(value !== bottom[index] && isOther(value, bottom[index]!)), 0));
    const [one, other] = plots.map((plot) => [...plot.commands.getStateSnapshot().selectedSourceIndices].sort((left, right) => left - right));
    if (one!.length !== other!.length || one!.some((row, index) => row !== other![index]) || one!.length !== expected.length) result.lists += 1;
    return top;
  };
  await settle();
  const shownCount = isStream ? firstCount : rowCount;
  const list = (test: (row: number) => boolean) => Uint32Array.from(Array.from({ length: shownCount }, (_, row) => row).filter(test));
  const [plain] = await readScreen();
  const selections = [list((row) => x[row]! < 60), list((row) => row % 50 === 3), list(() => true), new Uint32Array(0), list((row) => y[row]! > 50)];
  for (const rows of selections) {
    const mask = createRowMask(rows, shownCount);
    listed.update({ selectedSourceIndices: rows });
    const option = selectRowMask(mask, shownCount);
    // What the application does with its mask afterwards changes nothing.
    mask.fill(0);
    masked.update(option);
    const shown = await compare(rows);
    if (rows.length > 0 && shown.some((value, index) => value !== plain[index])) result.marked += 1;
  }
  const last = selections.at(-1)!;
  // Another look must not lose the rows, and new rows of a stream are not selected.
  for (const [index, plot] of plots.entries()) {
    if (isStream) {
      streams[index]!();
      await plot.streaming!.done;
    } else plot.update({ theme: undefined });
  }
  await compare(last);
  events.length = 0;
  const { commands } = masked;
  if (isTable) commands.selectAll();
  else if (isParallel) commands.commitBrushIntervals({ x: { max: 40, min: 20 } });
  else if (isHistogram) commands.selectBins({ binIndices: [1, 2, 3], subplotId: 'x' });
  else commands.selectRectangle({ bounds: { x: { max: 40, min: 20 }, y: { max: 90, min: 30 }, yKey: 'y' }, plotId: 'a' });
  await settle();
  const event = events.at(-1)!;
  const mask = getSelectedRowMask(event, rowCount);
  const expected = createRowMask(event.sourceIndices, rowCount);
  if (event.sourceIndices.length > 0 && mask !== getSelectedRowMask(event, rowCount) && mask.every((word, index) => word === expected[index])) result.events += 1;
  for (const plot of plots) plot.dispose();
  document.querySelector('#host')!.replaceChildren();
  return result;
}
