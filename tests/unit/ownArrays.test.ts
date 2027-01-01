import assert from 'node:assert/strict';
import { OwnArrays } from '../../packages/m-charts/src/plot-engine/core/ownArrays.ts';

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
const given = own.giveBack()!;
assert.equal(given.columns, next);
assert.equal(given.find(taken.x), next.x);
assert.equal(given.find(taken.y.value), next.y.value);
assert.equal(own.giveBack(), null);
assert.equal(own.take(next), next);

// Columns that are written once something reads them stay that way.
let reads = 0;
const lazy = Object.defineProperty(create(first.x, values()), 'color', { enumerable: true, get() { reads += 1; return values(); } });
own.check(first, lazy, true);
const copied = own.take(lazy);
assert.equal(reads, 0);
assert.equal(typeof Object.getOwnPropertyDescriptor(copied, 'color')!.get, 'function');

console.log('Own arrays tests passed');
