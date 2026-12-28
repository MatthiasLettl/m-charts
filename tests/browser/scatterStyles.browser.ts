import { createScatterClientDataView, createScatterPlot, createScatterWebgpuPlot, type ClientStyleRule } from '../../packages/m-charts/src/index.ts';
import { packForm } from '../../packages/m-charts/src/m-scatter/core/pointStyles.ts';
import { getSortedStep } from '../../packages/m-charts/src/plot-engine/core/coverage.ts';
import { WebglMarkCuts } from '../../packages/m-charts/src/m-scatter/core/webgl/markCuts.ts';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.ts';
import { ScatterWebglPoints } from '../../packages/m-charts/src/m-scatter/core/webgl/pointLayer.ts';
import { WebgpuMarkCuts } from '../../packages/m-charts/src/m-scatter-webgpu/core/markCuts.ts';
import { ScatterPointStyles } from '../../packages/m-charts/src/m-scatter-webgpu/core/pointStyles.ts';
import { WorkSpeed } from '../../packages/m-charts/src/m-scatter-webgpu/core/workSpeed.ts';
import { evaluateXyClientView } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';

type Words = Record<'colors' | 'forms', Uint32Array>;

/** The styles of a chart on the graphics card. */
interface Painter {
  readonly errors: readonly string[];
  /** Returns the uploaded bytes. */
  paint(columns: FastScatterPointColumns): Promise<{ readonly bytes: number; readonly maxPointSize: number; readonly words: Words }>;
}

