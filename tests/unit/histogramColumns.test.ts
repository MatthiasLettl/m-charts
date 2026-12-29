import assert from 'node:assert/strict';

import { buildHistogramAggregation } from '../../packages/m-charts/src/m-histogram/core/aggregation.js';
import type { HistogramColumns, HistogramParameterSpec, HistogramValueColumn } from '../../packages/m-charts/src/m-histogram/core/types.js';
import { registerHistogramProjection } from '../../packages/m-charts/src/m-histogram/core/histogramRows.js';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.js';

// Values find their category by their text or by their number, however often they come.
const names = ['north', 'south', '7', 'true'].map((value, index) => ({ encoded: index * 200, label: value, value }));
const truths = [false, true].map((value, encoded) => ({ encoded, label: String(value), value }));
const list = (column: HistogramValueColumn, categories: HistogramParameterSpec['categories']) => {
  const parameters: HistogramParameterSpec[] = [{ categories, key: 'a', kind: 'categorical', label: 'A' }];
  const { subplots: [subplot] } = buildHistogramAggregation({ ids: Array.from(column, String), valuesByParameter: { a: column } }, {
    plotSpec: { parameters, subplots: [{ id: 'a', label: 'A', parameterKey: 'a' }] },
  });
  return [subplot!.bins.map(({ totalCount }) => totalCount).join(), subplot!.sourceIndices!.join()];
};
assert.deepEqual(list(['south', 'north', 'south', 'other', null, 'south', 'other', '7', ''], names), ['1,3,1,0', '1,0,2,5,7']);
assert.deepEqual(list([true, 'true', 200, 0, -0, 1, -1, 400, 600, 600.5, Number.NaN, Infinity, 200], names), ['2,2,1,2', '3,4,2,12,7,1,8']);
assert.deepEqual(list([true, 'true', false, 1, 0, 2, null, true], truths), ['2,3', '2,4,0,3,7']);
assert.deepEqual(list(Uint8Array.of(200, 0, 255, 200, 1), names), ['1,2,0,0', '1,0,3']);
assert.deepEqual(list(BigInt64Array.of(200n, 0n, 600n, -1n), names), ['1,1,0,1', '1,0,2']);
const many = Array.from({ length: 70_000 }, (_, row) => `name ${row}`);
assert.deepEqual(list([...many, ...many], many.map((value, encoded) => ({ encoded, label: value, value })))[0], many.map(() => 2).join());

// A view that filters gives the same columns another mask. Nobody reads the texts of their times for that.
let reads = 0;
const epochNsValues = new Proxy(['1766000000000000000', '1766000000000000001', '1766000000000000002'], { get: (target, key) => {
  if (typeof key === 'string' && /^\d+$/u.test(key)) reads += 1;
  return Reflect.get(target, key) as unknown;
} });
const parameter: HistogramParameterSpec = { epochNsValues, key: 'a', kind: 'datetime-ns', label: 'A' };
const valuesByParameter = { a: Float64Array.of(0, 1, 2) };
const provider = new AutoHistogramAggregationProvider();
const prepare = (activeMask: Uint32Array, own: Partial<HistogramParameterSpec> = {}) => {
  const columns: HistogramColumns = { activeMask, ids: ['a', 'b', 'c'], valuesByParameter };
  registerHistogramProjection(columns);
  return provider.prepare(columns, { parameters: [{ ...parameter, ...own }] });
};
const state = prepare(Uint32Array.of(7));
assert.equal(prepare(Uint32Array.of(5)), state);
assert.notEqual(prepare(Uint32Array.of(5), { label: 'B' }), state);
const times = ['1766000000000000000', '1766000000000000001', '1766000000000000003'];
assert.equal(prepare(Uint32Array.of(5), { epochNsValues: times }).parameterPlanByKey.get('a')!.parameter.epochNsValues, times);
assert.equal(reads, 0);

console.log('Histograms read their columns once.');
