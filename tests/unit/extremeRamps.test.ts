import assert from 'node:assert/strict';

import { fitsInFloats, getRowStyle } from '../../packages/m-charts/src/client-data-view/core/rowStyles.ts';
import { canPaint } from '../../packages/m-charts/src/m-scatter/core/paintJob.ts';

const values = Float64Array.of(0, 1, 2);
const isLookedUp = (span: number) => {
  const ramp = { isClamped: true, span, start: 0, to: { colors: [0xff, 0xff00_00ff] } } as const;
  const rows = { op: 'all' } as const;
  const hasShader = canPaint({ bases: [0, 0], isColor: true, layers: [{ channel: 0, op: 'ramp', ramp, values }] });
  assert.equal(hasShader, fitsInFloats(ramp));
  assert.equal(getRowStyle({ base: 0, paints: [{ op: 'ramp', ramp, rows, values }] }) !== null, hasShader);
  return hasShader;
};
for (const span of [1, -1, 1e-30, 1e30, -1e30, Infinity]) assert.ok(isLookedUp(span), `${span}`);
// A shader would see zero or an infinite number instead of the scale.
for (const span of [1e50, -1e50, 1e39, 1e-50, -1e-50]) assert.ok(!isLookedUp(span), `${span}`);

console.log('Extreme ramp tests passed');
