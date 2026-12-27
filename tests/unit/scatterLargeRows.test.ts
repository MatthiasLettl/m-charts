import assert from 'node:assert/strict';

import { createRowBlock } from '../../packages/m-charts/src/m-scatter/core/rowBlocks.js';
import { getVisibleRows } from '../../packages/m-charts/src/m-scatter/core/visibleRows.js';

// Rows from 2 ** 31 on, where bit operations with a sign end.
const length = 2 ** 32 - 100;
const values = new Proxy({ length } as ArrayLike<number>, { get: (target, key) => key === 'length' ? length : key === 'generatedOverlapIndex' ? undefined : Number(key) });
const target = 2 ** 32 - 1000;
assert.deepEqual(getVisibleRows(values, { max: target + 9, min: target }, true), { end: target + 10, start: target });

const activeMask = new Proxy(new Uint32Array(0), { get: () => 0xffff_fffd });
const block = createRowBlock({ activeMask, x: values }, values);
block.read(target, target + 100);
assert.deepEqual([...block.y.subarray(0, 100)], Array.from({ length: 100 }, (_, index) => (target + index) % 32 === 1 ? Number.NaN : target + index));

console.log('scatter rows past 2 ** 31 passed');
