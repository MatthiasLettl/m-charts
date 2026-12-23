import assert from 'node:assert/strict';

import { getIntegerBarWidths } from '../../apps/demo/src/routes/explorer/looks.ts';

// Every width holds whole numbers and fits the steps of the axis.
assert.deepEqual(getIntegerBarWidths(60, 12, 3), { start: 2, widths: [1, 2, 3, 4, 6, 12] });

// Huge numbers must not take longer.
const { start, widths } = getIntegerBarWidths(4e12, 1e12, 1e11);
assert.equal(widths[start], 1e11);
assert.equal(widths[0], 1e10);

console.log('Explorer looks tests passed');
