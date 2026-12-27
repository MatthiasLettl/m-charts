import assert from 'node:assert/strict';

import {
  estimateVisibleScatterPoints, resolveScatterDensityOverview,
} from '../../packages/m-charts/src/m-scatter/core/densityOverview.js';
import { invalidateScatterXOrder } from '../../packages/m-charts/src/m-scatter/core/xOrder.js';

const rowCount = 2_000_000;
const x = Float32Array.from({ length: rowCount }, (_, row) => (row % 1000) / 1000);
const y = Float32Array.from({ length: rowCount }, (_, row) => row / rowCount);
const columns = { x, y: { y } } as unknown as Parameters<typeof resolveScatterDensityOverview>[0];
const full = { max: 1, min: 0 };
const half = { max: 0.5, min: 0 };
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < rowCount * 0.01, `${actual} is not about ${expected}`);

close(estimateVisibleScatterPoints(columns, 'y', full, full), rowCount);
close(estimateVisibleScatterPoints(columns, 'y', half, half), rowCount / 4);
const activeMask = new Uint32Array(rowCount / 32).fill(0x5555_5555);
close(estimateVisibleScatterPoints({ ...columns, activeMask }, 'y', full, full), rowCount / 2);
assert.equal(estimateVisibleScatterPoints(columns, 'missing', full, full), 0);

const resolve = (mode: 'density' | 'points' | undefined, range = full) => resolveScatterDensityOverview(
  columns, { x: range, yByPlot: { a: range } } as unknown as Parameters<typeof resolveScatterDensityOverview>[1],
  mode, [{ areaCssPx: 100_000, plotId: 'a', yKey: 'y' }],
);
assert.equal(resolve(undefined), null);
assert.equal(resolve('points'), null);
assert.equal(resolve('density')!.active, true);
assert.equal(resolve('density', half)!.active, false, 'single points show below the limit');
assert.ok(resolve('density')!.fullCounts[0]! > 16);

// A chart tells when an app writes other values into the same arrays.
y.fill(2);
invalidateScatterXOrder(x);
assert.equal(resolve('density')!.visibleCount, 0);

console.log('scatter density overview tests passed');
