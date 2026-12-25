import assert from 'node:assert/strict';
import {
  COVERAGE_BLOCK_ROWS, createCoveragePhases, getCoverageLevels,
} from '../../packages/m-charts/src/plot-engine/core/coverage.js';
import { isCachedViewOutdated } from '../../packages/m-charts/src/m-scatter/core/cachedView.js';

// Phases cover each row once, the last rows first.
for (const [start, end, maxRows, share] of [
  [0, 25_000_000, 2 ** 22, 1], [12_345, 999_999, 2 ** 22, 0.3], [0, 1, 2 ** 22, 1], [7, 5_000_007, 1, 0], [0, 0, 10, 1],
] as const) {
  const phases = createCoveragePhases(start, end, { maxRows, share });
  let to: number = end;
  for (const phase of phases) {
    assert.ok(phase.count > 0);
    assert.ok(phase.count <= Math.max(COVERAGE_BLOCK_ROWS * 2, maxRows + COVERAGE_BLOCK_ROWS));
    assert.equal(phase.start + phase.count, to);
    assert.ok(phase.start === start || phase.start % COVERAGE_BLOCK_ROWS === 0);
    to = phase.start;
  }
  assert.equal(to, start);
  assert.notEqual(phases[0]?.isRefreshed, true, 'Nothing covers the first phase');
}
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
