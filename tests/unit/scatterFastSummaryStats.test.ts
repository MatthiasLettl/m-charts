import assert from 'node:assert/strict';

import {
  createSelectedCompareSummary,
  createVisibleCompareSummary,
} from '../../apps/demo/src/data/summaryStats.ts';
import type { ScatterDataset, ScatterRecord } from '../../apps/demo/src/data/types.ts';
import type { ViewportState } from '../../apps/demo/src/state/viewSearchParams.ts';
import { adaptScatterDatasetForFastScatter } from '../../packages/m-charts/src/m-scatter/adapters/scatterDataset.ts';
import {
  createFastScatterSelectedCompareSummary,
  createFastScatterVisibleCompareSummary,
  type FastScatterViewport,
} from '../../packages/m-charts/src/m-scatter/core/index.ts';
import { getKnownXOrder, withXOrder } from '../../packages/m-charts/src/xy-plot/core/xOrder.ts';

const records: ScatterRecord[] = [
  makeRecord('alpha', 0, -2, 10, 100),
  makeRecord('bravo', 5, 0, 20, 200),
  makeRecord('charlie', 10, 2, 30, 300),
  makeRecord('delta', 15, 4, 40, 400),
];
const dataset = makeDataset(records);
const adapted = adaptScatterDatasetForFastScatter(dataset);
const viewport: ViewportState = {
  a: { min: -1, max: 3 },
  b: { min: 15, max: 35 },
  c: { min: 0, max: 250 },
  x: { min: 3, max: 12 },
};
const fastViewport: FastScatterViewport = {
  x: viewport.x,
  yByPlot: {
    a: viewport.a,
    b: viewport.b,
    c: viewport.c,
  },
};

assert.deepEqual(
  createFastScatterVisibleCompareSummary(
    adapted.columns,
    adapted.spec,
    fastViewport,
  ),
  createVisibleCompareSummary(records, viewport),
);

assert.deepEqual(
  createFastScatterSelectedCompareSummary(
    adapted.columns,
    adapted.spec,
    new Uint32Array([0, 3]),
  ),
  createSelectedCompareSummary(records, new Set(['alpha', 'delta'])),
);

assert.deepEqual(
  createFastScatterSelectedCompareSummary(
    adapted.columns,
    adapted.spec,
    new Uint32Array(0),
  ),
  createSelectedCompareSummary(records, new Set()),
);

{
  // Rows in any order get no sorted copy.
  const count = 5000;
  const x = Float64Array.from({ length: count }, (_, row) => row % 41 === 0 ? Number.NaN : (row * 389) % 1009);
  const y = Float64Array.from({ length: count }, (_, row) => (row * 631) % 997);
  const activeMask = new Uint32Array(Math.ceil(count / 32)).fill(0xfffe_ffff);
  const spec = { plots: [{ id: 'plot', label: 'Y', yKey: 'y' }], xLabel: 'X' };
  const { plot: summary } = createFastScatterVisibleCompareSummary(
    { activeMask, x, y: { y } }, spec, { x: { max: 200, min: 700 }, yByPlot: { plot: { max: 600, min: 100 } } },
  );
  const values = [...y].filter((value, row) => row % 32 !== 16 && x[row]! >= 200 && x[row]! <= 700 && value >= 100 && value <= 600);
  assert.deepEqual(summary, {
    count: values.length, max: Math.max(...values), mean: values.reduce((sum, value) => sum + value, 0) / values.length, min: Math.min(...values),
  });
  assert.equal(getKnownXOrder({ x }), null);
}

{
  // A known order of the rows changes nothing, whatever the numbers add up to on the way.
  const spec = { plots: [{ id: 'plot', label: 'Y', yKey: 'y' }], xLabel: 'X' };
  const range = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE };
  const third = Array.from({ length: 999 }, (_, row) => (row % 3 === 2 ? -1 : 1) * 1e308);
  for (const [values, mean] of [
    [[1e16, 1, -1e16], 1 / 3], [[1e308, 1e308, -1e308], 1e308 / 3], [third, 1e308 / 3], [[0.1, 0.1, 0.1], 0.1], [[Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE], Number.MAX_VALUE],
    [[5e-324, 5e-324], 5e-324], [[2 ** 53, 1, 2 ** -60, -5], (2 ** 53 - 4) / 4], [[2 ** 160, 2 ** 106, 2 ** 52, 1, -(2 ** 52), -(2 ** 106), -(2 ** 160)], 1 / 7], [[2 ** 1000, 3, -(2 ** 1000)], 1], [[2 ** 900, -(2 ** 899), -(2 ** 899), 1], 0.25], [[2 ** 1023, 2 ** 1023, -(2 ** 1023), 3, -(2 ** 1023)], 0.6], [[2 ** 108, 2 ** 54, 1, -(2 ** 54), -(2 ** 108)], 0.2], [Array.from({ length: 5000 }, (_, row) => (row % 2 === 0 ? 1e15 : -1e15) + row % 7), Array.from({ length: 5000 }, (_, row) => row % 7).reduce((sum, value) => sum + value) / 5000],
  ] as const) {
    const x = Float64Array.from(values, (_, row) => values.length - (row * 7919) % values.length);
    const y = { y: Float64Array.from(values) };
    const summarize = () => createFastScatterVisibleCompareSummary({ x, y }, spec, { x: range, yByPlot: { plot: range } }).plot;
    const summary = summarize();
    assert.ok(Math.abs(summary!.mean! / mean - 1) <= Number.EPSILON, `${summary!.mean} instead of ${mean}`);
    assert.equal(getKnownXOrder({ x }), null);
    withXOrder({ x });
    assert.ok(getKnownXOrder({ x }) !== null);
    assert.deepEqual(summarize(), summary);
    assert.deepEqual(createFastScatterSelectedCompareSummary({ y }, spec, Uint32Array.from(values, (_, row) => values.length - 1 - row)).plot, summary);
  }
}

console.log('scatter-fast summary stats tests passed');

function makeDataset(datasetRecords: ScatterRecord[]): ScatterDataset {
  return {
    metadata: {
      attributes: {
        category: 'category',
        color: 'color',
        id: 'id',
        opacity: 'opacity',
        rotation: 'rotation',
        shape: 'shape',
        size: 'size',
        styleGroup: 'styleGroup',
        x: 'x',
        y: ['a', 'b', 'c'],
      },
      categories: ['core'],
      count: datasetRecords.length,
      createdAt: '2026-05-16T00:00:00.000Z',
      seed: 35,
      styleGroups: ['default'],
      styles: {
        categories: {},
        styleGroups: {},
      },
    },
    records: datasetRecords,
  };
}

function makeRecord(
  id: string,
  x: number,
  a: number,
  b: number,
  c: number,
): ScatterRecord {
  return {
    a,
    b,
    c,
    category: 'core',
    color: '#2563EB',
    id,
    opacity: 0.72,
    rotation: 45,
    shape: 'circle',
    size: 3,
    styleGroup: 'default',
    x,
  };
}
