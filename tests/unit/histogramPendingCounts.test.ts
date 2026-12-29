import assert from 'node:assert/strict';

import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import {
  buildHistogramAggregation, getPendingCounts, isEstimate, selectHistogramBins, type HistogramBuildRequest,
} from '../../packages/m-charts/src/m-histogram/core/aggregation.ts';
import { countBins } from '../../packages/m-charts/src/m-histogram/core/binCounts.ts';
import type { CountElsewhere } from '../../packages/m-charts/src/m-histogram/core/binRows.ts';
import type { HistogramAggregationSet, HistogramColumns, HistogramRange } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { registerHistogramProjection } from '../../packages/m-charts/src/m-histogram/core/histogramRows.ts';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

// Enough rows for a chart to draw estimates first.
const rowCount = (1 << 22) + 100;
const values = new Float32Array(rowCount);
const color = new Uint32Array(rowCount);
for (let row = 0; row < rowCount; row += 1) {
  const value = (Math.imul(row, 0x9e3779b1) >>> 0) / 2 ** 32;
  values[row] = value * value * 100;
  color[row] = row % 3 * 0x0102_03ff;
}
// Some rows are outside of the domain or have no number.
values.set([NaN, -5, 1000, Infinity], 40);
const parameters = [{ domain: { max: 100, min: 0 }, key: 'v', kind: 'numeric' as const, label: 'V' }];
const plotSpec = { mode: 'histogram' as const, parameters, subplots: [{ id: 'v', label: 'V', parameterKey: 'v' }] };
const columns: HistogramColumns = { color, ids: { length: rowCount } as unknown as HistogramColumns['ids'], valuesByParameter: { v: values } };
const zoom = (x: HistogramRange, rest: Partial<HistogramBuildRequest> = {}): HistogramBuildRequest =>
  ({ canWait: true, plotSpec, viewport: { subplotById: { v: { x, y: { max: 1, min: 0 } } } }, ...rest });
const readBins = ({ subplots }: HistogramAggregationSet) => subplots[0]!.bins.map(({ descriptor, selectedCount, stack, totalCount }) => ({ descriptor, selectedCount, stack, totalCount }));
/** An assertion about the counts themselves would print all rows. */
const isPending = (aggregation: HistogramAggregationSet) => getPendingCounts(aggregation) !== null;
const buildPlain = (data: HistogramColumns, request: HistogramBuildRequest) => readBins(buildHistogramAggregation(data, { ...request, selectedSourceIndices: request.selectedRows?.getList() }));

