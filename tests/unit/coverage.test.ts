import assert from 'node:assert/strict';
import {
  COVERAGE_BLOCK_ROWS, createCoveragePhases, createScatteredPhases, createSortedPhases, getCoverageLevels,
} from '../../packages/m-charts/src/plot-engine/core/coverage.js';
import { isCachedViewNear, isCachedViewOutdated, locateInImage } from '../../packages/m-charts/src/m-scatter/core/cachedView.js';

const ranges = [
  [0, 25_000_000, 2 ** 22, 1], [12_345, 999_999, 2 ** 22, 0.3], [0, 1, 2 ** 22, 1], [7, 5_000_007, 1, 0], [0, 0, 10, 1], [3, 300_000, 2 ** 22, 1],
] as const;
// Phases cover each row once, the last rows first.
for (const [start, end, maxRows, share] of ranges) {
  const phases = createCoveragePhases(start, end, { maxRows, share });
  let to: number = end;
  for (const phase of phases) {
    assert.ok(phase.count > 0);
    assert.ok(phase.count <= Math.max(COVERAGE_BLOCK_ROWS, maxRows));
    assert.equal(phase.start + phase.count, to);
    assert.equal(phase.step, 1);
    assert.equal(phase.isAbove, false);
    to = phase.start;
  }
  assert.equal(to, start);
  assert.notEqual(phases[0]?.isRefreshed, true, 'Nothing covers the first phase');
}
// Marks of one color can come in any order, and all rows are still there once.
for (const [start, end, maxRows, share] of ranges.slice(1)) {
  const seen = new Uint8Array(end);
  for (const phase of createCoveragePhases(start, end, { maxRows, order: 'any', share })) {
    assert.ok(phase.count > 0 && phase.step <= 63);
    for (let index = 0; index < phase.count; index += 1) {
      if (phase.skippedStep === undefined || index % phase.skippedStep > 0) seen[phase.start + index * phase.step]! += 1;
    }
  }
  assert.ok(seen.every((times, row) => times === (row < start ? 0 : 1)));
}
const spread = createCoveragePhases(0, 25_000_000, { maxRows: 2 ** 30, order: 'any' });
assert.ok(spread[0]!.count * spread[0]!.step > 25_000_000 / 4, 'The first phase already takes rows from everywhere');
assert.ok(spread.length < 16);
// Phases of words have every row once as well, and only rows before the start of a word can come on top of that.
for (const [start, end, maxRows, share] of [...ranges.slice(1), [40, 3_000_017, 2 ** 20, 0.01], [0, 9_000_000, 2 ** 23, 1]] as const) {
  const seen = new Uint8Array(end);
  for (const { count, run = 1, start: first, stride = 1 } of createScatteredPhases(start, end, { maxRows, share })) {
    assert.ok(count > 0 && first % 32 === 0);
    for (let index = 0; index < count; index += 1) {
      const word = index >>> 5;
      seen[first + (Math.floor(word / run) * stride + word % run) * 32 + (index & 31)]! += 1;
    }
  }
  assert.ok(seen.every((times, row) => times === (row < start - start % 32 ? 0 : 1)));
}
const scattered = createScatteredPhases(0, 100_000_000, { maxRows: 2 ** 23 });
assert.ok(scattered.length < 20);
assert.ok(scattered.every(({ stride }) => stride! % 2 === 1), 'Patterns with a power of two do not hide rows from a phase');
// Up to a million sorted rows are all drawn in their order.
const inOrder = createCoveragePhases(5, 1_000_000, { maxRows: 2 ** 18, order: 'sorted' });
assert.deepEqual(inOrder.map(({ start }) => start), [0, 1, 2, 3].map((index) => 5 + index * 2 ** 18));
assert.ok(inOrder.every(({ isAbove, isRefreshed }) => isAbove && !isRefreshed));
// More of them are mixed. A row then has the same rows above it in every view.
const getPlaces = (start: number, end: number, maxRows: number) => {
  const places: number[] = [];
  for (const phase of createCoveragePhases(start, end, { maxRows, order: 'sorted' })) {
    for (let index = phase.count - 1; index >= 0; index -= 1) places.push(phase.start + index * phase.step);
  }
  return places;
};
const isShared = (row: number) => row >= 700_001 && row < 2_000_000;
const places = getPlaces(0, 2_000_000, 2 ** 30).filter(isShared);
assert.equal(new Set(places).size, 1_299_999);
assert.deepEqual(getPlaces(700_001, 2_500_000, 2 ** 18).filter(isShared), places);
// The same for phases of words, which begin with rows from everywhere.
const rowCount = 3_000_017;
const getWordPlaces = (start: number, end: number, maxRows: number) => {
  const places: number[] = [];
  for (const { count, isAbove, run = 1, start: first, stride = 1 } of createSortedPhases(start, end, { firstMarks: 2 ** 16, maxRows, rowCount })) {
    assert.ok(count > 0 && count <= maxRows && first % 32 === 0 && !isAbove);
    for (let index = count - 1; index >= 0; index -= 1) places.push(first + (Math.floor((index >>> 5) / run) * stride + (index >>> 5) % run) * 32 + (index & 31));
  }
  assert.equal(new Set(places).size, places.length);
  return places;
};
for (const [start, end] of [[0, rowCount], [700_001, 2_500_000], [2_999_000, rowCount], [96, 97]] as const) {
  const isInside = (row: number) => row >= start && row < end;
  const all = getWordPlaces(start, end, 2 ** 18).filter(isInside);
  assert.equal(all.length, end - start);
  assert.deepEqual(all, getWordPlaces(0, rowCount, 2 ** 30).filter(isInside), 'A row has the same rows above it in every view');
}
const mixed = createSortedPhases(0, 1_000_000_000, { firstMarks: 2 ** 16, maxRows: 2 ** 24, rowCount: 1_000_000_000 });
assert.ok(mixed[0]!.count < 2 ** 17 && mixed[0]!.count / 32 * mixed[0]!.stride! * 32 > 900_000_000, 'The first phase already takes rows from everywhere');
assert.deepEqual(createSortedPhases(5, 900_000, { maxRows: 2 ** 18, rowCount: 900_000 }).map(({ isAbove }) => isAbove), [true, true, true, true]);
const growing = createCoveragePhases(0, 25_000_000, { maxRows: 2 ** 30 }).map(({ count }) => count);
assert.ok(growing.length < 9, 'Phases grow');
// Few visible rows make the phases longer, so that each draws about as many marks.
assert.ok(createCoveragePhases(0, 25_000_000, { maxRows: 2 ** 30, share: 0.1 }).length < growing.length);

