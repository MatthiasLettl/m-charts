import { createScatterPlot } from '@matthiaslettl/m-charts/plots';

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
  const complete = frames.flatMap((frame, index) => frame.cached ? [] : [index]);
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
    cached, complete, committed: compare(committed, expectedZoom), densityFrames, error, idle: compare(idle, expected),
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
  const read = async () => {
    const bitmap = await createImageBitmap(host.querySelector('canvas')!);
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return new Uint8Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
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
  const settled = await read();
  plot.dispose();
  const still = await mount(viewAt(90));
  await wait(500);
  const expected = await read();
  still.dispose();
  host.style.width = '';
  return { ...shown, settled: compare(settled, expected) };
}