for (const usesKernels of [true, false]) {
  const provider = new AutoHistogramAggregationProvider('auto', 'subplot', usesKernels);
  // The first bars come from a sample of the rows.
  const all = provider.build(columns, zoom({ max: 100, min: 0 }));
  assert.ok(isPending(all));
  const { bins: sampled, domain } = getPendingCounts(all)!.estimate.subplots[0]!;
  // Nothing has looked at all values yet.
  assert.equal(domain, undefined);
  buildPlain(columns, zoom({ max: 100, min: 0 })).forEach(({ stack, totalCount }, bin) => {
    assert.ok(Math.abs(sampled[bin]!.totalCount - totalCount) < totalCount * 0.05);
    assert.deepEqual(sampled[bin]!.stack.map(({ color }) => color).sort(), stack.map(({ color }) => color).sort());
  });
  assert.equal(await getPendingCounts(all)!.wait(() => true), true);
  const plain = buildHistogramAggregation(columns, zoom({ max: 100, min: 0 }));
  assert.deepEqual([all.metrics.invalidValueCount, all.metrics.outOfDomainValueCount], [2, 2]);
  assert.deepEqual([all.metrics, all.subplots[0]!.domain], [{ ...plain.metrics, aggregateBuildMs: all.metrics.aggregateBuildMs }, plain.subplots[0]!.domain]);

  const request = zoom({ max: 32, min: 7 });
  const pending = getPendingCounts(provider.build(columns, request))!;
  const estimate = pending.estimate.subplots[0]!;
  assert.ok(isEstimate(pending.estimate) && !pending.isDone);
  const expected = buildPlain(columns, request);
  assert.deepEqual(estimate.bins.map(({ descriptor }) => descriptor), expected.map(({ descriptor }) => descriptor));
  // The estimate is close where the bars before were narrow enough, and has all colors.
  estimate.bins.forEach(({ stack, totalCount }, bin) => {
    assert.ok(Math.abs(totalCount - expected[bin]!.totalCount) < expected[bin]!.totalCount * 0.2);
    assert.equal(stack.length, 3);
    assert.ok(Math.abs(stack.at(-1)!.endCount - totalCount) < 1e-6 * totalCount);
  });
  assert.equal(await pending.wait(() => true), true);
  assert.ok(pending.isDone && pending.durationMs > 0);

  // Who reads the bars of a build gets the real counts at once.
  const next = provider.build(columns, zoom({ max: 30, min: 5 }));
  assert.ok(isPending(next));
  assert.deepEqual(readBins(next), buildPlain(columns, zoom({ max: 30, min: 5 })));
  assert.ok(!isPending(next));

  // During a gesture, only the count that has started and the last one are done.
  const steps = [20, 21, 22, 23].map((max) => provider.build(columns, zoom({ max, min: 5 })));
  const counts = steps.map((step) => getPendingCounts(step)!);
  const results = await Promise.all(counts.map((count, index) => count.wait(() => index === counts.length - 1)));
  assert.deepEqual([results, counts.map(({ isDone }) => isDone)], [[false, false, false, true], [false, false, false, true]]);
  assert.deepEqual(readBins(steps.at(-1)!), buildPlain(columns, zoom({ max: 23, min: 5 })));
  const [first, second] = [40, 41].map((max) => getPendingCounts(provider.build(columns, zoom({ max, min: 5 })))!);
  // The next gesture comes right after the start of the first count.
  let isStarted = false;
  const waiting = first!.wait(() => !isStarted && (isStarted = true));
  assert.deepEqual([await waiting, first!.isDone, await second!.wait(() => true)], [false, true, true]);

  // The widest view is still there on the way back.
  const back = provider.build(columns, zoom({ max: 100, min: 0 }));
  assert.ok(!isPending(back) && back.subplots[0] === all.subplots[0]);

  // Whole bars are selected without looking at a row, and stay selected in other views and masks.
  const view = provider.build(columns, zoom({ max: 50, min: 0 }));
  const selectedRows = selectHistogramBins(view.subplots[0]!, new Set([1, 2, 5]))!;
  const selected = provider.build(columns, zoom({ max: 50, min: 0 }, { selectedRows }));
  assert.ok(!isPending(selected));
  assert.deepEqual(readBins(selected), buildPlain(columns, zoom({ max: 50, min: 0 }, { selectedRows })));
  assert.equal(selectedRows.count, selectedRows.getList().length);
  const activeMask = createRowMask(Array.from({ length: rowCount >> 1 }, (_, index) => index * 2), rowCount);
  for (const [data, range] of [[columns, { max: 20, min: 3 }], [{ ...columns, activeMask }, { max: 20, min: 3 }], [{ ...columns, activeMask }, { max: 60, min: 3 }]] as const) {
    const result = provider.build(data, zoom(range, { selectedRows }));
    const missing = getPendingCounts(result);
    if (missing !== null) assert.equal(await missing.wait(() => true), true);
    assert.deepEqual(readBins(result), buildPlain(data, zoom(range, { selectedRows })));
  }
  // Other data shares nothing with the bars before, and streams should not flicker.
  assert.ok(!isPending(provider.build({ ...columns, valuesByParameter: { v: values.slice() } }, zoom({ max: 60, min: 3 }))));
  provider.dispose();
}

