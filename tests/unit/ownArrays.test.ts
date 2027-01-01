import assert from 'node:assert/strict';
import { ScatterAggregationProvider } from '../../packages/m-charts/src/m-scatter/core/aggregationProvider.ts';
import { replaceHeatmapArrays } from '../../packages/m-charts/src/m-scatter/core/heatmap.ts';
import { OwnArrays } from '../../packages/m-charts/src/plot-engine/core/ownArrays.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

interface Columns { readonly ids: readonly string[]; readonly x: Float32Array; readonly y: Record<string, Float32Array> }
const create = (x: Float32Array, y: Float32Array): Columns => ({ ids: ['a', 'b'], x, y: { value: y } });
const values = () => Float32Array.of(1, 2);

// Other arrays need no copy.
const own = new OwnArrays<Columns>();
const first = create(values(), values());
assert.equal(own.check(first, create(values(), values()), true), false);
assert.equal(own.take(first), first);
assert.equal(own.giveBack(), null);

// Nothing waits for a single change, so that it needs none either.
assert.equal(own.check(first, create(first.x, values()), false), true);
assert.equal(own.take(first), first);

// A part of the same memory can change too.
const next = create(first.x.subarray(0, 1), values());
assert.equal(own.check(first, next, true), true);
const taken = own.take(next);
assert.notEqual(taken, next);
assert.notEqual(taken.x.buffer, next.x.buffer);
assert.deepEqual(taken.x, next.x);
assert.equal(taken.y, next.y);
assert.equal(taken.ids, next.ids);

// The next rows have nothing in common with the copy.
assert.equal(own.check(taken, create(first.x, values()), true), false);
const find = own.giveBack()!;
assert.equal(find(taken), next);
assert.equal(find(taken.x), next.x);
assert.equal(find(taken.y.value), next.y.value);
// Other columns can have come without waiting, as after a lost device.
assert.equal(find(first), first);
assert.equal(own.giveBack(), null);
assert.equal(own.take(next), next);

// Arrays that take turns: the next rows always have another one again.
const [a, b] = [create(values(), values()), create(values(), values())];
own.check(a, create(a.x, b.y.value!), true);
const second = own.take(create(b.x, b.y.value!));
assert.equal(second.x, b.x);
assert.equal(own.check(second, create(values(), b.y.value!), true), true);
const third = own.take(create(b.x, a.y.value!));
assert.equal(own.check(third, create(b.x, a.y.value!), true), false);
assert.notEqual(own.giveBack(), null);
assert.equal(own.take(b), b);

// Two names of one array need one copy.
own.check(first, create(first.x, first.x), true);
const twice = own.take(create(first.x, first.x));
assert.notEqual(twice.x, first.x);
assert.equal(twice.y.value, twice.x);

// Columns that are written once something reads them stay that way.
let reads = 0;
const lazy = Object.defineProperty(create(first.x, values()), 'color', { enumerable: true, get() { reads += 1; return values(); } });
own.check(first, lazy, true);
const copied = own.take(lazy);
assert.equal(reads, 0);
assert.equal(typeof Object.getOwnPropertyDescriptor(copied, 'color')!.get, 'function');

// A heat map that has counted copies lists its rows from what was given once it is back.
own.check(first, first, true);
const counted = own.take(first);
const range = { max: 3, min: 0, span: 3 };
const heatmap = runNow(new ScatterAggregationProvider().start(counted, {
  heatBinPx: 10, hoverSourceIndex: null, mode: 'heatmap', selectedSourceIndices: new Uint32Array(0),
  subplots: [{ plotHeightPx: 30, plotId: 'value', plotWidthPx: 30, yKey: 'value', yRange: range }], xRange: range,
}));
assert.equal(heatmap.kind, 'heatmap');
const findGiven = own.giveBack()!;
for (const subplot of heatmap.kind === 'heatmap' ? heatmap.subplots : []) {
  replaceHeatmapArrays(subplot, findGiven);
  counted.x.fill(Number.NaN);
  assert.deepEqual([...subplot.sourceIndices], [0, 1]);
}

console.log('Own arrays tests passed');
