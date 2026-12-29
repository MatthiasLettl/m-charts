import assert from 'node:assert/strict';

import { createClientDataView, type ClientDataAsyncEvaluator } from '../../packages/m-charts/src/client-data-view/index.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { appendClientViewRows, getClientViewFilterMask } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { continues } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { extendColumn } from '../../packages/m-charts/src/plot-engine/core/growingColumn.ts';
import {
  assertRowMask, combineRowMasks, countRowMask, createFullRowMask, createRowMask, getRowMaskCount, GrowingRowMask, rowMaskToIndices,
} from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { getRowMaskChange } from '../../packages/m-charts/src/client-data-view/core/rowMaskChange.ts';

for (const rowCount of [0, 1, 31, 32, 33, 100]) {
  const full = createFullRowMask(rowCount);
  assertRowMask(full, rowCount);
  assert.equal(countRowMask(full), rowCount);
  assert.deepEqual([...rowMaskToIndices(full)], Array.from({ length: rowCount }, (_, i) => i));
}
const left = createRowMask([0, 31, 32, 99], 100);
const right = createRowMask([31, 99, 50], 100);
assert.deepEqual([...rowMaskToIndices(combineRowMasks(left, right, 'intersect'))], [31, 99]);
assert.deepEqual([...rowMaskToIndices(combineRowMasks(left, right, 'union'))], [0, 31, 32, 50, 99]);
assert.deepEqual([...rowMaskToIndices(combineRowMasks(left, right, 'subtract'))], [0, 32]);
// Long masks take a kernel, unless the other one is shorter.
{
  const words = 2 ** 13 + 1;
  const [first, second] = [0x9e3779b1, 0x85ebca6b].map((factor) => Uint32Array.from({ length: words }, (_, word) => Math.imul(word + 1, factor)));
  for (const other of [second!, second!.subarray(0, 5)]) {
    const combine = (operation: 'intersect' | 'subtract' | 'union') => combineRowMasks(first!, other, operation);
    assert.deepEqual(combine('intersect'), first!.map((word, at) => word & (other[at] ?? 0)));
    assert.deepEqual(combine('union'), first!.map((word, at) => word | (other[at] ?? 0)));
    assert.deepEqual(combine('subtract'), first!.map((word, at) => word & ~(other[at] ?? 0)));
  }
}
// What a brush changes, also where only words in the middle differ, for small and large masks.
for (const words of [40, 2 ** 13 + 1]) {
  const previous = Uint32Array.from({ length: words }, (_, word) => Math.imul(word + 1, 0x9e3779b1));
  const next = previous.map((word, at) => at === 7 || at === 9 ? ~word : word);
  const change = getRowMaskChange(previous, next)!;
  const list = (mask: Uint32Array, other: Uint32Array) => Array.from({ length: words * 32 }, (_, row) => row)
    .filter((row) => (mask[row >> 5]! >>> (row & 31) & 1) === 1 && (other[row >> 5]! >>> (row & 31) & 1) === 0);
  assert.deepEqual([...change.added], list(next, previous));
  assert.deepEqual([...change.removed], list(previous, next));
  assert.equal(change.count, 64);
  assert.equal(getRowMaskChange(next, next.slice())!.count, 0);
}
// The masks of a stream together have the same rows as if they were combined at once.
for (const operation of ['intersect', 'union'] as const) {
  let seed = 1;
  const random = () => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 1; return (seed >>> 8) / 2 ** 24; };
  const combined = new GrowingRowMask(operation);
  const lists: number[][] = [[], [], []];
  let parts = lists.map(() => new Uint32Array(0));
  let last: Uint32Array | null = null;
  for (let rowCount = 0, step = 0; step < 60; step += 1) {
    const from = rowCount;
    rowCount += Math.floor(random() * [3, 40, 9_000][step % 3]!);
    const isOther = step % 20 === 19;
    parts = parts.map((part, index) => {
      if (isOther) lists[index] = [];
      for (let row = isOther ? 0 : from; row < rowCount; row += 1) if (random() < 0.7) lists[index]!.push(row);
      const all = createRowMask(lists[index]!, rowCount);
      if (isOther) return all;
      const next = extendColumn(part, all.length, from >>> 5);
      next.set(all.subarray(from >>> 5), from >>> 5);
      return next;
    });
    const mask = combined.combine(parts, rowCount);
    const expected = lists.map((rows) => createRowMask(rows, rowCount)).reduce((all, next) => combineRowMasks(all, next, operation));
    assert.deepEqual([...mask], [...expected]);
    assert.equal(getRowMaskCount(mask), countRowMask(expected));
    assert.equal(combined.combine(parts, rowCount), mask);
    if (last !== null) assert.equal(continues(mask, last), !isOther);
    last = mask;
  }
}
assert.throws(() => createRowMask([100], 100), TypeError);
assert.throws(() => createRowMask([1.5], 100), TypeError);
for (const rowCount of [NaN, -1, 2 ** 32]) assert.throws(() => createRowMask([], rowCount), TypeError);
assert.throws(() => assertRowMask(new Uint32Array(3), 100), TypeError);
assert.throws(() => assertRowMask(new Uint32Array(4).fill(0xffff_ffff), 100), TypeError);

