import assert from 'node:assert/strict';
import { createFastScatterCompactHoverIndex } from '../../packages/m-charts/src/m-scatter/core/hoverLookup.js';
import { isScatterXSorted } from '../../packages/m-charts/src/m-scatter/core/xOrder.js';
import { createFastScatterCompareSummaries } from '../../packages/m-charts/src/m-scatter/core/summaryStats.js';
import {
  createFastScatterSelectionState,
  estimateFastScatterSelectionCandidateCount,
  materializeFastScatterSelectedIds,
  selectFastScatterSourceIndicesInBounds,
  selectFastScatterSourceIndicesInPolygon,
} from '../../packages/m-charts/src/m-scatter/core/selection.js';
import { createSourceSelection } from '../../packages/m-charts/src/m-scatter/core/sourceSelection.js';
import { ScatterAggregationProvider } from '../../packages/m-charts/src/m-scatter/core/aggregationProvider.js';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.js';

const spec = { xLabel: 'x', plots: [{ id: 'value', label: 'Value', yKey: 'value' }] };
const columns: FastScatterPointColumns = {
  ids: ['two', 'missing', 'zero', 'one', 'other'],
  sourceIndex: new Uint32Array([4, 3, 2, 0, 1]),
  x: new Float64Array([2, Number.NaN, 0, 1, 1]),
  y: { value: new Float32Array([4, 5, 1, 3, 3]) },
  activeMask: new Uint32Array([0b01111]),
};
const request = {
  heatBinPx: 20,
  hoverSourceIndex: 2,
  selectedSourceIndices: new Uint32Array([0, 1]),
  subplots: [{
    plotHeightPx: 100,
    plotId: 'value',
    plotWidthPx: 100,
    yKey: 'value',
    yRange: { min: 0, max: 6 },
  }],
  xRange: { min: 0, max: 1.5 },
};

const provider = new ScatterAggregationProvider();
const count = (input: FastScatterPointColumns, options: { mode: 'bubble' | 'heatmap' } & Partial<typeof request>) => {
  const work = provider.start(input, { ...request, ...options });
  for (;;) {
    const step = work.next();
    if (step.done) return step.value.subplots[0]!;
  }
};
for (const mode of ['heatmap', 'bubble'] as const) {
  // X is unordered and a missing value precedes valid data. Row masks and
  // external source IDs stay those of the row.
  const filtered = count(columns, { mode });
  assert.deepEqual([...filtered.sourceIndices].sort(), [0, 2]);
  assert.equal(filtered.selectedCounts.reduce((a, b) => a + b, 0), 1);
  assert.equal(filtered.hovered.reduce((a, b) => a + b, 0), 1);

  provider.reset();
  const all = count({ ...columns, activeMask: undefined }, { mode });
  assert.deepEqual([...all.sourceIndices].sort(), [0, 1, 2]);
  assert.equal(all.selectedCounts.reduce((a, b) => a + b, 0), 2);

  provider.reset();
  const reordered = count({ ...columns, x: new Float64Array([0, 1, 2, 3, 4]) }, { mode });
  assert.deepEqual([...reordered.sourceIndices].sort(), [3, 4]);

  provider.reset();
  const sparse = { ...columns, sourceIndex: new Uint32Array([14, 99, 12, 21, 22]) };
  const marked = count(sparse, { mode, hoverSourceIndex: 12, selectedSourceIndices: new Uint32Array([21, 22]) });
  assert.deepEqual([...marked.sourceIndices].sort(), [12, 21]);
  assert.equal(marked.selectedCounts.reduce((a, b) => a + b, 0), 1);
  assert.equal(marked.hovered.reduce((a, b) => a + b, 0), 1);
  provider.reset();
}

