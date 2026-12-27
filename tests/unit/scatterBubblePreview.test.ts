import assert from 'node:assert/strict';
import test from 'node:test';

import { createBubblePreview } from '../../packages/m-charts/src/m-scatter/core/bubblePreview.js';
import type { FastScatterAggregationRequest } from '../../packages/m-charts/src/m-scatter/core/types.js';

const ROWS = 2_000_000;
const request: FastScatterAggregationRequest = {
  mode: 'bubble',
  subplots: [{ plotHeightPx: 400, plotId: 'y', plotWidthPx: 400, yKey: 'y', yRange: { max: 10, min: 0 } }],
  xRange: { max: 10, min: 0 },
};

/** Every fourth row at (1, 1), every other fourth row at (2, 2), and the rest alone at its place. */
function createColumns(rowCount = ROWS) {
  const at = (row: number, alone: number) => (row % 4 === 0 ? 1 : row % 4 === 1 ? 2 : 3 + alone);
  return {
    ids: [],
    x: Float64Array.from({ length: rowCount }, (_, row) => at(row, row / rowCount)),
    y: { y: Float64Array.from({ length: rowCount }, (_, row) => at(row, 0)) },
  };
}

test('a preview of the bubbles estimates the counts from a sample', (context) => {
  // A busy computer would read fewer rows in the time there is.
  context.mock.method(performance, 'now', () => 0);
  const [subplot] = createBubblePreview(createColumns(), request)!.subplots;
  const countAt = (x: number) => subplot!.counts[subplot!.centerX.indexOf(x)]!;
  // The pattern in the order of the rows must not favor one of the places.
  for (const x of [1, 2]) assert.ok(Math.abs(countAt(x) / (ROWS / 4) - 1) < 0.02, `${countAt(x)} rows at ${x}`);
  const alone = subplot!.counts.filter((_, index) => subplot!.centerX[index]! >= 3);
  assert.ok(alone.length > 40_000);
  assert.ok(alone.every((count) => count === 1));
});

test('a preview of the bubbles leaves out hidden rows', () => {
  // Only the first of four rows.
  const activeMask = new Uint32Array(Math.ceil(ROWS / 32)).fill(0x1111_1111);
  const [subplot] = createBubblePreview({ ...createColumns(), activeMask }, request)!.subplots;
  assert.deepEqual([...subplot!.centerX], [1]);
});

test('there is no preview for few rows, heat maps and selections', () => {
  assert.equal(createBubblePreview(createColumns(1_000), request), null);
  assert.equal(createBubblePreview(createColumns(), { ...request, heatBinPx: 8, mode: 'heatmap' }), null);
  assert.equal(createBubblePreview(createColumns(), { ...request, selectedSourceIndices: Uint32Array.of(1) }), null);
});
