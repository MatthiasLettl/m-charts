import { defineRows, RowList } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { countHeatmapAggregation } from '../../packages/m-charts/src/m-scatter/core/aggregation.ts';
import { ScatterAggregationProvider } from '../../packages/m-charts/src/m-scatter/core/aggregationProvider.ts';
import { BubbleCache } from '../../packages/m-charts/src/m-scatter/core/bubbleCache.ts';
import { findBubblePlaces } from '../../packages/m-charts/src/m-scatter/core/bubblePlaces.ts';
import { createPixelGrid, type BubbleView } from '../../packages/m-charts/src/m-scatter/core/bubbles.ts';
import { findHeatmapRowsAsync, getFirstHeatmapSourceIndices, type HeatmapCounter, type HeatmapRowFinder } from '../../packages/m-charts/src/m-scatter/core/heatmap.ts';
import { BubbleGpuMemory, countBubblesWithGpu } from '../../packages/m-charts/src/m-scatter-webgpu/core/bubbleCounter.ts';
import { getCompactBytes, getCompactEncoding, isCompact, type CompactColumn } from '../../packages/m-charts/src/m-scatter-webgpu/core/compactColumn.ts';
import { countHeatmapWithGpu, findCellRowsWithGpu, type HeatmapGpuRows } from '../../packages/m-charts/src/m-scatter-webgpu/core/heatmapCounter.ts';
import { findRepeatedRowsWithGpu } from '../../packages/m-charts/src/m-scatter-webgpu/core/repeatedRows.ts';
import { runNow, type RowWork } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

type Column = CompactColumn | Float32Array | Float64Array;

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
  if (isCompact(values)) {
    return { buffer: createBuffer(device, getCompactBytes(values, 0, values.length)), encoding: getCompactEncoding(values), storageMode: values.BYTES_PER_ELEMENT as 1 | 2, values };
  }
  if (values instanceof Float32Array) return { buffer: createBuffer(device, values), encoding: { offset: 0, scale: 1 }, storageMode: 0, values };
  const offset = values[0]!;
  return { buffer: createBuffer(device, Float32Array.from(values, (value) => (value - offset) / 1000)), encoding: { offset, scale: 1000 }, storageMode: 0, values };
}

const numberRows = (rowCount: number) => Float64Array.from({ length: rowCount }, (_, row) => row);

/** X without a buffer of its own. The renderer passes the one of Y. */
const asRowNumbers = (y: HeatmapGpuRows['y'], values: Column): HeatmapGpuRows['x'] => ({ ...y, encoding: { offset: 0, scale: 1 }, storageMode: 3, values });

async function finish<T>(work: RowWork<T>): Promise<T> {
  for (;;) {
    const step = work.next();
    if (step.done === true) return step.value;
    await step.value;
  }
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
    ['int8', Int8Array, -100, 99.5], ['int16', Int16Array, -20_000.25, 30_000.75], ['row numbers and uint8', Uint8Array, 3, 201],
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
    const [x, y] = [name.startsWith('row numbers') ? numberRows(rowCount) : fill(columns), fill(lines)];
    const [left, right] = name.startsWith('row numbers') ? [0.5, rowCount - 100.5] : [min, max];
    const gpuY = upload(device, y);
    const gpuX = name.startsWith('row numbers') ? asRowNumbers(gpuY, x) : upload(device, x);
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
        subplots: [{ plotHeightPx: lines * 10, plotId: 'y', plotWidthPx: columns * 10, yKey: 'y', yRange: { max, min } }], xRange: { max: right, min: left },
      }, 'selectedSourceIndices', isWhole ? new Uint32Array(0) : new RowList(marks, rowCount)), undefined, undefined, counter);
      const subplot = (await finish(work)).subplots[0]!;
      const cells = Array.from({ length: columns * lines }, () => ({ count: 0, first: [] as number[], selected: 0 }));
      for (let row = 0; row < rowCount; row += 1) {
        const isMarked = (words: Uint32Array) => (words[row >>> 5]! >>> (row & 31) & 1) === 1;
        if (!isWhole && !isMarked(mask)) continue;
        if (!(x[row]! >= left && x[row]! <= right && y[row]! >= min && y[row]! <= max)) continue;
        const [column, line] = [Math.min(columns - 1, Math.trunc((x[row]! - left) / (right - left) * columns)), Math.min(lines - 1, Math.trunc((y[row]! - min) / (max - min) * lines))];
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
        if (!(x[row]! >= left && x[row]! <= right && y[row]! >= min && y[row]! <= max)) continue;
        const [column, line] = [Math.min(columns - 1, Math.trunc((x[row]! - left) / (right - left) * columns)), Math.min(lines - 1, Math.trunc((y[row]! - min) / (max - min) * lines))];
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
    ['int8 and int16', Int8Array, Int16Array, 5e4], ['row numbers and uint8', Float64Array, Uint8Array, 5e4],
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
    const [x, y] = [name.startsWith('row numbers') ? numberRows(rowCount) : fill(X), fill(Y)];
    const gpuY = upload(device, y);
    const gpuX = name.startsWith('row numbers') ? asRowNumbers(gpuY, x) : upload(device, x);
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
    for (const key of ['count', 'counts', 'firstRows', 'isShared', 'isSingle', 'singleCount', 'x', 'y'] as const) {
      if (String(actual![key]) !== String(expected![key])) wrong.push(`${name}: other ${key}`);
    }
  }
  device.destroy();
  return { errors, marked, wrong };
}

