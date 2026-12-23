import assert from 'node:assert/strict';

import { getSelectedPointSize } from '../../packages/m-charts/src/m-scatter/core/alphaPolicy.ts';

// Dense plots draw smaller points. Marks that do not grow follow them, and the default stays as it was.
assert.deepEqual(getSelectedPointSize({}, 0.75), { growth: 1, sizeScale: 1 });
assert.deepEqual(getSelectedPointSize({ selectedPointGrowth: 0 }, 0.75), { growth: 0, sizeScale: 0.75 });
assert.deepEqual(getSelectedPointSize({ selectedPointGrowth: 0.5 }, 0.75), { growth: 0.5, sizeScale: 0.875 });
assert.deepEqual(getSelectedPointSize({ selectedPointGrowth: 7 }, 1), { growth: 1, sizeScale: 1 });

console.log('Scatter selected point size tests passed');
