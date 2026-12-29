import assert from 'node:assert/strict';

import { runInSlices, runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';
import { checkXOrder, getKnownXOrder, invalidateXOrder, isSortedXRange, isXSorted, withXOrder } from '../../packages/m-charts/src/xy-plot/core/xOrder.ts';

function sortSlowly(values: Float64Array): number[] {
  return Array.from(values, (_, row) => row).sort((left, right) => {
    const finite = Number(Number.isFinite(values[right])) - Number(Number.isFinite(values[left]));
    if (finite !== 0 || !Number.isFinite(values[left])) return finite || left - right;
    return values[left]! - values[right]! || left - right;
  });
}

// Orders rows like a stable sort and puts missing values last.
let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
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

// The order does not calculate the styles of all rows, which only have a getter until somebody needs them.
{
  let readCount = 0;
  const columns = { x: Float64Array.of(3, 1, 2), get colors() { readCount += 1; return Uint32Array.of(7, 8, 9); } };
  for (const ordered of [withXOrder(columns), getKnownXOrder(columns)!]) {
    assert.deepEqual(Object.keys(ordered), ['x', 'colors', 'xOrder']);
    assert.deepEqual(Array.from((ordered as { xOrder?: Uint32Array }).xOrder!), [1, 2, 0]);
    assert.equal(readCount, 0);
  }
  assert.deepEqual(Array.from(withXOrder(columns).colors), [7, 8, 9]);
}

// Many rows are checked in steps, with the same answer.
const STEP = 2 ** 22;
const COUNT = 2 * STEP + 5;
const changes: Record<string, number>[] = [
  {}, { 0: 9 }, { 1: 0 }, { [STEP]: 1 }, { [STEP + 1]: 1 }, { [2 * STEP]: 1 }, { [COUNT - 1]: 1 },
  { 0: -Infinity }, { [STEP]: -Infinity }, { [COUNT - 1]: Infinity }, { 5: Infinity }, { [COUNT - 1]: Number.NaN }, { [STEP]: Number.NaN },
  { [COUNT - 2]: Number.NaN, [COUNT - 1]: -Infinity },
];
for (const Values of [Float32Array, Float64Array, Uint32Array, Uint16Array]) {
  for (const change of changes) {
    const values = new Values(COUNT + 1).subarray(1).map((_, row) => 2 + Math.floor(row / 200));
    for (const [row, value] of Object.entries(change)) values[Number(row)] = value;
    const expected = isSortedXRange(values, 0, COUNT);
    assert.equal(runNow(checkXOrder(values)), expected, `${Values.name} ${JSON.stringify(change)}`);
    assert.equal(isXSorted(values), expected);
  }
}
const changing = new Float32Array(COUNT);
const check = checkXOrder(changing);
check.next();
changing[0] = 1;
invalidateXOrder(changing);
assert.equal(await runInSlices(check, () => true), false, 'values can change meanwhile');

console.log('X order tests passed');
