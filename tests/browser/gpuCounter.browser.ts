import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { countBins, type CountedRows, type NumberColumn } from '../../packages/m-charts/src/m-histogram/core/binCounts.ts';
import type { BinGrid } from '../../packages/m-charts/src/m-histogram/core/binGrid.ts';
import { encodeColors } from '../../packages/m-charts/src/m-histogram/core/colorClasses.ts';
import { GpuCounter } from '../../packages/m-charts/src/m-histogram-webgpu/core/gpuCounter.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function createDevice() {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter!.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', ({ error }) => { errors.push(error.message); });
  return { device, errors };
}

/** The columns arrive in the background. */
async function waitForColumn(counter: GpuCounter, values: NumberColumn, grid: BinGrid, columns = [values]) {
  counter.prepare(columns);
  for (let round = 0; round < 1000; round += 1) {
    if (await counter.count(values, grid, { colors: null, marks: null, mask: null }) !== null) return;
    await sleep(10);
  }
  throw new Error('The column did not arrive.');
}

const grid = (origin: number, size: number, firstBin: number, binCount: number, cut = 0): BinGrid => ({
  binCount, firstBin, last: cut === 0 ? origin + (firstBin + binCount) * size : Number.NaN,
  max: origin + (firstBin + binCount - cut) * size, min: origin + (firstBin + cut) * size, origin, size,
});

/** Counts on the graphics card and in plain loops, with all types and with values next to the edges of the bins. Returns what differs. */
export async function compareGpuCounts(rowCount: number) {
  const { device, errors } = await createDevice();
  let seed = 5;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32;
  const special = [0, -0, NaN, Infinity, -Infinity, Number.MAX_VALUE, -Number.MAX_VALUE, 1e-310, -1e-310, 3e-39, 2 ** 31, -(2 ** 31), 2 ** 32 - 1, 1e300, 1e-200];
  const cases: readonly (readonly [string, new (length: number) => NumberColumn, readonly BinGrid[]])[] = [
    ['float', Float32Array, [grid(0, 0.1, 0, 10), grid(-3, 1 / 3, 2, 100, 0.4), grid(1e6, 1 / 16, 0, 900)]],
    ['double', Float64Array, [grid(0, 0.1, 0, 10), grid(-3, 1 / 3, 2, 100, 0.4), grid(1.7e12, 1000, 5000, 60, 0.3), grid(1e-300, 1e-301, 0, 7), grid(-1e200, 1e199, 0, 20)]],
    ['int32', Int32Array, [grid(-50, 7.5, 0, 14), grid(-(2 ** 31), 2 ** 26, 0, 64), grid(2 ** 30, 1, 0, 50)]],
    ['uint32', Uint32Array, [grid(0, 7.5, 0, 14), grid(0, 2 ** 26, 0, 64), grid(2 ** 32 - 60, 1.5, 3, 40)]],
    ['int16', Int16Array, [grid(-50, 7.5, 0, 14), grid(-32_768, 64, 0, 1024)]],
    ['uint16', Uint16Array, [grid(-0.5, 1, 0, 30)]],
    ['int8', Int8Array, [grid(-20, 2, 1, 14, 0.5)]],
    ['uint8', Uint8Array, [grid(0, 0.7, 0, 200), grid(-0.5, 1, 0, 256)]],
  ];
  const rows = Array.from({ length: rowCount }, (_, row) => row);
  const pick = (share: number) => createRowMask(rows.filter((row) => row % 5000 > 700 && random() < share), rowCount);
  const [mask, marks] = [pick(0.7), pick(0.1)];
  const [few, many] = [3, 200].map((count) => {
    const colors = Uint32Array.from({ length: count }, () => random() * 2 ** 32);
    return encodeColors(rowCount, (_, target) => { for (let index = 0; index < target.length; index += 1) target[index] = colors[Math.floor(random() * count)]!; });
  }) as [CountedRows['colors'], CountedRows['colors']];
  const requests: Record<string, CountedRows> = {
    all: { colors: null, marks: null, mask: null }, marked: { colors: null, marks, mask: null }, visible: { colors: null, marks, mask },
    few: { colors: few, marks, mask }, many: { colors: many, marks: null, mask },
  };
  const wrong: string[] = [];
  let checked = 0;
  for (const [name, Type, grids] of cases) {
    // Small parts, as if there were many more rows.
    const counter = new GpuCounter({ device }, 1 << 23);
    const values = new Type(rowCount);
    for (let row = 0; row < rowCount; row += 1) {
      const { binCount, firstBin, origin, size } = grids[row % grids.length]!;
      const start = origin + (firstBin + Math.floor(random() * (binCount + 1))) * size;
      const kind = row % 7;
      values[row] = row % 997 === 0 ? special[Math.floor(random() * special.length)]!
        : kind < 2 ? start : kind < 4 ? start + (random() - 0.5) * 2 ** -21 * Math.abs(start) : start + random() * size;
    }
    await waitForColumn(counter, values, grids[0]!);
    for (const [index, bins] of grids.entries()) {
      for (const [key, request] of Object.entries(requests)) {
        const [expected, found] = [runNow(countBins(values, bins, request, false)), await counter.count(values, bins, request)];
        checked += 1;
        const toText = (counts: typeof expected | null) => counts && JSON.stringify([
          counts.dropped, [...counts.counts], counts.marked && [...counts.marked],
          [...counts.firstRows].map((row, place) => counts.counts[place]! > 0 ? row : 0), [...counts.firstValues].map((value) => value + 0),
        ]);
        if (toText(expected) !== toText(found)) wrong.push(`${name} ${index} ${key}`);
      }
    }
    // An application has written other values into the same arrays.
    values.fill(values[1]!, 0, rowCount >>> 1);
    const hidden = mask.slice();
    await counter.count(values, grids[0]!, { colors: null, marks: null, mask: hidden });
    hidden.fill(0, 0, 1000);
    counter.forget();
    await waitForColumn(counter, values, grids[0]!);
    const [expected, found] = [runNow(countBins(values, grids[0]!, { colors: null, marks: null, mask: hidden }, false)), await counter.count(values, grids[0]!, { colors: null, marks: null, mask: hidden })];
    checked += 1;
    if (JSON.stringify([...expected.counts]) !== JSON.stringify([...found!.counts])) wrong.push(`${name} refilled`);
    counter.dispose();
  }
  // Columns with wide and with short numbers share the colors of their rows, and nothing hides rows here.
  const counter = new GpuCounter({ device }, 1 << 23);
  const numbers = Uint8Array.from({ length: rowCount }, (_, row) => row * 7 % 97);
  const columns = [new Float64Array(numbers), new Float32Array(numbers)];
  const [bins, request] = [grid(0, 10, 0, 10), { colors: few, marks, mask: null }];
  for (const values of columns) await waitForColumn(counter, values, bins, columns);
  for (const values of columns) {
    const [expected, found] = [runNow(countBins(values, bins, request, false)), await counter.count(values, bins, request).catch(() => null)];
    checked += 1;
    if (expected.counts.join() !== found?.counts.join()) wrong.push(`${values.constructor.name} next to the other type`);
  }
  counter.dispose();
  device.destroy();
  return { checked, errors, wrong };
}