const dataset = { fields: { v: { kind: 'numeric' as const, values: Float64Array.of(1, 2, 3, 4, 5) } }, rowCount: 5 };
const difference = { id: 'd', op: 'difference' as const, input: 'v', output: 'd', direction: 'backward' as const };
const view = createClientDataView({ dataset });
view.addFilter({ id: 'min', predicate: { op: 'gte', field: 'v', value: 2 } });
view.addTransformation(difference);
const before = view.evaluate();
const events: string[] = [];
view.on('change', (event) => events.push(`${event.target}:${event.operation}:${event.targetId}`));
view.setRowMask(createRowMask([0, 1, 3], 5));
assert.deepEqual([...view.evaluate().activeSourceIndices], [1, 3]);
assert.equal(view.evaluate().metrics.activeRowCount, 2);
// Differences still use the previous filtered row, not the previous linked row.
assert.equal(view.evaluate().fields, before.fields);
assert.equal(view.evaluate().styles, before.styles);
assert.deepEqual([...rowMaskToIndices(getClientViewFilterMask(view)!)], [1, 2, 3, 4]);
assert.deepEqual(events, ['filter:replace:undefined']);
assert.equal(JSON.stringify(view.exportState()).includes('mask'), false);
view.removeFilter('min');
assert.deepEqual([...view.evaluate().activeSourceIndices], [0, 1, 3]);
assert.throws(() => view.setRowMask(new Uint32Array(2)), TypeError);
assert.deepEqual([...view.evaluate().activeSourceIndices], [0, 1, 3]);
// An app can write into its masks in turn. Results from before keep their rows.
{
  const masks = [createRowMask([0, 1, 3], 5), createRowMask([0], 5)];
  view.setRowMask(masks[0]!);
  const first = view.evaluate();
  view.setRowMask(masks[1]!);
  masks[0]![0] = 0b10010;
  view.setRowMask(masks[0]!);
  assert.deepEqual([view.evaluate().metrics.activeRowCount, ...view.evaluate().activeSourceIndices], [2, 1, 4]);
  assert.deepEqual([...first.activeMask], [0b1011]);
}
view.setRowMask(null);
assert.equal(view.evaluate().metrics.activeRowCount, 5);
// New rows go on from the ones that a filter and a mask show together.
{
  const values = Float64Array.from({ length: 300 }, (_, row) => row % 7);
  const getFields = (rowCount: number) => ({ v: { kind: 'numeric' as const, values: values.subarray(0, rowCount) } });
  const stream = createClientDataView({ dataset: { fields: getFields(100), rowCount: 100 }, state: { filters: [{ id: 'min', predicate: { field: 'v', op: 'gte', value: 2 } }] } });
  const isShown = (row: number) => row % 7 >= 2 && row % 3 !== 0;
  let shown = createRowMask(Array.from({ length: 100 }, (_, row) => row).filter((row) => row % 3 !== 0), 100);
  appendClientViewRows(stream, getFields(100), 100, shown);
  for (const rowCount of [110, 128, 300]) {
    const before = stream.evaluate().activeMask;
    const all = createRowMask(Array.from({ length: rowCount }, (_, row) => row).filter((row) => row % 3 !== 0), rowCount);
    shown = extendColumn(shown, all.length, 3);
    shown.set(all.subarray(3), 3);
    const { activeMask, activeSourceIndices } = appendClientViewRows(stream, getFields(rowCount), rowCount, shown);
    assert.deepEqual([...activeSourceIndices], Array.from({ length: rowCount }, (_, row) => row).filter(isShown));
    if (rowCount > 110) assert.equal(continues(activeMask, before), true);
  }
}
// Without a filter, charts get the mask that they know already.
{
  const { activeMask } = view.evaluate();
  view.addFilter({ id: 'min', predicate: { op: 'gte', field: 'v', value: 2 } });
  assert.deepEqual([view.evaluate().metrics.activeRowCount, ...view.evaluate().activeSourceIndices], [4, 1, 2, 3, 4]);
  view.removeFilter('min');
  assert.equal(view.evaluate().activeMask, activeMask);
}