// Many colors: the bars that a moving view shows as a whole have their counts, and those at its edges wait until it rests.
{
  const provider = new AutoHistogramAggregationProvider();
  const colorful: HistogramColumns = { ...columns, color: Uint32Array.from({ length: rowCount }, (_, row) => (Math.imul(row % 50_000, 6113) << 8 | 0xff) >>> 0), colorFormat: 'rgba32' };
  const binSizes = [{ binSize: 5, mode: 'continuous' as const, parameterKey: 'v', subplotId: 'v' }];
  const move = (min: number) => zoom({ max: min + 41, min }, { binSizes });
  const summarize = (bins: ReturnType<typeof readBins>) => bins.map(({ descriptor, stack, totalCount }) => [descriptor.min, totalCount, stack.length, stack[0], stack.at(-1)]);
  for (const min of [10, 11]) assert.equal(await getPendingCounts(provider.build(colorful, move(min)))!.wait(() => true), true);
  let current = 0;
  const steps = await Promise.all([12, 13, 14, 18].map(async (min, step) => {
    // One step for each frame.
    await new Promise((resolve) => { setTimeout(resolve, step * 15); });
    current = step;
    const pending = getPendingCounts(provider.build(colorful, move(min)))!;
    const { bins } = pending.estimate.subplots[0]!;
    const isCounted = await pending.wait(() => current === step);
    return { bins, isCounted, min };
  }));
  // A single step does not wait, as nobody knows yet that others follow.
  assert.deepEqual(steps.slice(1).map(({ isCounted }) => isCounted), [false, false, true]);
  for (const { bins, min } of steps) {
    const expected = buildPlain(colorful, move(min));
    assert.deepEqual(bins.slice(1, -1).map(({ totalCount }) => totalCount), expected.slice(1, -1).map(({ totalCount }) => totalCount), 'whole bars are no estimate');
    for (const [bin, plain] of [[bins[0]!, expected[0]!], [bins.at(-1)!, expected.at(-1)!]] as const) {
      assert.ok(Math.abs(bin.totalCount - plain.totalCount) < Math.max(plain.totalCount * 0.2, 1000), `${min}: ${bin.totalCount} instead of ${plain.totalCount}`);
      assert.equal(bin.stack.at(-1)!.endCount, bin.totalCount);
    }
  }
  assert.deepEqual(summarize(readBins(provider.build(colorful, move(18)))), summarize(buildPlain(colorful, move(18))));

  // An axis only needs the heights of the bars, whose colors still arrive later.
  for (const data of [colorful, { ...colorful, activeMask: createRowMask(Array.from({ length: rowCount >> 2 }, (_, index) => index * 3), rowCount) }]) {
    const other = new AutoHistogramAggregationProvider();
    const result = other.build(data, move(20));
    const pending = getPendingCounts(result)!;
    const [heights, plain] = [pending.getHeights().subplots[0]!.bins, buildPlain(data, move(20))];
    assert.ok(isPending(result));
    assert.deepEqual(heights.map(({ descriptor, totalCount }) => ({ descriptor, totalCount })), plain.map(({ descriptor, totalCount }) => ({ descriptor, totalCount })));
    assert.equal(await pending.wait(() => true), true);
    assert.deepEqual(summarize(readBins(result)), summarize(plain));
    other.dispose();
  }

  // Who only wants counts leaves the bars of the chart alone, and uses them if they are the same.
  const counts = provider.build(colorful, { needsOnlyCounts: true, plotSpec });
  assert.deepEqual(counts.subplots[0]!.bins.map(({ totalCount }) => totalCount), buildPlain(columns, { plotSpec }).map(({ totalCount }) => totalCount));
  assert.ok(counts.subplots[0]!.bins.every(({ stack }) => stack.length === 0));
  const shown = provider.build(colorful, move(18));
  assert.ok(!isPending(shown));
  assert.ok(provider.build(colorful, { ...move(18), needsOnlyCounts: true }).subplots[0] === shown.subplots[0]);
  provider.dispose();
}

// Other rows or colors in the same bars: an estimate tells what changes until the counts are there, and leaves all other bars where they are.
{
  const paint = (factor: number) => Uint32Array.from({ length: rowCount }, (_, row) => (Math.imul(row % 50_000, factor) << 8 | 0xff) >>> 0);
  const hide = (share: number) => createRowMask(Array.from({ length: rowCount }, (_, row) => row).filter((row) => !(values[row]! >= 20 && values[row]! < 40 && row % 10 < share)), rowCount);
  const request: HistogramBuildRequest = { canWait: true, plotSpec };
  const summarize = (bins: ReturnType<typeof readBins>) => bins.map(({ stack, totalCount }) => [totalCount, stack.length, stack[0], stack.at(-1)]);
  for (const [first, second, usesKernels] of [[paint(6113), paint(7129), true], [color, color.map((value) => value ^ 0xff00), false]] as const) {
    const provider = new AutoHistogramAggregationProvider('auto', 'subplot', usesKernels);
    // The same numbers for all of them, as in a client view.
    const project = (changes: Partial<HistogramColumns>): HistogramColumns => {
      const projected: HistogramColumns = { ...columns, color: first, colorFormat: 'rgba32', ...changes };
      registerHistogramProjection(projected);
      return projected;
    };
    const data = project({});
    const start = provider.build(data, request);
    assert.equal(await getPendingCounts(start)!.wait(() => true), true);
    const known = readBins(start);

    const activeMask = hide(5);
    const filtered = project({ activeMask });
    const pending = getPendingCounts(provider.build(filtered, request))!;
    const estimate = pending.estimate.subplots[0]!.bins;
    const expected = buildPlain(filtered, request);
    estimate.forEach((bin, index) => {
      assert.equal(bin.stack.at(-1)?.endCount ?? 0, bin.totalCount);
      if (known[index]!.totalCount === expected[index]!.totalCount) assert.deepEqual([bin.totalCount, bin.stack.length], [known[index]!.totalCount, known[index]!.stack.length], 'other bars stay');
      else assert.ok(Math.abs(bin.totalCount - expected[index]!.totalCount) < known[index]!.totalCount * 0.1, `${bin.totalCount} instead of ${expected[index]!.totalCount}`);
    });
    assert.equal(await pending.wait(() => true), true);
    assert.deepEqual(summarize(readBins(provider.build(filtered, request))), summarize(expected));

    // Other colors move no bar.
    const painted = project({ activeMask, color: second });
    const repainted = getPendingCounts(provider.build(painted, request))!;
    assert.deepEqual(repainted.estimate.subplots[0]!.bins.map(({ totalCount }) => totalCount), expected.map(({ totalCount }) => totalCount));
    const colors = new Set(second);
    for (const { stack } of repainted.estimate.subplots[0]!.bins) assert.ok(stack.length > 0 && stack.every(({ color }) => colors.has(color)));

    // A gesture only waits for its last step, and can come back to one that it has left.
    const steps = [6, 7, 8].map((share) => project({ activeMask: hide(share), color: second }));
    steps.push(steps[1]!);
    let current = 0;
    const results = await Promise.all(steps.map(async (step, index) => {
      await new Promise((resolve) => { setTimeout(resolve, index * 5); });
      current = index;
      return getPendingCounts(provider.build(step, request))!.wait(() => current === index);
    }));
    assert.deepEqual(results, [false, false, false, true]);
    const last = provider.build(steps[3]!, request);
    assert.ok(!isPending(last));
    assert.deepEqual(summarize(readBins(last)), summarize(buildPlain(steps[3]!, request)));
    provider.dispose();
  }
}

