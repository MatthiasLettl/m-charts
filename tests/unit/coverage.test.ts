import assert from 'node:assert/strict';
import {
  COVERAGE_BLOCK_ROWS, createCoveragePhases, createScatteredPhases, createSortedPhases, getCoverageLevels, getFirstMarks, getSortedStep, iterateCoveragePhases, splitCoveragePhase,
} from '../../packages/m-charts/src/plot-engine/core/coverage.js';
import { planMarkCuts } from '../../packages/m-charts/src/m-scatter/core/markCuts.js';
import { getMarkAreaPx, sampleMarks } from '../../packages/m-charts/src/m-scatter/core/markSample.js';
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
    assert.ok(phase.count > 0 && phase.step <= COVERAGE_BLOCK_ROWS);
    for (let index = 0; index < phase.count; index += 1) {
      if (phase.skippedStep === undefined || index % phase.skippedStep > 0) seen[phase.start + index * phase.step]! += 1;
    }
  }
  assert.ok(seen.every((times, row) => times === (row < start ? 0 : 1)));
}
const spread = createCoveragePhases(0, 25_000_000, { maxRows: 2 ** 30, order: 'any' });
assert.ok(spread[0]!.count * spread[0]!.step > 25_000_000 / 4, 'The first phase already takes rows from everywhere');
assert.ok(spread.length < 16);
// With few rows, the first ones are so near that nothing has to be read twice.
const near = createCoveragePhases(0, 640_000, { firstMarks: 90_000, maxRows: 2 ** 30, order: 'any' });
assert.ok(near[0]!.step === 8 && near.every(({ skippedStep }) => skippedStep === undefined));
assert.equal(near.reduce((sum, { count }) => sum + count, 0), 640_000);
// Parts of a phase are next to each other, whatever their size, and it is only refreshed before the first one.
for (const phase of [...near, spread[1]!]) {
  for (const maxRows of [1, 100_000, Infinity]) {
    const parts = [...splitCoveragePhase(phase, () => maxRows)];
    assert.equal(parts.reduce((row, { count, start }) => {
      assert.equal(start, row);
      assert.ok(count <= Math.max(maxRows, COVERAGE_BLOCK_ROWS) && (start - phase.start) % (phase.skippedStep ?? 1) === 0);
      return start + count * phase.step;
    }, phase.start), phase.start + phase.count * phase.step);
    assert.deepEqual(parts.map(({ isNext }) => isNext), parts.map((_, index) => index > 0));
    assert.deepEqual(parts.map(({ isLast }) => isLast), parts.map((_, index) => index === parts.length - 1));
    assert.deepEqual(parts.map(({ isRefreshed }) => isRefreshed), parts.map((_, index) => index === 0 && phase.isRefreshed));
  }
}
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
// Their parts have the same rows in the same order, whatever their size.
for (const phase of [...createScatteredPhases(40, 1_000_017, { firstMarks: 65_536, maxRows: 2 ** 24 }), ...createSortedPhases(40, 1_100_017, { maxRows: 2 ** 24, rowCount: 1_100_017 })]) {
  const getRows = ({ count, run = 0xffff_ffff, start: first, step, stride = 0 }: typeof phase) =>
    Int32Array.from({ length: count }, (_, index) => first + (Math.floor((index >>> 5) / run) * stride + (index >>> 5) % run * step) * 32 + (index & 31) * step);
  const rows = Buffer.from(getRows(phase).buffer);
  for (const maxRows of [1, 50_000, Infinity]) {
    const parts = [...splitCoveragePhase(phase, () => maxRows)];
    assert.ok(Buffer.concat(parts.map((part) => Buffer.from(getRows(part).buffer))).equals(rows));
    assert.ok(parts.every(({ count, start }) => count <= Math.max(maxRows, COVERAGE_BLOCK_ROWS, (phase.run ?? 0) * 32) && (phase.run === undefined || start % 32 === 0)));
    assert.deepEqual(parts.map(({ isRefreshed }) => isRefreshed), parts.map((_, index) => index === 0 && phase.isRefreshed));
  }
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
  let top: number[] = [];
  for (const phase of createCoveragePhases(start, end, { maxRows, order: 'sorted', rowCount: 2_500_000 })) {
    const rows = Array.from({ length: phase.count }, (_, index) => phase.start + index * phase.step).reverse();
    if (phase.isAbove) top = rows.concat(top);
    else for (const row of rows) places.push(row);
  }
  return top.concat(places);
};
const isShared = (row: number) => row >= 700_001 && row < 2_000_000;
const places = getPlaces(0, 2_000_000, 2 ** 30).filter(isShared);
assert.equal(new Set(places).size, 1_299_999);
assert.deepEqual(getPlaces(700_001, 2_500_000, 2 ** 18).filter(isShared), places);
// Some of them come on top in their order.
assert.deepEqual([1, 1_000_000, 1_000_001, 2_500_000, 10_000_000, 100_000_000].map(getSortedStep), [1, 1, 4, 16, 64, 512]);
assert.ok(places.slice(0, 80_000).every((row, index) => row % 16 === 0 && (index === 0 || row < places[index - 1]!)));
// The same for phases of words.
const rowCount = 3_000_017;
const getWordPlaces = (start: number, end: number, maxRows: number) => {
  const places: number[] = [];
  let top: number[] = [];
  for (const { count, isAbove, isRefreshed, run = 0xffff_ffff, skippedRow = 0, skippedStep = Infinity, start: first, step, stride = 1 } of createSortedPhases(start, end, { maxRows, rowCount })) {
    assert.ok(count > 0 && count <= maxRows && first % 32 === 0 && isAbove === !isRefreshed);
    const rows: number[] = [];
    for (let index = count - 1; index >= 0; index -= 1) {
      const row = first + (Math.floor((index >>> 5) / run) * stride + (index >>> 5) % run * step) * 32 + (index & 31) * step;
      if ((row - skippedRow) % skippedStep !== 0 || skippedStep === Infinity) rows.push(row);
    }
    if (isAbove) top = rows.concat(top);
    else for (const row of rows) places.push(row);
  }
  const all = top.concat(places);
  assert.equal(new Set(all).size, all.length);
  return all;
};
for (const [start, end] of [[0, rowCount], [700_001, 2_500_000], [2_999_000, rowCount], [96, 97]] as const) {
  const isInside = (row: number) => row >= start && row < end;
  const all = getWordPlaces(start, end, 2 ** 18).filter(isInside);
  assert.equal(all.length, end - start);
  assert.deepEqual(all, getWordPlaces(0, rowCount, 2 ** 30).filter(isInside), 'A row has the same rows above it in every view');
}
// Rows before the start can be in the picture of a stream already, so no phase draws them again.
for (const [start, end] of [[1_000_001, 1_300_001], [1_300_001, 1_300_003], [2_999_999, 3_000_000]] as const) {
  const rows = createCoveragePhases(start, end, { maxRows: 2 ** 16, order: 'sorted', rowCount: end })
    .flatMap(({ count, start: first, step }) => Array.from({ length: count }, (_, index) => first + index * step)).sort((left, right) => left - right);
  assert.deepEqual([rows[0], rows.at(-1), rows.length, new Set(rows).size], [start, end - 1, end - start, end - start]);
}
// Both kinds of phases put the same rows on top.
const [topPhase] = createSortedPhases(0, 1_000_000_000, { maxRows: 2 ** 24, rowCount: 1_000_000_000 });
const [topRows] = createCoveragePhases(0, 1_000_000_000, { maxRows: 2 ** 24, order: 'sorted' });
assert.deepEqual([topPhase!.start, topPhase!.step, topPhase!.count], [topRows!.start, topRows!.step, topRows!.count]);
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