// A rejected mask leaves the previous result and filter mask in place.
const stop = view.validateWith((evaluation) => { if (evaluation.metrics.activeRowCount === 0) throw new Error('empty'); });
assert.throws(() => view.setRowMask(new Uint32Array(1)), /empty/);
assert.equal(view.evaluate().metrics.activeRowCount, 5);
stop();

// A mask set during a worker evaluation neither cancels it nor gets lost.
let finish!: () => void;
const asyncEvaluator: ClientDataAsyncEvaluator = {
  evaluate: (data, state) => new Promise((resolve) => { finish = () => resolve(evaluateClientDataView(data, state)); }),
};
const asyncView = createClientDataView({ asyncEvaluator, dataset });
const pending = asyncView.batchAsync(() => asyncView.addFilter({ id: 'max', predicate: { op: 'lte', field: 'v', value: 4 } }));
asyncView.setRowMask(createRowMask([3, 4], 5));
const revision = asyncView.getState().revision;
finish();
assert.equal(await pending, true);
assert.deepEqual([...asyncView.evaluate().activeSourceIndices], [3]);
assert.equal(asyncView.getState().revision, revision + 1);
assert.equal(asyncView.evaluate().revision, revision + 1);

// The next mask reuses what the worker calculated.
await (async () => {
  const worked = asyncView.batchAsync(() => asyncView.addTransformation(difference));
  finish();
  await worked;
  const { fields, styles } = asyncView.evaluate();
  asyncView.setRowMask(createRowMask([1, 3], 5));
  assert.deepEqual([asyncView.evaluate().fields === fields, asyncView.evaluate().styles === styles], [true, true]);
  assert.deepEqual([...asyncView.evaluate().activeSourceIndices], [1, 3]);
  asyncView.removeTransformation('d');
})();

// A listener of the mask that changes the state itself does cancel the evaluation.
const outdated = asyncView.batchAsync(() => asyncView.removeFilter('max'));
const stopListener = asyncView.on('filterchange', () => {
  stopListener();
  asyncView.addFilter({ id: 'min', predicate: { op: 'gte', field: 'v', value: 4 } });
});
asyncView.setRowMask(null);
finish();
assert.equal(await outdated, false);
assert.deepEqual(asyncView.getState().filters.map(({ id }) => id), ['max', 'min']);