interface PlainBubble { count: number; first: number; selected: number; x: number; y: number }

/** The bubbles that a view has to show, found in the plainest way. */
function pickPlainly(places: readonly PlainBubble[], view: BubbleView, hasSelection: boolean) {
  const { limit, xRange, yRange } = view;
  const all = places.filter(({ x, y }) => x >= xRange.min && x <= xRange.max && y >= yRange.min && y <= yRange.max);
  let shown = all;
  if (all.length > limit) {
    const { columnCount, lineCount, xOrigin, xScale, yOrigin, yScale } = createPixelGrid(view, hasSelection);
    const cells = new Map<string, PlainBubble[]>();
    for (const place of [...all].sort((left, right) => right.count - left.count || right.first - left.first)) {
      const cell = [
        Math.min(columnCount - 1, Math.floor(place.x * xScale) - xOrigin), Math.min(lineCount - 1, Math.floor(place.y * yScale) - yOrigin), place.selected > 0,
      ].join();
      const others = cells.get(cell);
      if (others === undefined) cells.set(cell, [place]);
      else others.push(place);
    }
    const keep = (depth: number) => [...cells.values()].flatMap((cell) => cell.slice(0, depth));
    shown = [4, 3, 2, 1].map(keep).find(({ length }) => length <= limit) ?? keep(1).slice(0, limit);
  }
  return { shown: [...shown].sort((left, right) => left.x - right.x || left.y - right.y), total: all.length };
}

