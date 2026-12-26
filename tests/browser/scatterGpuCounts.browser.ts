import { defineRows, RowList } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { countHeatmapAggregation } from '../../packages/m-charts/src/m-scatter/core/aggregation.ts';
import { findBubblePlaces } from '../../packages/m-charts/src/m-scatter/core/bubblePlaces.ts';
import { findHeatmapRowsAsync, getFirstHeatmapSourceIndices, type HeatmapCounter, type HeatmapRowFinder } from '../../packages/m-charts/src/m-scatter/core/heatmap.ts';
import { countHeatmapWithGpu, findCellRowsWithGpu, type HeatmapGpuRows } from '../../packages/m-charts/src/m-scatter-webgpu/core/heatmapCounter.ts';
import { findRepeatedRowsWithGpu } from '../../packages/m-charts/src/m-scatter-webgpu/core/repeatedRows.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

type Column = Float32Array | Float64Array | Uint8Array | Uint16Array;

async function createDevice() {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter!.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', ({ error }) => { errors.push(error.message); });
  return { device, errors };
}

function createBuffer(device: GPUDevice, { buffer, byteLength, byteOffset }: ArrayBufferView): GPUBuffer {
  const target = device.createBuffer({ size: Math.ceil(byteLength / 4) * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
  const bytes = new Uint8Array(target.size);
  bytes.set(new Uint8Array(buffer, byteOffset, byteLength));
  device.queue.writeBuffer(target, 0, bytes);
  return target;
}

/** Stores a column like the renderer. */
function upload(device: GPUDevice, values: Column): HeatmapGpuRows['x'] {
  if (!(values instanceof Float64Array)) {
    const storageMode = values instanceof Uint8Array ? 1 : values instanceof Uint16Array ? 2 : 0;
    return { buffer: createBuffer(device, values), encoding: { offset: 0, scale: 1 }, storageMode, values };
  }
  const offset = values[0]!;
  return { buffer: createBuffer(device, Float32Array.from(values, (value) => (value - offset) / 1000)), encoding: { offset, scale: 1000 }, storageMode: 0, values };
}

/** Counts and selects on the graphics card and in a plain loop, with values on the edges of cells and next to them. Returns what differs. */
export async function compareHeatmapCounts(rowCount: number) {
  const { device, errors } = await createDevice();
  let seed = 5;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32;
  const [columns, lines] = [37, 23];
  const special = [0, -0, NaN, Infinity, -Infinity, 1e-40, -1e-40, 3e38];
  const cases: readonly (readonly [string, new (length: number) => Column, number, number])[] = [
    ['float', Float32Array, 0.1, 0.7], ['float until zero', Float32Array, -1, 0], ['float around zero', Float32Array, -1, 1],
    ['double', Float64Array, -3, 1 / 3], ['time', Float64Array, 1.7e12, 1.7e12 + 86_400_000],
    ['uint8', Uint8Array, 3, 201], ['uint16', Uint16Array, 100.5, 50_000.25],
  ];
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() * 2 ** 32);
  const marks = Uint32Array.from(mask, (_, word) => word % 50 < 10 ? 0 : random() * 2 ** 32);
  marks[marks.length - 1]! &= 2 ** (rowCount % 32) - 1;
  const [visible, all, selected] = [mask, new Uint32Array(mask.length).fill(-1), marks].map((words) => createBuffer(device, words)) as [GPUBuffer, GPUBuffer, GPUBuffer];
  const wrong: string[] = [];
  let checked = 0;
  for (const [name, Type, min, max] of cases) {
    const fill = (binCount: number) => {
      const values = new Type(rowCount);
      for (let row = 0; row < rowCount; row += 1) {
        const edge = min + (max - min) * Math.floor(random() * (binCount + 1)) / binCount;
        values[row] = row % 997 === 1 ? special[Math.floor(random() * special.length)]!
          : row % 20 === 0 ? edge : row % 20 === 1 ? edge + (random() - 0.5) * 2 ** -22 * Math.abs(edge) : min + (max - min) * (random() * 1.1 - 0.05);
      }
      return values;
    };
    const [x, y] = [fill(columns), fill(lines)];
    const [gpuX, gpuY] = [upload(device, x), upload(device, y)];
    for (const isWhole of [true, false]) {
      let answers = 0;
      const counter: HeatmapCounter = async (_, { end, grid, start }) => {
        const found = await countHeatmapWithGpu(device, grid, {
          end, selected: isWhole ? null : selected, start, visible: isWhole ? all : visible, x: gpuX, y: gpuY,
        }, () => true);
        if (found !== null) answers += 1;
        return found;
      };
      const work = countHeatmapAggregation({ ...isWhole ? {} : { activeMask: mask }, x, y: { y } }, defineRows({
        heatBinPx: 10, hoverSourceIndex: null, mode: 'heatmap' as const,
        subplots: [{ plotHeightPx: lines * 10, plotId: 'y', plotWidthPx: columns * 10, yKey: 'y', yRange: { max, min } }], xRange: { max, min },
      }, 'selectedSourceIndices', isWhole ? new Uint32Array(0) : new RowList(marks, rowCount)), undefined, undefined, counter);
      let step = work.next();
      while (step.done !== true) {
        await step.value;
        step = work.next();
      }
      const subplot = step.value.subplots[0]!;
      const cells = Array.from({ length: columns * lines }, () => ({ count: 0, first: [] as number[], selected: 0 }));
      for (let row = 0; row < rowCount; row += 1) {
        const isMarked = (words: Uint32Array) => (words[row >>> 5]! >>> (row & 31) & 1) === 1;
        if (!isWhole && !isMarked(mask)) continue;
        if (!(x[row]! >= min && x[row]! <= max && y[row]! >= min && y[row]! <= max)) continue;
        const [column, line] = [Math.min(columns - 1, Math.trunc((x[row]! - min) / (max - min) * columns)), Math.min(lines - 1, Math.trunc((y[row]! - min) / (max - min) * lines))];
        const cell = cells[line * columns + column]!;
        cell.count += 1;
        if (cell.first.length < 5) cell.first.push(row);
        if (!isWhole && isMarked(marks)) cell.selected += 1;
      }
      checked += 1;
      if (answers !== 1) wrong.push(`${name} ${isWhole}: not counted on the graphics card`);
      const differs = cells.filter(({ count, first, selected: selectedCount }, cell) => subplot.counts[cell] !== count || subplot.selectedCounts[cell] !== selectedCount ||
        [...getFirstHeatmapSourceIndices(subplot, cell, 5) ?? []].join() !== first.join());
      if (differs.length > 0) wrong.push(`${name} ${isWhole}: ${differs.length} cells differ`);

      // The rows of some cells, also those that a filter hides.
      const isMarked = Uint8Array.from(cells, () => random() < 0.4 ? 1 : 0);
      let found = 0;
      const finder: HeatmapRowFinder = async (_, { end, grid, start }, marked) => {
        const rows = await findCellRowsWithGpu(device, grid, marked, { end, rowCount, start, x: gpuX, y: gpuY }, () => true);
        if (rows !== null) found += 1;
        return rows;
      };
      const rowsOfCells = [await findHeatmapRowsAsync(subplot, isMarked, () => true, finder), await findHeatmapRowsAsync(subplot, isMarked, () => true)];
      const expected = new Uint32Array(mask.length);
      for (let row = 0; row < rowCount; row += 1) {
        if (!(x[row]! >= min && x[row]! <= max && y[row]! >= min && y[row]! <= max)) continue;
        const [column, line] = [Math.min(columns - 1, Math.trunc((x[row]! - min) / (max - min) * columns)), Math.min(lines - 1, Math.trunc((y[row]! - min) / (max - min) * lines))];
        if (isMarked[line * columns + column] === 1) expected[row >>> 5]! |= 1 << (row & 31);
      }
      if (found !== 1) wrong.push(`${name} ${isWhole}: rows not found on the graphics card`);
      rowsOfCells.forEach((rows, index) => {
        if (String(rows) !== String(expected)) wrong.push(`${name} ${isWhole}: other rows ${index === 0 ? 'from the graphics card' : 'in slices'}`);
      });
    }
    gpuX.buffer.destroy();
    gpuY.buffer.destroy();
  }
  device.destroy();
  return { checked, errors, wrong };
}

/** Finds bubbles with the marks from the graphics card and without them. Returns what differs. */
export async function compareBubblePlaces(rowCount: number) {
  const { device, errors } = await createDevice();
  let seed = 9;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32;
  const special = [0, -0, NaN, Infinity, -Infinity, 1e-40, 3e38, 1e300];
  // Few rows share a place, many do, and nearly all.
  const cases: readonly (readonly [string, new (length: number) => Column, new (length: number) => Column, number])[] = [
    ['float', Float32Array, Float32Array, 1e6], ['double', Float64Array, Float64Array, 3e3], ['float and double', Float32Array, Float64Array, 700],
    ['uint8 and uint16', Uint8Array, Uint16Array, 5e4], ['uint16 and float', Uint16Array, Float32Array, 100],
  ];
  const wrong: string[] = [];
  const marked: Record<string, number> = {};
  for (const [name, X, Y, steps] of cases) {
    const fill = (Type: new (length: number) => Column) => {
      const values = new Type(rowCount);
      for (let row = 0; row < rowCount; row += 1) {
        values[row] = row % 997 === 1 ? special[Math.floor(random() * special.length)]! : Math.floor(random() * steps) / (Type === Float32Array || Type === Float64Array ? 7 : 1);
      }
      return values;
    };
    const [x, y] = [fill(X), fill(Y)];
    const [gpuX, gpuY] = [upload(device, x), upload(device, y)];
    const repeated = await findRepeatedRowsWithGpu(device, { rowCount, x: gpuX, y: gpuY }, () => true);
    gpuX.buffer.destroy();
    gpuY.buffer.destroy();
    if (repeated === null) {
      wrong.push(`${name}: not found on the graphics card`);
      continue;
    }
    marked[name] = repeated.reduce((count, word) => {
      for (let bits = word; bits !== 0; bits &= bits - 1) count += 1;
      return count;
    }, 0);
    const [actual, expected] = [repeated, null].map((marks) => runNow(findBubblePlaces({ x }, y, marks)));
    for (const key of ['count', 'counts', 'firstRows', 'isShared', 'isSingle', 'lastRows', 'singleCount', 'x', 'y'] as const) {
      if (String(actual![key]) !== String(expected![key])) wrong.push(`${name}: other ${key}`);
    }
  }
  device.destroy();
  return { errors, marked, wrong };
}
