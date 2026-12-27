import { createScatterClientDataView, createScatterPlot, createScatterStreamingPlot } from '@matthiaslettl/m-charts/plots';
import {
  buildFastScatterBubbleAggregation, buildFastScatterHeatmapAggregation, createFastScatterHeatmapColors,
} from '@matthiaslettl/m-charts/scatter';

type Mode = 'points' | 'density' | 'selection' | 'bubble' | 'heatmap';
interface Frame { cached: boolean; drawCalls: number }

const host = document.querySelector<HTMLElement>('#host')!;
const range = (min: number, size = 0.5) => ({ max: min + size, min });
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const nextFrame = () => new Promise<void>((done) => { requestAnimationFrame(() => done()); });

/** `spread` widens the data past the viewports, so that fewer rows are visible. */
function createColumns(rows: number, spread: number) {
  const x = new Float32Array(rows);
  const y = new Float32Array(rows);
  const color = new Uint32Array(rows);
  const size = new Float32Array(rows).fill(2);
  let seed = 7;
  const random = () => ((seed = Math.imul(seed, 48_271) >>> 0) / 2 ** 32);
  for (let row = 0; row < rows; row += 1) {
    x[row] = random() * (1.3 + spread) - spread / 2;
    y[row] = random() * (0.9 + spread) - spread / 2;
    // The order of the rows decides which color ends up on top.
    color[row] = row < rows / 2 ? 0xff2060d0 : 0xffd06020;
  }
  return {
    color, colorFormat: 'rgba32' as const,
    ids: { length: rows, at: (row: number) => String(row) } as unknown as string[], size, x, y: { a: y, b: x },
  };
}

/** Records how many instances or points each frame draws, by the target it draws to. */
function watchDraws(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2')!;
  const draws: { rows: number; toCanvas: boolean }[] = [];
  const record = (rows: number) => {
    if (rows > 3) draws.push({ rows, toCanvas: gl.getParameter(gl.FRAMEBUFFER_BINDING) === null });
  };
  const { drawArrays, drawArraysInstanced } = gl;
  gl.drawArrays = (mode, first, count) => { record(count); drawArrays.call(gl, mode, first, count); };
  gl.drawArraysInstanced = (mode, first, count, instances) => {
    record(instances);
    drawArraysInstanced.call(gl, mode, first, count, instances);
  };
  return { draws, gl };
}

function readPixels(gl: WebGL2RenderingContext) {
  const { drawingBufferHeight: height, drawingBufferWidth: width } = gl;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}

