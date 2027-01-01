import assert from 'node:assert/strict';
import { ScatterAggregationProvider } from '../../packages/m-charts/src/m-scatter/core/aggregationProvider.ts';
import { replaceHeatmapArrays } from '../../packages/m-charts/src/m-scatter/core/heatmap.ts';
import type { FastScatterControllerOptions } from '../../packages/m-charts/src/m-scatter/core/types.ts';
import { hasPlainColumns } from '../../packages/m-charts/src/m-scatter/core/waitingCounts.ts';
import { OwnArrays } from '../../packages/m-charts/src/plot-engine/core/ownArrays.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';
import { defineStyleColumn } from '../../packages/m-charts/src/xy-plot/core/styleColumns.ts';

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

// Rows can come twice, as with another subplot. The copies of both times lead to what was given.
own.check(first, create(first.x, values()), true);
const once = own.take(first);
own.check(once, create(values(), first.y.value!), true);
const again = own.take(once);
own.copyAll();
const thrice = own.take(again);
assert.notEqual(thrice.y.value, first.y.value);
assert.equal(own.getGiven(thrice), first);
const findFirst = own.giveBack()!;
for (const copy of [once, again, thrice]) {
  assert.equal(findFirst(copy), first);
  assert.equal(findFirst(copy.x), first.x);
  assert.equal(findFirst(copy.y.value), first.y.value);
}

// Columns can be inside of themselves, and have the names that every object has.
const inside = { ...create(values(), values()), self: {} as object };
inside.self = inside;
inside.y = { constructor: inside.x } as never;
own.check(inside, inside, true);
const takenInside = own.take(inside) as typeof inside;
assert.equal(takenInside.self, inside);
assert.equal(takenInside.y.constructor, takenInside.x);
assert.notEqual(takenInside.x, inside.x);

// Only arrays in plain objects can wait.
const isPlain = (columns: object, yKey = 'value') => hasPlainColumns({ columns, spec: { plots: [{ id: 'a', label: 'A', yKey }], xLabel: 'X' } } as unknown as FastScatterControllerOptions);
const plain = create(values(), values());
const bound = { ...plain };
defineStyleColumn(bound as never, ['color'], () => { throw new Error('Nothing needs the color.'); });
assert.equal(isPlain(plain), true);
assert.equal(isPlain(Object.assign(Object.create(null) as object, plain)), true);
assert.equal(isPlain({ ...plain, color: undefined, other: { x: 1 } }), true);
assert.equal(isPlain(bound), true);
for (const columns of [
  { ...plain, get x() { return plain.x; } }, { ...plain, get color() { return plain.x; } }, { ...plain, y: { get value() { return plain.x; } } },
  { ...plain, y: Object.create(plain.y) as object }, Object.create(plain) as object, new (class { ids = plain.ids; x = plain.x; y = plain.y; })(),
  new Proxy({ ...plain }, { get: (target, key) => key === 'x' ? values() : target[key as 'x'] }),
  { ...plain, y: new Proxy({}, { get: () => plain.x }) },
]) assert.equal(isPlain(columns), false);

console.log('Own arrays tests passed');
