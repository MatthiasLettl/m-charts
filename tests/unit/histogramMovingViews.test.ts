import assert from 'node:assert/strict';

import type { RowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { BinRows } from '../../packages/m-charts/src/m-histogram/core/binRows.ts';
import type { HistogramAggregationSet, HistogramColumns, HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';

/** The most rows that a count of many colors had to read. */
let readRows = 0;
const { count: countRows } = BinRows.prototype;
BinRows.prototype.count = function (request) {
  readRows = Math.max(readRows, this.countOpenColors(request));
  return countRows.call(this, request);
};

let seed = 7;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const ROWS = 120_000;
const FIRST = 70_000;
const spec: HistogramPlotSpec = {
  mode: 'histogram', parameters: [{ domain: { max: 100, min: 0 }, key: 'x', kind: 'numeric', label: 'X' }], subplots: [{ id: 'x', label: 'X', parameterKey: 'x' }],
};
const describe = ({ subplots: [subplot] }: HistogramAggregationSet) => JSON.stringify(subplot!.bins.map(({ descriptor, stack, totalCount }) => ({ descriptor, stack, totalCount })));
const color = Uint32Array.from({ length: ROWS }, () => (Math.floor(random() * 40_000) * 6113 << 8 | 0xff) >>> 0);
const masks = [0.7, 0.4].map((share) => Uint32Array.from({ length: Math.ceil(ROWS / 32) }, () => Array.from({ length: 32 }, () => random() < share).reduce((bits, bit) => bits << 1 | Number(bit), 0)));

for (const Type of [Float32Array, Float64Array, Uint8Array]) {
  // Many values are exactly at the edge of a bin or of a view.
  const x = Type.from({ length: ROWS }, () => random() < 0.3 ? Math.round(random() * 100) : random() * 110 - 5);
  const read = (count: number, activeMask: RowMask | undefined): HistogramColumns => ({
    activeMask, color: color.subarray(0, count), colorFormat: 'rgba32', ids: { length: count } as readonly string[], valuesByParameter: { x: x.subarray(0, count) },
  });
  for (const binSize of [undefined, 2.5]) {
    const moving = new AutoHistogramAggregationProvider('auto');
    let columns = read(FIRST, masks[0]);
    const check = (name: string, view: { readonly max: number; readonly min: number } | null, most: number) => {
      const request = {
        plotSpec: spec, ...(binSize && { binSizes: [{ binSize, mode: 'continuous' as const, parameterKey: 'x', subplotId: 'x' }] }),
        ...(view && { viewport: { subplotById: { x: { x: view, y: { max: 1, min: 0 } } } } }),
      };
      readRows = 0;
      const found = describe(moving.build(columns, request));
      const label = `${Type.name}, bins of ${binSize}, ${name}`;
      assert.ok(readRows <= most, `${label}: ${readRows} rows were read`);
      // The other widths of bins differ in their last digits.
      assert.ok(found === describe(new AutoHistogramAggregationProvider('typescript').build(columns, request)), label);
    };
    const views = [10, 17.3, 24, 25, 40, 3].map((min) => ({ max: min + 45.7, min }));
    check('everything', null, FIRST);
    views.forEach((view, step) => check(`view ${step}`, view, step < 2 ? FIRST * 2 : FIRST / 4));
    const append = (count: number, activeMask = columns.activeMask) => {
      const next = read(count, activeMask);
      markAppended(next, columns);
      markAppended(next.color!, columns.color!);
      columns = next;
    };
    for (let count = FIRST + 9_001, step = 0; count <= ROWS; count += 9_001, step += 1) {
      append(count);
      check(`${count} rows`, views[5]!, count / 4);
      check(`${count} rows and another view`, views[step % 5]!, count / 4);
    }
    // Another filter counts the view on its own, and the first move after it all bins.
    columns = { ...columns, activeMask: masks[1] };
    check('another filter', views[2]!, ROWS);
    check('another filter and view', views[3]!, ROWS * 2);
    check('another filter and one more view', views[0]!, ROWS / 4);
    check('everything again', null, ROWS);
    moving.dispose();
  }
}

{
  // The borders of a moved view are at 0.1 and at 0.10000000000000002, and rows have exactly these values.
  const count = 70_000;
  const columns: HistogramColumns = {
    color: Uint32Array.from({ length: count }, (_, row) => (row % 1_000 << 8 | 0xff) >>> 0), colorFormat: 'rgba32', ids: { length: count } as readonly string[],
    valuesByParameter: { x: Float64Array.from({ length: count }, (_, row) => (row % 128) / 320) },
  };
  const parameters = [{ ...spec.parameters[0]!, domain: { max: 0.4, min: 0 } }] as HistogramPlotSpec['parameters'];
  const moving = new AutoHistogramAggregationProvider('auto');
  for (const min of [0, 0.1, 0.05, 0.15]) {
    const request = { plotSpec: { ...spec, parameters }, viewport: { subplotById: { x: { x: { max: min + 0.2, min }, y: { max: 1, min: 0 } } } } };
    assert.ok(describe(moving.build(columns, request)) === describe(new AutoHistogramAggregationProvider('typescript').build(columns, request)), `a view from ${min} counts like a new chart`);
  }
  moving.dispose();
}

{
  // Rounding gives the views of one gesture three widths of bins. With whole numbers, each of them has other rows in many bins.
  const count = FIRST;
  const columns: HistogramColumns = {
    color: color.subarray(0, count), colorFormat: 'rgba32', ids: { length: count } as readonly string[],
    valuesByParameter: { x: Float64Array.from({ length: count }, () => Math.round(random() * 100)) },
  };
  const moving = new AutoHistogramAggregationProvider('auto');
  let slowViews = 0;
  for (let min = 3; min < 50; min += 1.85) {
    const request = { plotSpec: spec, viewport: { subplotById: { x: { x: { max: min + 48, min }, y: { max: 1, min: 0 } } } } };
    readRows = 0;
    const found = describe(moving.build(columns, request));
    if (readRows > count / 4) slowViews += 1;
    assert.ok(found === describe(new AutoHistogramAggregationProvider('typescript').build(columns, request)), `whole numbers from ${min}`);
  }
  assert.ok(slowViews <= 4, `${slowViews} views of a gesture counted all rows`);
  moving.dispose();
}

// A view beside all values shows none of them, as before.
{
  const values = Uint8Array.from({ length: 31 }, (_, row) => 3 + row * 5);
  const columns: HistogramColumns = { ids: { length: 31 } as readonly string[], valuesByParameter: { x: values } };
  const parameter = { key: 'x', kind: 'numeric', label: 'X' } as const;
  const request = {
    plotSpec: { ...spec, parameters: [parameter] }, viewport: { subplotById: { x: { x: { max: -4.4, min: -4.47 }, y: { max: 1, min: 0 } } } },
  } as const;
  const [bins, expected] = (['auto', 'typescript'] as const).map((backend) => new AutoHistogramAggregationProvider(backend).build(columns, request));
  assert.equal(describe(bins!), describe(expected!));
  assert.equal(bins!.subplots[0]!.bins.reduce((sum, { totalCount }) => sum + totalCount, 0), 0);
}
