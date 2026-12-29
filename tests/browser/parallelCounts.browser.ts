import type { ClientDataExpression, ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.js';
import { createParallelClientDataView, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.js';
import { boundParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.js';
import { AsideLineCounts, CpuLineCount, type LineCountRequest, type LineRows } from '../../packages/m-charts/src/m-parallel/core/lineCounting.js';
import { createRowGrid, createRowSteps } from '../../packages/m-charts/src/m-parallel/core/lineTables.js';
import { GpuLineImages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuLineImages.js';
import { getPaintedRows, getStoredColors } from '../../packages/m-charts/src/m-parallel/core/paintedStyles.js';
import { ParallelGpuPages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuPages.js';
import { prepareRowKernels } from '../../packages/m-charts/src/plot-engine/core/rowKernels.js';
import { createParallelPlotBuffers } from '../../packages/m-charts/src/plots/index.js';

/**
 * Counts rows with shaders and on the CPU, and once more after some rows were hidden and others shown. Crowded rows have the
 * same few cells as their neighbors. The last count is a draft from some of the rows. Returns how many words of the tables and
 * of the cells drawn as lines differ.
 */
export async function compareCounts({ crowded, rows, styled }: { crowded: boolean; rows: number; styled: boolean }) {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
  const errors: string[] = [];
  device.onuncapturederror = ({ error }) => { errors.push(error.message); };
  const a = new Uint16Array(rows);
  const b = new Uint8Array(rows);
  const color = new Uint32Array(rows);
  const masks = [new Uint32Array(Math.ceil(rows / 32)), new Uint32Array(Math.ceil(rows / 32))] as const;
  for (let row = 0; row < rows; row++) {
    const random = Math.imul(row ^ (row >>> 15), 0x2c1b3c6d) >>> 0;
    a[row] = crowded ? row / rows * 65_536 : random >>> 16;
    // Some cells have so many lines that their bytes run over again and again.
    b[row] = row % 3 === 0 ? 77 : random & (crowded ? 3 : 255);
    color[row] = Math.imul(random ^ (random >>> 13), 0x297a2d39) | (row % 5 === 0 ? 0 : 0xff00_0000);
    if (row % 11 !== 0) masks[0][row >>> 5]! |= 1 << (row & 31);
    if (row % 11 !== 0 ? row % 97 !== 0 : row % 2 === 0) masks[1][row >>> 5]! |= 1 << (row & 31);
  }
  const buffers = createParallelPlotBuffers({
    axisOrder: ['a', 'b'], color: new Uint8Array(color.buffer), colorFormat: 'rgba8', ids: { length: rows } as unknown as string[], valuesByAxis: { a, b },
  });
  const pages = new ParallelGpuPages(device, buffers, () => new Promise((resolve) => { setTimeout(resolve); }));
  await pages.load();
  const images = new GpuLineImages(device, 'rgba8unorm');
  images.pages = pages;
  const grid = createRowGrid(500);
  const read = async (source: GPUBuffer) => {
    const copy = device.createBuffer({ size: source.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, copy, 0, source.size);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    return new Uint32Array(copy.getMappedRange());
  };
  const width = styled ? 5 : 2;
  const results = [];
  // From 2^24 rows on, the CPU keeps fewer bits of the colors of a draft.
  for (const [version, activeMask] of rows < 2 ** 24 ? [...masks, masks[0]].entries() : masks.entries()) {
    const own = { ...buffers, activeMask };
    boundParallelBuffers.add(own);
    const request: LineCountRequest = {
      a: createRowSteps({ max: 60_000, min: 9_000 }, grid), axisA: 'a', axisB: 'b', b: createRowSteps({ max: 255, min: 0 }, grid),
      layer: { buffers: own, count: rows, layer: 0, styled, version }, motion: false, ...(version === 2 && { share: 2 ** 19 / rows }),
    };
    const isKept = images.continues(request);
    const task = images.count(request);
    let table = task.run(Infinity);
    for (; table === null; table = task.run(Infinity)) await task.waiting;
    const expected = new CpuLineCount(request);
    while (!expected.run(Infinity));
    const drawn = await read(table.buffer);
    const [, lines, , , ...cells] = await read(table.heavy);
    const listed = (words: ArrayLike<number>, count: number) => Array.from({ length: count }, (_, index) => Array.from(words).slice(index * width, index * width + width).join()).sort();
    const heavy = [listed(cells, lines!), listed(expected.heavy.cells.map((word) => word >>> 0), expected.heavy.cells.length / width)] as const;
    results.push({
      cells: expected.table.length, differs: expected.table.reduce((sum, word, at) => sum + Number(word >>> 0 !== drawn[at]), 0),
      heavy: heavy[1].length, heavyDiffers: Number(heavy[0].join('\n') !== heavy[1].join('\n')), isKept, lines: expected.table.at(-1)! >>> 0,
      unitDiffers: Number(Math.abs(expected.unit / table.unit - 1) > 1e-9), waited: Number(task.waiting !== null),
    });
  }
  images.dispose();
  pages.dispose();
  device.destroy();
  return { errors, results };
}

/** Other threads count rows without colors, while the colors of the layer in front wait. Returns whether the count is there, and whether the colors seem to be. */
export async function countWithoutColors({ rows }: { rows: number }) {
  const [a, b, c] = [3, 5, 7].map((step) => {
    const values = new Float32Array(new SharedArrayBuffer(rows * 4));
    for (let row = 0; row < rows; row += 1) values[row] = row * step % 100;
    return values;
  }) as [Float32Array, Float32Array, Float32Array];
  const source = createParallelPlotBuffers({ axisOrder: ['a', 'b', 'c'], ids: { length: rows } as unknown as string[], valuesByAxis: { a, b, c } });
  const view = createParallelClientDataView({
    buffers: source, state: { filters: [], styles: [{ channels: { color: { domain: [0, 100], field: 'a', op: 'continuous', range: ['#102030', '#f0e0d0'] } }, id: 'color' }], transformations: [] },
  });
  const { buffers } = evaluateParallelClientView({ view }, source);
  boundParallelBuffers.add(buffers);
  const steps = createRowSteps({ max: 100, min: 0 }, createRowGrid(500));
  const createRequest = (layer: Pick<LineRows, 'grows' | 'layer' | 'styled'>): LineCountRequest =>
    ({ a: steps, axisA: 'a', axisB: 'b', b: steps, layer: { ...layer, buffers, count: rows, version: 0 }, motion: false });
  const requests = [createRequest({ grows: true, layer: 0, styled: true }), createRequest({ layer: 1, styled: false })];
  await prepareRowKernels([a, b, c]);
  const aside = new AsideLineCounts();
  for (let state = aside.update(requests); state.open.size > 0; state = aside.update(requests)) await state.news;
  return { hasColors: getStoredColors(buffers.styleBuffers) !== undefined, isCounted: aside.take(requests[1]!) !== undefined, seemsComplete: getStoredColors(buffers.styleBuffers) !== undefined };
}

/** Shaders are ready at once, so that no kernel has to paint until then. Returns how to get the normal way back. */
function buildAtOnce(device: GPUDevice): () => void {
  const { createComputePipelineAsync } = device;
  device.createComputePipelineAsync = (options) => ({ then: (resolve: (pipeline: GPUComputePipeline) => void) => { resolve(device.createComputePipeline(options)); } }) as never;
  return () => { device.createComputePipelineAsync = createComputePipelineAsync; };
}

/**
 * Loads the views of a data set one after the other into the same pages, and each of them into new ones.
 * Returns how many words differ and how many bytes the pages took.
 */
export async function comparePages({ rows }: { rows: number }) {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
  const errors: string[] = [];
  device.onuncapturederror = ({ error }) => { errors.push(error.message); };
  buildAtOnce(device);
  // Only this test reads what the pages have.
  const createBuffer = device.createBuffer.bind(device);
  device.createBuffer = (options) => createBuffer({ ...options, usage: options.usage & GPUBufferUsage.MAP_READ ? options.usage : options.usage | GPUBufferUsage.COPY_SRC });
  const x = Float32Array.from({ length: rows }, (_, row) => (Math.imul(row ^ (row >>> 15), 0x2c1b3c6d) >>> 0) / 2 ** 32 * 100);
  const y = Float32Array.from({ length: rows }, (_, row) => (row * 7919 % rows) / rows * 100);
  const kind = Uint8Array.from({ length: rows }, (_, row) => row % 5);
  const buffers = createParallelPlotBuffers({ axisOrder: ['x', 'kind', 'y'], ids: { length: rows } as unknown as string[], valuesByAxis: { kind, x, y } });
  const range = (field: string, min: number, max: number) => ({ id: 'range', predicate: { field, max, min, op: 'between' } }) as const;
  const color = (field: string, last: string) => ({ channels: { color: { domain: [0, 200], field, op: 'continuous', range: ['#102030', last] } }, id: 'color' }) as const;
  const opacity = { channels: { opacity: { domain: [0, 100], field: 'y', op: 'continuous', range: [0.2, 1] } }, id: 'opacity' } as const;
  const sum = (factor: number) => ({
    expression: { left: { field: 'x', op: 'field' }, op: 'add', right: { left: { field: 'y', op: 'field' }, op: 'multiply', right: { op: 'literal', value: factor } } }, id: 'sum', op: 'calculate', output: 'sum',
  }) as const;
  const view = createParallelClientDataView({ buffers, state: { filters: [], styles: [color('sum', '#f0e0d0'), opacity], transformations: [sum(1)] } });
  const binding = { fieldByAxis: { y: 'sum' }, view };
  const next = () => evaluateParallelClientView(binding, buffers).buffers;
  const pause = () => new Promise<void>((resolve) => { setTimeout(resolve); });
  const pages = new ParallelGpuPages(device, next(), pause);
  await pages.load();
  const read = async (source: GPUBuffer | null) => {
    if (source === null) return new Uint32Array(0);
    const copy = device.createBuffer({ size: source.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, copy, 0, source.size);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    return new Uint32Array(copy.getMappedRange());
  };
  const readAll = async (from: ParallelGpuPages) => {
    const words = [];
    for (const page of from.pages) for (const part of [{ buffer: page.values }, ...from.colorResources(page)]) words.push(await read(part.buffer));
    return words;
  };
  const filterBy = (filters: ClientDataViewState['filters']) => { view.replaceState({ ...view.exportState(), filters }); };
  const steps: Record<string, () => void> = {
    start: () => {},
    filter: () => { filterBy([range('x', 10, 90)]); },
    otherFilter: () => { filterBy([range('kind', 1, 3)]); },
    narrowFilter: () => { filterBy([range('x', 40, 60), { ...range('y', 10, 20), id: 'other' }]); },
    unfilter: () => { filterBy([]); },
    color: () => { view.updateStyle('color', color('sum', '#30f040')); },
    palette: () => { view.replaceState({ ...view.exportState(), styles: [color('kind', '#30f040')] }); },
    paletteAgain: () => { view.updateStyle('color', color('kind', '#a0f040')); },
    formula: () => { view.updateTransformation('sum', sum(3)); },
    rowColors: () => { view.replaceState({ ...view.exportState(), styles: [color('sum', '#f0e0d0'), opacity] }); },
    plain: () => { view.replaceState({ ...view.exportState(), styles: [] }); },
  };
  const results: Record<string, { bytes: number; clamped: boolean; differs: number }> = {};
  for (const [name, change] of Object.entries(steps)) {
    change();
    const own = next();
    const before = pages.uploadBytes;
    pages.update(own);
    await pages.loading;
    const bytes = pages.uploadBytes - before;
    const fresh = new ParallelGpuPages(device, own, pause);
    await fresh.load();
    const [left, right] = [await readAll(pages), await readAll(fresh)];
    const differs = Number(left.length !== right.length) + left.reduce((sum, words, part) => sum + words.reduce((count, word, at) => count + Number(word !== right[part]![at]), 0), 0);
    results[name] = { bytes, clamped: pages.clamped, differs };
    fresh.dispose();
  }
  pages.dispose();
  device.destroy();
  return { errors, results };
}

/**
 * Paints styles with a shader and with kernels. Returns the largest difference of a part of a color, how many rows have one, and how
 * many bytes went to the graphics card. `early` tells how many rows of a sample had other colors than at the end, or null without a sample.
 */
export async function comparePaintings({ own, rows }: { own: 'colors' | 'nothing' | 'opacities'; rows: number }) {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
  const errors: string[] = [];
  device.onuncapturederror = ({ error }) => { errors.push(error.message); };
  const buildLater = buildAtOnce(device);
  const createBuffer = device.createBuffer.bind(device);
  device.createBuffer = (options) => createBuffer({ ...options, usage: options.usage & GPUBufferUsage.MAP_READ ? options.usage : options.usage | GPUBufferUsage.COPY_SRC });
  let seed = 11;
  const random = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return (seed >>> 0) / 2 ** 32;
  };
  const x = Float32Array.from({ length: rows }, (_, row) => row % 23 === 0 ? NaN : random() * 120 - 20);
  const y = Float64Array.from({ length: rows }, (_, row) => row % 37 === 0 ? Infinity : random() * 100);
  const whole = Uint16Array.from({ length: rows }, () => random() * 65_536);
  const other = Float32Array.from({ length: rows }, () => random() * 360);
  const kind = Uint8Array.from({ length: rows }, () => random() * 256);
  const far = Float32Array.from({ length: rows }, (_, row) => row === 5 ? 1e9 : random() * 100);
  const values = { x, whole };
  const owned = own !== 'nothing' && {
    color: Uint8Array.from({ length: rows * 4 }, () => random() * 256), colorFormat: 'rgba8' as const,
    ...(own === 'opacities' && { opacity: Float32Array.from({ length: rows }, random) }),
  };
  const buffers = createParallelPlotBuffers({ axisOrder: ['x', 'whole'], ids: { length: rows } as unknown as string[], valuesByAxis: values, ...owned });
  const field = (name: string) => ({ field: name, op: 'field' }) as const;
  const literal = (value: number) => ({ op: 'literal', value }) as const;
  const both = (op: 'add' | 'divide' | 'max' | 'min' | 'multiply' | 'subtract', left: ClientDataExpression, right: ClientDataExpression): ClientDataExpression => ({ left, op, right });
  const wave = (input: ClientDataExpression): ClientDataExpression =>
    both('multiply', { input: both('subtract', input, { input, op: 'round' }), op: 'abs' }, literal(2));
  const share = (name: string, most: number) => both('divide', field(name), literal(most));
  const formulas: Record<string, ClientDataExpression> = {
    decay: { input: both('divide', field('other'), literal(-90)), op: 'exp' },
    difference: both('max', { input: both('subtract', field('x'), field('other')), op: 'abs' }, both('min', field('y'), literal(40))),
    radius: { input: both('add', both('multiply', field('x'), field('x')), both('multiply', field('y'), field('y'))), op: 'sqrt' },
    mixed: wave(both('add', both('multiply', share('other', 360), literal(1.6)), both('divide', wave(both('add', both('multiply', share('whole', 65_535), literal(30)), literal(0.2))), literal(3)))),
    ratio: both('divide', { input: field('whole'), op: 'negate' }, both('add', field('other'), literal(100))),
    places: both('add', { input: both('add', field('whole'), literal(1)), op: 'log10' }, { input: both('add', field('other'), literal(2)), op: 'log' }),
    pulse: wave(both('add', both('multiply', share('whole', 65_535), literal(30)), literal(0.2))),
    steep: both('divide', field('y'), field('x')),
  };
  const color = (name: string, start: number, end: number, more = {}) => ({ domain: [start, end], field: name, op: 'continuous', range: ['#10f030', '#f01080'], ...more }) as const;
  const opacity = (name: string, start: number, end: number) => ({ domain: [start, end], field: name, op: 'continuous', range: [0.2, 0.9] }) as const;
  const between = (name: string, min: number, max: number) => ({ field: name, max, min, op: 'between' }) as const;
  const byKind = { fallback: { op: 'constant', value: '#808080' }, field: 'kind', op: 'categorical', values: { 1: '#ff0000', 2: '#00ff00', 200: '#0000ff80' } } as const;
  const styles: Record<string, ClientDataViewState['styles']> = {
    formula: [{ channels: { color: color('radius', 20, 120), opacity: opacity('y', 0, 100) }, id: 'a' }, { channels: { color: byKind }, id: 'b', when: between('other', 0, 90) }],
    open: [{ channels: { color: color('difference', 0, 200, { clamp: false }) }, id: 'a', when: between('x', 0, 60) }, { channels: { opacity: opacity('ratio', 0, -300) }, id: 'b', when: between('whole', 100, 50_000) }],
    places: [{ channels: { color: color('places', 1, 10), opacity: opacity('decay', 0, 1) }, id: 'a' }],
    waves: [
      { channels: { color: color('mixed', 0, 1), opacity: opacity('pulse', 0, 1) }, id: 'a' },
      { channels: { color: color('mixed', 0.5, 1, { range: ['#ffffff', '#102030'] }) }, id: 'b', when: { field: 'mixed', op: 'gt', value: 0.5 } },
    ],
    joined: [
      { channels: { color: color('mixed', 0, 0.4, { range: ['#10f030', '#ffffff'] }), opacity: opacity('pulse', 0, 1) }, id: 'a' },
      { channels: { color: color('mixed', 0.4, 0.7, { range: ['#ffffff', '#f01080'] }) }, id: 'b', when: { field: 'mixed', op: 'gt', value: 0.4 } },
      { channels: { color: color('mixed', 0.7, 1, { range: ['#f01080', '#102030'] }) }, id: 'c', when: { field: 'mixed', op: 'gte', value: 0.7 } },
    ],
    twoColumns: [{ channels: { color: color('other', 360, 0), opacity: opacity('whole', 0, 65_535) }, id: 'a' }],
    late: [
      { channels: { color: color('mixed', 0, 1), opacity: opacity('pulse', 0, 1) }, id: 'a' },
      { channels: { color: color('other', 0, 360), opacity: opacity('mixed', 0, 1) }, id: 'b', when: { field: 'mixed', op: 'gt', value: 0.5 } },
    ],
    far: [{ channels: { color: color('far', 0, 100), opacity: opacity('x', 0, 100) }, id: 'a' }],
    steep: [{ channels: { color: color('steep', 0, 10), opacity: opacity('x', 0, 100) }, id: 'a' }],
  };
  const view = createParallelClientDataView({
    buffers, fields: { far: { kind: 'numeric', values: far }, kind: { kind: 'numeric', values: kind }, other: { kind: 'numeric', values: other }, y: { kind: 'numeric', values: y } },
    state: { filters: [], styles: [], transformations: Object.entries(formulas).map(([output, expression]) => ({ expression, id: output, op: 'calculate', output })) },
  });
  const binding = { view };
  const pages = new ParallelGpuPages(device, evaluateParallelClientView(binding, buffers).buffers, () => new Promise((resolve) => { setTimeout(resolve); }));
  await pages.load();
  const read = async (source: GPUBuffer, from = 0, size = source.size) => {
    const copy = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, from, copy, 0, size);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    return new Uint8Array(copy.getMappedRange());
  };
  const results: Record<string, { bytes: number; differs: number; early: number | null; most: number }> = {};
  for (const [name, own] of [...Object.entries(styles), ['again', styles.late!] as const, ['soon', styles.waves!] as const]) {
    if (name === 'late') buildLater();
    if (name === 'again') await new Promise((resolve) => { setTimeout(resolve, 500); });
    view.replaceState({ ...view.exportState(), styles: own });
    const next = evaluateParallelClientView(binding, buffers).buffers;
    const before = pages.uploadBytes;
    pages.update(next);
    const parts = pages.openSample(100_000, true);
    const sample = parts?.map(async ({ count, page, start }) => ({ colors: await read(page.colors!, start * 4, count * 4), first: page.start + start }));
    const sampleBytes = pages.uploadBytes - before;
    await pages.loading;
    const expected = new Uint8Array(rows * 4);
    getPaintedRows(next.styleBuffers)!.painter.paint(0, rows, new Uint32Array(expected.buffer));
    const all = new Uint8Array(rows * 4);
    let [differs, most] = [0, 0];
    for (const { colors, count, start } of pages.pages) {
      const painted = await read(colors!);
      all.set(painted.subarray(0, count * 4), start * 4);
      for (let row = 0; row < count; row++) {
        let own = 0;
        for (let part = 0; part < 4; part++) own = Math.max(own, Math.abs(painted[row * 4 + part]! - expected[(start + row) * 4 + part]!));
        most = Math.max(most, own);
        differs += Number(own > 0);
      }
    }
    let early: number | null = null;
    for (const { colors, first } of await Promise.all(sample ?? [])) early = (early ?? 0) + colors.reduce((sum, part, at) => sum + Number(part !== all[first * 4 + at]), 0);
    results[name] = { bytes: pages.uploadBytes - before - sampleBytes, differs, early, most };
  }
  pages.dispose();
  device.destroy();
  return { errors, results };
}