// Another place can count, and the processor does it when that fails.
const answers = ['counts', 'nothing', 'error'];
const asked: string[] = [];
let shown: readonly unknown[] = [];
const elsewhere: CountElsewhere = {
  async count(column, grid, rows) {
    const answer = answers[asked.length]!;
    asked.push(answer);
    if (answer === 'error') throw new Error('The device is lost.');
    return answer === 'counts' ? runNow(countBins(column, grid, rows, false)) : null;
  },
  forget() { forgotten += 1; },
  prepare(next) { shown = next; },
};
let forgotten = 0;
const provider = new AutoHistogramAggregationProvider();
await getPendingCounts(provider.build(columns, zoom({ max: 100, min: 0 })))!.wait(() => true);
provider.countElsewhere(elsewhere);
assert.ok(shown.length === 1 && shown[0] === values);
for (const max of [50, 51, 52]) {
  const result = provider.build(columns, zoom({ max, min: 1 }));
  assert.equal(await getPendingCounts(result)!.wait(() => true), true);
  assert.deepEqual(readBins(result), buildPlain(columns, zoom({ max, min: 1 })));
}
assert.deepEqual(asked, answers);
provider.countElsewhere(undefined);
assert.equal(await getPendingCounts(provider.build(columns, zoom({ max: 53, min: 1 })))!.wait(() => true), true);
assert.equal(asked.length, 3);

// When steps come faster than their counts, only the first and the last one are counted.
{
  const counted: unknown[] = [];
  const slow = new AutoHistogramAggregationProvider();
  slow.countElsewhere({
    ...elsewhere,
    async count(column, grid, rows) {
      counted.push(rows.mask);
      await new Promise((resolve) => { setTimeout(resolve, 60); });
      return runNow(countBins(column, grid, rows, true));
    },
  });
  // Every second, third … row.
  const masks = [2, 3, 4, 5, 6].map((step) => createRowMask(Array.from({ length: Math.ceil(rowCount / step) }, (_, index) => index * step), rowCount));
  const project = (activeMask?: Uint32Array): HistogramColumns => {
    const projected = { ...columns, activeMask, color: undefined };
    registerHistogramProjection(projected);
    return projected;
  };
  const request: HistogramBuildRequest = { canWait: true, plotSpec };
  assert.equal(await getPendingCounts(slow.build(project(), request))!.wait(() => true), true);
  let current = 0;
  const wait = (index: number) => {
    current = index;
    return getPendingCounts(slow.build(project(masks[index]), request))!.wait(() => current === index);
  };
  const first = wait(0);
  await new Promise((resolve) => { setTimeout(resolve); });
  const results = await Promise.all([first, ...[1, 2, 3, 4].map(wait)]);
  assert.deepEqual(results, [false, false, false, false, true]);
  assert.deepEqual(counted.map((mask) => mask === null ? -1 : masks.findIndex((other) => other === mask)), [-1, 0, 4]);
  slow.dispose();
}

// An application can write other rows into the same arrays. Whoever has a copy of them learns about it.
provider.countElsewhere(elsewhere);
assert.equal(forgotten, 0);
const activeMask = createRowMask(Array.from({ length: rowCount }, (_, row) => row), rowCount);
const first = { ...columns, activeMask };
assert.equal(readBins(provider.build(first, zoom({ max: 100, min: 0 }))).reduce((sum, { totalCount }) => sum + totalCount, 0), rowCount - 4);
values.fill(7, 0, 1000);
activeMask.fill(0, 32);
const refilled = { ...first };
assert.deepEqual(readBins(provider.build(refilled, zoom({ max: 100, min: 0 }))), buildPlain(refilled, zoom({ max: 100, min: 0 })));
assert.equal(forgotten, 2);
