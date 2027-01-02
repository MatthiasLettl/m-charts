import assert from 'node:assert/strict';

import { createSourceSelection, createSourceSelectionInSteps } from '../../packages/m-charts/src/client-data-view/core/sourceSelection.ts';
import { createFastScatterSelectedCompareSummary } from '../../packages/m-charts/src/m-scatter/core/index.ts';
import { findRow, invalidateRows } from '../../packages/m-charts/src/xy-plot/core/sourceSelection.ts';

let seed = 5;
const random = () => (seed = Math.imul(seed, 48_271) >>> 0) / 2 ** 32;
const pick = (count: number) => Math.floor(random() * count);

const count = 5_000;
const create = (read: (row: number) => number) => Uint32Array.from({ length: count }, (_, row) => read(row));
/** The numbers that the rows of a table have at their source. */
const sources = {
  backwards: create((row) => count - 1 - row),
  far: create(() => random() * 2 ** 32),
  'far with rows twice': create((row) => (row >> 1) * 850_000 + 7),
  own: create((row) => row),
  part: create((row) => row * 3 + 1),
  'some of both': create((row) => row % 2 === 0 ? pick(count) : 4_000_000_000 + row),
  twice: create(() => pick(count)),
};
const noNumbers = [-1, 0.5, Number.NaN, 2 ** 32, 2 ** 32 - 1];

for (const [name, source] of Object.entries(sources)) {
  // The first row of a number, for a few lookups and for many of them.
  const check = () => {
    for (let round = 0; round < 200; round += 1) {
      const id = round % 3 === 0 ? pick(2 ** 32) : source[pick(count)]!;
      const row = findRow(source, id);
      assert.equal(row, source[id] === id ? id : source.indexOf(id), `${name}: ${id}`);
    }
    for (const id of noNumbers) assert.equal(findRow(source, id), source.indexOf(id), `${name}: ${id}`);
  };
  check();
  source.set(source.toReversed());
  invalidateRows(source);
  check();

  // Membership is the same as in a Set.
  for (const size of [1, 40, 4_097, 30_000]) {
    const ids = Uint32Array.from({ length: size }, (_, index) => index % 5 === 0 ? pick(2 ** 32) : source[pick(count)]!);
    const expected = new Set(ids);
    const selection = createSourceSelection(ids, count);
    for (const id of [...source, ...ids, ...noNumbers, ...Array.from({ length: 1_000 }, () => pick(2 ** 32))]) {
      assert.equal(selection.has(id), expected.has(id), `${name}: ${id} of ${size}`);
    }

    // A summary has every row with a selected number once, however often and in which order the numbers are there.
    const y = Float64Array.from(source, (_, row) => row % 9 === 0 ? Number.NaN : (row * 631) % 997);
    const activeMask = new Uint32Array(Math.ceil(count / 32) - 3).fill(0xfffe_ffff);
    const summary = createFastScatterSelectedCompareSummary(
      { activeMask, sourceIndex: source, y: { y } }, { plots: [{ id: 'plot', label: 'Y', yKey: 'y' }], xLabel: 'X' }, ids,
    ).plot!;
    const values = [...y].filter((value, row) => expected.has(source[row]!) && row % 32 !== 16 && row < activeMask.length * 32 && !Number.isNaN(value));
    assert.deepEqual(summary, values.length === 0 ? { count: 0, max: null, mean: null, min: null } : {
      count: values.length, max: Math.max(...values), mean: values.reduce((sum, value) => sum + value, 0) / values.length, min: Math.min(...values),
    }, `${name}: ${size}`);
  }
}

// Other values than whole numbers are compared as they are.
// An array can have other numbers after a pause. That still comes to an end.
for (const fill of [(row: number) => 1_000_000_000 + row * 7, (row: number) => row * 50 + 1]) for (let pauses = 1; pauses < 8; pauses += 1) {
  const ids = Uint32Array.from({ length: 200_000 }, (_, row) => row);
  const work = createSourceSelectionInSteps(ids, 1_000);
  for (let pause = 0; pause < pauses; pause += 1) work.next();
  for (let row = 0; row < ids.length; row += 1) ids[row] = fill(row);
  while (work.next().done !== true);
}

assert.deepEqual([0.5, 1, 2].map((value) => createSourceSelection([0.5, 2], 4).has(value)), [true, false, true]);
