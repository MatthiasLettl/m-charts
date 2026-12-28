import assert from 'node:assert/strict';

import { findLargestSize, type StylePlan } from '../../packages/m-charts/src/m-scatter/core/stylePlan.ts';
import { createRowPainter, type KernelNumbers, type KernelRamp, type NumberKernel } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

let seed = 3;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};

// The largest size of a scale without limits is the one of all rows, however few of them the search looks at.
const rowCount = 2 ** 22 + 70_001;
const floats = Float32Array.from({ length: rowCount }, () => random() < 0.01 ? [NaN, Infinity, -Infinity][Math.floor(random() * 3)]! : random() * 2_000 - 700);
floats[rowCount - 3] = 3_000.123;
const columns: Record<string, KernelNumbers> = {
  bytes: Uint8Array.from({ length: rowCount }, () => random() * 200), doubles: Float64Array.from(floats, (value) => value * 1.1), floats,
  missing: new Float32Array(rowCount).fill(NaN), signed: Int16Array.from({ length: rowCount }, () => random() * 5_000 - 4_000),
};
const createRamp = (start: number, span: number, numbers: readonly [number, number]): KernelRamp => ({ isClamped: false, span, start, to: { max: Infinity, min: 0, numbers } });
const ramps = [createRamp(0, 1, [-0, 1]), createRamp(100, 50, [2, 9]), createRamp(100, 50, [9, 2]), createRamp(-3, Infinity, [4, 5]), createRamp(0, 1e-40, [0, 1])];
const bits = (value: number) => new Uint32Array(Float32Array.of(value).buffer)[0]!;
const createPlan = (...layers: StylePlan['layers']): StylePlan => ({ bases: [0, 0, bits(1.5)], isColor: false, layers });
for (const [name, values] of Object.entries(columns)) {
  const formula: NumberKernel = { numbers: [{ op: 'column', values }, { op: 'number', value: 0.75 }], op: 'multiply' };
  for (const [index, ramp] of ramps.entries()) {
    for (const [kind, numbers] of [['column', values], ['formula', formula]] as const) {
      const sizes = new Float32Array(rowCount);
      const paint = 'op' in numbers ? { number: numbers, op: 'formula', ramp, rows: { op: 'all' } } as const : { op: 'ramp', ramp, rows: { op: 'all' }, values: numbers } as const;
      createRowPainter({ base: 0, paints: [paint] })!.paint(0, rowCount, new Uint32Array(sizes.buffer));
      const expected = sizes.reduce((most, size) => size > most ? size : most, 1.5);
      const label = `${name}, scale ${index}, ${kind}`;
      assert.equal(runNow(findLargestSize(createPlan({ channel: 2, op: 'ramp', ramp, values: numbers }), rowCount)), expected, label);
      // Sizes of the rows themselves.
      if (kind === 'column') assert.equal(runNow(findLargestSize(createPlan({ channel: 2, op: 'bits', values: new Uint32Array(sizes.buffer) }), rowCount)), expected, label);
    }
  }
}
assert.equal(runNow(findLargestSize(createPlan(), rowCount)), 1.5);
assert.equal(runNow(findLargestSize(createPlan({ channel: 2, op: 'bits', values: Uint32Array.of(bits(2), bits(Infinity), bits(7)) }), 3)), Infinity);
assert.equal(runNow(findLargestSize(createPlan({ channel: 2, op: 'bits', values: Uint32Array.of(bits(2), bits(NaN), bits(7)) }), 3)), 7);

console.log('Style plan tests passed');
