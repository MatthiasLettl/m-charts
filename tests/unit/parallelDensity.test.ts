import assert from 'node:assert/strict';

import {
  normalizeParallelDensityBinResolution,
  resolveParallelDirectRecordCount,
  resolveParallelRenderMode,
  resolveParallelRepresentativeRecordCount,
} from '../../packages/m-charts/src/m-parallel/core/density.ts';
import { resolveParallelRepresentativeSourceIndices } from '../../packages/m-charts/src/m-parallel/core/representativeSampling.ts';

// Automatic mode: direct up to the segment limit, hybrid above it, on both renderers.
assert.equal(resolveParallelRenderMode(500_000, 5, {}), 'direct');
assert.equal(resolveParallelRenderMode(500_001, 5, {}), 'hybrid');
assert.equal(resolveParallelRenderMode(10, 2, { directSegmentLimit: 5 }), 'hybrid');
assert.equal(resolveParallelRenderMode(10, 1, { directSegmentLimit: 10 }), 'direct');
assert.equal(resolveParallelRenderMode(10, 5, { renderMode: 'density' }), 'density');
assert.equal(resolveParallelRenderMode(10_000_000, 5, { renderMode: 'direct' }), 'direct');
assert.equal(resolveParallelRenderMode(10, 3, { renderMode: 'auto', directSegmentLimit: 0 }), 'hybrid');
assert.equal(resolveParallelDirectRecordCount(3_000_000, 5), 500_000);
assert.equal(resolveParallelDirectRecordCount(100, 5), 100);
assert.equal(resolveParallelDirectRecordCount(100, 5, -1), 0);
assert.equal(resolveParallelRepresentativeRecordCount(3_000_000), 120_000);
assert.equal(resolveParallelRepresentativeRecordCount(1_000), 1_000);
assert.equal(resolveParallelRepresentativeRecordCount(1_000, 10.7), 10);
assert.equal(resolveParallelRepresentativeRecordCount(1_000, Number.NaN), 1_000);

assert.equal(normalizeParallelDensityBinResolution(undefined), 256);
assert.equal(normalizeParallelDensityBinResolution(Number.POSITIVE_INFINITY), 256);
assert.equal(normalizeParallelDensityBinResolution(8), 32);
assert.equal(normalizeParallelDensityBinResolution(5000), 1024);
assert.equal(normalizeParallelDensityBinResolution(100.4), 100);

// A decoder-prepared sample of the current rows is reused, else the rows are scanned.
const sampled = { axisOrder: ['a'], rawValuesByAxis: { a: Float64Array.from({ length: 50 }, (_, row) => row) }, recordCount: 50 };
const packed = {
  ...sampled, webgpuPackedData: { async *createPages() {}, representativeRecordLimit: 3, representativeSourceIndices: Promise.resolve(Uint32Array.of(7, 9, 60)) },
};
assert.deepEqual([...await resolveParallelRepresentativeSourceIndices(packed, 3)], [7, 9]);
assert.equal((await resolveParallelRepresentativeSourceIndices(packed, 4)).length, 4);
// A filter that hides sampled rows resamples the visible ones.
const withoutRow7 = Uint32Array.of(~(1 << 7), 0xffff_ffff);
const refiltered = await resolveParallelRepresentativeSourceIndices({ ...packed, activeMask: withoutRow7 }, 3);
assert.equal(refiltered.length, 3);
assert.ok(!refiltered.includes(7));
assert.equal((await resolveParallelRepresentativeSourceIndices(sampled, 60)).length, 50);

console.log('parallel density tests passed');