// Large marks need fewer of them to cover a plot, and marks that let light through more. Small ones cost nothing.
const plotPx = 1_400 * 850;
const getMarks = (radius: number, opacity = 1) => getFirstMarks({ areaPx: plotPx, markAreaPx: 4 * radius ** 2, opacity });
assert.equal(getMarks(2), 262_144);
assert.ok(getMarks(20) * 4 * 20 ** 2 < 40 * plotPx && getMarks(20) * 4 * 20 ** 2 > 30 * plotPx);
assert.ok(getMarks(20, 0.1) > 2 * getMarks(20));
assert.equal(getMarks(200), 2_048);
// Marks that nothing covers so far have their own limit.
const limits = new Set<boolean>();
for (const { count, isRefreshed } of iterateCoveragePhases(0, 5_000_000, { firstMarks: 20_000, getMaxRows: (isCovered) => isCovered ? 400_000 : 4_096 })) {
  limits.add(isRefreshed || limits.has(true));
  assert.ok(count <= (limits.has(true) ? 400_000 : 4_096));
}
assert.equal(limits.size, 2);

// Marks are only cut where whole marks would cost more.
const planCuts = (rowCount: number, radiusPx: number, opacity = 1) =>
  planMarkCuts({ height: 850, markAreaPx: 4 * (radiusPx + 1) ** 2, maxReachPx: radiusPx * Math.SQRT2, opacity, radiusPx, rowCount, width: 1_400 });
assert.equal(planCuts(1_000_000, 4), null);
assert.equal(planCuts(1_000, 60), null);
for (const [rowCount, radiusPx, opacity] of [[1_000_000, 12, 1], [1_000_000, 60, 1], [200_000, 60, 0.3], [1_000_000, 300, 0.05]] as const) {
  const cuts = planCuts(rowCount, radiusPx, opacity)!;
  assert.ok(cuts.columns * cuts.cellPx >= 1_400 && cuts.rows * cuts.cellPx >= 850);
  assert.ok(cuts.margin * cuts.cellPx > radiusPx * (1 + Math.SQRT2), 'The table has a place for every mark in view');
  assert.ok(cuts.rungsPx.every((rung, index) => rung > cuts.cellPx && rung >= (cuts.rungsPx[index - 1] ?? 0)));
  assert.equal(Math.log2(cuts.sampleStep) % 1, 0);
}

// Some of the rows tell how large the marks are on average.
const x = Float32Array.from({ length: 10_000 }, (_, row) => row);
assert.deepEqual(sampleMarks({ x, y: {} }, 4), { opacity: 1, size: 4, squaredSize: 16 });
const mixedSizes = sampleMarks({ opacity: x.map((row) => row % 2 / 2), size: x.map((row) => 1 + row % 4), x, y: {} }, 4);
assert.ok(Math.abs(mixedSizes.opacity - 0.25) < 0.05 && Math.abs(mixedSizes.size - 2.5) < 0.2 && Math.abs(mixedSizes.squaredSize - 7.5) < 1);
assert.equal(getMarkAreaPx({ opacity: 1, size: 4, squaredSize: 16 }, 2), 18 ** 2);
assert.equal(sampleMarks({ x: new Float32Array(0), y: {} }, 4).size, 4);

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
