import assert from 'node:assert/strict';

import { withXOrder } from '../../packages/m-charts/src/xy-plot/core/xOrder.ts';

function sortSlowly(values: Float64Array): number[] {
  return Array.from(values, (_, row) => row).sort((left, right) => {
    const finite = Number(Number.isFinite(values[right])) - Number(Number.isFinite(values[left]));
    if (finite !== 0 || !Number.isFinite(values[left])) return finite || left - right;
    return values[left]! - values[right]! || left - right;
  });
}

// Orders rows like a stable sort and puts missing values last.
let state = 11;
const random = () => (state = (state * 1_103_515_245 + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const cases = [
  [3, 1, 2], [2, 1], [Number.NaN, 2, Number.NaN, 1, Infinity], [Number.NaN, Number.NaN, 1],
  // One sorted part per series, with an odd number of parts.
  Array.from({ length: 700 }, (_, row) => row % 100),
  ...Array.from({ length: 20 }, (_, size) => Array.from({ length: size * 7 }, () =>
    random() < 0.1 ? Number.NaN : Math.floor(random() * 20))),
];
for (const values of cases) {
  const x = Float64Array.from(values);
  const { xOrder } = withXOrder({ x });
  assert.deepEqual(Array.from(xOrder ?? x.keys()), sortSlowly(x));
}

console.log('X order tests passed');