// Any square of a mark has to fit into four squares of the highest level.
for (const diameter of [1, 2, 3, 8, 15, 40, 100, 130]) {
  const texels = Math.ceil(diameter / 2) + 1;
  assert.ok(2 ** getCoverageLevels(diameter) > texels, `diameter ${diameter}`);
}

const overscan = 1.5;
const cached = { x: { max: 125, min: -25 }, yByPlot: { a: { max: 1.25, min: -0.25 } } };
const view = (min: number, max: number, y = { max: 1, min: 0 }) => ({ x: { max, min }, yByPlot: { a: y } });
assert.equal(isCachedViewOutdated(view(0, 100), cached, overscan), false);
assert.equal(isCachedViewOutdated(view(-25, 75), cached, overscan), false, 'still inside');
assert.equal(isCachedViewOutdated(view(-30, 70), cached, overscan), true, 'moved out');
assert.equal(isCachedViewOutdated(view(-30, 140), cached, overscan), true, 'zoomed out');
assert.equal(isCachedViewOutdated(view(20, 80), cached, overscan), false, 'slightly enlarged');
assert.equal(isCachedViewOutdated(view(40, 60), cached, overscan), true, 'blurred');
assert.equal(isCachedViewOutdated(view(0, 100, { max: 2, min: 1 }), cached, overscan), true, 'moved out in y');
assert.equal(isCachedViewOutdated({ x: { max: 0, min: 100 }, yByPlot: { a: { max: 0, min: 1 } } }, cached, overscan), false, 'reversed axes');

// A frame that is still in work goes on for views near its own.
assert.equal(isCachedViewNear(view(30, 130), view(0, 100)), true);
assert.equal(isCachedViewNear(view(60, 160), view(0, 100)), false, 'less than half is left');
assert.equal(isCachedViewNear(view(30, 60), view(0, 100)), false, 'too blurred');
assert.equal(isCachedViewNear(view(0, 100, { max: 3, min: 2 }), view(0, 100)), false, 'moved out in y');

// An image that only moved lies on whole pixels, one with another scale where it belongs.
assert.deepEqual(locateInImage({ max: 101, min: 1 }, { max: 125, min: -25 }, 300, 200), [52, 252]);
assert.deepEqual(locateInImage({ max: 101.1, min: 1.1 }, { max: 125, min: -25 }, 300, 200), [52, 252]);
assert.deepEqual(locateInImage({ max: 50, min: 0 }, { max: 100, min: 0 }, 100, 100), [0, 50]);
