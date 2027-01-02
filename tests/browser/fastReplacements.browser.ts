import { createParallelPlot, createParallelPlotBuffers, createScatterClientDataView, createScatterPlot, createScatterStreamingPlot, type ResolvedPlotRenderer } from '@matthiaslettl/m-charts/plots';

export interface ReplacementOptions {
  readonly chart: 'bubble' | 'heatmap' | 'parallel' | 'points';
  /** How long rows are replaced. */
  readonly durationMs: number;
  /** Time between two replacements. Without it, they come as fast as the page takes them. */
  readonly everyMs?: number;
  readonly renderer: ResolvedPlotRenderer;
  /** Which arrays later rows have again: the ones of X, all of them with other values, also twice in a frame or in a client view, Y behind getters that may compute it each time, or X and Y by turns. */
  readonly reuse?: 'all' | 'computed' | 'getter' | 'turns' | 'twice' | 'view' | 'x';
  readonly rowCount: number;
  /** Something else that happens with every replacement. */
  readonly also?: 'brush' | 'hover' | 'other count' | 'query' | 'resize' | 'select' | 'spec' | 'zoom';
  /** What happens once in between. */
  readonly interruption?: 'dispose' | 'lose device' | 'missing column' | 'wrong rows';
}

/** The graphics memory of all devices of the page. */
const memory = { now: 0, peak: 0 };
/** Takes away the device that a chart got last, as a driver does. */
let loseDevice = () => {};
/** How long the next device takes. */
let delayMs = 0;

function watchDevices(): void {
  const { requestDevice } = GPUAdapter.prototype;
  GPUAdapter.prototype.requestDevice = async function (options) {
    const ms = delayMs;
    delayMs = 0;
    const device = await requestDevice.call(this, options);
    if (ms > 0) await wait(ms);
    const sizes = new Map<object, number>();
    const free = (resource: object) => {
      memory.now -= sizes.get(resource) ?? 0;
      sizes.delete(resource);
    };
    const watch = <T extends GPUBuffer | GPUTexture>(resource: T, size: number): T => {
      const destroy = resource.destroy.bind(resource);
      resource.destroy = () => { free(resource); destroy(); };
      sizes.set(resource, size);
      memory.now += size;
      memory.peak = Math.max(memory.peak, memory.now);
      return resource;
    };
    const { createBuffer, createTexture, destroy } = device;
    device.createBuffer = (descriptor) => watch(createBuffer.call(device, descriptor), descriptor.size);
    device.createTexture = (descriptor) => {
      const texture = createTexture.call(device, descriptor);
      return watch(texture, texture.width * texture.height * 4);
    };
    device.destroy = () => {
      for (const resource of sizes.keys()) free(resource);
      destroy.call(device);
    };
    // A device that a page destroys itself counts as given up, so this one tells of a real loss.
    const lost = new Promise<GPUDeviceLostInfo>((done) => {
      loseDevice = () => {
        device.destroy();
        done({ message: 'test', reason: 'unknown' } as GPUDeviceLostInfo);
      };
    });
    Object.defineProperty(device, 'lost', { value: lost });
    return device;
  };
}
if (globalThis.GPUAdapter) watchDevices();

const BANDS = 16;
const range = { max: 10, min: 0, span: 10 };
const view = { x: range, yByPlot: { b: range } };
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const nextTask = () => new Promise<void>((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); done(); };
  port2.postMessage(0);
});

interface Rows { readonly a: Float32Array; readonly b: Float32Array; readonly rowCount: number }

