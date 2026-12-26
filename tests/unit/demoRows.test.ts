import assert from 'node:assert/strict';

import { getDemoSizes, MAX_HISTOGRAM_STREAM_ROWS, parseDemoRows } from '../../apps/demo/src/state/demoRows.ts';

// All tests run in one process, so the others get their globals back at the end.
const names = ['matchMedia', 'navigator', 'screen'] as const;
const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

function setDevice({ deviceMemory, height = 1080, isTouch = false, width = 1920 }: {
  readonly deviceMemory?: number; readonly height?: number; readonly isTouch?: boolean; readonly width?: number;
}) {
  const values = { matchMedia: () => ({ matches: isTouch }), navigator: { deviceMemory }, screen: { height, width } };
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