/** Counts bubbles on the graphics card, on the page and in a plain loop. Returns what differs. */
export async function compareBubbles(rowCount: number) {
  const { device, errors } = await createDevice();
  let seed = 3;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32;
  const special = [0, -0, NaN, Infinity, -Infinity, 1e-40, -1e-40, 3e38];
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() * 2 ** 32);
  const marks = Uint32Array.from(mask, () => random() < 0.02 ? random() * 2 ** 32 : 0);
  marks[marks.length - 1]! &= 2 ** (rowCount % 32) - 1;
  const [visible, all, selected] = [mask, new Uint32Array(mask.length).fill(-1), marks].map((words) => createBuffer(device, words)) as [GPUBuffer, GPUBuffer, GPUBuffer];
  const isMarked = (words: Uint32Array, row: number) => (words[row >>> 5]! >>> (row & 31) & 1) === 1;
  const cases: readonly (readonly [string, new (length: number) => Column, new (length: number) => Column, number, number])[] = [
    ['float', Float32Array, Float32Array, -3e3, 3e3], ['float with few places', Float32Array, Float32Array, -40, 40],
    ['uint16', Uint16Array, Uint16Array, 0, 900], ['int8 and int16', Int8Array, Int16Array, -100, 100],
    ['uint8 and float', Uint8Array, Float32Array, 0, 200], ['row numbers', Float64Array, Uint16Array, 0, 5e4],
  ];
  const wrong: string[] = [];
  const passes: Record<string, number> = {};
  for (const [name, X, Y, min, max] of cases) {
    const fill = (Type: new (length: number) => Column) => {
      const values = new Type(rowCount);
      const isWhole = Type !== Float32Array && Type !== Float64Array;
      for (let row = 0; row < rowCount; row += 1) {
        // Some places have many rows.
        const value = Math.floor(min + (max - min) * (row % 3 === 0 ? random() ** 6 : random()));
        values[row] = row % 997 === 1 ? special[Math.floor(random() * special.length)]! : isWhole ? value : value / 7;
      }
      return values;
    };
    const isNumbered = name === 'row numbers';
    const x = isNumbered ? Float64Array.from({ length: rowCount }, (_, row) => row) : fill(X);
    const y = fill(Y);
    const gpuY = upload(device, y);
    const gpuX = isNumbered ? { ...gpuY, storageMode: 3 as const, values: x } : upload(device, x);
    // The same memory for all of them, as when someone filters and selects.
    const memories = new Map<number, BubbleGpuMemory>();
    for (const [hasFilter, hasSelection] of [[false, false], [true, true], [true, false], [false, true]] as const) {
      const groups = new Map<number, Map<number, PlainBubble>>();
      for (let row = 0; row < rowCount; row += 1) {
        const [left, top] = [x[row]! + 0, y[row]! + 0];
        if (!Number.isFinite(left) || !Number.isFinite(top) || (hasFilter && !isMarked(mask, row))) continue;
        let column = groups.get(left);
        if (column === undefined) groups.set(left, column = new Map());
        let place = column.get(top);
        if (place === undefined) column.set(top, place = { count: 0, first: row, selected: 0, x: left, y: top });
        place.count += 1;
        if (hasSelection && isMarked(marks, row)) place.selected += 1;
      }
      const places = [...groups.values()].flatMap((column) => [...column.values()]);
      const end = isNumbered ? rowCount : max / (X === Float32Array ? 7 : 1);
      const yEnd = max / (Y === Float32Array ? 7 : 1);
      const columns = { ...hasFilter ? { activeMask: mask } : {}, x, y: { y } } as Parameters<BubbleCache['collect']>[0];
      // With few slots the rows need many passes, and with a wrong estimate some of them have to be split.
      for (const [maxSlots, rowEstimate] of [[2 ** 24, null], [2 ** 14, null], [2 ** 16, 100]] as const) {
        let count = 0;
        const caches = [new BubbleCache(), new BubbleCache()];
        const memory = memories.get(maxSlots) ?? new BubbleGpuMemory();
        memories.set(maxSlots, memory);
        for (const [from, to] of [[0, 1], [0.2, 0.31], [0.1, 0.9]] as const) {
          const view: BubbleView = {
            hoverRows: [], limit: 40_000, plotHeightPx: 230, plotId: 'y', plotWidthPx: 310, xRange: { max: end * to, min: end * from }, yKey: 'y',
            yRange: { max: yEnd * to, min: yEnd * from },
          };
          const selection = hasSelection ? new RowList(marks, rowCount) : undefined;
          const [found, slow] = [await finish(caches[0]!.collect(columns, y, selection, view, {
            countBubbles: async (query, isCurrent) => {
              const answer = await countBubblesWithGpu(
                device, { ...query, rowEstimate: rowEstimate ?? query.rowEstimate },
                { selected: hasSelection ? selected : null, visible: hasFilter ? visible : all, x: gpuX, y: gpuY }, isCurrent, { maxSlots, memory },
              );
              if (answer !== null) count += 1;
              return answer;
            },
            findRepeatedRows: () => null,
          })), await finish(caches[1]!.collect(columns, y, selection, view))];
          const expected = pickPlainly(places, view, hasSelection);
          const title = `${name} ${hasFilter} ${hasSelection} ${maxSlots} ${from}`;
          for (const [kind, { bubbles }] of [['graphics card', found], ['page', slow]] as const) {
            if (bubbles.totalAggregateCount !== expected.total) wrong.push(`${title}: ${bubbles.totalAggregateCount} instead of ${expected.total} on the ${kind}`);
            const read = (key: keyof PlainBubble) => expected.shown.map((place) => place[key]).join();
            for (const [key, column] of [
              ['x', bubbles.centerX], ['y', bubbles.centerY], ['count', bubbles.counts], ['first', bubbles.firstRows], ['selected', bubbles.selectedCounts],
            ] as const) if (Array.from(column, (value) => value + 0).join() !== read(key)) wrong.push(`${title}: other ${key} on the ${kind}`);
          }
        }
        passes[`${name} ${hasFilter} ${hasSelection} ${maxSlots}`] = count;
      }
    }
    for (const memory of memories.values()) memory.dispose();
    gpuY.buffer.destroy();
    if (!isNumbered) gpuX.buffer.destroy();
  }
  device.destroy();
  return { errors, passes, wrong };
}

