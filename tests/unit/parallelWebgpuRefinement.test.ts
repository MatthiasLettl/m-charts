import assert from 'node:assert/strict';

import {
  calculateParallelWebgpuRefinementStride,
} from '../../packages/m-charts/src/m-parallel-webgpu/core/renderer.ts';

const buffers = {
  axisOrder: ['time', 'signal'],
  domainsByAxis: {
    signal: { max: 100, min: 0, span: 100 },
    time: { max: 1_000, min: 0, span: 1_000 },
  },
  recordCount: 10_000_000,
};

assert.equal(
  calculateParallelWebgpuRefinementStride(
    buffers,
    { signal: { max: 80, min: 60 } },
    120_000,
  ),
  19,
  'wide viewports retain a bounded deterministic detail sample',
);
assert.equal(
  calculateParallelWebgpuRefinementStride(
    buffers,
    { signal: { max: 67.7, min: 67.5 } },
    120_000,
  ),
  1,
  'sufficiently narrow viewports promote every qualifying record',
);
assert.equal(
  calculateParallelWebgpuRefinementStride(
    buffers,
    {
      signal: { max: 80, min: 60 },
      time: { max: 100, min: 0 },
    },
    120_000,
  ),
  2,
  'multiple active axes compound their viewport-qualified population',
);

console.log('parallel WebGPU refinement tests passed');
