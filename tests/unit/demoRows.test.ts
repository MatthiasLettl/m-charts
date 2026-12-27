import assert from 'node:assert/strict';

import { getDemoSizes, getLargeSizes, isLargeSize, MAX_HISTOGRAM_STREAM_ROWS, parseDemoRows } from '../../apps/demo/src/state/demoRows.ts';

// All tests run in one process, so the others get their globals back at the end.
const names = ['matchMedia', 'navigator', 'screen'] as const;
const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

function setDevice({ cores = 12, deviceMemory, hasGpu = true, height = 1080, isTouch = false, width = 1920 }: {
  readonly cores?: number; readonly deviceMemory?: number; readonly hasGpu?: boolean; readonly height?: number; readonly isTouch?: boolean; readonly width?: number;
}) {
  const values = { matchMedia: () => ({ matches: isTouch }), navigator: { deviceMemory, hardwareConcurrency: cores, ...(hasGpu ? { gpu: {} } : {}) }, screen: { height, width } };
  for (const name of names) Object.defineProperty(globalThis, name, { configurable: true, value: values[name], writable: true });
}
const read = (rows: string, limit?: number) => parseDemoRows(new URLSearchParams({ points: rows }), limit);

// Safari and Firefox do not tell how much memory there is.
for (const deviceMemory of [undefined, 8, 32]) {
  setDevice({ deviceMemory });
  assert.deepEqual(getDemoSizes(), [1_000_000, 10_000_000, 25_000_000, 100_000_000]);
}
assert.deepEqual(getDemoSizes(MAX_HISTOGRAM_STREAM_ROWS), [1_000_000, 10_000_000, 25_000_000]);
// Links keep any number of rows that fits.
assert.equal(read('1000'), 1000);
assert.equal(read('400000000'), 100_000_000);
assert.equal(read('100000000', MAX_HISTOGRAM_STREAM_ROWS), 25_000_000);
for (const wrong of ['', '-5', '0', '1.5', 'many']) assert.equal(read(wrong), 1_000_000);
assert.equal(parseDemoRows(new URLSearchParams()), 1_000_000);

// More than that is for charts with compact columns on strong computers with WebGPU.
assert.deepEqual(getLargeSizes(), [250_000_000, 1_000_000_000]);
const readLarge = (rows: string) => parseDemoRows(new URLSearchParams({ points: rows }), undefined, getLargeSizes());
assert.equal(readLarge('1000000000'), 1_000_000_000);
assert.equal(readLarge('5000000000'), 1_000_000_000);
assert.deepEqual([100_000_000, 100_000_001].map(isLargeSize), [false, true]);
setDevice({ cores: 8 });
assert.deepEqual(getLargeSizes(), [250_000_000]);
for (const weak of [{ cores: 4 }, { deviceMemory: 4 }, { hasGpu: false }, { isTouch: true }]) {
  setDevice(weak);
  assert.deepEqual(getLargeSizes(), []);
  assert.equal(readLarge('1000000000'), getDemoSizes().at(-1));
}

setDevice({ deviceMemory: 4 });
assert.equal(getDemoSizes().at(-1), 25_000_000);
setDevice({ height: 1180, isTouch: true, width: 820 });
assert.equal(getDemoSizes().at(-1), 25_000_000);
setDevice({ deviceMemory: 8, height: 844, isTouch: true, width: 390 });
assert.equal(getDemoSizes().at(-1), 10_000_000);
assert.equal(read('25000000'), 10_000_000);

names.forEach((name, index) => {
  if (before[index] === undefined) Reflect.deleteProperty(globalThis, name);
  else Object.defineProperty(globalThis, name, before[index]);
});
console.log('demo rows tests passed');
