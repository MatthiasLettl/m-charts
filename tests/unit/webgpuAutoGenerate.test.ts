import assert from 'node:assert/strict';

import {
  decideWebgpuAutoGenerate,
  WEBGPU_AUTO_GENERATE_MAX_POINTS,
} from '../../apps/demo/src/state/webgpuAutoGenerate.ts';

const base = {
  datasetStatus: 'missing' as const,
  enabled: true,
  pointCount: 1_000_000,
  requested: true,
};

assert.equal(WEBGPU_AUTO_GENERATE_MAX_POINTS, 1_000_000);
// A missing default dataset is generated right away.
assert.equal(decideWebgpuAutoGenerate(base), 'generate');
// Nothing happens without the one-shot parameter or off the WebGPU routes.
assert.equal(decideWebgpuAutoGenerate({ ...base, requested: false }), 'none');
assert.equal(decideWebgpuAutoGenerate({ ...base, enabled: false }), 'none');
// Wait while the dataset loads or is already being generated.
assert.equal(decideWebgpuAutoGenerate({ ...base, datasetStatus: 'loading' }), 'none');
assert.equal(decideWebgpuAutoGenerate({ ...base, datasetStatus: 'generating' }), 'none');
// Larger sizes keep the explicit Generate step; the parameter is only dropped.
assert.equal(decideWebgpuAutoGenerate({ ...base, pointCount: 10_000_000 }), 'strip');
assert.equal(decideWebgpuAutoGenerate({ ...base, pointCount: null }), 'strip');
// A stored dataset or an error only drops the parameter.
assert.equal(decideWebgpuAutoGenerate({ ...base, datasetStatus: 'loaded' }), 'strip');
assert.equal(decideWebgpuAutoGenerate({ ...base, datasetStatus: 'error' }), 'strip');

console.log('WebGPU auto-generate tests passed');
