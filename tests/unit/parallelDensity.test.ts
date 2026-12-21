import assert from 'node:assert/strict';

import {
  createParallelDensityBinLayout,
  normalizeParallelDensityBinResolution,
  packParallelDensityStyle,
  quantizeParallelDensityColor,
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

// Pair tiles: 4 pairs of 259 x 259 bins fit side by side; 70 pairs wrap rows.
assert.deepEqual(createParallelDensityBinLayout(4, 256, 16_384), {
  binCount: 4 * 259 * 259, height: 259, logicalResolution: 259, tileColumns: 4, width: 4 * 259,
});
const wrapped = createParallelDensityBinLayout(70, 256, 16_384)!;
assert.equal(wrapped.tileColumns, 63);
assert.equal(wrapped.height, 2 * 259);
assert.equal(createParallelDensityBinLayout(4, 256, 200), null);
assert.equal(createParallelDensityBinLayout(1, 1024, 2048)?.height, 1027);
assert.equal(createParallelDensityBinLayout(2, 1024, 2048), null);

// The default line color quantizes like the WebGPU density styles.
assert.deepEqual(
  quantizeParallelDensityColor([25 / 255, 95 / 255, 170 / 255, 1]),
  [1 / 15, 5 / 15, 10 / 15, 1],
);
assert.deepEqual(quantizeParallelDensityColor([0, 0, 0, 0.5]), [0, 0, 0, 59 / 127]);

// Faint records keep one alpha step; only fully transparent ones have none.
assert.equal(packParallelDensityStyle(255, 128, 0, 255), 0xf07f);
assert.equal(packParallelDensityStyle(0, 0, 0, 1), 0x1000);
assert.equal(packParallelDensityStyle(0, 0, 0, 34), 0x2000);
assert.equal(packParallelDensityStyle(255, 255, 255, 0), 0x0fff);

// WebGL2 hybrid reuses a decoder-prepared sample of the current rows, else it scans.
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