/** The time of a count without the first one, which compiles a shader. */
export async function timeGpuCounts(rowCount: number, isWide: boolean, binCount: number) {
  const { device, errors } = await createDevice();
  const values = new (isWide ? Float64Array : Float32Array)(rowCount);
  for (let row = 0; row < rowCount; row += 1) values[row] = (Math.imul(row, 0x9e3779b1) >>> 0) / 2 ** 32;
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, (_, word) => Math.imul(word + 1, 0x9e3779b1));
  const marks = mask.map((bits) => bits & 0x0f0f_0f0f);
  const colors = [3, 200].map((count) => encodeColors(rowCount, (start, target) => {
    for (let index = 0; index < target.length; index += 1) target[index] = Math.imul(start + index, 0x85ebca6b) >>> 8 & 0xffff ? (start + index) % count : 0;
  }));
  const counter = new GpuCounter({ device });
  const bins = grid(0, 1 / binCount, 0, binCount);
  const result: Record<string, number | string[]> = {};
  const startedAt = performance.now();
  await waitForColumn(counter, values, bins);
  result.upload = performance.now() - startedAt;
  const requests: Record<string, CountedRows> = {
    all: { colors: null, marks: null, mask: null }, visible: { colors: null, marks: null, mask }, marked: { colors: null, marks, mask },
    few: { colors: colors[0]!, marks: null, mask: null }, many: { colors: colors[1]!, marks: null, mask: null },
  };
  for (const [key, request] of Object.entries(requests)) {
    for (let round = 0; round < 4; round += 1) {
      const from = performance.now();
      await counter.count(values, bins, request);
      const ms = Math.round((performance.now() - from) * 10) / 10;
      if (round === 0) result[`${key} first`] = ms;
      else result[key] = Math.min(ms, result[key] as number ?? Infinity);
    }
  }
  counter.dispose();
  device.destroy();
  return { ...result, errors };
}
