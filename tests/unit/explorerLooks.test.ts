import assert from 'node:assert/strict';

import { getIntegerBarWidths, getScatterSteps } from '../../apps/demo/src/routes/explorer/looks.ts';

// Every width holds whole numbers and fits the steps of the axis.
assert.deepEqual(getIntegerBarWidths(60, 12, 3), { start: 2, widths: [1, 2, 3, 4, 6, 12] });

// Huge numbers must not take longer.
const { start, widths } = getIntegerBarWidths(4e12, 1e12, 1e11);
assert.equal(widths[start], 1e11);
assert.equal(widths[0], 1e10);

// Every smaller size must show: the library draws very many points smaller, and none below a pixel.
Object.assign(globalThis, { window: { devicePixelRatio: 1 } });
assert.equal(getScatterSteps('points', 1_000_000)!.min, -2);
assert.equal(Math.abs(getScatterSteps('points', 5_000_000)!.min), 0);

console.log('Explorer looks tests passed');
