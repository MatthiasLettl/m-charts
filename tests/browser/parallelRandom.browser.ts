import { boundParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.js';
import { CpuLineCount, type LineCountRequest, type LineRows } from '../../packages/m-charts/src/m-parallel/core/lineCounting.js';
import { createMotionSteps, createRowGrid, createRowSteps, type AxisSteps } from '../../packages/m-charts/src/m-parallel/core/lineTables.js';
import type { ParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.js';
import { GpuLineImages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuLineImages.js';
import { ParallelGpuPages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuPages.js';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.js';
import { createParallelPlotBuffers } from '../../packages/m-charts/src/plots/index.js';

type Column = Float32Array | Float64Array | Int16Array | Uint8Array | Uint16Array;

/**
 * Ends an invocation that reads outside of a buffer, which browsers may do: https://www.w3.org/TR/WGSL/#invalid-memory-reference
 * What it would write after that is missing in the result.
 */
function endAtBounds(code: string): string {
  const names = [...code.matchAll(/var<storage, read> (\w+): array<u32>;/g)].map(([, name]) => name!);
  let result = code;
  for (const name of names) {
    let next = '';
    let at = 0;
    for (let start = result.search(new RegExp(`\\b${name}\\[`)); start >= 0;) {
      let end = start + name.length + 1;
      for (let depth = 1; depth > 0; end++) depth += result[end] === '[' ? 1 : result[end] === ']' ? -1 : 0;
      next += `${result.slice(at, start)}checked_${name}(${result.slice(start + name.length + 1, end - 1)})`;
      at = end;
      const more = result.slice(at).search(new RegExp(`\\b${name}\\[`));
      start = more < 0 ? -1 : at + more;
    }
    result = next + result.slice(at);
    // Reads within the index of another read.
    if (new RegExp(`\\b${name}\\[`).test(result)) throw new Error(`Nested reads of ${name}`);
  }
  const reads = names.map((name) => `fn checked_${name}(index: u32) -> u32 { if (index >= arrayLength(&${name})) { hasEnded = true; return 0u; } return ${name}[index]; }`);
  return `${result.replace(/atomicAdd\(&table\[([^\n]*?)\], /g, 'atomicAdd(&table[$1], select(1u, 0u, hasEnded) * ')}
var<private> hasEnded = false;
${reads.join('\n')}`;
}

/**
 * Changes a chart step by step at random, with rows of a stream, filters, brushes, colors, other values and other axes. After each step
 * the counts of the shaders are compared with those of loops over rows that a plain test has picked. Returns what differs.
 */
export async function compareRandomCounts({ seed, steps }: { seed: number; steps: number }) {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
  const errors: string[] = [];
  device.onuncapturederror = ({ error }) => { errors.push(error.message.slice(0, 500)); };
  const createShaderModule = device.createShaderModule.bind(device);
  device.createShaderModule = (options) => createShaderModule({ ...options, code: options.label?.startsWith('parallel line count') || /change|rowsInside/.test(options.label ?? '') ? endAtBounds(options.code) : options.code });
  let state = seed;
  const random = () => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return ((state ^ (state >>> 13)) >>> 0) / 2 ** 32;
  };
  const whole = (limit: number) => Math.floor(random() * limit);
  const pick = <T>(values: readonly T[]): T => values[whole(values.length)]!;
  const largest = 700_000;
  const create: Record<string, () => Column> = {
    bytes: () => { const range = pick([2, 7, 256]); return Uint8Array.from({ length: largest }, () => whole(range)); },
    doubles: () => Float64Array.from({ length: largest }, (_, row) => row % 41 === 0 ? NaN : random() * 100),
    floats: () => Float32Array.from({ length: largest }, (_, row) => row % 37 === 0 ? NaN : random() * 100),
    shorts: () => Uint16Array.from({ length: largest }, () => whole(65_536)),
    signed: () => Int16Array.from({ length: largest }, () => whole(2_000) - 1_000),
    sorted: () => Uint16Array.from({ length: largest }, (_, row) => row / largest * 65_536),
  };
  const names = Object.keys(create);
  const columns: Record<string, Column> = Object.fromEntries(names.map((name) => [name, create[name]!()]));
  let colors = Uint32Array.from({ length: largest }, () => (random() * 2 ** 32) >>> 0);
  const flags = Uint32Array.from({ length: Math.ceil(largest / 32) }, () => (random() * 2 ** 32) >>> 0);
  let view = { axisOrder: ['bytes', 'shorts'], brushes: {} as Record<string, { max: number; min: number }[]>, filter: 0, rows: 250_011 + whole(50_000), styled: false };
  const keep = (rows: number, filter: number): Uint32Array | undefined => {
    if (filter === 0) return undefined;
    const mask = new Uint32Array(Math.ceil(rows / 32));
    for (let word = 0; word < mask.length; word++) mask[word] = filter === 1 ? flags[word]! : filter === 2 ? (word % 50 === 0 ? flags[word]! : 0) : 0xffff_ffff ^ (word % 90 === 0 ? flags[word]! : 0);
    if (rows % 32 !== 0) mask[mask.length - 1]! &= 2 ** (rows % 32) - 1;
    return mask;
  };
  const createBuffers = (): ParallelBuffers => {
    const { axisOrder, filter, rows, styled } = view;
    const buffers = { ...createParallelPlotBuffers({
      axisOrder, ids: { length: rows } as unknown as string[], valuesByAxis: Object.fromEntries(axisOrder.map((name) => [name, columns[name]!.subarray(0, rows)])),
      ...(styled && { color: new Uint8Array(colors.buffer, 0, rows * 4), colorFormat: 'rgba8' as const }),
    }), activeMask: keep(rows, filter) };
    boundParallelBuffers.add(buffers);
    return buffers;
  };
  let buffers = createBuffers();
  const images = new GpuLineImages(device, 'rgba8unorm');
  const openPages = () => {
    const next = images.pages = new ParallelGpuPages(device, buffers, () => new Promise((resolve) => { setTimeout(resolve); }));
    void next.load();
    return next;
  };
  let pages = openPages();
  const read = async (source: GPUBuffer) => {
    const copy = device.createBuffer({ size: source.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, copy, 0, source.size);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    const words = new Uint32Array(copy.getMappedRange()).slice();
    copy.destroy();
    return words;
  };
  /** The rows that count, one by one. Brushes take whole steps of the columns that are not stored as they are. */
  const pickRows = ({ activeMask, rawValuesByAxis, recordCount }: ParallelBuffers) => {
    const tests = Object.entries(view.brushes).map(([axis, brushes]) => {
      const values = rawValuesByAxis[axis] as Column;
      if (pages.column(axis).exact) return (row: number) => brushes.some(({ max, min }) => values[row]! >= min && values[row]! <= max);
      const ranges = brushes.map((brush) => pages.storedRange(axis, brush));
      return (row: number) => {
        // The chart has the values as 32-bit numbers, which can lie a little outside of the domain.
        const value = Math.max(buffers.domainsByAxis[axis]!.min, Math.min(buffers.domainsByAxis[axis]!.max, values[row]!));
        const [step] = pages.storedRange(axis, { max: value, min: value });
        return ranges.some(([first, last]) => step >= first && step <= last);
      };
    });
    const mask = new Uint32Array(Math.ceil(recordCount / 32));
    let count = 0;
    for (let row = 0; row < recordCount; row++) {
      if (activeMask !== undefined && (activeMask[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
      if (!tests.every((isInside) => isInside(row))) continue;
      mask[row >>> 5]! |= 1 << (row & 31);
      count++;
    }
    return { count, mask };
  };
  const done: Record<string, number> = {};
  const differences: string[] = [];
  const count = (name: string) => { done[name] = (done[name] ?? 0) + 1; };
  const newBrush = () => {
    const brushes: typeof view.brushes = {};
    for (const axis of view.axisOrder) {
      if (random() < 0.5) continue;
      const most = axis === 'bytes' ? 8 : axis === 'shorts' || axis === 'sorted' ? 65_536 : 100;
      brushes[axis] = Array.from({ length: 1 + whole(3) }, () => { const min = random() * most; return { max: min + random() * most / 3, min }; });
    }
    return brushes;
  };
  const changes: Record<string, () => void> = {
    append: () => {
      const before = buffers;
      view = { ...view, rows: Math.min(largest, view.rows + pick([1, 31, 40, 5_000, 90_000])) };
      buffers = createBuffers();
      for (const axis of view.axisOrder) if (buffers.rawValuesByAxis[axis] !== before.rawValuesByAxis[axis]) markAppended(buffers.rawValuesByAxis[axis] as object, before.rawValuesByAxis[axis] as object);
      if (buffers.styleBuffers && before.styleBuffers) markAppended(buffers.styleBuffers, before.styleBuffers);
      if (buffers.activeMask && before.activeMask) markAppended(buffers.activeMask, before.activeMask);
      pages.extend(buffers, []);
    },
    axes: () => {
      view = { ...view, axisOrder: names.map((name) => [random(), name] as const).sort(([left], [right]) => left - right).slice(0, 2 + whole(3)).map(([, name]) => name), brushes: {} };
    },
    brush: () => { view = { ...view, brushes: newBrush() }; },
    color: () => {
      if (random() < 0.5) colors = colors.map((color) => color ^ 0x00ff_1234);
      view = { ...view, styled: random() < 0.7 };
    },
    filter: () => { view = { ...view, filter: whole(4) }; },
    order: () => { view = { ...view, axisOrder: view.axisOrder.toReversed() }; },
    values: () => { const name = pick(view.axisOrder); columns[name] = create[name]!(); },
  };
  const grid = createRowGrid(300);
  for (let step = 0; step < steps; step++) {
    // Several changes can come before the first of them is loaded.
    for (let turn = pick([1, 1, 2, 3]); turn > 0; turn--) {
      const name = pick(Object.keys(changes));
      count(name);
      changes[name]!();
      if (name !== 'append') buffers = createBuffers();
      if (name === 'axes') {
        // A chart with other axes is a new one.
        pages.dispose();
        pages = openPages();
      } else if (name !== 'append') pages.update(buffers);
    }
    if (random() < 0.8) await pages.loading;
    const pair = whole(view.axisOrder.length - 1);
    const [axisA, axisB] = [view.axisOrder[pair]!, view.axisOrder[pair + 1]!];
    const steps = (axis: string, motion: boolean) => {
      const { max, min } = buffers.domainsByAxis[axis]!;
      // Rows within half a step around the end of a range count as well.
      const range = random() < 0.5 || !pages.column(axis)?.exact ? { max, min } : { max: min + (max - min) * (0.6 + random() * 0.4), min: min + (max - min) * random() * 0.5 };
      return motion ? createMotionSteps(range, { max, min }, grid, 2_000) : createRowSteps(range, grid);
    };
    const motion = random() < 0.2;
    const hasBrushes = Object.keys(view.brushes).length > 0;
    const visible = buffers.activeMask === undefined ? buffers.recordCount : buffers.activeMask.reduce((sum, bits) => { let own = 0; for (let rest = bits; rest !== 0; rest &= rest - 1) own++; return sum + own; }, 0);
    const layer: LineRows = { ...(hasBrushes && { brushes: view.brushes }), buffers, count: visible, layer: 0, styled: view.styled, version: step };
    const request: LineCountRequest = { a: steps(axisA, motion), axisA, axisB, b: steps(axisB, motion), layer, motion };
    const label = `${step}: ${JSON.stringify(view)} ${axisA}-${axisB}${motion ? ' in motion' : ''}`;
    let task = images.count(request);
    let table = task.run(Infinity);
    for (; table === null; table = task.run(Infinity)) {
      await task.waiting;
      if (!task.failed) continue;
      // Something was loaded in the meantime.
      task.cancel();
      task = images.count(request);
    }
    const { count: total, mask } = pickRows(buffers);
    const own = { ...buffers, activeMask: mask };
    const expected = new CpuLineCount({ ...request, layer: { ...layer, brushes: undefined, buffers: own, count: total } }, null);
    while (!expected.run(Infinity));
    const width = table.channels + 1;
    const [found, [, lines, , , ...cells]] = [await read(table.buffer), await read(table.heavy)];
    /** Sums over all entries to the lower left, with the cells that are drawn as lines. */
    const sumsOf = (words: ArrayLike<number>, heavy: ArrayLike<number>, heavyCount: number) => {
      const columnsOf = request.a.count + 4;
      const all = new Uint32Array(words.length);
      for (let index = 0; index < heavyCount; index++) for (let channel = 0; channel < table!.channels; channel++) all[heavy[index * width]! * table!.channels + channel] = heavy[index * width + 1 + channel]!;
      for (let word = table!.channels; word < all.length; word++) if (Math.floor(word / table!.channels) % columnsOf !== 0) all[word]! += all[word - table!.channels]!;
      for (let word = columnsOf * table!.channels; word < all.length; word++) all[word]! += all[word - columnsOf * table!.channels]!;
      return all.map((sum, word) => sum + words[word]!);
    };
    const [sums, others] = [sumsOf(found, cells, lines!), sumsOf(expected.table, expected.heavy.cells, expected.heavy.cells.length / width)];
    count(view.styled ? 'styled counts' : 'counts');
    if (images.gpuBytes < 0 || lines! * width > cells.length) differences.push(`${label}: ${lines} lines`);
    // Steps can move a value over an edge, but no row gets lost.
    if (!motion && pages.column(axisA).exact && pages.column(axisB).exact) {
      // The numbers of shaders can be on the other side of an edge that a value nearly touches.
      const isNear = (axis: string, { offset, origin, scale }: AxisSteps, row: number) => {
        const at = ((buffers.rawValuesByAxis[axis] as Column)[row]! - origin) * scale + offset;
        return Math.abs(at - Math.round(at)) < 1e-4;
      };
      let near = 0;
      for (let row = 0; row < buffers.recordCount; row++) near += Number((mask[row >>> 5]! >>> (row & 31) & 1) === 1 && (isNear(axisA, request.a, row) || isNear(axisB, request.b, row)));
      const most = sums.reduce((largest, value, at) => Math.max(largest, Math.abs(value - others[at]!)), 0);
      count('exact counts');
      if (most > near * (view.styled ? 255 : 1)) differences.push(`${label}: ${most} more or less with ${near} lines next to an edge`);
    }
    if (sums.at(-1) !== others.at(-1)) differences.push(`${label}: ${sums.at(-1)} instead of ${others.at(-1)} lines`);
    if (hasBrushes && images.findsRows(buffers, view.brushes)) {
      const rows = await images.countRows(layer);
      count('rows inside of brushes');
      if (rows !== total) differences.push(`${label}: ${rows} rows inside instead of ${total}`);
    }
    images.releaseTable(table);
    if (random() < 0.2) images.releaseWorkspace();
    if (errors.length > 0) { differences.push(label); break; }
  }
  images.dispose();
  pages.dispose();
  device.destroy();
  return { differences: differences.slice(0, 5), done, errors: errors.slice(0, 3) };
}
