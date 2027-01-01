import { createParallelPlot, createParallelPlotBuffers, createScatterPlot, type ResolvedPlotRenderer } from '@matthiaslettl/m-charts/plots';

export interface ReplacementOptions {
  readonly chart: 'bubble' | 'heatmap' | 'parallel' | 'points';
  /** How long rows are replaced. */
  readonly durationMs: number;
  /** Time between two replacements. Without it, they come as fast as the page takes them. */
  readonly everyMs?: number;
  readonly renderer: ResolvedPlotRenderer;
  /** Which arrays later rows have again: the ones of X, or all of them with other values. */
  readonly reuse?: 'all' | 'x';
  readonly rowCount: number;
  /** Something else that happens with every replacement. */
  readonly also?: 'brush' | 'hover' | 'other count' | 'query' | 'resize' | 'select' | 'spec' | 'zoom';
  /** What happens once in between. */
  readonly interruption?: 'dispose' | 'lose device' | 'wrong rows';
}

/** The graphics memory of all devices of the page. */
const memory = { now: 0, peak: 0 };
/** Takes away the device that a chart got last, as a driver does. */
let loseDevice = () => {};

function watchDevices(): void {
  const { requestDevice } = GPUAdapter.prototype;
  GPUAdapter.prototype.requestDevice = async function (options) {
    const device = await requestDevice.call(this, options);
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

/** All rows of a version are in one band, so that a picture tells which version it shows, and whether it has rows of another one. */
function createRows(version: number, rowCount: number, places: Float32Array, known: Rows | undefined, reuse: ReplacementOptions['reuse']): Rows {
  const a = reuse !== undefined && known ? known.a : places.slice(0, rowCount);
  const b = reuse === 'all' && known ? known.b : new Float32Array(rowCount);
  const level = (version % BANDS + 0.5) / BANDS * 10;
  for (let row = 0; row < rowCount; row += 1) b[row] = level + (row % 7 - 3) / 40;
  return { a, b, rowCount };
}

interface Plot {
  readonly commands: {
    getLayout(): { plotRects?: readonly { heightCssPx: number; yCssPx: number }[] };
    getStateSnapshot(): { selectedCount?: number; selection?: { selectedCount: number } };
    resolveInspectionAtPoint?(request: object): Promise<unknown>;
    selectRectangleAsync?(request: object): Promise<{ selectedCount: number } | null>;
    setViewport?(viewport: object): void;
  };
  dispose(): void;
  on(event: string, listener: (event: { state?: string }) => void): void;
  update(options: object): void;
}

/** Removes the last chart, and returns how much graphics memory is still in use. */
export let dispose = () => Promise.resolve(0);

let plotArea = { bottom: 0.92, top: 0.04 };

/** Replaces all rows again and again. The pictures are in the frames of the screen, see `readFrames`. The chart stays until `dispose`. */
export async function replaceFast({ also, chart, durationMs, everyMs = 0, interruption, renderer, reuse, rowCount }: ReplacementOptions) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const isParallel = chart === 'parallel';
  const allIds = Array.from({ length: rowCount }, (_, row) => String(row));
  const toOptions = ({ a, b, rowCount }: Rows): object => {
    const ids = rowCount === allIds.length ? allIds : allIds.slice(0, rowCount);
    return isParallel
      ? { buffers: createParallelPlotBuffers({ axisOrder: ['a', 'b'], ids, valuesByAxis: { a: b, b } }, { preparedDomainsByAxis: { a: range, b: range } }) }
      : { columns: { ids, x: a, y: { b } } };
  };
  const specOf = (label: string) => ({ plots: [{ id: 'b', label, yKey: 'b' }], xLabel: 'A' });
  const places = Float32Array.from({ length: rowCount }, (_, row) => (row * 7919 % rowCount) / rowCount * 10);
  let version = 0;
  let rows = createRows(version, rowCount, places, undefined, undefined);
  const create = (isParallel ? createParallelPlot : createScatterPlot) as unknown as (host: HTMLElement, options: object) => Promise<Plot>;
  const plot = await create(host, {
    ...toOptions(rows), renderer, ...!isParallel && { axisMode: 'xy', mode: 'pan', spec: specOf('B'), viewport: view, visualizationMode: chart },
  });
  let errors = 0;
  plot.on('renderstate', ({ state }) => { errors += Number(state === 'error'); });
  const [rect] = plot.commands.getLayout().plotRects ?? [];
  if (rect) plotArea = { bottom: (rect.yCssPx + rect.heightCssPx) / host.clientHeight, top: rect.yCssPx / host.clientHeight };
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
      else {
        const { a, b } = createRows(version, 100, places, undefined, undefined);
        try { plot.update({ columns: { ids: [], x: a, y: { b: b.subarray(1) } } }); } catch { errors += 1; }
        await wait(100);
      }
    }
    version += 1;
    rows = createRows(version, also === 'other count' && version % 2 ? Math.floor(rowCount * 0.7) : rowCount, places, rows, reuse);
    plot.update({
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

/** The bands with rows in each frame of the screen. */
export async function readFrames(frames: readonly string[]): Promise<number[][]> {
  const width = 40;
  const context = new OffscreenCanvas(width, 400).getContext('2d', { willReadFrequently: true })!;
  const found: number[][] = [];
  for (const frame of frames) {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${frame}`)).blob());
    // The middle of the chart has neither axes nor borders.
    context.drawImage(bitmap, 200, 0, 200, 400, 0, 0, width, 400);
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
