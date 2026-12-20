import assert from 'node:assert/strict';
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

for (const backend of ['rust-wasm', 'typescript'] as const) {
  const provider = new ScatterAggregationProvider();
  for (const mode of ['heatmap', 'bubble'] as const) {
    // X is unordered and a missing value precedes valid data. Sorting for
    // viewport culling must preserve row masks and external source IDs.
    const build = (input: FastScatterPointColumns) =>
      provider.build(input, spec, { ...request, mode }, backend).subplots[0]!;
    const filtered = build(columns);
    assert.equal(provider.backend, backend);
    assert.deepEqual([...filtered.sourceIndices].sort(), [0, 2]);
    assert.equal(filtered.selectedCounts.reduce((a, b) => a + b, 0), 1);
    assert.equal(filtered.hovered.reduce((a, b) => a + b, 0), 1);

    provider.updateActiveMask(undefined);
    const all = build({ ...columns, activeMask: undefined });
    assert.deepEqual([...all.sourceIndices].sort(), [0, 1, 2]);
    assert.equal(all.selectedCounts.reduce((a, b) => a + b, 0), 2);

    provider.reset();
    const reordered = build({ ...columns, x: new Float64Array([0, 1, 2, 3, 4]) });
    assert.deepEqual([...reordered.sourceIndices].sort(), [3, 4]);
    assert.equal(provider.backend, backend);
    provider.reset();
  }
}

for (const mode of ['heatmap', 'bubble'] as const) {
  const provider = new ScatterAggregationProvider();
  const sparse = { ...columns, sourceIndex: new Uint32Array([14, 99, 12, 21, 22]) };
  const filtered = provider.build(sparse, spec, {
    ...request, mode, hoverSourceIndex: 12, selectedSourceIndices: new Uint32Array([21, 22]),
  }, 'auto').subplots[0]!;
  assert.equal(provider.backend, 'typescript');
  assert.deepEqual([...filtered.sourceIndices].sort(), [12, 21]);
  assert.equal(filtered.selectedCounts.reduce((a, b) => a + b, 0), 1);
  assert.equal(filtered.hovered.reduce((a, b) => a + b, 0), 1);
  provider.build(sparse, spec, { ...request, mode, selectedSourceIndices: undefined }, 'auto');
  assert.equal(provider.backend, 'rust-wasm');
}

// Large selections retain external IDs without allocating to the largest ID,
// and without mutating the caller's row order.
const selected = Uint32Array.from({ length: 10_000 }, (_, i) => i % 2 ? i : 0xffff_ffff - i);
const lookup = createSourceSelection(selected, 10_000);
for (let i = 0; i < selected.length; i++) {
  assert.equal(lookup.has(i), i % 2 === 1);
  assert.equal(lookup.has(0xffff_ffff - i), i % 2 === 0);
}
assert.equal(selected[0], 0xffff_ffff);