/** Counts new rows on top of known counts on the graphics card, and all rows on the page. Returns what differs. */
export async function compareStreamedCounts(rowCount: number) {
  const { device, errors } = await createDevice();
  let seed = 11;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32;
  const x = Float32Array.from({ length: rowCount }, (_, row) => row % 997 === 1 ? NaN : Math.floor(random() * 300) / 7);
  const y = Uint16Array.from(x, () => Math.floor(random() * 200));
  const [mask, marks] = [0.5, 0.1].map((share) => Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() < share ? random() * 2 ** 32 : 0)) as [Uint32Array, Uint32Array];
  const [gpuX, gpuY] = [upload(device, x), upload(device, y)];
  const visible = createBuffer(device, mask);
  const wrong: string[] = [];
  const starts: Record<string, number[]> = {};
  for (const mode of ['heatmap', 'bubble'] as const) {
    for (const hasSelection of [false, true]) {
      const asked: number[] = starts[`${mode} ${hasSelection}`] = [];
      const provider = new ScatterAggregationProvider();
      const rows = hasSelection ? new RowList(marks.subarray(0, 100), 3_200) : new Uint32Array(0);
      const request = defineRows({
        heatBinPx: 10, hoverSourceIndex: null, mode, subplots: [{ plotHeightPx: 300, plotId: 'y', plotWidthPx: 400, yKey: 'y', yRange: { max: 190, min: 0 } }], xRange: { max: 40, min: 1 },
      }, 'selectedSourceIndices', rows);
      const bits = createBuffer(device, Uint32Array.from(marks, (word, index) => index < 100 ? word : 0));
      for (const count of [1_100_003, 1_100_100, 1_500_000, rowCount]) {
        provider.append();
        const columns = { activeMask: mask.subarray(0, Math.ceil(count / 32)), ids: [], x: x.subarray(0, count), y: { y: y.subarray(0, count) } };
        const buffers = { visible, x: gpuX, y: gpuY };
        const actual = await finish(provider.start(columns, request, {
          countBubbles: async (query, isCurrent) => {
            asked.push(query.start ?? 0);
            return countBubblesWithGpu(device, query, { ...buffers, selected: query.selection === null ? null : bits }, isCurrent);
          },
          countHeatmap: async (_, { end, grid, start }) => {
            asked.push(start);
            return countHeatmapWithGpu(device, grid, { ...buffers, end, selected: hasSelection ? bits : null, start }, () => true);
          },
          findRepeatedRows: () => null,
        }));
        const expected = runNow(new ScatterAggregationProvider().start(columns, request));
        const read = ({ subplots: [subplot] }: typeof actual) => [
          subplot!.counts, subplot!.selectedCounts, ...'centerX' in subplot! ? [subplot.centerX, subplot.centerY, [subplot.singletonCount]] : [[subplot!.populatedCellCount]],
        ].map((column) => Array.from(column, (value) => value + 0).join());
        const [left, right] = [read(actual), read(expected)];
        left.forEach((column, index) => { if (column !== right[index]) wrong.push(`${mode} ${hasSelection} ${count}: other column ${index}`); });
      }
      bits.destroy();
    }
  }
  device.destroy();
  return { errors, starts, wrong };
}
