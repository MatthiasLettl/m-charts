import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { ROWS_PER_STEP } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';
import { sortRows, sortRowsInSteps } from '../../packages/m-charts/src/plot-engine/core/sortRows.js';

let seed = 3;
const random = () => (seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const columns: Record<string, (length: number) => ArrayLike<number>> = {
  bytes: (length) => Uint8Array.from({ length }, () => random() * 256),
  // Differences far below the resolution of 32 bits over the whole range.
  close: (length) => Float64Array.from({ length }, (_, index) => index % 5 === 0 ? 1e300 : 1.7e12 + Math.floor(random() * 50) / 1024),
  constant: (length) => new Float32Array(length).fill(7),
  extreme: (length) => Float64Array.from({ length }, () => [0, -0, 5e-324, -1e-300, 1.7e308, -1.7e308][Math.floor(random() * 6)]!),
  // An array of another window is no instance of `Float32Array`.
  foreign: (length) => (runInNewContext('Float32Array') as Float32ArrayConstructor).from({ length }, () => random() - 0.5),
  floats: (length) => Float32Array.from({ length }, () => random() - 0.5),
  oneFar: (length) => Float64Array.from({ length }, (_, index) => index === 5 ? 1e200 : random()),
  // Whole numbers that are their own keys, in one pass or in two, and some that are too far apart for that.
  categories: (length) => Uint32Array.from({ length }, () => 4_294_967_295 - Math.floor(random() * 2048)),
  numbers: (length) => Int32Array.from({ length }, () => Math.floor(random() * 4_000_000) - 2_000_000),
  wide: (length) => Int32Array.from({ length }, () => Math.floor(random() * 2 ** 32) - 2 ** 31),
  repeated: (length) => Int16Array.from({ length }, () => Math.floor(random() * 9) - 4),
  // Less than one step of a 32-bit float apart.
  similar: (length) => Float64Array.from({ length }, () => 1 + Math.floor(random() * 50) * Number.EPSILON),
  sorted: (length) => Float64Array.from({ length }, (_, index) => index / 3),
};
for (const [name, create] of Object.entries(columns)) {
  for (const length of [0, 1, 2, 25, 1_000, 70_000]) {
    const values = create(length);
    const rows = Uint32Array.from({ length }, (_, index) => index);
    const expected = Array.from(rows).sort((left, right) => values[left]! - values[right]! || left - right);
    assert.deepEqual(Array.from(sortRows(rows, values)), expected, `${name} ${length}`);
  }
}
// Only the given rows, in the order in which equal values were given.
assert.deepEqual([...sortRows(Uint32Array.of(4, 0, 2, 3), [2, 9, 1, 2, 2])], [2, 4, 0, 3]);

// Pauses after some rows, also when all values are the same or already in order.
for (const name of ['constant', 'floats', 'repeated', 'sorted']) {
  const length = 10 * ROWS_PER_STEP;
  const values = columns[name]!(length);
  let reads = 0;
  let mostReads = 0;
  const counted = new Proxy(values, { get: (target, key) => {
    reads += 1;
    return Reflect.get(target, key) as number;
  } });
  for (const work = sortRowsInSteps(Uint32Array.from({ length }, (_, index) => index), counted); work.next().done !== true;) {
    mostReads = Math.max(mostReads, reads);
    reads = 0;
  }
  assert.ok(Math.max(mostReads, reads) <= 2 * ROWS_PER_STEP, `${name} ${mostReads}`);
}
