import assert from 'node:assert/strict';
import { RowList } from '../../packages/m-charts/src/client-data-view/core/rowList.js';
import { ScatterAggregationProvider } from '../../packages/m-charts/src/m-scatter/core/aggregationProvider.js';
import type { FastScatterAggregationSet, FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.js';
import { runNow, type RowWork } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';
import { createReadonlyArrayView } from '../../packages/m-charts/src/plot-engine/core/growingColumn.js';

let seed = 7;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0;
  return ((seed ^ (seed >>> 13)) >>> 0) / 2 ** 32;
};
const ROWS = 120_000;
/** Few places with many rows, and some values without a place. */
const x = Float32Array.from({ length: ROWS }, () => random() < 0.01 ? Number.NaN : Math.floor(random() * 60) / 10 - (random() < 0.5 ? 0 : 6));
const y = Float64Array.from({ length: ROWS }, () => random() < 0.01 ? Infinity : Math.floor(random() * 50));
const mask = Uint32Array.from({ length: Math.ceil(ROWS / 32) }, () => Math.floor(random() * 2 ** 32));
const selectedMask = Uint32Array.from(mask, (word) => Math.imul(word, 0x9e37_79b1));

const getColumns = (rowCount: number, isMasked: boolean): FastScatterPointColumns => ({
  ...(isMasked && { activeMask: mask.subarray(0, Math.ceil(rowCount / 32)) }), ids: [], x: x.subarray(0, rowCount), y: { y: y.subarray(0, rowCount) },
});
const getRequest = (mode: 'bubble' | 'heatmap', view: number, selected: Uint32Array) => ({
  heatBinPx: 10, hoverSourceIndex: 3, mode, selectedSourceIndices: selected,
  subplots: [{ plotHeightPx: 300, plotId: 'y', plotWidthPx: 400, yKey: 'y', yRange: { max: 50 - view, min: 0 } }], xRange: { max: 6 - view / 10, min: -6 },
});
const describe = ({ subplots: [subplot] }: FastScatterAggregationSet) => {
  const { counts, hovered, selectedCounts, sourceIndices } = subplot!;
  const places = 'centerX' in subplot! ? [[...subplot.centerX], [...subplot.centerY], subplot.singletonCount, subplot.totalAggregateCount] : [subplot!.populatedCellCount];
  return JSON.stringify([[...counts], [...hovered], [...selectedCounts], [...sourceIndices], places]);
};

// New rows on top of known counts give the same as a count of all rows.
for (const mode of ['bubble', 'heatmap'] as const) {
  for (const isMasked of [false, true]) {
    const provider = new ScatterAggregationProvider();
    const ids = Uint32Array.from({ length: 5_000 }, (_, index) => index * 23);
    let selected: Uint32Array = new Uint32Array(0);
    for (let rowCount = 0, step = 0; step < 14; step += 1) {
      const added = Math.floor(random() * [5, 40, 20_000][step % 3]!) + (step === 0 ? 30_000 : 0);
      rowCount = Math.min(ROWS, rowCount + added);
      if (step > 0) provider.append();
      // Another selection comes after some rows, and goes again.
      if (step % 5 === 2) {
        selected = step === 12 ? new Uint32Array(0) : ids.subarray(step);
        provider.forgetSelection();
      }
      // Not every batch gets counted, and some more than once.
      if (step === 6) continue;
      const columns = getColumns(rowCount, isMasked);
      for (const view of step % 4 === 3 ? [0, 5] : [0]) {
        const request = getRequest(mode, view, selected);
        const expected = describe(runNow(new ScatterAggregationProvider().start(columns, request)));
        assert.equal(describe(runNow(provider.start(columns, request))) === expected, true, `${mode} ${isMasked} ${step} ${view}`);
      }
    }
  }
}

// A count that still runs when new rows arrive is the start of the next one.
for (const mode of ['bubble', 'heatmap'] as const) {
  const provider = new ScatterAggregationProvider();
  const request = getRequest(mode, 0, new Uint32Array(0));
  const work = provider.start(getColumns(100_000, true), request);
  work.next();
  provider.append();
  provider.append();
  runNow(work);
  const columns = getColumns(100_100, true);
  let reads = 0;
  const counted = { ...columns, x: createReadonlyArrayView(100_100, (row) => { reads += 1; return x[row]; }) };
  const expected = describe(runNow(new ScatterAggregationProvider().start(columns, request)));
  const result = runNow(provider.start(counted, request));
  assert.ok(reads < 5_000, `${mode} reads ${reads} values`);
  assert.equal(describe(result) === expected, true);
}

// A selection that is a list of rows, and results whose memory an app has taken.
{
  const provider = new ScatterAggregationProvider();
  const rows = new RowList(selectedMask.subarray(0, 1_000), 32_000);
  for (const rowCount of [40_000, 40_010, 60_000]) {
    provider.append();
    const request = { ...getRequest('bubble', 0, new Uint32Array(0)), selectedSourceIndices: rows as unknown as Uint32Array };
    const columns = getColumns(rowCount, true);
    const result = runNow(provider.start(columns, request));
    assert.equal(describe(result) === describe(runNow(new ScatterAggregationProvider().start(columns, request))), true);
    if (rowCount === 40_010 && 'centerX' in result.subplots[0]!) structuredClone(0, { transfer: [result.subplots[0].centerX.buffer] });
  }
}

/** Lets something else count, and gives up on some of the answers. */
async function finish<T>(work: RowWork<T>): Promise<T> {
  for (;;) {
    const step = work.next();
    if (step.done === true) return step.value;
    await step.value;
  }
}

// Another processor counts only the new rows, and the page those that it cannot count.
{
  const rowCount = 1_600_000;
  const [left, top] = [x, y].map((column) => Float32Array.from({ length: rowCount }, (_, row) => column[row * 7 % ROWS]!)) as [Float32Array, Float32Array];
  const asked: number[] = [];
  const provider = new ScatterAggregationProvider();
  const request = getRequest('bubble', 0, Uint32Array.of(5, 1_200_000));
  for (const count of [1_100_000, 1_100_010, 1_300_000, rowCount]) {
    provider.append();
    const columns = { ids: [], x: left.subarray(0, count), y: { y: top.subarray(0, count) } };
    const work = provider.start(columns, request, {
      countBubbles: async ({ start = 0 }) => {
        asked.push(start);
        if (start === 0 || count === rowCount) return null;
        const places = new Map<string, { count: number; row: number }>();
        for (let row = start; row < count; row += 1) {
          if (!Number.isFinite(left[row]!) || !Number.isFinite(top[row]!)) continue;
          const place = places.get(`${left[row]} ${top[row]}`);
          if (place === undefined) places.set(`${left[row]} ${top[row]}`, { count: 1, row });
          else place.count += 1;
        }
        const found = [...places.values()].reverse();
        return {
          counts: Uint32Array.from(found, (place) => place.count), firstRows: Uint32Array.from(found, ({ row }) => row), isCut: false, selectedCounts: null, total: found.length,
        };
      },
      countHeatmap: () => null, findRepeatedRows: () => null,
    });
    const expected = describe(runNow(new ScatterAggregationProvider().start(columns, request)));
    assert.equal(describe(await finish(work)) === expected, true, String(count));
  }
  assert.deepEqual(asked, [0, 1_100_032, 1_300_000]);
}
