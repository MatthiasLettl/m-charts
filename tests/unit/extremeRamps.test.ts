import assert from 'node:assert/strict';

import { createClientDataView } from '../../packages/m-charts/src/client-data-view/index.ts';
import { fitsInFloats, getRowStyle } from '../../packages/m-charts/src/client-data-view/core/rowStyles.ts';
import { canPaint } from '../../packages/m-charts/src/m-scatter/core/paintJob.ts';

const values = Float64Array.of(0, 1, 2);
const isLookedUp = (span: number, start = 0) => {
  const ramp = { isClamped: true, span, start, to: { colors: [0xff, 0xff00_00ff] } } as const;
  const rows = { op: 'all' } as const;
  const hasShader = canPaint({ bases: [0, 0], isColor: true, layers: [{ channel: 0, op: 'ramp', ramp, values }] });
  assert.equal(hasShader, fitsInFloats(ramp));
  assert.equal(getRowStyle({ base: 0, paints: [{ op: 'ramp', ramp, rows, values }] }) !== null, hasShader);
  return hasShader;
};
for (const span of [1, -1, 1e-30, 1e30, -1e30, Infinity]) assert.ok(isLookedUp(span), `${span}`);
// A shader would see zero or an infinite number instead of the scale.
for (const span of [1e50, -1e50, 1e39, 1e-50, -1e-50]) assert.ok(!isLookedUp(span), `${span}`);
for (const span of [1e37, Infinity]) assert.ok(isLookedUp(span, 1e38) && !isLookedUp(span, 1e39), 'a start that no float has');

// Without a finite span, many rows look like a few.
{
  const read = (rowCount: number) => createClientDataView({
    dataset: { fields: { value: { kind: 'numeric', values: Float64Array.from({ length: rowCount }, (_, row) => [-1e308, 0, 1e308, NaN][row % 4]!) } }, rowCount },
    state: { styles: [{ channels: { size: { domain: [-1e308, 1e308], field: 'value', op: 'continuous', range: [2, 9] } }, id: 'size' }] },
  }).evaluate().styles.size!;
  const [few, many] = [read(4), read(70_000)];
  for (const key of ['assigned', 'values'] as const) assert.deepEqual([...many[key].subarray(-4)], [...few[key]], key);
}

console.log('Extreme ramp tests passed');