async function createGpuPainter(maxKeptBytes?: number): Promise<Painter> {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter!.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', ({ error }) => { errors.push(error.message); });
  let base: ScatterPointStyles | null = null;
  const read = async (buffer: GPUBuffer) => {
    const copy = device.createBuffer({ size: buffer.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer, 0, copy, 0, buffer.size);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    const words = new Uint32Array(copy.getMappedRange().slice(0));
    copy.destroy();
    return words;
  };
  return {
    errors,
    async paint(columns) {
      const styles: ScatterPointStyles = await ScatterPointStyles.fromColumns(device, columns, columns.x.length, { base, floats: new Map(), maxKeptBytes });
      const { maxPointSize, uploadBytes } = styles;
      styles.takeOver();
      base?.destroy();
      base = styles;
      return { bytes: uploadBytes, maxPointSize, words: { colors: await read(styles.colors!), forms: await read(styles.forms!) } };
    },
  };
}

function createWebglPainter(columns: FastScatterPointColumns, maxKeptBytes?: number): Painter {
  const gl = document.createElement('canvas').getContext('webgl2')!;
  const points = new ScatterWebglPoints(gl);
  if (maxKeptBytes !== undefined) Object.assign(points, { maxKeptBytes });
  points.setColumns({ ids: [], x: columns.x, y: columns.y }, [{ plotId: 'main', yKey: 'y' }]);
  const errors: string[] = [];
  return {
    errors,
    async paint(next) {
      const bytes = points.setStyles(next);
      const read = (name: 'colors' | 'forms') => {
        const words = new Uint32Array(next.x.length);
        gl.bindBuffer(gl.ARRAY_BUFFER, (points as unknown as Record<typeof name, { buffer: WebGLBuffer }>)[name].buffer);
        gl.getBufferSubData(gl.ARRAY_BUFFER, 0, words);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        return words;
      };
      const words = { colors: read('colors'), forms: read('forms') };
      const error = gl.getError();
      if (error !== gl.NO_ERROR) errors.push(`WebGL error ${error}`);
      return { bytes, maxPointSize: points.maxPointSize, words };
    },
  };
}

/** What the written columns say, packed by a plain loop. */
function packRows({ color, opacity, rotationRadians, shape, size, x }: FastScatterPointColumns): Words {
  const colors = new Uint32Array(x.length);
  const forms = new Uint32Array(x.length);
  for (let row = 0; row < x.length; row += 1) {
    const [red, green, blue, alpha] = color instanceof Uint8Array ? color.subarray(row * 4, row * 4 + 4)
      : [24, 16, 8, 0].map((shift) => color![row]! >>> shift & 255);
    const share = Math.max(0, Math.min(1, opacity?.[row] ?? 1)) || 0;
    colors[row] = (red! | green! << 8 | blue! << 16 | Math.round(alpha! * share) << 24) >>> 0;
    forms[row] = packForm(shape?.[row] ?? 0, rotationRadians?.[row] ?? 0, size?.[row] ?? 4);
  }
  return { colors, forms };
}

/** Rows that differ, and those by more than one step. */
function compareWords(expected: Words, actual: Words): { different: number; far: number } {
  let [different, far] = [0, 0];
  const isNear = (left: number, right: number, wrap = Infinity) => Math.abs(left - right) <= 1 || Math.abs(left - right) === wrap - 1;
  for (const [row, word] of expected.colors.entries()) {
    const other = actual.colors[row]!;
    if (word === other) continue;
    different += 1;
    if (![0, 8, 16, 24].every((shift) => isNear(word >>> shift & 255, other >>> shift & 255))) far += 1;
  }
  for (const [row, word] of expected.forms.entries()) {
    const other = actual.forms[row]!;
    if (word === other) continue;
    different += 1;
    if ((word & 7) !== (other & 7) || !isNear(word >>> 3 & 8191, other >>> 3 & 8191, 8192) || !isNear(word >>> 16, other >>> 16)) far += 1;
  }
  return { different, far };
}

const field = (name: string) => ({ field: name, op: 'field' }) as const;
const ramp = <T extends number | string>(name: string, domain: readonly [number, number], range: readonly [T, T]) =>
  ({ domain, field: name, op: 'continuous', range }) as const;
const byKind = (values: readonly (number | string)[]) =>
  ({ field: 'kind', op: 'categorical', values: Object.fromEntries(values.map((value, index) => [String(index), value])) }) as const;

/** Lets the graphics card work out colors and forms of rows, and compares them with the columns that an application reads. */
export async function comparePaintedStyles(renderer: 'webgl2' | 'webgpu', rows: number) {
  let seed = 1;
  const random = () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647;
  const fill = <T extends Float32Array | Float64Array | Uint8Array | Uint16Array>(values: T, write: (row: number) => number) => {
    for (let row = 0; row < rows; row += 1) values[row] = write(row);
    return values;
  };
  const x = fill(new Float32Array(rows), () => random() * 100);
  const columns = { ids: [], x, y: { y: fill(new Float32Array(rows), () => random() * 100) } };
  const fields = {
    kind: { kind: 'categorical', values: fill(new Uint8Array(rows), () => random() * 8) },
    level: { kind: 'numeric', values: fill(new Uint8Array(rows), () => random() * 256) },
    share: { kind: 'numeric', values: fill(new Uint16Array(rows), () => random() * 65_536) },
    time: { kind: 'numeric', values: fill(new Float64Array(rows), (row) => row % 97 === 0 ? Number.NaN : 1.7e12 + random() * 1e9) },
    turn: { kind: 'numeric', values: fill(new Float32Array(rows), (row) => row % 89 === 0 ? Number.NaN : random() * 360) },
  } as const;
  const everything: ClientStyleRule = {
    channels: {
      color: ramp('radius', [20, 120], ['#3b82f6', '#e11d48']), opacity: ramp('share', [0, 65_535], [0.3, 1]),
      rotation: ramp('turn', [0, 360], [0, 6.28]), shape: byKind([0, 1, 2, 3, 4, 0, 1, 2]), size: ramp('scaled', [0, 200], [2, 9]),
    }, id: 'all',
  };
  const kinds: ClientStyleRule = {
    channels: { color: byKind(['#16a34a', '#f59e0b', '#7c3aed80', '#0ea5e9', '#dc2626', '#111827', '#db2777', '#65a30d']) },
    id: 'kinds', when: { field: 'turn', max: 90, min: 0, op: 'between' },
  };
  const some: readonly ClientStyleRule[] = [
    { channels: { color: { op: 'constant', value: '#12345678' }, size: { op: 'constant', value: 7 } }, id: 'high', when: { field: 'level', op: 'gt', value: 200 } },
    {
      channels: { color: ramp('time', [1.7e12 + 1e8, 1.7e12 + 9e8], ['#000000', '#ffffff']), opacity: ramp('level', [0, 255], [0, 1]), rotation: ramp('turn', [0, 360], [0, 6.28]) },
      id: 'time', when: { field: 'share', op: 'lt', value: 30_000 },
    },
  ];
  /** Scales of three colors, sizes or opacities. The rows of the later parts come from the place on the ramp. */
  const getJoined = (middle: string): readonly ClientStyleRule[] => [
    {
      channels: {
        color: ramp('radius', [20, 120], ['#3b82f6', middle]), opacity: ramp('level', [0, 100], [0.9, 0.2]), rotation: ramp('turn', [0, 90], [0, 1]), size: ramp('time', [1.7e12, 1.7e12 + 4e8], [2, 9]),
      }, id: 'first',
    },
    { channels: { color: ramp('radius', [120, 200], [middle, '#f97316']) }, id: 'color', when: { field: 'radius', op: 'gt', value: 120 } },
    { channels: { color: ramp('radius', [200, 340], ['#f97316', '#111827']) }, id: 'last', when: { field: 'radius', op: 'gte', value: 200 } },
    { channels: { opacity: ramp('level', [100, 255], [0.2, 1]) }, id: 'opacity', when: { field: 'level', op: 'gt', value: 100 } },
    { channels: { rotation: ramp('turn', [90, 360], [1, 6]) }, id: 'rotation', when: { field: 'turn', op: 'gte', value: 90 } },
    { channels: { size: ramp('time', [1.7e12 + 4e8, 1.7e12 + 1e9], [9, 1]) }, id: 'size', when: { field: 'time', op: 'gt', value: 1.7e12 + 4e8 } },
  ];
  const source = {
    ...columns, color: fill(new Uint8Array(rows * 4) as Uint8Array, () => 0), opacity: fill(new Float32Array(rows), () => random() * 1.5 - 0.2),
    shape: fill(new Uint8Array(rows), () => random() * 5), size: fill(new Float32Array(rows), () => random() * 12),
  };
  for (let index = 0; index < source.color.length; index += 1) source.color[index] = random() * 256;
  const transformations = [
    {
      expression: { input: { left: { left: field('x'), op: 'multiply', right: field('x') }, op: 'add', right: { left: field('turn'), op: 'multiply', right: field('turn') } }, op: 'sqrt' },
      id: 'radius', op: 'calculate', output: 'radius',
    },
    { factor: 2, id: 'scale', input: 'level', offset: 5, op: 'affine', output: 'scaled' },
  ] as const;

  const painter = renderer === 'webgpu' ? await createGpuPainter() : createWebglPainter(columns);
  const results: Record<string, { bytesPerRow: number; different: number; far: number; hasLargestSize: boolean }> = {};
  for (const [name, own, steps] of [
    ['rules', columns, [[everything, kinds], [{ ...everything, channels: { ...everything.channels, color: ramp('radius', [30, 200], ['#111111', '#f97316']) } }, kinds]]],
    ['joined', columns, [getJoined('#e11d48'), getJoined('#a855f7')]],
    ['source', source, [some, [some[1]!]]],
  ] as const) {
    const view = createScatterClientDataView({ columns: own, fields, state: { transformations } });
    for (const [step, styles] of steps.entries()) {
      view.replaceState({ ...view.getState(), styles });
      const { renderColumns } = evaluateXyClientView({ view }, own);
      const { bytes, maxPointSize, words } = await painter.paint(renderColumns);
      const { size = [4] } = renderColumns;
      let largest = 0;
      for (const value of size) largest = Math.max(largest, value);
      results[`${name} ${step}`] = {
        bytesPerRow: bytes / rows, ...compareWords(packRows(renderColumns), words), hasLargestSize: maxPointSize >= largest && maxPointSize <= 12,
      };
    }
  }
  return { errors: painter.errors, results };
}

/** How many words are not the same when the columns of rules pass by in parts, because there is no room to keep them. */
export async function comparePassingColumns(renderer: 'webgl2' | 'webgpu', rows: number) {
  const fill = <T extends Float32Array | Float64Array | Uint8Array | Uint16Array>(values: T, step: number, scale: number) => {
    for (let row = 0; row < rows; row += 1) values[row] = row * step % 1 * scale;
    return values;
  };
  const x = fill(new Float32Array(rows), 0.754_877, 1);
  const columns = { ids: [], x, y: { y: x } };
  const fields = {
    kind: { kind: 'categorical', values: fill(new Uint8Array(rows), 0.618_034, 5) }, share: { kind: 'numeric', values: fill(new Uint16Array(rows), 0.414_214, 65_536) },
    time: { kind: 'numeric', values: fill(new Float64Array(rows), 0.732_051, 1e9) }, turn: { kind: 'numeric', values: fill(new Float32Array(rows), 0.236_068, 360) },
  } as const;
  const getStyles = (color: string): readonly ClientStyleRule[] => [
    {
      channels: {
        color: ramp('time', [0, 1e9], ['#3b82f6', color]), opacity: ramp('share', [0, 65_535], [0.3, 1]), rotation: ramp('turn', [0, 360], [0, 6.28]),
        shape: byKind([0, 1, 2, 3, 4]), size: ramp('time', [0, 1e9], [2, 9]),
      }, id: 'all',
    },
    { channels: { opacity: { op: 'constant', value: 0.5 }, size: ramp('share', [0, 65_535], [1, 3]) }, id: 'some', when: { field: 'turn', op: 'lt', value: 90 } },
  ];
  const view = createScatterClientDataView({ columns, fields });
  // Room for all columns, for two of them, and for none.
  const painters = await Promise.all([undefined, rows * 6, 0].map((limit) => renderer === 'webgpu' ? createGpuPainter(limit) : createWebglPainter(columns, limit)));
  const different: number[] = [];
  for (const color of ['#e11d48', '#16a34a']) {
    view.replaceState({ ...view.getState(), styles: getStyles(color) });
    const { renderColumns } = evaluateXyClientView({ view }, columns);
    let expected: Words | null = null;
    for (const painter of painters) {
      const { words } = await painter.paint(renderColumns);
      expected ??= words;
      different.push((['colors', 'forms'] as const).reduce((count, name) => count + words[name].reduce((sum, word, row) => sum + Number(word !== expected![name][row]), 0), 0));
    }
  }
  return { different, errors: painters.flatMap(({ errors }) => errors) };
}

const UNIT = { max: 1, min: 0 };
const WHOLE = { x: UNIT, yByPlot: { y: UNIT } };
type View = ReturnType<typeof createScatterClientDataView>;
interface PictureComparison { colors: number; largestStep: number }

/** Charts of the same rows, side by side. */
function createCharts(renderer: 'webgl2' | 'webgpu', rows: number) {
  const x = Float32Array.from({ length: rows }, (_, row) => row * 0.754_877 % 1);
  // Dense below, and so few above that each point shows.
  const y = Float32Array.from({ length: rows }, (_, row) => {
    const value = row * 0.569_840 % 1;
    return value < 0.999 ? value * 0.6 : (value - 0.999) * 1_000;
  });
  const columns = { ids: [], x, y: { y } };
  return {
    columns,
    createChart(place: number, view: View | null, visualizationMode: 'bubble' | 'heatmap' | 'points', shown: Parameters<typeof createScatterPlot>[1]['columns'] = columns) {
      const host = document.createElement('div');
      Object.assign(host.style, { height: '400px', left: `${place * 400}px`, position: 'absolute', top: '0', width: '400px' });
      document.querySelector('#host')!.append(host);
      return createScatterPlot(host, {
        axisMode: 'xy', columns: shown, mode: 'select', renderer, spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
        viewport: WHOLE, visualizationMode, ...(view && { clientView: { view } }),
      });
    },
    createView: () => createScatterClientDataView({ columns, fields: { x: { kind: 'numeric', values: x }, y: { kind: 'numeric', values: y } } }),
  };
}

const createStyle = (color: string): ClientStyleRule => ({ channels: { color: ramp('x', [0, 1], ['#000000', color]), opacity: ramp('y', [0, 1], [0.2, 1]), size: ramp('y', [0, 1], [2, 8]) }, id: 'all' });
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/** When a chart last drew something, or looked whether that is done. */
let drawnAt = 0;
for (const method of ['drawArrays', 'drawArraysInstanced', 'getSyncParameter'] as const) {
  const methods = WebGL2RenderingContext.prototype as unknown as Record<string, (...input: unknown[]) => unknown>;
  const run = methods[method]!;
  methods[method] = function (...input) {
    drawnAt = performance.now();
    return run.apply(this, input);
  };
}

/** Waits until the charts are done with their pictures, which takes some seconds without a graphics card. */
async function settle(pause = 700): Promise<void> {
  await wait(pause);
  while (performance.now() - drawnAt < pause / 2) await wait(50);
}


function removeChart(chart: { dispose(): void; readonly hostElement: HTMLElement }): void {
  chart.dispose();
  chart.hostElement.remove();
}

async function readPicture() {
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${await window.takePicture()}`)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  return context;
}

/** By how many steps of a color the charts differ at most, and how many colors there are. */
async function comparePictures(): Promise<PictureComparison> {
  const context = await readPicture();
  const [left, right] = [0, 400].map((start) => context.getImageData(start, 0, 400, 400).data) as [Uint8ClampedArray, Uint8ClampedArray];
  return {
    colors: new Set(new Uint32Array(right.buffer)).size,
    largestStep: left.reduce((largest, value, index) => Math.max(largest, Math.abs(value - right[index]!)), 0),
  };
}

/** Changes styles while a heat map or bubbles are shown, and compares the points after that with those of a new chart. */
export async function compareModeChanges(renderer: 'webgl2' | 'webgpu', rows: number) {
  const { columns, createChart, createView } = createCharts(renderer, rows);
  const result: Record<string, PictureComparison> = {};
  const [changedView, newView] = [createView(), createView()];
  const changed = await createChart(0, changedView, 'heatmap');
  for (const [mode, color] of [['heatmap', '#ff4020'], ['bubble', '#20ff40'], ['points', '#4020ff']] as const) {
    changed.update({ visualizationMode: mode });
    await settle();
    for (const view of [changedView, newView]) view.replaceState({ ...view.getState(), styles: [createStyle(color)] });
    await settle();
    changed.update({ visualizationMode: 'points' });
    const like = await createChart(1, newView, 'points');
    await settle();
    result[mode] = await comparePictures();
    removeChart(like);
  }
  removeChart(changed);

  const own = {
    ...columns, color: Uint32Array.from({ length: rows }, (_, row) => (row * 7 % 0x100_0000) * 256 + 255), colorFormat: 'rgba32' as const,
    size: Float32Array.from({ length: rows }, (_, row) => 2 + row % 7),
  };
  for (const mode of ['heatmap', 'bubble'] as const) {
    const charts = [await createChart(0, null, mode, own), await createChart(1, null, 'points', own)];
    await settle();
    charts[0]!.update({ visualizationMode: 'points' });
    await settle();
    result[`own columns after a ${mode}`] = await comparePictures();
    charts.forEach(removeChart);
  }
  return result;
}

/** Goes from each kind of styles to each other one, and compares the points with those of a new chart. */
export async function compareStyleChanges(renderer: 'webgl2' | 'webgpu', rows: number) {
  const { columns, createChart } = createCharts(renderer, rows);
  const kind = Uint8Array.from({ length: rows }, (_, row) => row % 5);
  const createView = () => createScatterClientDataView({
    columns, fields: { kind: { kind: 'categorical', values: kind }, x: { kind: 'numeric', values: columns.x }, y: { kind: 'numeric', values: columns.y.y } },
  });
  const some = { field: 'x', op: 'lt', value: 0.5 } as const;
  const color = byKind(['#ff4020', '#20ff40', '#4020ff', '#ffc000', '#00c0ff']);
  // Shaders look some up while they draw, and work others out before.
  const styles: Record<string, readonly ClientStyleRule[]> = {
    'both looked up': [{ channels: { color, size: byKind([2, 3, 4, 5, 6]) }, id: 'all' }],
    'both worked out': [createStyle('#ff4020'), { channels: { color: { op: 'constant', value: '#20ff40' }, size: { op: 'constant', value: 3 } }, id: 'some', when: some }],
    'colors worked out': [{ channels: { color, opacity: ramp('y', [0, 1], [0.2, 1]), size: byKind([6, 5, 4, 3, 2]) }, id: 'all' }],
    none: [],
    'sizes worked out': [{ channels: { color: ramp('x', [0, 1], ['#000000', '#4020ff']), shape: byKind([0, 1, 2, 3, 4]), size: ramp('y', [0, 1], [2, 8]) }, id: 'all' }],
  };
  const result: Record<string, PictureComparison> = {};
  const names = Object.keys(styles);
  const view = createView();
  const changed = await createChart(0, view, 'points');
  const show = async (name: string) => {
    view.replaceState({ ...view.getState(), styles: styles[name]! });
    await settle(200);
  };
  for (const name of names) {
    const newView = createView();
    newView.replaceState({ ...newView.getState(), styles: styles[name]! });
    const like = await createChart(1, newView, 'points');
    for (const before of names) {
      if (before === name) continue;
      await show(before);
      await show(name);
      result[`${name} after ${before}`] = await comparePictures();
    }
    removeChart(like);
  }
  removeChart(changed);
  return result;
}

/** Compares the points of a GPU that seems to be slow with those of a fast one. */
export async function compareSpeeds() {
  const result: Record<string, PictureComparison & { slowParts: number }> = {};
  const { getMaxMarks, getMaxRows } = WorkSpeed.prototype;
  try {
    for (const [name, rows, hasStyle, isSorted] of [['any order', 300_000, true, false], ['one color', 300_000, false, false], ['the order of X', 1_200_000, true, true]] as const) {
      const { columns, createChart, createView } = createCharts('webgpu', rows);
      if (isSorted) columns.x.sort();
      const charts = [];
      let slowParts = 0;
      for (const [place, limit] of [20_000, 2 ** 24].entries()) {
        WorkSpeed.prototype.getMaxMarks = WorkSpeed.prototype.getMaxRows = () => {
          slowParts += Number(place === 0);
          return limit;
        };
        const view = createView();
        if (hasStyle) view.addStyle(createStyle('#20ff40'));
        const chart = await createChart(place, view, 'points');
        if (!hasStyle) chart.update({ opacityScale: 0.05 });
        charts.push(chart);
        await settle();
      }
      result[name] = { ...await comparePictures(), slowParts };
      charts.forEach(removeChart);
    }
  } finally { Object.assign(WorkSpeed.prototype, { getMaxMarks, getMaxRows }); }
  return result;
}

/** Changes a chart while its rows are still on their way to the graphics card, and compares it with one that was ready before. */
export async function compareEarlyChanges(renderer: 'webgl2' | 'webgpu', rows: number) {
  const { columns, createChart, createView } = createCharts(renderer, rows);
  type Chart = Awaited<ReturnType<typeof createChart>>;
  const near = { x: { max: 0.62, min: 0.5 }, yByPlot: { y: { max: 0.31, min: 0.2 } } };
  const zoom = (chart: Chart) => { chart.commands.setViewport(near); };
  const select = (chart: Chart) => { chart.commands.selectRectangle({ bounds: { x: { max: 0.58, min: 0.52 }, y: { max: 0.28, min: 0.22 }, yKey: 'y' }, plotId: 'y' }); };
  const filter = (view: View) => { view.addFilter({ id: 'low', predicate: { field: 'y', op: 'lt', value: 0.28 } }); };
  const style = (view: View) => { view.addStyle(createStyle('#ff4020')); };
  const getFrame = () => new Promise((done) => { requestAnimationFrame(done); });
  const result: Record<string, PictureComparison> = {};
  /** Compares with a chart that shows another part before, so that nothing is left of its first picture. */
  const compare = async (name: string, early: Chart, view: View | null, change: (chart: Chart) => void) => {
    const late = await createChart(1, view, 'points');
    await settle();
    zoom(late);
    await settle();
    late.commands.setViewport(WHOLE);
    change(late);
    await settle();
    result[name] = await comparePictures();
    removeChart(early);
    removeChart(late);
  };

  // Goes from some of the rows to all of them.
  await compare('rows', await createChart(0, createView(), 'points'), createView(), () => {});

  const [earlyView, lateView] = [createView(), createView()];
  const start = createChart(0, earlyView, 'points');
  style(earlyView);
  await getFrame();
  filter(earlyView);
  await compare('view', await start, lateView, () => {
    style(lateView);
    filter(lateView);
  });

  const early = await createChart(0, null, 'points', { ...columns, x: columns.y.y, y: { y: columns.x } });
  await settle();
  early.update({ columns });
  zoom(early);
  await getFrame();
  select(early);
  await compare('chart', early, null, (late) => {
    zoom(late);
    select(late);
  });
  return result;
}

/** Passes the same arrays with other values, of which some are where they were, and compares the chart with a new one. */
export async function compareRefilledColumns(renderer: 'webgl2' | 'webgpu', rows: number) {
  const { createChart } = createCharts(renderer, 1);
  const create = (seed: number) => ({
    color: Uint32Array.from({ length: rows }, (_, row) => (row * seed % 0x100_0000) * 256 + 255), colorFormat: 'rgba32' as const, ids: [],
    opacity: Float32Array.from({ length: rows }, (_, row) => 0.5 + row * seed % 50 / 100), rotation: Float32Array.from({ length: rows }, (_, row) => row * seed % 6),
    shape: Uint8Array.from({ length: rows }, (_, row) => row * seed % 5), size: Float32Array.from({ length: rows }, (_, row) => 2 + row * seed % 7),
    x: Float32Array.from({ length: rows }, (_, row) => row * seed * 0.754_877 % 1), y: { y: Float32Array.from({ length: rows }, (_, row) => row * seed * 0.569_840 % 1) },
  });
  const [columns, next] = [create(1), create(7)];
  const changed = await createChart(0, null, 'points', columns);
  await settle();
  const result: Record<string, PictureComparison> = {};
  for (const [name, change] of Object.entries({
    color: () => columns.color.set(next.color), 'color of the last rows': () => columns.color.fill(0xff00_00ff, rows * 0.9), opacity: () => columns.opacity.set(next.opacity),
    'position of a few rows': () => columns.x.fill(0.5, 100, 200), positions: () => { columns.x.set(next.x); columns.y.y.set(next.y.y); }, size: () => columns.size.set(next.size),
  })) {
    change();
    changed.update({ columns: { ...columns } });
    const like = await createChart(1, null, 'points', { ...columns });
    await settle();
    result[name] = await comparePictures();
    removeChart(like);
  }
  removeChart(changed);
  return result;
}

/** Passes rows that the graphics card has no memory for, and then others. Returns what the chart reports. */
export async function updateWithoutMemory(rows: number) {
  const { columns, createChart } = createCharts('webgpu', rows);
  const chart = await createChart(0, null, 'points');
  await settle();
  const states: string[] = [];
  chart.on('renderstate', ({ message, state }) => { states.push(message ?? state); });
  const { createBuffer } = GPUDevice.prototype;
  GPUDevice.prototype.createBuffer = () => { throw new RangeError('No memory left.'); };
  chart.update({ columns: { ...columns } });
  await settle();
  GPUDevice.prototype.createBuffer = createBuffer;
  chart.update({ columns: { ...columns, x: columns.y.y, y: { y: columns.x } } });
  const like = await createChart(1, null, 'points', { ...columns, x: columns.y.y, y: { y: columns.x } });
  await settle();
  const picture = await comparePictures();
  removeChart(chart);
  removeChart(like);
  return { ...picture, states };
}

/** Lets a graphics card have no more than some bytes for buffers. */
function limitMemory() {
  const memory = { budget: Infinity, bytes: 0, peak: 0 };
  const { createBuffer } = GPUDevice.prototype;
  const { destroy } = GPUBuffer.prototype;
  const sizes = new WeakMap<GPUBuffer, number>();
  GPUDevice.prototype.createBuffer = function (options) {
    if (memory.bytes + options.size > memory.budget) {
      // No card has room for this texture, so there is a real error.
      const { maxTextureArrayLayers: layers, maxTextureDimension2D: length } = this.limits;
      this.createTexture({ format: 'rgba32float', size: [length, length, layers], usage: GPUTextureUsage.COPY_DST });
      return createBuffer.call(this, { ...options, size: 4 });
    }
    const buffer = createBuffer.call(this, options);
    sizes.set(buffer, options.size);
    memory.bytes += options.size;
    memory.peak = Math.max(memory.peak, memory.bytes);
    return buffer;
  };
  GPUBuffer.prototype.destroy = function () {
    memory.bytes -= sizes.get(this) ?? 0;
    sizes.delete(this);
    destroy.call(this);
  };
  return { memory, restore: () => { Object.assign(GPUDevice.prototype, { createBuffer }); Object.assign(GPUBuffer.prototype, { destroy }); } };
}

/** Mixes colors and sizes while the graphics card is almost full, next to a chart that had enough room. */
export async function mixStylesWithoutMemory(rows: number) {
  const fill = (Column: Uint8ArrayConstructor | Uint16ArrayConstructor, step: number, scale: number) => {
    const values = new Column(rows);
    for (let row = 0; row < rows; row += 1) values[row] = row * step % 1 * scale;
    return values;
  };
  const whole = { max: 65_536, min: 0 };
  const columns = { ids: [], x: fill(Uint16Array, 0.754_877, 65_536), y: { y: fill(Uint16Array, 0.569_840, 65_536) } };
  const fields = Object.fromEntries([0.618_034, 0.414_214, 0.732_051, 0.236_068, 0.645_751].map((step, index) => [`f${index}`, { kind: 'categorical', values: fill(Uint8Array, step, 5) }] as const));
  const by = (index: number, values: readonly (number | string)[]) => ({ ...byKind(values), field: `f${index}` });
  const getStyle = (color: string): ClientStyleRule => ({
    channels: {
      color: by(0, [color, '#16a34a', '#f59e0b', '#7c3aed', '#0ea5e9']), opacity: by(1, [0.3, 0.5, 0.7, 0.9, 1]), rotation: by(2, [0, 1, 2, 3, 4]),
      shape: by(3, [0, 1, 2, 3, 4]), size: by(4, [1, 2, 3, 4, 5]),
    }, id: 'all',
  });
  const { memory, restore } = limitMemory();
  const { createChart } = createCharts('webgpu', 1);
  const mount = async (place: number, color?: string) => {
    const view = createScatterClientDataView({ columns, fields: fields as never, state: { styles: color === undefined ? [] : [getStyle(color)] } });
    const chart = await createChart(place, view, 'points', columns);
    chart.commands.setViewport({ x: whole, yByPlot: { y: whole } });
    await settle();
    return { chart, view };
  };
  const { chart, view } = await mount(0);
  const states: string[] = [];
  chart.on('renderstate', ({ message, state }) => { states.push(message ?? state); });
  const results: { bytesPerRow: number; peakPerRow: number; picture: PictureComparison; states: string[] }[] = [];
  // Each row gets 8 bytes. Together with the five columns of the rules, that is too much at first. Another color needs 4 bytes more until it is done.
  for (const [color, room, shown] of [['#e11d48', 12, '#e11d48'], ['#0f766e', 3, '#e11d48'], ['#0f766e', Infinity, '#0f766e']] as const) {
    const before = memory.peak = memory.bytes;
    memory.budget = before + rows * room;
    view.replaceState({ ...view.getState(), styles: [getStyle(color)] });
    await settle();
    await (chart as unknown as { waitForGpuIdle(): Promise<void> }).waitForGpuIdle().catch(() => undefined);
    await settle();
    memory.budget = Infinity;
    const [bytesPerRow, peakPerRow] = [(memory.bytes - before) / rows, (memory.peak - before) / rows];
    const like = await mount(1, shown);
    results.push({ bytesPerRow, peakPerRow, picture: await comparePictures(), states: states.splice(0) });
    removeChart(like.chart);
  }
  removeChart(chart);

  // A chart that starts without room, or lacks it before its first picture.
  const starts: string[][] = [];
  for (const isLate of [false, true]) {
    const view = createScatterClientDataView({ columns, fields: fields as never, state: { styles: isLate ? [] : [getStyle('#e11d48')] } });
    const shown: string[] = [];
    memory.budget = memory.bytes + rows * 6;
    const plot = createScatterWebgpuPlot(document.querySelector<HTMLElement>('#host')!, {
      axisMode: 'xy', clientView: { view }, columns, mode: 'select', spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: whole, yByPlot: { y: whole } },
    });
    plot.ready.catch(() => undefined);
    plot.on('renderstate', ({ message, state }) => { shown.push(message ?? state); });
    plot.on('metrics', ({ phase }) => { if (isLate && phase === 'buffer-upload' && view.getState().styles.length === 0) view.replaceState({ ...view.getState(), styles: [getStyle('#e11d48')] }); });
    await settle();
    await settle();
    memory.budget = Infinity;
    shown.push('room');
    view.replaceState({ ...view.getState(), styles: [getStyle('#0f766e')] });
    await settle();
    await plot.waitForGpuIdle().catch(() => undefined);
    starts.push(shown);
    plot.dispose();
  }
  restore();
  return { results, starts };
}

/** Compares charts of whole numbers with a sign with charts of the same numbers as floats. */
export async function compareSignedColumns(renderer: 'webgl2' | 'webgpu', rows: number) {
  const { createChart } = createCharts(renderer, 1);
  const result: Record<string, PictureComparison> = {};
  for (const [Type, limit] of [[Int8Array, 100], [Int16Array, 30_000]] as const) {
    const create = (Column: Float32ArrayConstructor | Int8ArrayConstructor | Int16ArrayConstructor) => {
      const fill = (step: number) => new Column(Array.from({ length: rows }, (_, row) => Math.trunc((row * step % 1 * 2 - 1) * limit)));
      return { ids: [], x: fill(0.754_877), y: { y: fill(0.569_840) } };
    };
    const half = { max: limit / 2, min: -limit / 2 };
    const charts = [await createChart(0, null, 'points', create(Type)), await createChart(1, null, 'points', create(Float32Array))];
    for (const [name, change] of [
      ['points', (chart) => { chart.commands.setViewport({ x: { max: limit, min: -limit }, yByPlot: { y: { max: limit, min: -limit } } }); }],
      ['selection', (chart) => { chart.commands.selectRectangle({ bounds: { x: half, y: half, yKey: 'y' }, plotId: 'y' }); }],
      ['heatmap', (chart) => { chart.update({ visualizationMode: 'heatmap' }); }], ['bubble', (chart) => { chart.update({ visualizationMode: 'bubble' }); }],
    ] as const satisfies readonly (readonly [string, (chart: Awaited<ReturnType<typeof createChart>>) => void])[]) {
      charts.forEach(change);
      await settle();
      result[`${Type.name} ${name}`] = await comparePictures();
    }
    charts.forEach(removeChart);
  }
  return result;
}

/**
 * Rows from the one on top to the one below all others. Every so many come first. Then come blocks of rows
 * that are far apart, those in the middle between them, and so on.
 */
function* listFromTop(rows: number, blockRows: number, distance: number): Generator<number, void> {
  for (let row = rows - 1 - (rows - 1) % distance; row >= 0; row -= distance) yield row;
  function* list(offset: number, step: number) {
    for (let block = Math.floor((Math.ceil(rows / blockRows) - 1 - offset) / step) * step + offset; block >= 0; block -= step) {
      for (let row = Math.min(rows, (block + 1) * blockRows) - 1; row >= block * blockRows; row -= 1) if (row % distance !== 0) yield row;
    }
  }
  yield* list(0, distance);
  for (let step = distance; step > 1; step /= 2) yield* list(step / 2, step);
}

/** Counts how often the charts cut marks from now on. */
function watchCuts(): { count: number } {
  const seen = { count: 0 };
  for (const [Cuts, method] of [[WebglMarkCuts, 'bind'], [WebgpuMarkCuts, 'prepare']] as const) {
    const methods = Cuts.prototype as unknown as Record<string, (this: { readonly isReady: boolean }, ...input: unknown[]) => unknown>;
    const run = methods[method]!;
    methods[method] = function (this: { readonly isReady: boolean }, ...input) {
      // WebGL2 draws a few marks to build its shaders.
      if (this.isReady) seen.count += 1;
      return run.apply(this, input);
    };
  }
  return seen;
}

/** Draws the chart again until it had the time to build what it needs to cut marks. */
async function drawWithCuts(chart: { update(options: { readonly pointSizeScale: number }): void }): Promise<void> {
  for (let turn = 0; turn < 2; turn += 1) {
    chart.update({ pointSizeScale: 1.1 });
    await settle();
    chart.update({ pointSizeScale: 1 });
    await settle();
  }
}

/** Draws large marks of rows that are sorted by X with and without cutting them. Rows change nothing but the time that takes. */
export async function compareCutMarks(renderer: 'webgl2' | 'webgpu', rows: number) {
  const { createChart } = createCharts(renderer, 1);
  const fill = (step: number, write: (share: number) => number) => Float32Array.from({ length: rows }, (_, row) => write(row * step % 1));
  const look = (opacity: number, isMixed: boolean) => ({
    color: Uint32Array.from({ length: rows }, (_, row) => (row * 7_919 % 0x100_0000) * 256 + 255), colorFormat: 'rgba32' as const, ids: [],
    opacity: fill(0.324_718, (share) => isMixed ? opacity * (0.5 + share / 2) : opacity),
    ...(isMixed && {
      rotationRadians: fill(0.654_321, (share) => share * 6), shape: Uint8Array.from({ length: rows }, (_, row) => row * 0.438_579 % 1 * 5),
    }),
    size: fill(0.177_321, (share) => isMixed ? 5 + 45 * share ** 3 : 30),
    // Sorted in the middle, with less on both sides.
    x: Float32Array.from({ length: rows }, (_, row) => 0.5 + 0.55 * Math.sign(row / rows - 0.5) * Math.abs(row / rows * 2 - 1) ** 1.5),
    y: { y: fill(0.569_840, (share) => 0.1 + 0.8 * share) },
  });
  const seen = watchCuts();
  const result: Record<string, { readonly colors: number; readonly cuts: number; readonly largestStep: number }> = {};
  for (const [name, columns, selected] of [
    ['opaque', look(1, false), false], ['translucent', look(0.3, false), false], ['mixed', look(1, true), false], ['mixed and translucent', look(0.3, true), true],
  ] as const) {
    const pictures: Uint8ClampedArray[] = [];
    const counts: number[] = [];
    for (const canCut of [false, true]) {
      const [prepare, isReady] = [WebglMarkCuts.prototype.prepare, Object.getOwnPropertyDescriptor(WebgpuMarkCuts.prototype, 'isReady')!];
      if (!canCut) {
        WebglMarkCuts.prototype.prepare = () => {};
        Object.defineProperty(WebgpuMarkCuts.prototype, 'isReady', { configurable: true, get: () => false });
      }
      seen.count = 0;
      const chart = await createChart(0, null, 'points', columns);
      if (selected) chart.commands.selectRectangle({ bounds: { x: { max: 0.6, min: 0.4 }, y: { max: 0.6, min: 0.5 }, yKey: 'y' }, plotId: 'y' });
      await drawWithCuts(chart);
      pictures.push((await readPicture()).getImageData(0, 0, 400, 400).data);
      counts.push(seen.count);
      removeChart(chart);
      WebglMarkCuts.prototype.prepare = prepare;
      Object.defineProperty(WebgpuMarkCuts.prototype, 'isReady', isReady);
    }
    if (counts[0] !== 0) throw new Error('The first picture has cut marks.');
    const [whole, cut] = pictures as [Uint8ClampedArray, Uint8ClampedArray];
    result[name] = {
      colors: new Set(new Uint32Array(cut.buffer)).size, cuts: counts[1]!,
      largestStep: whole.reduce((largest, value, index) => Math.max(largest, Math.abs(value - cut[index]!)), 0),
    };
  }
  return result;
}

/** Changes the look faster than pictures are drawn, and tells whether some of them show up on the way, and the last one at the end. */
export async function changeWithoutPause(renderer: 'webgl2' | 'webgpu', rows: number) {
  const { createChart } = createCharts(renderer, 1);
  const columns = {
    color: Uint32Array.from({ length: rows }, (_, row) => (row * 7_919 % 0x100_0000) * 256 + 255), colorFormat: 'rgba32' as const, ids: [],
    x: Float32Array.from({ length: rows }, (_, row) => row / rows), y: { y: Float32Array.from({ length: rows }, (_, row) => row * 0.569_840 % 1) },
  };
  const readHalf = async (left: number) => new Uint32Array((await readPicture()).getImageData(left, 0, 400, 400).data.buffer);
  const isEqual = (first: Uint32Array, second: Uint32Array) => first.every((color, pixel) => color === second[pixel]);
  const chart = await createChart(0, null, 'points', columns);
  await settle();
  const result: Record<string, { readonly isLastShown: boolean; readonly shown: number }> = {};
  for (const [name, getLook] of [
    ['size', (share: number) => ({ pointSizeScale: 1 + 7 * share })], ['opacity', (share: number) => ({ opacityScale: 1 - 0.8 * share })],
  ] as const) {
    let isRunning = true;
    let turn = 0;
    const change = () => {
      chart.update(getLook(turn++ * 0.618_034 % 1));
      if (isRunning) setTimeout(change, 8);
    };
    change();
    let shown = -1;
    let last = new Uint32Array(1);
    for (const end = performance.now() + 20_000; shown < 3 && performance.now() < end;) {
      const picture = await readHalf(0);
      if (!isEqual(picture, last)) shown += 1;
      last = picture;
    }
    isRunning = false;
    await settle();
    chart.update(getLook(0.5));
    await settle();
    const like = await createChart(1, null, 'points', columns);
    like.update(getLook(0.5));
    await settle();
    await settle();
    result[name] = { isLastShown: isEqual(await readHalf(0), await readHalf(400)), shown };
    removeChart(like);
    chart.update({ opacityScale: 1, pointSizeScale: 1 });
    await settle();
  }
  removeChart(chart);
  return result;
}

/**
 * Draws enough opaque marks that covered ones are left out, each with a color of its own, up to very large ones.
 * Counts the pixels that do not show the row on top that a plain loop finds there, and tells for which sizes marks were cut.
 */
export async function compareWithTopRows(renderer: 'webgl2' | 'webgpu', rows: number, isSorted: boolean): Promise<{
  readonly cut: readonly number[]; readonly different: Record<string, number>; readonly isSoftware: boolean;
}> {
  const { createChart } = createCharts(renderer, 1);
  const different: Record<string, number> = {};
  const cut: number[] = [];
  const seen = watchCuts();
  let isSoftware = false;
  for (const largest of [1, 4, 9, 20, 45, 90, 190]) {
    const columns = {
      color: Uint32Array.from({ length: rows }, (_, row) => (row + 1) * 256 + 255),
      colorFormat: 'rgba32' as const, ids: [],
      // Most marks are small. One covers the pixels up to its size from its center, whose edges are never on one.
      shape: new Uint8Array(rows).fill(1),
      size: Float32Array.from({ length: rows }, (_, row) => 1 + Math.floor((row * 0.438_579 % 1) ** 6 * largest)),
      x: new Float32Array(rows), y: { y: new Float32Array(rows) },
    };
    const probe = await createChart(0, null, 'points', columns);
    const { heightCssPx, widthCssPx, xCssPx, yCssPx } = probe.commands.getLayout().plotRects[0]!;
    removeChart(probe);
    const left = Uint16Array.from({ length: rows }, (_, row) => (isSorted ? row / rows : row * 0.754_877 % 1) * widthCssPx);
    const top = Uint16Array.from({ length: rows }, (_, row) => row * 0.569_840 % 1 * heightCssPx);
    for (let row = 0; row < rows; row += 1) {
      columns.x[row] = (left[row]! + 0.25) / widthCssPx;
      columns.y.y[row] = 1 - (top[row]! + 0.25) / heightCssPx;
    }
    const chart = await createChart(0, null, 'points', columns);
    isSoftware = chart.getDiagnostics().software === true;
    if (isSorted && largest >= 90 && !isSoftware) await drawWithCuts(chart);
    else await settle();
    if (seen.count > 0) cut.push(largest);
    seen.count = 0;
    const context = await readPicture();
    removeChart(chart);
    const shown = new DataView(context.getImageData(xCssPx, yCssPx, widthCssPx, heightCssPx).data.buffer);
    const expected = new Uint32Array(widthCssPx * heightCssPx);
    let open = expected.length;
    // More sorted rows than a million are mixed, in words where shaders can read them.
    for (const row of listFromTop(rows, renderer === 'webgl2' ? 1 : 32, isSorted ? getSortedStep(rows) : 1)) {
      if (open === 0) break;
      const size = columns.size[row]!;
      for (let y = Math.max(0, top[row]! - size); y < Math.min(heightCssPx, top[row]! + size); y += 1) {
        for (let x = Math.max(0, left[row]! - size); x < Math.min(widthCssPx, left[row]! + size); x += 1) {
          if (expected[y * widthCssPx + x] !== 0) continue;
          expected[y * widthCssPx + x] = columns.color[row]!;
          open -= 1;
        }
      }
    }
    if (open > expected.length / 100) throw new Error(`${open} pixels show nothing.`);
    different[`up to ${largest}`] = expected.filter((color, pixel) => color !== 0 && color !== shown.getUint32(pixel * 4)).length;
  }
  return { cut, different, isSoftware };
}