class ColumnsOfClass {
  readonly #b: Float32Array;
  constructor(readonly ids: readonly string[], readonly x: Float32Array, b: Float32Array, readonly isComputed: boolean) { this.#b = b; }
  get y() {
    const [b, isComputed] = [this.#b, this.isComputed];
    return { get b() { return isComputed ? b.slice() : b; } };
  }
}

/** All rows of a version are in one band, so that a picture tells which version it shows, and whether it has rows of another one. */
function createRows(version: number, rowCount: number, places: Float32Array, known: Rows | undefined, reuse: ReplacementOptions['reuse']): Rows {
  const a = reuse !== undefined && reuse !== 'computed' && reuse !== 'getter' && known ? known.a : places.slice(0, rowCount);
  const b = (reuse === 'all' || reuse === 'computed' || reuse === 'getter' || reuse === 'twice' || reuse === 'view') && known ? known.b : new Float32Array(rowCount);
  const level = (version % BANDS + 0.5) / BANDS * 10;
  for (let row = 0; row < rowCount; row += 1) b[row] = level + (row % 7 - 3) / 40;
  return { a, b, rowCount };
}

interface Plot {
  readonly commands: {
    getLayout(): { plotRects?: readonly { heightCssPx: number; yCssPx: number }[] };
    getStateSnapshot(): { selectedCount?: number; selection?: { selectedCount: number } };
    getAggregation?(): { readonly pointCount: number; readonly subplots: readonly { readonly selectedCounts: Uint32Array }[] } | null;
    hoverAtPoint?(request: object): { readonly aggregate?: { readonly count: number } } | null;
    resolveInspectionAtPoint?(request: object): Promise<unknown>;
    selectRectangle?(request: object): { selectedCount: number } | null;
    selectRectangleAsync?(request: object): Promise<{ selectedCount: number } | null>;
    setHoverSourceIndex?(row: number): object | null;
    setViewport?(viewport: object): void;
  };
  dispose(): void;
  on(event: string, listener: (event: { aggregateCount?: number; phase?: string; populatedCellCount?: number; state?: string }) => void): void;
  update(options: object): void;
}

/** Removes the last chart, and returns how much graphics memory is still in use. */
export let dispose = () => Promise.resolve(0);

let plotArea = { bottom: 0.92, top: 0.04 };
function findPlotArea(plot: Plot, { clientHeight }: HTMLElement): void {
  const [rect] = plot.commands.getLayout().plotRects ?? [];
  if (rect) plotArea = { bottom: (rect.yCssPx + rect.heightCssPx) / clientHeight, top: rect.yCssPx / clientHeight };
}

/** Replaces all rows again and again. The pictures are in the frames of the screen, see `readFrames`. The chart stays until `dispose`. */
export async function replaceFast({ also, chart, durationMs, everyMs = 0, interruption, renderer, reuse, rowCount }: ReplacementOptions) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const isParallel = chart === 'parallel';
  const allIds = Array.from({ length: rowCount }, (_, row) => String(row));
  const toOptions = ({ a, b, rowCount }: Rows): object => {
    const ids = rowCount === allIds.length ? allIds : allIds.slice(0, rowCount);
    return isParallel
      // The middle between the first two axes tells the version.
      ? { buffers: createParallelPlotBuffers({ axisOrder: ['a', 'b', 'c'], ids, valuesByAxis: { a: b, b, c: a } }, { preparedDomainsByAxis: { a: range, b: range, c: range } }) }
      : { columns: reuse === 'computed' || reuse === 'getter' ? new ColumnsOfClass(ids, a, b, reuse === 'computed') : { ids, x: a, y: { b } } };
  };
  const specOf = (label: string) => ({ plots: [{ id: 'b', label, yKey: 'b' }], xLabel: 'A' });
  const places = Float32Array.from({ length: rowCount }, (_, row) => (row * 7919 % rowCount) / rowCount * 10);
  let version = 0;
  let rows = createRows(version, rowCount, places, undefined, undefined);
  const clientView = reuse === 'view' ? createScatterClientDataView({ ...toOptions(rows), fields: {} } as never) : undefined;
  const create = (isParallel ? createParallelPlot : createScatterPlot) as unknown as (host: HTMLElement, options: object) => Promise<Plot>;
  const plot = await create(host, {
    ...toOptions(rows), ...clientView && { clientView: { view: clientView } }, renderer, ...!isParallel && { axisMode: 'xy', mode: 'pan', spec: specOf('B'), viewport: view, visualizationMode: chart },
  });
  let errors = 0;
  plot.on('renderstate', ({ state }) => { errors += Number(state === 'error'); });
  findPlotArea(plot, host);
  await wait(700);
  const memoryBefore = memory.peak;
  const memoryAtRest = memory.now;
  memory.peak = memory.now;
  let wrongQueries = 0;
  const query = async () => {
    const level = (version % BANDS + 0.5) / BANDS * 10;
    const { rowCount } = rows;
    // Heat maps select whole cells.
    const found = await plot.commands.selectRectangleAsync!({ bounds: { x: { max: 10, min: 0 }, y: { max: level + 0.5, min: level - 0.5 } }, plotId: 'b' });
    // Null tells that there is something newer.
    if (found !== null && found.selectedCount !== rowCount) wrongQueries += 1;
  };
  let isInterrupted = interruption === undefined;
  const startedAt = Date.now() / 1000;
  const end = performance.now() + durationMs;
  while (performance.now() < end) {
    if (!isInterrupted && performance.now() > end - durationMs / 2) {
      isInterrupted = true;
      if (interruption === 'dispose') break;
      if (interruption === 'lose device') loseDevice();
      else if (interruption === 'missing column') {
        try { plot.update({ columns: { ids: [], x: rows.a, y: {} } }); } catch { errors += 1; }
      }
      else {
        const { a, b } = createRows(version, 100, places, undefined, undefined);
        try { plot.update({ columns: { ids: [], x: a, y: { b: b.subarray(1) } } }); } catch { errors += 1; }
        await wait(100);
        // Only other rows get another try.
        plot.update({ hoverSourceIndex: 1 });
        await wait(100);
      }
    }
    if (reuse === 'turns') {
      rows = { ...rows, a: rows.a.slice() };
      plot.update(toOptions(rows));
      await nextTask();
    }
    version += 1;
    rows = createRows(version, also === 'other count' && version % 2 ? Math.floor(rowCount * 0.7) : rowCount, places, rows, reuse);
    if (reuse === 'twice') {
      await new Promise(requestAnimationFrame);
      plot.update(toOptions(rows));
    }
    if (clientView) clientView.updateFields({ b: clientView.dataset.fields.b! });
    else plot.update({
      ...toOptions(rows),
      ...also === 'select' && { selectedSourceIndices: Uint32Array.of(version % 50, 100) },
      ...also === 'brush' && { brushIntervals: { b: { max: 5, min: 0 } } },
      ...also === 'spec' && { spec: specOf(`B ${version}`) },
    });
    if (also === 'resize') host.style.width = `${700 + version % 5 * 20}px`;
    if (also === 'zoom') plot.commands.setViewport?.({ ...view, x: { max: 10, min: version % 3 } });
    if (also === 'query') void query();
    if (also === 'hover' && isParallel) void plot.commands.resolveInspectionAtPoint!({ axisPosition: 0.5, maxDistancePx: 6, normalizedValue: 0.4, plotHeightPx: 400, plotWidthPx: 800 });
    await (everyMs > 0 ? wait(everyMs) : nextTask());
  }
  const endedAt = Date.now() / 1000;
  const { peak } = memory;
  if (interruption !== 'dispose') await wait(Math.max(1_500, rowCount / 2_000));
  if (also === 'query') await query();
  const state = plot.commands.getStateSnapshot();
  dispose = async () => {
    plot.dispose();
    host.removeAttribute('style');
    await wait(300);
    return memory.now;
  };
  if (interruption === 'dispose') plot.dispose();
  return {
    endedAt, errors, memory: { atRest: memory.now, atRestBefore: memoryAtRest, ofStart: memoryBefore, peak }, rowCount: rows.rowCount, selectedCount: state.selection?.selectedCount ?? state.selectedCount, startedAt, versions: version, wrongQueries,
  };
}

const host = () => document.querySelector<HTMLElement>('#host')!;
const createColumns = (rowCount: number, level: number) => {
  const { a, b } = createRows(level, rowCount, Float32Array.from({ length: rowCount }, (_, row) => row / rowCount * 10), undefined, undefined);
  return { ids: Array.from({ length: rowCount }, (_, row) => String(row)), x: a, y: { b } };
};
const createScatter = async (columns: object, visualizationMode: string, renderer: ResolvedPlotRenderer = 'webgpu', clientView?: object) => {
  const plot = await createScatterPlot(host(), {
    axisMode: 'xy', columns, mode: 'pan', renderer, spec: { plots: [{ id: 'b', label: 'B', yKey: 'b' }], xLabel: 'A' }, viewport: view, visualizationMode, ...clientView && { clientView: { view: clientView } },
  } as never) as unknown as Plot;
  findPlotArea(plot, host());
  return plot;
};
const createHeatmap = (columns: object) => createScatter(columns, 'heatmap');

/** What a heat map answers before other rows come, while they wait for their picture, and after that. */
export async function askHeatmap() {
  const plot = await createHeatmap(createColumns(5_000, 3));
  await wait(500);
  const middle = 3.5 / BANDS * 10;
  const { heightCssPx, yCssPx } = plot.commands.getLayout().plotRects![0]!;
  const ask = () => {
    const select = (size: number) => plot.commands.selectRectangle!({ bounds: { x: { max: 5 + size, min: 5 - size }, y: { max: middle + size, min: middle - size } }, plotId: 'b' })?.selectedCount;
    return {
      hovered: plot.commands.hoverAtPoint!({ pointerCssX: 400, pointerCssY: yCssPx + heightCssPx * (1 - middle / 10), source: 'shift-hover' })?.aggregate?.count,
      // A few rows are inside of this one, but no middle of a cell.
      narrow: select(0.01), wide: select(1),
    };
  };
  const before = ask();
  plot.update({ columns: createColumns(5_000, 3) });
  const meanwhile = [ask()];
  for (let turn = 0; turn < 8; turn += 1) {
    await nextTask();
    meanwhile.push(ask());
  }
  await wait(500);
  const after = ask();
  plot.dispose();
  return { after, before, meanwhile };
}

/** What the pointer finds while rows wait that are filled again in columns from before the last ones. */
export async function hoverOverRefilled() {
  const plot = await createHeatmap(createColumns(5_000, 1));
  await wait(500);
  const { heightCssPx, yCssPx } = plot.commands.getLayout().plotRects![0]!;
  const ask = (level: number) => plot.commands.hoverAtPoint!({ pointerCssX: 400, pointerCssY: yCssPx + heightCssPx * (1 - (level + 0.5) / BANDS), source: 'shift-hover' })?.aggregate?.count ?? null;
  const columns = createColumns(5_000, 3);
  plot.update({ columns });
  const first = ask(3);
  plot.update({ columns: createColumns(5_000, 5) });
  columns.y.b.set(createColumns(5_000, 9).y.b);
  plot.update({ columns });
  const refilled = [ask(9), ask(3)];
  plot.dispose();
  return { first, refilled };
}

/** Swaps the arrays of X and Y in a client view and fills them again while their picture is in work. Returns how many cells the pictures have then, and before that. */
export async function swapWhileCounting(renderer: ResolvedPlotRenderer) {
  const rowCount = 2_000_000;
  const columns = createColumns(rowCount, 3);
  const places = columns.x.slice();
  const levels = columns.y.b.slice();
  const clientView = createScatterClientDataView({ columns, fields: {}, spec: { plots: [{ id: 'b', label: 'B', yKey: 'b' }], xLabel: 'A' } } as never);
  const plot = await createScatter(columns, 'heatmap', renderer, clientView);
  const cells = new Set<number>();
  plot.on('metrics', ({ phase, populatedCellCount }) => { if (phase === 'render' && populatedCellCount !== undefined) cells.add(populatedCellCount); });
  plot.commands.setViewport!({ ...view, x: { ...range } });
  await wait(700);
  const before = [...cells];
  cells.clear();
  let arrays = [columns.x, columns.y.b];
  const swap = () => {
    arrays = arrays.reverse();
    arrays[0]!.set(places);
    arrays[1]!.set(levels);
    const [x, b] = arrays.map((values) => ({ kind: 'numeric' as const, values: values! }));
    clientView.updateFields({ b: b!, x: x! });
  };
  for (let turn = 0; turn < 6; turn += 1) {
    swap();
    await new Promise(requestAnimationFrame);
    await nextTask();
    swap();
    await wait(300);
  }
  plot.dispose();
  return { before, meanwhile: [...cells] };
}

/** What the pointer finds in rows that wait for the picture of others, also when they are in the same arrays as these. */
export async function hoverOverWaiting(renderer: ResolvedPlotRenderer) {
  const rowCount = 1_500_000;
  const [, next, others, refill] = [1, 3, 5, 9].map((level) => createColumns(rowCount, level));
  const plot = await createScatter(createColumns(rowCount, 1), 'heatmap', renderer);
  await wait(700);
  const { heightCssPx, yCssPx } = plot.commands.getLayout().plotRects![0]!;
  const ask = () => [3, 5, 9].filter((level) => plot.commands.hoverAtPoint!({
    pointerCssX: 400, pointerCssY: yCssPx + heightCssPx * (1 - (level + 0.5) / BANDS), source: 'shift-hover',
  }));
  plot.update({ columns: next });
  await new Promise(requestAnimationFrame);
  await nextTask();
  plot.update({ columns: others });
  const found = [ask()];
  next!.y.b.set(refill!.y.b);
  plot.update({ columns: next });
  found.push(ask());
  await wait(1_000);
  found.push(ask());
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
  return found;
}

/** How many rows a heat map has counted once a device is lost, right after newer rows came, and with the next device. */
export async function countAfterLoss() {
  const columns = createColumns(200_000, 1);
  const plot = await createHeatmap(columns);
  for (let turn = 0; turn < 20; turn += 1) {
    // The same arrays again, so that the chart needs copies.
    plot.update({ columns: { ...columns, y: { ...columns.y } } });
    await nextTask();
  }
  plot.update({ columns: { ...columns, y: { ...columns.y } } });
  loseDevice();
  await nextTask();
  plot.update({ columns: { ...createColumns(100, 2), x: columns.x.subarray(0, 100) } });
  const meanwhile = plot.commands.getAggregation!()?.pointCount ?? null;
  await wait(1_500);
  plot.commands.setViewport!({ ...view, x: { max: 9, min: 1 } });
  await wait(500);
  const after = plot.commands.getAggregation!()?.pointCount ?? null;
  plot.dispose();
  return { after, meanwhile };
}

/** As many other rows after a lost device, which have to be in the next picture. */
export async function replaceAfterLoss(chart: 'bubble' | 'heatmap') {
  const plot = await createScatter(createColumns(20_000, 1), chart);
  await wait(500);
  loseDevice();
  await nextTask();
  plot.update({ columns: createColumns(20_000, 9) });
  await wait(1_200);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
}

/** A listener that fails once, while rows are replaced. Returns whether it did. */
export async function failInListener(chart: ReplacementOptions['chart'], renderer: ResolvedPlotRenderer, rowCount: number, failing: string) {
  const create = (version: number) => chart === 'parallel' ? { buffers: createLines(rowCount, version) } : { columns: createColumns(rowCount, version) };
  const plot = await (chart === 'parallel' ? createLinePlot(createLines(rowCount, 0), renderer) : createScatter(createColumns(rowCount, 0), chart, renderer));
  await wait(500);
  let hasFailed = false;
  let latest = 0;
  plot.on('metrics', ({ phase }) => {
    // No rows come after the last ones to make up for it.
    if (hasFailed || failing === 'buffer-upload' && latest < 9 || chart !== 'parallel' && phase !== failing) return;
    hasFailed = true;
    throw new Error('A listener failed.');
  });
  for (let version = 1; version <= 9; version += 1) {
    latest = version;
    try { plot.update(create(version)); } catch { /* The application hears of it. */ }
    await (version < 6 ? wait(50) : nextTask());
  }
  await wait(700);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
  return hasFailed;
}

/** Remembers the copies that the page makes of some arrays from now on, and how many of them are still in memory. */
function watchCopies(isWatched: (values: ArrayBufferView) => boolean): () => number {
  const copies: WeakRef<object>[] = [];
  const typedArray = Object.getPrototypeOf(Float32Array.prototype) as Float32Array;
  const { slice } = typedArray;
  typedArray.slice = function (this: Float32Array, ...range) {
    const copy = slice.apply(this, range);
    if (isWatched(this)) copies.push(new WeakRef(copy));
    return copy;
  };
  return () => copies.filter((copy) => copy.deref() !== undefined).length;
}

/** Replaces rows in the same arrays until the chart needs copies. Returns how many it made, and a function that counts the ones still in memory. */
export let countCopies = () => 0;
export async function replaceWithCopies(chart: string, renderer: ResolvedPlotRenderer) {
  slowDownWebgl();
  // With WebGL2, only more points take longer than a frame.
  const rowCount = renderer === 'webgl2' && chart === 'points' ? 2_000_000 : 100_000;
  const columns = { ...createColumns(rowCount, 1), color: Uint32Array.from({ length: rowCount }, (_, row) => 0xff00_0000 + row), colorFormat: 'rgba32', size: Float32Array.from({ length: rowCount }, (_, row) => 2 + row % 5), sourceIndex: Uint32Array.from({ length: rowCount }, (_, row) => rowCount - 1 - row) };
  const plot = await createScatter(columns, chart, renderer);
  const selected = Uint32Array.of(5, 7);
  plot.update({ selectedSourceIndices: selected });
  const values = Array.from({ length: 10 }, (_, version) => createRows(version, rowCount, columns.x, undefined, undefined).b);
  await wait(500);
  const memoryOfRows = [columns.x, columns.y.b, columns.color, columns.size, columns.sourceIndex, selected].map(({ buffer }) => buffer);
  countCopies = watchCopies(({ buffer }) => memoryOfRows.includes(buffer as ArrayBuffer));
  // On a busy computer, it can take some tries to replace rows while their picture is in work.
  for (let version = 2; version <= 9 || (countCopies() === 0 && version < 200); version += 1) {
    await new Promise(requestAnimationFrame);
    // The chart has started its picture by then.
    await nextTask();
    for (let turn = 0; turn < 2; turn += 1) {
      columns.y.b.set(values[Math.min(9, version)]!);
      plot.update({ columns: { ...columns, y: { ...columns.y } }, selectedSourceIndices: selected });
    }
  }
  const made = countCopies();
  await wait(1_500);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
  return made;
}

/** Hides a chart while a picture is in work and others may wait, and goes on with the same arrays. Returns how many copies that made. */
export async function refillHidden(waitingCount: number) {
  slowDownWebgl();
  const [first, rows] = [1, 3].map((level) => createColumns(200_000, level));
  const levels = [5, 7, 9].map((level) => createColumns(200_000, level).y.b);
  const plot = await createScatter(first!, 'bubble', 'webgl2');
  await wait(700);
  plot.update({ columns: rows });
  await new Promise(requestAnimationFrame);
  await nextTask();
  const memoryOfRows = [rows!.x, rows!.y.b].map(({ buffer }) => buffer);
  const count = watchCopies(({ buffer }) => memoryOfRows.includes(buffer as ArrayBuffer));
  const refill = (level: Float32Array) => {
    rows!.y.b.set(level);
    plot.update({ columns: { ...rows!, y: { ...rows!.y } } });
  };
  for (let turn = 0; turn < waitingCount; turn += 1) refill(levels[turn]!);
  const before = count();
  // A frame would come before the size.
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  refill(levels[0]!);
  host().style.display = 'none';
  await wait(200);
  for (const level of levels) {
    refill(level);
    await wait(20);
  }
  const copies = count() - before;
  Reflect.deleteProperty(document, 'hidden');
  host().style.display = '';
  await wait(1_000);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
  return copies;
}

/** Fills the rows again whose picture is in work, and gives them to the chart after others that wait. Getters can also bring other arrays each time. */
export async function returnToRows(renderer: ResolvedPlotRenderer, hasGetters: boolean) {
  slowDownWebgl();
  const [first, filled, others, refill] = [1, 3, 5, 9].map((level) => createColumns(200_000, level));
  const rows = hasGetters ? { get x() { return filled!.x.slice(); }, y: { get b() { return filled!.y.b.slice(); } } } : filled!;
  const plot = await createScatter(first!, 'bubble', renderer);
  await wait(700);
  plot.update({ columns: rows });
  await new Promise(requestAnimationFrame);
  await nextTask();
  plot.update({ columns: others });
  filled!.y.b.set(refill!.y.b);
  plot.update({ columns: rows });
  await wait(1_000);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
}

/** Brings columns from a class, with an array that was filled again, while others wait for the picture of the rows before. */
export async function replaceWithClass() {
  slowDownWebgl();
  const [first, filled, others, latest] = [1, 3, 5, 9].map((level) => createColumns(200_000, level));
  const plot = await createScatter(first!, 'bubble', 'webgl2');
  await wait(700);
  plot.update({ columns: filled! });
  await new Promise(requestAnimationFrame);
  await nextTask();
  plot.update({ columns: { ...filled! } });
  await new Promise(requestAnimationFrame);
  await nextTask();
  plot.update({ columns: others });
  plot.update({ columns: new ColumnsOfClass(filled!.ids, filled!.x, latest!.y.b, false) });
  await wait(1_000);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
}

/** Which of two cells has the selected row `taskCount` tasks after the rows came, before and after the array of the selection is filled again. */
export async function refillSelection(taskCount: number, changes: 'selection' | 'spec') {
  const plot = await createHeatmap(createColumns(5_000, 1));
  await wait(500);
  const selected = Uint32Array.of(0);
  const ask = () => {
    plot.commands.hoverAtPoint!({ pointerCssX: 400, pointerCssY: 200, source: 'shift-hover' });
    const { selectedCounts } = plot.commands.getAggregation!()!.subplots[0]!;
    return selectedCounts.findIndex((count) => count > 0) > selectedCounts.length / 2;
  };
  const spec = { plots: [{ id: 'b', label: 'B', yKey: 'b' }], xLabel: 'A' };
  plot.update({ columns: { ids: ['a', 'b'], x: Float32Array.of(2, 8), y: { b: Float32Array.of(2, 8), c: Float32Array.of(8, 2) } }, selectedSourceIndices: selected, spec });
  for (let task = 0; task < taskCount; task += 1) await nextTask();
  const isUpper = [ask()];
  if (changes === 'spec') {
    plot.update({ spec: { ...spec, plots: [...spec.plots] } });
    spec.plots[0]!.yKey = 'c';
    plot.update({ spec });
  } else {
    plot.update({ selectedSourceIndices: Uint32Array.of(0, 1) });
    selected[0] = 1;
    plot.update({ selectedSourceIndices: selected });
  }
  isUpper.push(ask());
  plot.dispose();
  return isUpper;
}

/** Which of two cells that wait for their picture has the selected row, before and after the same array has another one. */
export async function refillWaitingSelection() {
  const rows = [1, 3].map((level) => createColumns(5_000_000, level));
  const plot = await createScatter(rows[0]!, 'heatmap', 'webgl2');
  await wait(1_000);
  const selected = Uint32Array.of(0);
  const ask = () => {
    plot.commands.hoverAtPoint!({ pointerCssX: 400, pointerCssY: 200, source: 'shift-hover' });
    const { selectedCounts } = plot.commands.getAggregation!()!.subplots[0]!;
    return selectedCounts.findIndex((count) => count > 0) > selectedCounts.length / 2;
  };
  plot.update({ columns: rows[1], selectedSourceIndices: selected });
  await new Promise(requestAnimationFrame);
  await nextTask();
  plot.update({ columns: { ids: ['a', 'b'], x: Float32Array.of(2, 8), y: { b: Float32Array.of(2, 8) } } });
  const isWaiting = plot.commands.getAggregation!() === null;
  const before = ask();
  selected[0] = 1;
  plot.update({ selectedSourceIndices: selected });
  const after = ask();
  await wait(1_000);
  const shown = ask();
  plot.dispose();
  return { after, before, isWaiting, shown };
}

/** Selects other rows in the same array while a picture is in work, between two updates that change the plots and take that back. Returns whether the bubble of the new rows is selected, and whether it is another one. */
export async function returnToSelection(renderer: ResolvedPlotRenderer) {
  slowDownWebgl();
  const [first, rows] = [1, 3].map((level) => createColumns(200_000, level));
  const plot = await createScatter(first!, 'bubble', renderer);
  await wait(700);
  const specs = ['B', 'C'].map((label) => ({ plots: [{ id: 'b', label, yKey: 'b' }], xLabel: 'A' }));
  const selected = Uint32Array.of(0);
  const findSelected = () => {
    const { centerX, selectedCounts } = plot.commands.getAggregation!()!.subplots[0]! as unknown as { centerX: Float64Array; selectedCounts: Uint32Array };
    return centerX[selectedCounts.findIndex((count) => count > 0)];
  };
  plot.update({ columns: rows, selectedSourceIndices: selected, spec: specs[0] });
  await new Promise(requestAnimationFrame);
  await nextTask();
  plot.update({ selectedSourceIndices: Uint32Array.of(5), spec: specs[1] });
  selected[0] = 199_999;
  plot.update({ selectedSourceIndices: selected, spec: specs[0] });
  await wait(1_000);
  const shown = findSelected();
  plot.update({ selectedSourceIndices: Uint32Array.of(199_999) });
  await wait(500);
  const expected = findSelected();
  plot.update({ selectedSourceIndices: Uint32Array.of(0) });
  await wait(500);
  const before = findSelected();
  plot.dispose();
  return { isOther: before !== expected, isRight: shown === expected };
}

/** Fills a selection again after `taskCount` tasks of a picture with it, and gives it back with other rows, also after another one. Returns where the selected rows of all counts were. */
export async function refillSelectionInWork(taskCount: number, hasOther: boolean) {
  slowDownWebgl();
  const half = 1_500_000;
  const sourceIndex = Uint32Array.from({ length: half * 2 }, (_, row) => row < half ? row : 1_000_000_000 + row * 3);
  const create = () => {
    const x = Float32Array.from({ length: half * 2 }, (_, row) => row % 1_000 / 100);
    return { ids: [], sourceIndex: sourceIndex.slice(), x, y: { b: Float32Array.from(x, (_, row) => row < half ? 2 : 8) } };
  };
  const plot = await createScatter(createColumns(5_000, 1), 'bubble', 'webgl2');
  await wait(500);
  const selected = sourceIndex.slice(0, half);
  const [first, other, last] = [create(), create(), create()];
  const found = new Set<string>();
  const look = () => {
    const subplot = plot.commands.getAggregation!()?.subplots[0] as unknown as { centerY: Float64Array; selectedCounts: Uint32Array } | undefined;
    const counts = [0, 0];
    subplot?.selectedCounts.forEach((count, mark) => { counts[subplot.centerY[mark]! > 5 ? 1 : 0]! += count; });
    if (counts.some((count) => count > 0)) found.add(counts.join());
  };
  plot.update({ columns: first, selectedSourceIndices: selected });
  await new Promise(requestAnimationFrame);
  for (let task = 0; task < taskCount; task += 1) await nextTask();
  if (hasOther) plot.update({ columns: other, selectedSourceIndices: Uint32Array.of(5) });
  selected.set(sourceIndex.subarray(half));
  plot.update({ columns: last, selectedSourceIndices: selected });
  for (const end = performance.now() + 1_200; performance.now() < end; await nextTask()) look();
  plot.dispose();
  return [...found];
}

/** Hovers while other plots wait for their picture, and after these have come back with another column. Returns the column of the counts both times. */
export async function returnToPlots(renderer: ResolvedPlotRenderer) {
  slowDownWebgl();
  const [first, rows] = [1, 3].map((level) => createColumns(1_500_000, level));
  const plot = await createScatter(first!, 'heatmap', renderer);
  await wait(700);
  const columns = { ...rows!, y: { ...rows!.y, c: first!.y.b } };
  plot.update({ columns });
  await new Promise(requestAnimationFrame);
  await nextTask();
  const spec = { plots: [{ id: 'b', label: 'B', yKey: 'b' }], xLabel: 'A' };
  const ask = () => {
    plot.commands.hoverAtPoint!({ pointerCssX: 400, pointerCssY: 200, source: 'shift-hover' });
    return (plot.commands.getAggregation!()!.subplots[0]! as unknown as { yKey: string }).yKey;
  };
  plot.update({ spec });
  const before = ask();
  plot.update({ spec: { ...spec, plots: [...spec.plots] } });
  spec.plots[0]!.yKey = 'c';
  plot.update({ spec });
  const after = ask();
  await wait(1_000);
  const shown = ask();
  plot.dispose();
  return [before, after, shown];
}

/** Streams rows whose positions depend on the ones after them, so that every batch replaces all of them. */
export async function streamDifferences(renderer: ResolvedPlotRenderer) {
  slowDownWebgl();
  const [batch, batchCount] = [20_000, 40];
  const { x } = createColumns(batch * batchCount, 0);
  const copies = watchCopies((values) => values instanceof Float32Array);
  async function* batches() {
    for (let start = 0; start < x.length; start += batch) {
      const part = x.subarray(start, start + batch);
      yield { columns: { ids: Array.from(part, (_, row) => String(start + row)), x: part, y: { b: part } } };
      await wait(20);
    }
  }
  const plot = await createScatterStreamingPlot(host(), {
    axisMode: 'xy', clientView: { state: { transformations: [{ direction: 'forward', id: 'place', input: 'b', op: 'difference', order: 'x', output: 'place' }] }, yFieldByKey: { b: 'place' } },
    dataSource: { batches: batches(), spec: { plots: [{ id: 'b', label: 'B', yKey: 'b' }], xLabel: 'A' } }, renderer, viewport: { x: range, yByPlot: { b: { max: 1e-3, min: -1e-3 } } }, viewportPolicy: 'preserve', visualizationMode: 'bubble',
  } as never) as unknown as Plot & { streaming: { done: Promise<unknown> } };
  let pictures = 0;
  plot.on('metrics', ({ phase }) => { pictures += Number(phase === 'render'); });
  await plot.streaming.done;
  const during = pictures;
  await wait(1_000);
  const pointCount = plot.commands.getAggregation!()?.pointCount;
  plot.dispose();
  return { copies: copies(), during, pointCount };
}

/** A listener that removes the chart once newer rows are on the GPU, and fails. Returns how many frames the chart wants after that. */
export async function disposeInListener(renderer: ResolvedPlotRenderer) {
  const plot = await createScatter(createColumns(200_000, 1), 'bubble', renderer);
  await wait(500);
  let [frames, isDisposed, isReplacing] = [0, false, false];
  const { requestAnimationFrame: request } = window;
  plot.on('metrics', ({ phase }) => {
    if (isDisposed || isReplacing || phase !== 'buffer-upload') return;
    isDisposed = true;
    plot.dispose();
    window.requestAnimationFrame = (callback) => { frames += 1; return request.call(window, callback); };
    throw new Error('A listener failed.');
  });
  for (let version = 2; !isDisposed && version < 100; version += 1) {
    isReplacing = true;
    plot.update({ columns: createColumns(200_000, version) });
    isReplacing = false;
    await nextTask();
  }
  await wait(300);
  return { frames, isDisposed };
}

/** Lets the graphics card seem to take a while for everything, so that pictures come in parts. */
function slowDownWebgl(): void {
  const { fenceSync, getSyncParameter } = WebGL2RenderingContext.prototype;
  const starts = new WeakMap<WebGLSync, number>();
  WebGL2RenderingContext.prototype.fenceSync = function (...given) {
    const sync = fenceSync.apply(this, given);
    if (sync) starts.set(sync, performance.now());
    return sync;
  };
  WebGL2RenderingContext.prototype.getSyncParameter = function (sync, name) {
    return performance.now() - (starts.get(sync) ?? 0) < 40 ? this.UNSIGNALED : getSyncParameter.call(this, sync, name) as unknown;
  };
}

/** Switches from bubbles to points while the picture of other rows is in work, at several moments of it. Returns how many of the rows after that got no picture. */
export async function switchToPoints(renderer: ResolvedPlotRenderer) {
  slowDownWebgl();
  const rows = [1, 5, 9].map((level) => createColumns(200_000, level));
  const plot = await createScatter(rows[0]!, 'bubble', renderer);
  let pictures = 0;
  plot.on('metrics', ({ phase }) => { pictures += Number(phase === 'render'); });
  let missing = 0;
  for (const ms of [20, 35, 50, 65, 80, 95]) {
    plot.update({ visualizationMode: 'bubble' });
    await wait(250);
    plot.update({ columns: { ...rows[1]! } });
    await wait(ms);
    plot.update({ viewport: { ...view, x: { ...range, max: 9 } } });
    await wait(ms % 30 + 20);
    plot.update({ visualizationMode: 'points', viewport: view });
    await wait(5);
    plot.update({ columns: { ...rows[2]! } });
    pictures = 0;
    await wait(1_500);
    missing += Number(pictures === 0);
  }
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
  return missing;
}

/** How many pictures of bubbles without all counts come when many rows replace others. */
export async function countBubblePreviews() {
  const plot = await createScatter(createColumns(1_000_000, 1), 'bubble');
  await wait(1_000);
  let pictures = 0;
  let previews = 0;
  plot.on('metrics', ({ aggregateCount, phase }) => {
    if (phase !== 'render') return;
    pictures += 1;
    previews += Number(aggregateCount === undefined);
  });
  plot.update({ columns: createColumns(1_000_000, 2) });
  await wait(1_500);
  plot.dispose();
  return { pictures, previews };
}

const createLines = (rowCount: number, version: number, activeMask?: Uint32Array) => {
  const { b } = createRows(version, rowCount, new Float32Array(rowCount), undefined, undefined);
  const buffers = createParallelPlotBuffers(
    { axisOrder: ['a', 'b'], ids: Array.from({ length: rowCount }, (_, row) => String(row)), valuesByAxis: { a: b, b: b.slice() } },
    { preparedDomainsByAxis: { a: range, b: range } });
  return activeMask ? { ...buffers, activeMask } : buffers;
};
const createLinePlot = (buffers: object, renderer: ResolvedPlotRenderer = 'webgpu') => createParallelPlot(host(), { buffers, renderer } as never) as unknown as Promise<Plot>;

/** Other rows with a brush, and a filter with every second row for them before they have a picture. Returns once the chart had the time to show them. */
export async function filterWhileSelecting(rowCount: number) {
  const plot = await createLinePlot(createLines(rowCount, 1));
  const ready: string[] = [];
  plot.on('renderstate', ({ state }) => { ready.push(state!); });
  await wait(500);
  const next = createLines(rowCount, 9, new Uint32Array(rowCount / 32).fill(0xffffffff));
  const brushIntervals = { b: { max: 10, min: 5 } };
  plot.update({ brushIntervals, buffers: next });
  plot.update({ buffers: { ...next, activeMask: new Uint32Array(rowCount / 32).fill(0x55555555) } });
  await wait(1_500);
  const state = plot.commands.getStateSnapshot();
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
  return { last: ready.at(-1), selectedCount: state.selection?.selectedCount };
}

/** A lookup that other rows overtake. */
export async function inspectReplacedRows() {
  const plot = await createLinePlot(createLines(300_000, 1));
  await wait(700);
  const request = { axisPosition: 0.5, maxDistancePx: 6, normalizedValue: 1.5 / BANDS, plotHeightPx: 400, plotWidthPx: 800 };
  const before = await plot.commands.resolveInspectionAtPoint!(request);
  const overtaken = plot.commands.resolveInspectionAtPoint!(request);
  plot.update({ buffers: createLines(300_000, 1) });
  const result = { before: before !== null, overtaken: await overtaken };
  plot.dispose();
  return result;
}

/** Lookups and hovered rows before the first picture of other rows, which a filter hides then. */
export async function askBeforePicture() {
  const plot = await createLinePlot(createLines(50_000, 1));
  await wait(700);
  const next = createLines(50_016, 1, new Uint32Array(1_563).fill(0xffffffff));
  const ask = () => plot.commands.resolveInspectionAtPoint!({ axisPosition: 0.5, maxDistancePx: 6, normalizedValue: 1.5 / BANDS, plotHeightPx: 400, plotWidthPx: 800 });
  plot.update({ buffers: next });
  const hovered = plot.commands.setHoverSourceIndex!(5);
  const pending = ask();
  plot.update({ buffers: { ...next, activeMask: new Uint32Array(1_563) } });
  const found = [await pending, await ask()];
  await wait(700);
  const result = { found, hovered, hoveredLater: plot.commands.setHoverSourceIndex!(6) !== null };
  plot.dispose();
  return result;
}

/** Other rows, whose device comes before the one that the rows before them still wait for. */
export async function overtakeDevice() {
  const plot = await createLinePlot(createLines(5_000, 1));
  await wait(500);
  delayMs = 300;
  loseDevice();
  await nextTask();
  plot.update({ buffers: createLines(5_000, 5) });
  await wait(700);
  plot.update({ buffers: createLines(5_000, 9) });
  await wait(500);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
}

/** A chart whose host has no size until its rows were replaced. */
export async function startHidden() {
  host().style.display = 'none';
  const plot = await createLinePlot(createLines(1_000, 1));
  plot.update({ buffers: createLines(1_000, 2) });
  await wait(500);
  const sizes = [...host().querySelectorAll('canvas')].map(({ height, width }) => Math.min(height, width));
  host().style.display = '';
  await wait(700);
  dispose = async () => { plot.dispose(); return wait(300).then(() => memory.now); };
  return { smallest: Math.min(...sizes) };
}

/** The bands with rows in each frame of the screen. */
export async function readFrames(frames: readonly string[]): Promise<number[][]> {
  const width = 40;
  const context = new OffscreenCanvas(width, 400).getContext('2d', { willReadFrequently: true })!;
  const found: number[][] = [];
  for (const frame of frames) {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${frame}`)).blob());
    // This part of the chart has neither axes nor borders.
    context.drawImage(bitmap, 150, 0, 200, 400, 0, 0, width, 400);
    const { data } = context.getImageData(0, 0, width, 400);
    found.push(Array.from({ length: BANDS }, (_, band) => band).filter((band) => {
      const middle = Math.round((plotArea.top + (1 - (band + 0.5) / BANDS) * (plotArea.bottom - plotArea.top)) * 400);
      let marks = 0;
      for (let at = (middle - 3) * width; at < (middle + 4) * width; at += 1) marks += Number(Math.min(data[at * 4]!, data[at * 4 + 1]!, data[at * 4 + 2]!) < 190);
      return marks >= width / 2;
    }));
  }
  return found;
}
