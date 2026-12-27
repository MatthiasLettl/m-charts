import assert from 'node:assert/strict';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import type { ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createParallelClientDataSet, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import { KeptLineCounts } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.ts';
import { countVisibleRows, CpuLineCount, type LineCountRequest } from '../../packages/m-charts/src/m-parallel/core/lineCounting.ts';
import { createRowGrid, createRowSteps } from '../../packages/m-charts/src/m-parallel/core/lineTables.ts';
import { ParallelStreamStorage } from '../../packages/m-charts/src/m-parallel-webgpu/adapters/streamStorage.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const ROWS = 700_000;
const BATCH = 90_007;
const a = Float32Array.from({ length: ROWS }, () => random() < 0.01 ? NaN : random() * 100);
const b = Float32Array.from({ length: ROWS }, () => random() * 100);
// The ends of the calculated axis are there from the start.
b.set([0, 100]);
// New kinds arrive late.
const kind = Uint8Array.from({ length: ROWS }, (_, row) => random() * (row < 300_000 ? 3 : 9));
const domain = { max: 100, min: 0, span: 100 };
const steps = [createRowGrid(90), createRowGrid(61)].map((grid) => createRowSteps({ max: 80, min: 10 }, grid));

const ramp: ClientDataViewState['styles'] = [{ channels: {
  color: { domain: [0, 200], field: 'double', op: 'continuous', range: ['#102030', '#f0e0d0'] },
  opacity: { domain: [0, 100], field: 'b', op: 'continuous', range: [0.2, 1] },
}, id: 'all' }];
const byKind: ClientDataViewState['styles'] = [{ channels: { color: { field: 'kind', op: 'categorical', values: { 0: '#ff0000', 1: '#00ff00', 7: '#0000ff' } } }, id: 'all' }];
const createFilters = (min: number): ClientDataViewState['filters'] => [
  { id: 'a', predicate: { field: 'a', max: 90, min, op: 'between' } },
  { id: 'kind', predicate: { field: 'kind', op: 'ne', value: 2 } },
  { id: 'late', predicate: { field: 'double', op: 'lt', value: 190 }, stage: 'transformed' },
];

for (const [name, styles] of Object.entries({ 'a color for each row': ramp, 'few colors': byKind, 'no colors': [] })) {
  const read = (from: number, to: number) => ({
    columns: { axisOrder: ['a', 'b'], ids: { length: to - from } as unknown as string[], valuesByAxis: { a: a.slice(from, to), b: b.slice(from, to) } },
  });
  const storage = new ParallelStreamStorage(read(0, BATCH), { batches: [] as never, domainsByAxis: { a: domain, b: domain } });
  let buffers = storage.getBuffers();
  const readFields = () => createParallelClientDataSet({ buffers, fields: { kind: { kind: 'categorical', values: kind.subarray(0, storage.count) } } }).fields;
  const view = createClientDataView({ dataset: { fields: readFields(), rowCount: BATCH }, state: {
    filters: createFilters(5), styles, transformations: [{ factor: 2, id: 'double', input: 'a', offset: 0, op: 'affine', output: 'double' }],
  } });
  const binding = { fieldByAxis: { b: 'double' }, view };

  const kept = new KeptLineCounts<Int32Array>(() => Infinity);
  const take = kept.take.bind(kept);
  /** The first row to count, or null for other rows. */
  let from: number | null = null;
  kept.take = (request) => {
    const earlier = take(request);
    from = earlier !== null && 'from' in earlier ? earlier.from : null;
    return earlier;
  };
  const count = (isStreamed: boolean, own: Parameters<typeof evaluateParallelClientView>[0]) => {
    const shown = evaluateParallelClientView(own, buffers).buffers;
    const request: LineCountRequest = {
      a: steps[0]!, axisA: 'a', axisB: 'b', b: steps[1]!, motion: false,
      layer: { buffers: shown, count: countVisibleRows(shown), grows: isStreamed, styled: styles.length > 0, version: 0 },
    };
    const counter = new CpuLineCount(request, undefined, isStreamed ? kept : undefined);
    assert.ok(counter.run(Infinity));
    return { counter, shown };
  };
  count(true, binding);
  for (let step = 1; storage.count < ROWS; step += 1) {
    const before = storage.count;
    storage.append(read(before, Math.min(ROWS, before + BATCH)));
    buffers = storage.getBuffers();
    appendClientViewRows(view, readFields(), storage.count);
    const label = `${name}, ${storage.count} rows`;
    const { counter, shown } = count(true, binding);
    // Few rows are not kept.
    if (before > 2 ** 18) assert.equal(from, before, `${label}: only the new rows are counted`);

    const complete = createClientDataView({ dataset: { fields: readFields(), rowCount: storage.count }, state: view.getState() });
    const expected = count(false, { ...binding, view: complete });
    assert.deepEqual(counter.table, expected.counter.table, label);
    assert.deepEqual(shown.domainsByAxis, expected.shown.domainsByAxis, label);
    assert.deepEqual(shown.styleBuffers?.color, expected.shown.styleBuffers?.color, label);
    if (step === 4) {
      view.updateFilter('a', createFilters(8)[0]!);
      const changed = count(true, binding);
      assert.deepEqual(changed.counter.table, count(false, { ...binding, view: createClientDataView({ dataset: { fields: readFields(), rowCount: storage.count }, state: view.getState() }) }).counter.table);
    }
  }
}
