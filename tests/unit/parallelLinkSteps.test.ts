import assert from 'node:assert/strict';

import { createAxisSteps, readAxisSteps } from '../../packages/m-charts/src/m-parallel/engine/linkAdapter.ts';

/** The steps of an axis that linked charts count are the same for typed columns, which a kernel reads, and for others. */

let seed = 9;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const rowCount = 40_003;
const special = [Number.NaN, Infinity, -Infinity, 0, -0, 10, 90, 89.999999, 10.000001, 1e300, -1e300];

for (const Type of [Float32Array, Float64Array, Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array]) {
  const values = Type.from({ length: rowCount }, (_, row) => special[row] ?? random() * 120 - 10);
  for (const domain of [{ max: 90, min: 10 }, { max: 0.3, min: 0.1 }, { max: 100, min: 100 }, { max: 300, min: -20 }]) {
    const steps = createAxisSteps(domain);
    const found = readAxisSteps(values, rowCount, steps);
    const expected = Array.from(values, (value) => value >= domain.min && value <= domain.max ? steps.toStep(value) : -1);
    assert.deepEqual([...found], expected, `${Type.name} from ${domain.min} to ${domain.max}`);
    assert.deepEqual(readAxisSteps(Array.from(values), rowCount, steps), found);
  }
}
const { toStep } = createAxisSteps({ max: 90, min: 10 });
assert.deepEqual([10, 90, 50].map(toStep), [0, 1023, 512]);