// An application can write other rows into its mask, and its masks can have bits past the last row.
{
  const pair: FastScatterPointColumns = { activeMask: Uint32Array.of(3), ids: ['0', '1'], x: Float64Array.of(1, 1), y: { value: Float32Array.of(1, 1) } };
  assert.deepEqual([...count(pair, { mode: 'bubble' }).counts], [2]);
  for (const mask of [1, 5]) {
    pair.activeMask![0] = mask;
    provider.forgetFilter();
    assert.deepEqual([...count(pair, { mode: 'bubble' }).counts], [1], `mask ${mask}`);
  }
  provider.reset();
}

// The previous prefix can end in a non-finite value. A later finite
// append must disable binary-search culling in the raw display order.
const growing = Float64Array.of(0, 1, Number.NaN, 2);
assert.equal(isScatterXSorted(growing.subarray(0, 3)), true);
assert.equal(isScatterXSorted(growing, 3), false);
const acrossChunks = await createFastScatterCompactHoverIndex(
  { x: growing, y: { value: Float32Array.of(0, 1, 2, 3) } },
  { yieldInterval: 3 },
);
assert.equal(acrossChunks.compactByYKey?.value, undefined);

// Selection and summaries must use the same order as the aggregation,
// including a finite coordinate after a NaN and a hidden duplicate.
const mapped = { ...columns, sourceIndex: Uint32Array.of(14, 99, 12, 21, 22) };
const bounds = { x: { min: 1.9, max: 2.1 }, y: { min: 0, max: 5 }, yKey: 'value' };
assert.equal(estimateFastScatterSelectionCandidateCount(mapped, bounds), 1);
const target = selectFastScatterSourceIndicesInBounds(mapped, bounds);
assert.deepEqual([...target], [14]);
assert.deepEqual(createFastScatterSelectionState(mapped, target).sampleIds, ['two']);
const polygon = selectFastScatterSourceIndicesInPolygon(mapped, {
  yKey: 'value',
  points: [{ x: 0.9, y: 1 }, { x: 2.1, y: 1 }, { x: 2.1, y: 5 }, { x: 0.9, y: 5 }],
});
assert.deepEqual([...polygon.sourceIndices], [14, 21]);
assert.deepEqual(materializeFastScatterSelectedIds(mapped, polygon.sourceIndices), ['two', 'one']);
const summaries = createFastScatterCompareSummaries(
  mapped, spec, { x: bounds.x, yByPlot: { value: bounds.y } }, polygon.sourceIndices,
);
assert.deepEqual(summaries.visible.value, { count: 1, min: 4, max: 4, mean: 4 });
assert.deepEqual(summaries.selected.value, { count: 2, min: 3, max: 4, mean: 3.5 });
const external = Uint32Array.from({ length: 64 }, (_, i) => 0xffff_ffff - i);
const sparseIds = Array.from(external, (id) => String(id));
assert.deepEqual(
  materializeFastScatterSelectedIds({ ids: sparseIds, sourceIndex: external }, external.slice().reverse()),
  [...sparseIds].reverse(),
);
assert.throws(() => materializeFastScatterSelectedIds(mapped, Uint32Array.of(1001)), /outside/);

// Large selections retain external IDs without allocating to the largest ID,
// and without mutating the caller's row order.
const selected = Uint32Array.from({ length: 10_000 }, (_, i) => i % 2 ? i : 0xffff_ffff - i);
const lookup = createSourceSelection(selected, 10_000);
for (let i = 0; i < selected.length; i++) {
  assert.equal(lookup.has(i), i % 2 === 1);
  assert.equal(lookup.has(0xffff_ffff - i), i % 2 === 0);
}
assert.equal(selected[0], 0xffff_ffff);
for (const rowCount of [10, 10_000, 1_000_000]) {
  const ids = Uint32Array.from({ length: 5_000 }, (_, index) => Math.imul(index, 0x9e37_79b1) >>> (index % 3 * 8));
  const some = createSourceSelection(ids, rowCount);
  const expected = new Set(ids);
  for (let index = 0; index < 20_000; index += 1) {
    const id = Math.imul(index, 0x9e37_79b1) >>> (index % 3 * 8);
    assert.equal(some.has(id), expected.has(id));
  }
}