/** What the screen shows. A canvas of WebGPU is empty between its frames for everything else than the screen. */
async function readScreen() {
  const { capture } = window as unknown as { capture(): Promise<string> };
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${await capture()}`)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return new Uint8Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
}

const countColors = (pixels: Uint8Array) => new Set(new Uint32Array(pixels.buffer)).size;

/** Share of the pixels that differ clearly, and the largest difference. */
function compare(left: Uint8Array, right: Uint8Array) {
  let different = 0;
  let largest = 0;
  for (let index = 0; index < left.length; index += 4) {
    const delta = Math.max(...[0, 1, 2].map((channel) => Math.abs(left[index + channel]! - right[index + channel]!)));
    largest = Math.max(largest, delta);
    if (delta > 24) different += 1;
  }
  return { largest, share: different / (left.length / 4) };
}

/** Drags a plot far past the margins and compares every state with a plot that never moved. */
export async function dragScatter(mode: Mode, rows: number) {
  const columns = createColumns(rows, mode === 'density' ? 0 : 0.7);
  const spec = { plots: [{ id: 'a', label: 'A', yKey: 'a' }, { id: 'b', label: 'B', yKey: 'b' }], xLabel: 'X' };
  const viewportAt = (offset: number, size = 0.5) => ({
    x: range(offset, size), yByPlot: { a: range(offset / 2, size), b: range(0.1, size) },
  });
  const frames: Frame[] = [];
  let densityFrames = 0;
  const mount = (viewport: ReturnType<typeof viewportAt>) => createScatterPlot(host, {
    axisMode: 'xy', columns, mode: 'pan',
    onMetrics: (event) => {
      if (event.phase !== 'render') return;
      const detail = JSON.parse(event.detail ?? '{}') as { cachedInteractionFrame?: boolean; overview?: string };
      if (detail.overview === 'density') densityFrames += 1;
      frames.push({ cached: detail.cachedInteractionFrame === true, drawCalls: event.drawCalls ?? 0 });
    },
    overviewMode: mode === 'density' ? 'density' : 'points',
    preserveDrawingBuffer: true, renderer: 'webgl2',
    selectedSourceIndices: mode === 'selection' ? Uint32Array.from({ length: 500 }, (_, index) => index * 97) : undefined,
    spec, viewport, visualizationMode: mode === 'bubble' || mode === 'heatmap' ? mode : 'points',
  } as Parameters<typeof createScatterPlot>[1]);

  const plot = await mount(viewportAt(0));
  await nextFrame();
  await nextFrame();
  const { draws, gl } = watchDraws(plot.canvas);
  const shown: number[] = [];
  plot.on('viewportrender', ({ viewport }) => { shown.push(viewport.x.min); });
  frames.length = 0;

  let most = 0;
  let offset = 0;
  // More than one and a half times the width of the plot, so that several images take turns.
  for (let step = 1; step <= 60; step += 1) {
    offset = step * 0.013;
    plot.commands.setViewport(viewportAt(offset), 'drag', 'preview');
    draws.length = 0;
    await nextFrame();
    await nextFrame();
    most = Math.max(most, draws.reduce((sum, draw) => sum + draw.rows, 0));
  }
  const cached = frames.filter((frame) => frame.cached).length;
  const fresh = frames.length - cached;
  // Give the last image time, then look at the moved image before the plot settles.
  for (let frame = 0; frame < 8; frame += 1) {
    offset += 0.0001;
    plot.commands.setViewport(viewportAt(offset), 'drag', 'preview');
    await nextFrame();
    await nextFrame();
  }
  const moving = readPixels(gl);
  const lastShown = shown.at(-1);
  await wait(400);
  const settled = readPixels(gl);
  // A second gesture starts from the image drawn in between and ends with a commit.
  await wait(500);
  const idle = readPixels(gl);
  plot.commands.setViewport(viewportAt(offset + 0.01, 0.52), 'wheel', 'preview');
  await nextFrame();
  await nextFrame();
  const zoomed = readPixels(gl);
  plot.commands.setViewport(viewportAt(offset + 0.01, 0.52), 'wheel', 'commit');
  await nextFrame();
  // The counts of the new view follow in the background.
  if (mode === 'bubble' || mode === 'heatmap') await wait(300);
  await nextFrame();
  const committed = readPixels(gl);
  const error = gl.getError();
  plot.dispose();

  const reference = async (viewport: ReturnType<typeof viewportAt>) => {
    const still = await mount(viewport);
    await nextFrame();
    // Bubbles and heat maps of many rows are counted in the background, unless a complete image is asked for.
    still.commands.render();
    await nextFrame();
    const pixels = readPixels(still.canvas.getContext('webgl2')!);
    still.dispose();
    return pixels;
  };
  const expected = await reference(viewportAt(offset));
  const expectedZoom = await reference(viewportAt(offset + 0.01, 0.52));
  return {
    cached, committed: compare(committed, expectedZoom), densityFrames, error, fresh, idle: compare(idle, expected),
    lastShownMatches: lastShown === offset, mostRowsPerStep: most, moving: compare(moving, expected),
    settled: compare(settled, expected), zoomed: compare(zoomed, expectedZoom),
  };
}

/** Zooms in, then previews small steps and one jump past every image. Compares each frame with a plot at rest. */
export async function jumpScatter(mode: Mode, rows: number) {
  const columns = createColumns(rows, 0);
  const viewportAt = (offset: number, size: number) => ({ x: range(offset, size), yByPlot: { a: range(offset, size) } });
  const mount = (viewport: ReturnType<typeof viewportAt>) => createScatterPlot(host, {
    axisMode: 'xy', columns, mode: 'pan', preserveDrawingBuffer: true, renderer: 'webgl2',
    selectedSourceIndices: mode === 'selection' ? Uint32Array.of(1, 2) : undefined,
    spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' }, viewport,
    visualizationMode: mode === 'bubble' || mode === 'heatmap' ? mode : 'points',
  } as Parameters<typeof createScatterPlot>[1]);
  const plot = await mount(viewportAt(0, 1));
  await nextFrame();
  await nextFrame();
  const { draws, gl } = watchDraws(plot.canvas);
  plot.commands.setViewport(viewportAt(0.1, 0.1), 'wheel', 'commit');
  await wait(100);

  let most = 0;
  const offsets = [0.1002, 0.1004, 0.1006, 0.7, 0.7002];
  const frames: Uint8Array[] = [];
  for (const offset of offsets) {
    // The plot draws once per frame, so this sees the work of one frame at a time.
    for (let frame = 7; frame >= 0; frame -= 1) {
      draws.length = 0;
      // Moving on every frame keeps the gesture going on slow computers too.
      plot.commands.setViewport(viewportAt(offset + frame * 1e-6, 0.1), 'drag', 'preview');
      await nextFrame();
      most = Math.max(most, draws.reduce((sum, draw) => sum + draw.rows, 0));
    }
    frames.push(readPixels(gl));
  }
  plot.dispose();
  const shares: number[] = [];
  for (const [index, offset] of offsets.entries()) {
    const still = await mount(viewportAt(offset, 0.1));
    await nextFrame();
    still.commands.render();
    await nextFrame();
    shares.push(compare(frames[index]!, readPixels(still.canvas.getContext('webgl2')!)).share);
    still.dispose();
  }
  return { most, shares };
}

/** Sets another view for every picture of the screen, as an animation does. Compares the end with a plot that never moved. */
export async function flyScatter(renderer: 'webgl2' | 'webgpu', rows: number, reason: 'commit' | 'preview') {
  const columns = createColumns(rows, 0);
  let pictures = { moved: 0, new: 0 };
  // An odd size, for which no share of the plot is a whole number of pixels.
  host.style.width = '801px';
  const mount = async (viewport: { x: ReturnType<typeof range>; yByPlot: { a: ReturnType<typeof range> } }) => {
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', columns, mode: 'pan',
      onMetrics: ({ detail, phase }) => {
        if (phase !== 'render' || detail?.includes('"profileOnly":true')) return;
        if (detail?.includes('"cachedInteractionFrame":true')) pictures.moved += 1;
        else pictures.new += 1;
      },
      preserveDrawingBuffer: true, renderer, spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' }, viewport,
    } as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    return plot;
  };
  const viewAt = (step: number) => ({ x: range(0.1 + step * 0.003, 0.8 - step * 0.004), yByPlot: { a: range(0.1, 0.8 - step * 0.004) } });

  const plot = await mount(viewAt(0));
  await wait(300);
  pictures = { moved: 0, new: 0 };
  for (let step = 1; step <= 90; step += 1) {
    plot.commands.setViewport(viewAt(step), 'programmatic', reason);
    await nextFrame();
  }
  const shown = pictures;
  if (reason === 'preview') plot.commands.setViewport(viewAt(90), 'programmatic', 'commit');
  await wait(800);
  const settled = await readScreen();
  plot.dispose();
  const still = await mount(viewAt(90));
  await wait(500);
  const expected = await readScreen();
  still.dispose();
  host.style.width = '';
  return { ...shown, colorCount: countColors(expected), settled: compare(settled, expected) };
}

/** A stream on a slow GPU that stays open and pauses while a frame is in work. How many pixels of a line are drawn where the first rows are, and where the last ones are. */
export async function pauseStream(renderer: 'webgl2' | 'webgpu', rows: number) {
  const slowMs = 250;
  // WebGL2 takes several steps for a frame.
  const lastBatchMs = renderer === 'webgl2' ? 300 : 150;
  const queue = 'GPUQueue' in globalThis ? GPUQueue.prototype : null;
  const onSubmittedWorkDone = queue?.onSubmittedWorkDone;
  if (queue !== null) queue.onSubmittedWorkDone = async function () {
    await onSubmittedWorkDone!.call(this);
    await wait(slowMs);
  };
  const prototype = WebGL2RenderingContext.prototype;
  const { fenceSync, getSyncParameter } = prototype;
  const readyAt = new WeakMap<WebGLSync, number>();
  prototype.fenceSync = function (...parameters) {
    const sync = fenceSync.apply(this, parameters);
    if (sync !== null) readyAt.set(sync, performance.now() + slowMs);
    return sync;
  };
  prototype.getSyncParameter = function (sync, name) {
    return performance.now() < (readyAt.get(sync) ?? 0) ? this.UNSIGNALED : getSyncParameter.call(this, sync, name);
  };
  let finish = () => {};
  const isFinished = new Promise<void>((done) => { finish = done; });
  const { ids, x, y } = createColumns(rows, 0);
  async function* batches() {
    for (let batch = 0; batch < 5; batch += 1) {
      yield { columns: {
        ids: Array.from({ length: rows }, (_, row) => ids.at(row)!), x: x.map((value) => batch === 4 ? value + 2 : value), y: { a: y.a },
      } };
      // The last batch comes while the one before is in work.
      await wait(batch === 3 ? lastBatchMs : 700);
    }
    await isFinished;
  }
  const viewport = { x: range(0, 4), yByPlot: { a: range(0, 1) } };
  const plot = await createScatterStreamingPlot(host, {
    axisMode: 'xy', dataSource: { batches: batches(), domain: viewport, spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' } },
    mode: 'pan', renderer, viewport, viewportPolicy: 'preserve',
  });
  try {
    const width = Math.round(host.getBoundingClientRect().width * devicePixelRatio);
    const { widthCssPx, xCssPx } = plot.commands.getLayout().plotRects[0]!;
    for (const startedAt = performance.now(); ; await wait(500)) {
      const pixels = await readScreen();
      const line = Math.floor(pixels.length / 4 / width / 2) * width;
      const read = (share: number) => {
        const start = (line + Math.round((xCssPx + widthCssPx * share) * devicePixelRatio)) * 4;
        return pixels.subarray(start, start + 3).join();
      };
      const empty = read(0.45);
      const count = (from: number) => Array.from({ length: 100 }, (_, index) => read(from + index / 500)).filter((pixel) => pixel !== empty).length;
      const [first, last] = [count(0.02), count(0.52)];
      if (last > 0 || performance.now() - startedAt > 12_000) return { first, last };
    }
  } finally {
    Object.assign(prototype, { fenceSync, getSyncParameter });
    if (queue !== null) Object.assign(queue, { onSubmittedWorkDone });
    finish();
    await plot.streaming.done;
    plot.dispose();
  }
}

/**
 * Small batches behind many rows, whose colors show which ones are on top. Compares the open stream with a
 * plot of the same rows, and counts the rows that the pictures after the second batch draw.
 */
export async function growStream(renderer: 'webgl2' | 'webgpu', { batch = 10_000, hasOneColor = false, isZoomed = false, rows, selected = 0 }: {
  batch?: number; hasOneColor?: boolean; isZoomed?: boolean; rows: number; selected?: number;
}) {
  const { ids, x, y, ...styles } = createColumns(rows, 0);
  // Half of what is below shows through, so that a row that is drawn twice differs.
  const color = styles.color.map((value) => (value & 0xffffff | 0x80000000) >>> 0);
  const look = hasOneColor ? {} : { ...styles, color };
  const first = rows - batch * 5;
  let finish = () => {};
  const isFinished = new Promise<void>((done) => { finish = done; });
  let drawnRows = 0;
  const restore: (() => void)[] = [];
  const watch = (prototype: object | undefined, name: string, read: (parameters: number[]) => number) => {
    if (prototype === undefined) return;
    const target = prototype as Record<string, (...parameters: number[]) => unknown>;
    const draw = target[name]!;
    target[name] = function (...parameters) {
      const count = read(parameters);
      if (count > 4) drawnRows += count;
      return draw.apply(this, parameters);
    };
    restore.push(() => { target[name] = draw; });
  };
  watch(WebGL2RenderingContext.prototype, 'drawArrays', (parameters) => parameters[2]!);
  watch(WebGL2RenderingContext.prototype, 'drawArraysInstanced', (parameters) => parameters[3]!);
  watch(globalThis.GPURenderPassEncoder?.prototype, 'draw', (parameters) => parameters[1] ?? 1);
  const spec = { plots: [{ id: 'a', label: 'A', yKey: 'a' }, { id: 'b', label: 'B', yKey: 'b' }], xLabel: 'X' };
  const viewport = { x: range(0, 1.3), yByPlot: { a: range(0, 1), b: range(0, 1.3) } };
  const view = isZoomed ? { x: range(0.2), yByPlot: { a: range(0.1), b: range(0.3) } } : viewport;
  const selectedSourceIndices = Uint32Array.from({ length: selected }, (_, index) => index * Math.floor(rows / selected));
  async function* batches() {
    for (let start = 0; start < rows;) {
      const end = start === 0 ? first : start + batch;
      const part = <T extends { slice(start: number, end: number): T }>(values: T) => values.slice(start, end);
      if (start === first + batch) drawnRows = 0;
      yield { columns: {
        ids: Array.from({ length: end - start }, (_, row) => ids.at(start + row)!), x: part(x), y: { a: part(y.a), b: part(y.b) },
        ...!hasOneColor && { color: part(color), colorFormat: styles.colorFormat, size: part(styles.size) },
      } };
      await wait(start <= first ? 700 : 60);
      start = end;
    }
    await wait(500);
    const drawn = drawnRows;
    done({ drawn, open: await readScreen() });
    await isFinished;
  }
  let done: (result: { drawn: number; open: Uint8Array }) => void = () => {};
  const shown = new Promise<{ drawn: number; open: Uint8Array }>((resolve) => { done = resolve; });
  const plot = await createScatterStreamingPlot(host, {
    axisMode: 'xy', dataSource: { batches: batches(), domain: viewport, expectedCount: rows, spec }, mode: 'pan', renderer,
    ...selected > 0 && { selectedSourceIndices }, viewport: view, viewportPolicy: 'preserve',
  } as Parameters<typeof createScatterStreamingPlot>[1]);
  const { drawn, open } = await shown;
  restore.forEach((action) => action());
  finish();
  await plot.streaming.done;
  await wait(700);
  const finished = await readScreen();
  plot.dispose();
  const expected = await createScatterPlot(host, {
    axisMode: 'xy', columns: { ids, x, y, ...look }, mode: 'pan', renderer, ...selected > 0 && { selectedSourceIndices }, spec, viewport: view,
  } as Parameters<typeof createScatterPlot>[1]);
  await wait(1_000);
  const pixels = await readScreen();
  expected.dispose();
  return { colorCount: countColors(pixels), drawn, finished: compare(finished, pixels), newRows: rows - first - batch, open: compare(open, pixels) };
}

/** Pans an open stream while the GPU is busy. The X where the last view starts, and the one shown right after the GPU is done. */
export async function panOpenStream(rows: number) {
  let isBusy = Promise.resolve();
  const queue = GPUQueue.prototype;
  const { onSubmittedWorkDone } = queue;
  queue.onSubmittedWorkDone = async function () {
    await onSubmittedWorkDone.call(this);
    await isBusy;
  };
  let finish = () => {};
  const isFinished = new Promise<void>((done) => { finish = done; });
  const { ids, x, y } = createColumns(rows, 0);
  async function* batches() {
    for (const start of [0, rows / 2]) {
      const [from, to] = [start, start + rows / 2];
      yield { columns: { ids: Array.from({ length: rows / 2 }, (_, row) => ids.at(from + row)!), x: x.slice(from, to), y: { a: y.a.slice(from, to) } } };
    }
    await isFinished;
  }
  const viewAt = (min: number) => ({ x: range(min), yByPlot: { a: range(0, 1) } });
  const plot = await createScatterStreamingPlot(host, {
    axisMode: 'xy', dataSource: { batches: batches(), domain: viewAt(0), spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' } },
    mode: 'pan', renderer: 'webgpu', viewport: viewAt(0), viewportPolicy: 'preserve',
  });
  try {
    await wait(700);
    let shown = 0;
    plot.on('viewportrender', ({ viewport }) => { shown = viewport.x.min; });
    let release = () => {};
    isBusy = new Promise((done) => { release = done; });
    let last = 0;
    for (; last < 0.3; await nextFrame()) plot.commands.setViewport(viewAt(last += 0.05), 'drag', 'preview');
    const whileBusy = shown;
    release();
    await nextFrame();
    await nextFrame();
    return { last, shown, whileBusy };
  } finally {
    Object.assign(queue, { onSubmittedWorkDone });
    finish();
    await plot.streaming.done;
    plot.dispose();
  }
}

/** Two plots that are deep in different places of the same Y column. Compares them with plots that have a column each. */
export async function shareColumn(renderer: 'webgl2' | 'webgpu', rows: number) {
  const columns = createColumns(rows, 0);
  const near = Float64Array.from(columns.y.a, (value, row) => row % 2 === 0 ? value * 2 : 1.7e12 + value * 2);
  const read = async (yKeys: readonly [string, string]) => {
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', columns: { ...columns, y: { a: near, b: near.slice() } }, mode: 'pan', preserveDrawingBuffer: true, renderer,
      spec: { plots: [{ id: 'low', label: 'Low', yKey: yKeys[0] }, { id: 'high', label: 'High', yKey: yKeys[1] }], xLabel: 'X' },
      viewport: { x: range(0, 1), yByPlot: { high: range(1.7e12, 1e3), low: range(0, 1e3) } },
    } as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    // One plot after the other gets deep.
    for (const size of [[2, 1e3], [2, 2], [0.5, 1]] as const) {
      plot.commands.setViewport({ x: range(0, 1), yByPlot: { high: range(1.7e12, size[1]), low: range(0, size[0]) } }, 'programmatic', 'commit');
      await wait(400);
    }
    const pixels = await readScreen();
    plot.dispose();
    return pixels;
  };
  const [shared, own] = [await read(['a', 'a']), await read(['a', 'b'])];
  return { ...compare(shared, own), colorCount: countColors(own) };
}

/**
 * Two plots of a client view that are deep in different places of the same Y column get other colors
 * and rows while their columns still move to a near origin. Compares the result with a plot that has
 * all of it from the start, and counts the columns that the GPU gets for a filter alone.
 */
export async function restyleDeepPlots(renderer: 'webgl2' | 'webgpu', rows: number, isCalculated: boolean) {
  const source = createColumns(rows, 0);
  const near = Float64Array.from(source.y.a, (value, row) => row % 2 === 0 ? value * 2 : 1.7e12 + value * 2);
  const columns = { ...source, y: { a: near } };
  const plots = [{ id: 'low', label: 'Low', yKey: 'a' }, { id: 'high', label: 'High', yKey: 'a' }];
  // Plots that change places need other origins for both.
  const viewAt = (low: number, high: number) => ({ x: range(0, 1), yByPlot: { high: range(high, 1), low: range(low, 0.5) } });
  const mount = async (color: string, minX: number, viewport: ReturnType<typeof viewAt>) => {
    const view = createScatterClientDataView({ columns } as Parameters<typeof createScatterClientDataView>[0]);
    if (isCalculated) view.addTransformation({
      expression: { left: { field: 'a', op: 'field' }, op: 'add', right: { op: 'literal', value: 0 } }, id: 'same', op: 'calculate', output: 'moved',
    });
    const style = (value: string) => ({ channels: { color: { op: 'constant', value } }, id: 'color', when: { field: 'x', op: 'lt', value: 0.5 } }) as const;
    const filter = (value: number) => ({ id: 'rows', predicate: { field: 'x', op: 'gte', value }, stage: 'transformed' }) as const;
    view.addStyle(style(color));
    view.addFilter(filter(minX));
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', clientView: { view, ...(isCalculated && { yFieldByKey: { a: 'moved' } }) }, columns, mode: 'pan', preserveDrawingBuffer: true,
      renderer, spec: { plots, xLabel: 'X' }, viewport,
    } as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    return { filter, plot, style, view };
  };
  const { now } = performance;
  const start = now.call(performance);
  const { postMessage } = MessagePort.prototype;
  const changed = await mount('#000000', 0, viewAt(0, 1.7e12));
  let movedColumns = 0;
  try {
    // Work takes many parts when the clock runs fast. The new colors arrive after the columns have moved.
    performance.now = () => start + (now.call(performance) - start) * 100;
    MessagePort.prototype.postMessage = function (message: unknown) {
      const isUpload = new Error().stack!.includes('pauses.ts');
      setTimeout(() => { postMessage.call(this, message); }, isUpload ? 300 : 0);
    };
    for (const [low, high, color] of [[1.7e12, 0, '#ff0000'], [0, 1.7e12, '#00ff00'], [1.7e12, 0, '#0000ff']] as const) {
      changed.plot.commands.setViewport(viewAt(low, high), 'programmatic', 'commit');
      await nextFrame();
      await nextFrame();
      changed.view.updateStyle('color', changed.style(color));
      await wait(1_000);
    }
  } finally {
    performance.now = now;
    MessagePort.prototype.postMessage = postMessage;
  }
  await wait(300);
  const device = 'GPUDevice' in globalThis ? GPUDevice.prototype : null;
  const createBuffer = device?.createBuffer;
  if (device !== null) device.createBuffer = function (descriptor) {
    if (/\/[xy]\b/.test(descriptor.label ?? '')) movedColumns += 1;
    return createBuffer!.call(this, descriptor);
  };
  try {
    for (let step = 1; step <= 5; step += 1) {
      changed.view.updateFilter('rows', changed.filter(step * 0.05));
      await wait(100);
    }
    await wait(300);
  } finally {
    if (device !== null) Object.assign(device, { createBuffer });
  }
  const pixels = await readScreen();
  changed.plot.dispose();
  const { plot } = await mount('#0000ff', 0.25, viewAt(1.7e12, 0));
  await wait(600);
  const expected = await readScreen();
  plot.dispose();
  return { ...compare(pixels, expected), colorCount: countColors(expected), movedColumns };
}

/** Changes the size of the marks after the first frame. Compares it with a plot that had this size from the start. */
export async function resizeMarks(renderer: 'webgl2' | 'webgpu', visualizationMode: 'bubble' | 'points') {
  const columns = createColumns(2_000, 0);
  const pictures: Uint8Array[] = [];
  for (const sizes of [[2.5], [0.5, 2.5], [0.5]]) {
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', columns, mode: 'pan', pointSizeScale: sizes[0], renderer, visualizationMode,
      spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' }, viewport: { x: range(0, 1), yByPlot: { a: range(0, 1) } },
    } as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    await wait(300);
    if (sizes.length > 1) {
      plot.update({ pointSizeScale: sizes[1]! });
      await wait(300);
    }
    pictures.push(await readScreen());
    plot.dispose();
  }
  return { changed: compare(pictures[1]!, pictures[2]!).share, settled: compare(pictures[1]!, pictures[0]!).share };
}

/**
 * Zooms in until a bubble with 1,000 times as many rows as all others is out of view, and moves the edge of the
 * view next to it. Compares both with a plot that does not have these rows.
 */
export async function leaveBubbleOutside(renderer: 'webgl2' | 'webgpu') {
  // The bubble lies at the first millisecond after a day.
  const unit = 86_400_000 / 1.25;
  const mount = async (farRows: number, x: { max: number; min: number }) => {
    const xValues = [0.25, 0.5, 0.5, 0.75, ...new Array<number>(farRows).fill(1.25)].map((value) => value * unit);
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', columns: {
        ids: [], x: Float64Array.from(xValues), y: { a: Float64Array.from(xValues, (value) => value === 0.75 * unit ? 0.25 : 0.5) },
      }, mode: 'pan', renderer, visualizationMode: 'bubble',
      spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' }, viewport: { x, yByPlot: { a: range(0, 1) } },
    } as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    await wait(300);
    return plot;
  };
  const read = async (farRows: number) => {
    const plot = await mount(farRows, range(0, 2 * unit));
    const pictures: Uint8Array[] = [];
    for (const max of [unit, 1.249 * unit, 1.25 * unit - 1, 1.25 * unit]) {
      plot.commands.setViewport({ x: { max, min: 0 }, yByPlot: { a: range(0, 1) } }, 'programmatic', 'commit');
      await wait(300);
      pictures.push(await readScreen());
    }
    plot.dispose();
    return pictures;
  };
  const [few, many] = [await read(0), await read(2_000)];
  return { colorCount: countColors(few[0]!), shares: few.map((pixels, index) => compare(pixels, many[index]!).share) };
}

/** Bubbles that the app counted for a wider range than the view stay as they are, also half of one past the edge. */
export async function drawOwnBubbles(renderer: 'webgl2' | 'webgpu') {
  const columns = { ids: ['', ''], x: Float64Array.of(0.5, 1.01), y: { a: Float64Array.of(0.5, 0.5) } };
  const shares: number[] = [];
  let empty: Uint8Array | null = null;
  let moved = 0;
  for (const max of [0.9, 2]) {
    const aggregation = buildFastScatterBubbleAggregation(columns, {
      mode: 'bubble', subplots: [{ plotHeightPx: 100, plotId: 'a', plotWidthPx: 100, yKey: 'a', yRange: range(0, 1) }], xRange: range(0, max),
    });
    // Apps can keep more in their bubbles than the library knows.
    Object.assign(aggregation.subplots[0]!, { xSpan: 1 });
    const plot = await createScatterPlot(host, {
      aggregation,
      axisMode: 'xy', columns, mode: 'pan', pointSizeScale: 4, renderer, visualizationMode: 'bubble',
      spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' }, viewport: { x: range(0, 1), yByPlot: { a: range(0, 1) } },
    } as unknown as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    await wait(300);
    const picture = await readScreen();
    empty ??= picture;
    shares.push(compare(empty, picture).share);
    // The same arrays with other bubbles, passed again.
    aggregation.subplots[0]!.centerX.fill(0.25);
    plot.update({ aggregation: { ...aggregation } } as Parameters<typeof plot.update>[0]);
    await wait(300);
    moved = compare(picture, await readScreen()).share;
    plot.dispose();
  }
  return { moved, shares };
}

/** Drags a plot before its first picture is there. The most rows in one draw, and how much the last picture differs from that of a plot at rest. */
export async function dragBeforeFirstPicture(visualizationMode: 'bubble' | 'points', rows: number) {
  const columns = createColumns(rows, 0);
  const view = (step: number) => ({ x: range(step * 0.01, 1), yByPlot: { a: range(0, 0.9) } });
  const mount = (viewport: ReturnType<typeof view>) => createScatterPlot(host, {
    axisMode: 'xy', columns, mode: 'pan', pointSizeScale: 0.1, renderer: 'webgl2', spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' },
    viewport, visualizationMode,
  } as unknown as Parameters<typeof createScatterPlot>[1]);
  const settle = async (draws: readonly unknown[]) => {
    for (let count = -1; count !== draws.length;) {
      count = draws.length;
      await wait(1_500);
    }
    return readScreen();
  };
  const moved = await mount(view(0));
  const { draws } = watchDraws(host.querySelector('canvas')!);
  for (let step = 1; step <= 20; step += 1) {
    moved.commands.setViewport(view(step), 'drag', 'preview');
    await nextFrame();
  }
  moved.commands.setViewport(view(20), 'drag', 'commit');
  const picture = await settle(draws);
  moved.dispose();
  const still = await mount(view(20));
  const expected = await settle(watchDraws(host.querySelector('canvas')!).draws);
  still.dispose();
  return { colorCount: countColors(picture), mostRows: Math.max(...draws.map(({ rows: count }) => count)), share: compare(picture, expected).share };
}

/** The largest difference between a heatmap of an app, seen through a view that is not its own, and the color that a plain loop finds for each pixel. */
export async function drawOwnHeatmap(renderer: 'webgl2' | 'webgpu') {
  const rows = 400;
  const columns = { ids: [], x: new Float64Array(rows), y: { a: new Float64Array(rows) } };
  // Numbers that 32-bit floats would round to the same place.
  const first = 1.7e12;
  for (let row = 0; row < rows; row += 1) {
    columns.x[row] = first + (row * 7.3) % 100;
    columns.y.a[row] = (row * row * 0.37) % 60;
  }
  const aggregation = buildFastScatterHeatmapAggregation(columns, {
    heatBinPx: 40, mode: 'heatmap', subplots: [{ plotHeightPx: 300, plotId: 'a', plotWidthPx: 700, yKey: 'a', yRange: range(0, 100) }],
    xRange: range(first, 100),
  });
  const [subplot] = aggregation.subplots;
  const { cellCount, counts, xBinCount, xBinSize, yBinCount, yBinSize } = subplot!;
  const populated = Array.from({ length: cellCount }, (_, cell) => cell).filter((cell) => counts[cell]! > 0);
  const colors = createFastScatterHeatmapColors(counts, populated);
  const selected = populated[5]!;
  subplot!.selectedCounts[selected] = counts[selected]!;
  const view = { x: { max: first + 71.7, min: first - 12.3 }, yByPlot: { a: { max: 83.1, min: -20.9 } } };
  const plot = await createScatterPlot(host, {
    aggregation, axisMode: 'xy', columns, mode: 'pan', renderer, visualizationMode: 'heatmap',
    spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' }, viewport: view,
  } as unknown as Parameters<typeof createScatterPlot>[1]);
  await (plot as { ready?: Promise<void> }).ready;
  await wait(300);
  const pixels = await readScreen();
  const { heightCssPx: height, widthCssPx: width, xCssPx, yCssPx } = plot.commands.getPlotRectAtPoint(400, 200)!;
  plot.dispose();
  const background = [246, 249, 252];
  let largest = 0;
  let selectedPixels = 0;
  const seen = new Set<number>();
  for (let y = 0; y < Math.floor(height); y += 1) {
    for (let x = 0; x < Math.floor(width); x += 1) {
      const column = ((x + 0.5) / width * (view.x.max - view.x.min) + view.x.min - first) / xBinSize;
      const row = ((1 - (y + 0.5) / height) * (view.yByPlot.a.max - view.yByPlot.a.min) + view.yByPlot.a.min) / yBinSize;
      const [columnShare, rowShare] = [column - Math.floor(column), row - Math.floor(row)];
      // Cells have borders.
      if (Math.min(columnShare, 1 - columnShare, rowShare, 1 - rowShare) < 0.12) continue;
      const cell = Math.floor(row) * xBinCount + Math.floor(column);
      const isInside = column >= 0 && row >= 0 && column < xBinCount && row < yBinCount;
      const index = isInside ? populated.indexOf(cell) : -1;
      const alpha = index < 0 ? 0 : colors[index * 4 + 3]! / 255;
      const pixel = ((y + yCssPx) * host.clientWidth + x + xCssPx) * 4;
      const difference = Math.max(...background.map((value, channel) =>
        Math.abs(pixels[pixel + channel]! - (index < 0 ? value : value * (1 - alpha) + colors[index * 4 + channel]! * alpha))));
      if (cell === selected && isInside) selectedPixels += difference > 4 ? 1 : 0;
      else largest = Math.max(largest, difference);
      if (index >= 0) seen.add(cell);
    }
  }
  return { cells: seen.size, largest, selectedPixels };
}

/** A bubble at the right edge of a view whose middle and width do not add up to that edge again. How much of the picture it is. */
export async function drawEdgeBubble(renderer: 'webgl2' | 'webgpu') {
  const pictures: Uint8Array[] = [];
  for (const x of [Float64Array.of(1, 1.3, 1.6), Float64Array.of(1, 1.35, 1.6)]) {
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', columns: { ids: ['', '', ''], x, y: { a: Float64Array.of(0.5, 0.2, 0.8) } }, mode: 'pan', pointSizeScale: 4, renderer, visualizationMode: 'bubble',
      spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' }, viewport: { x: { max: 1.3, min: 1 }, yByPlot: { a: range(0, 1) } },
    } as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    await wait(300);
    pictures.push(await readScreen());
    plot.dispose();
  }
  return compare(pictures[0]!, pictures[1]!).share;
}

/** Selects by IDs of the app in a heatmap, which must not look for all rows at once, and shows the points right away. */
export async function selectWhileCounting(renderer: 'webgl2' | 'webgpu') {
  const rows = 1_000_000;
  const columns = { ...createColumns(rows, 0), sourceIndex: Uint32Array.from({ length: rows }, (_, row) => 4_000_000_000 - row * 7) };
  const selectedSourceIndices = Uint32Array.from({ length: rows / 2 }, (_, index) => 4_000_000_000 - index * 14);
  const selected: (number | undefined)[] = [];
  const mount = async (visualizationMode: 'heatmap' | 'points', ids?: Uint32Array) => {
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', columns, mode: 'pan', onMetrics: (event) => { if (event.phase === 'selection') selected.push(event.selectedPointCount); },
      renderer, selectedSourceIndices: ids, visualizationMode, spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' },
      viewport: { x: range(0, 1), yByPlot: { a: range(0, 1) } },
    } as Parameters<typeof createScatterPlot>[1]);
    await (plot as { ready?: Promise<void> }).ready;
    await wait(500);
    return plot;
  };
  const plot = await mount('heatmap');
  selected.length = 0;
  plot.update({ selectedSourceIndices });
  const atOnce = selected.length;
  for (let round = 0; round < 100 && selected.length === 0; round += 1) await wait(20);
  const later = [...selected];
  plot.update({ selectedSourceIndices: selectedSourceIndices.slice() });
  plot.update({ visualizationMode: 'points' });
  await wait(1_500);
  const picture = await readScreen();
  plot.dispose();
  const expected = await mount('points', selectedSourceIndices);
  await wait(1_000);
  const { share } = compare(picture, await readScreen());
  expected.dispose();
  return { atOnce, colorCount: countColors(picture), later, share };
}

/** Draws a plot where WebGPU only has the limits that every device has, and compares it with one that has those of this GPU. */
export async function drawWithinLimits({ height, rows, ...options }: { height: number; overviewMode?: 'density' | 'points'; rows: number }) {
  const { style } = host;
  const before = style.cssText;
  Object.assign(style, { height: `${height}px`, width: '100%' });
  const { prototype } = GPUAdapter;
  const { requestDevice } = prototype;
  const errors: string[] = [];
  const viewport = { x: range(0, 1.3), yByPlot: { a: range(0, 0.9), b: range(0, 0.9) } };
  const draw = async (isLimited: boolean) => {
    prototype.requestDevice = async function (this: GPUAdapter, descriptor) {
      const device = await requestDevice.call(this, isLimited ? { ...descriptor, requiredLimits: {} } : descriptor);
      device.addEventListener('uncapturederror', ({ error }) => { errors.push(error.message); });
      return device;
    };
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', columns: createColumns(rows, 0), mode: 'pan', renderer: 'webgpu',
      selectedSourceIndices: Uint32Array.from({ length: 5_000 }, (_, index) => index * 11),
      spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }, { id: 'b', label: 'B', yKey: 'b' }], xLabel: 'X' }, viewport, ...options,
    } as Parameters<typeof createScatterPlot>[1]);
    // Until it stays the same.
    let pixels = await readScreen();
    for (let [before, tries]: [Uint8Array, number] = [pixels, 0]; tries < 3; before = pixels) {
      await wait(300);
      pixels = await readScreen();
      tries = countColors(pixels) > 5 && compare(before, pixels).largest === 0 ? tries + 1 : 0;
    }
    plot.dispose();
    return pixels;
  };
  try {
    const expected = await draw(false);
    return { colorCount: countColors(expected), errors, ...compare(await draw(true), expected) };
  } finally {
    prototype.requestDevice = requestDevice;
    style.cssText = before;
  }
}

/** Draws large marks below many small ones that leave a few holes. Only a mark that nothing else covers shows there. */
export async function drawBelowHoles(renderer: 'webgl2' | 'webgpu', radius: number) {
  Object.assign(host.style, { height: '800px', width: '1100px' });
  const { clientHeight, clientWidth } = host;
  const [small, step] = [4, 3];
  const [columnCount, lineCount] = [Math.ceil(clientWidth / step) + 1, Math.ceil(clientHeight / step) + 1];
  const center = { x: clientWidth / 2, y: clientHeight / 2 };
  // Far to the right, so that only the right halves of the squares that tell what is covered have them.
  const holes = [0.4, 0.65, 0.9].map((share) => ({ x: center.x + radius * share, y: center.y }));
  const dots: { x: number; y: number }[] = [];
  for (let index = 0; index < 300_000; index += 1) {
    const dot = { x: index % columnCount * step, y: Math.floor(index / columnCount) % lineCount * step };
    if (holes.every(({ x, y }) => Math.hypot(dot.x - x, dot.y - y) > small + 5)) dots.push(dot);
  }
  const marks = [center, ...dots];
  const plot = await createScatterPlot(host, {
    axisMode: 'xy', columns: {
      color: Uint32Array.from(marks, (_, index) => index === 0 ? 0xff2020ff : 0x707070ff), colorFormat: 'rgba32',
      ids: { length: marks.length, at: String } as unknown as string[], size: Float32Array.from(marks, (_, index) => index === 0 ? radius : small),
      x: Float32Array.from(marks, ({ x }) => x), y: { a: Float32Array.from(marks, ({ y }) => clientHeight - y) },
    }, mode: 'pan', overviewMode: 'points', renderer, spec: { plots: [{ id: 'a', label: 'A', yKey: 'a' }], xLabel: 'X' },
    viewport: { x: { max: clientWidth, min: 0 }, yByPlot: { a: { max: clientHeight, min: 0 } } },
  } as Parameters<typeof createScatterPlot>[1]);
  await wait(800);
  const pixels = await readScreen();
  plot.dispose();
  let red = 0;
  for (let index = 0; index < pixels.length; index += 4) if (pixels[index]! > 200 && pixels[index + 1]! < 80) red += 1;
  return { marks: marks.length, red };
}
