import assert from 'node:assert/strict';

import { createClientDataView, type ClientDataAsyncEvaluator } from '../../packages/m-charts/src/client-data-view/index.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { getClientViewFilterMask } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import {
  assertRowMask, combineRowMasks, countRowMask, createFullRowMask, createRowMask, rowMaskToIndices,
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
