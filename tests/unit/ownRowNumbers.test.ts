import assert from 'node:assert/strict';

import { getSelectedRowMask, RowList } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { createLineEngine } from '../../packages/m-charts/src/m-line/engine/createLineEngine.ts';
import { countHeatmapAggregation } from '../../packages/m-charts/src/m-scatter/core/aggregation.ts';
import { createSelectionBits, SelectedRows } from '../../packages/m-charts/src/m-scatter/core/selectionBits.ts';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.ts';
import { createFastScatterPlot } from '../../packages/m-charts/src/m-scatter/engine/index.ts';
import { forgetRowNumbers, hasOwnSource, hasRowNumbers, setRowNumbers } from '../../packages/m-charts/src/plot-engine/core/rowNumbers.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';
import { findVisibleRows } from '../../packages/m-charts/src/xy-plot/core/selection.ts';

// A source index that only has the numbers of the rows is as good as none.

const countUp = (length: number) => Uint32Array.from({ length }, (_, row) => row);
for (const length of [0, 1, 3, 4, 5, 16_384, 16_385, 40_003]) {
  const numbers = countUp(length);
  assert.equal(hasRowNumbers(numbers), true);
  for (const row of [0, 1, length >> 1, length - 1]) {
    if (row < 0 || row >= length) continue;
    const other = numbers.slice();
    other[row]! += 1;
    assert.equal(hasRowNumbers(other), false, `${length} rows, row ${row}`);
  }
}
{
  const x = { length: 5000 };
  const sourceIndex = countUp(5000);
  assert.equal(hasOwnSource({ x }), true);
  assert.equal(hasOwnSource({ sourceIndex, x }), true);
  // Rows behind a short column have no number.
  assert.equal(hasOwnSource({ sourceIndex, x: { length: 5001 } }), false);
  // The numbers are only read again when somebody says that they can be other ones.
  sourceIndex.reverse();
  assert.equal(hasOwnSource({ sourceIndex, x }), true);
  forgetRowNumbers(sourceIndex);
  assert.equal(hasOwnSource({ sourceIndex, x }), false);
  setRowNumbers(sourceIndex);
  assert.equal(hasOwnSource({ sourceIndex, x }), true);
}

const rect = { bottom: 600, height: 600, left: 0, right: 800, top: 0, width: 800, x: 0, y: 0 };
const createElement = (): object => ({
  addEventListener() {}, append() {}, classList: { add() {}, remove() {} }, className: '', dataset: {}, getBoundingClientRect: () => rect, getContext: () => null, ownerDocument: document,
  remove() {}, removeEventListener() {}, setAttribute() {}, style: {},
});
const document = { createElement };
Object.assign(globalThis, { cancelAnimationFrame: clearTimeout, devicePixelRatio: 1, document, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), window: { addEventListener() {}, removeEventListener() {} } });
const unit = { max: 1, min: 0 };

function openPlot(kind: 'heatmap' | 'line' | 'lines' | 'points', columns: object) {
  const shown = { columns: columns as FastScatterPointColumns };
  const renderer = new Proxy({
    getAggregation: () => kind === 'heatmap' ? runNow(countHeatmapAggregation(shown.columns, {
      heatBinPx: 10, mode: 'heatmap', subplots: [{ plotHeightPx: 100, plotId: 'a', plotWidthPx: 100, yKey: 'y', yRange: unit }], xRange: unit,
    })) : null,
    update: (changes: object) => { Object.assign(shown, changes); },
  }, { get: (target, key) => (target as Record<PropertyKey, unknown>)[key] ?? (() => null) });
  const lines = (kind === 'lines' ? ['y', 'z'] : ['y']).map((yKey) => ({ dash: 'solid', width: 1, yKey }));
  const options = {
    columns, spec: { plots: [{ id: 'a', label: 'A', lines, yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { a: unit } }, visualizationMode: kind === 'heatmap' ? 'heatmap' : kind === 'points' ? 'points' : 'line',
  };
  return (kind === 'line' || kind === 'lines'
    ? createLineEngine(createElement() as HTMLElement, options as never, { createRenderer: () => renderer } as never)
    : createFastScatterPlot(createElement() as HTMLElement, { ...options, rendererFactory: () => renderer } as never)) as unknown as ReturnType<typeof createFastScatterPlot>;
}
const createColumns = (count: number, sourceIndex?: Uint32Array) => {
  const numbers = Float64Array.from({ length: count }, (_, row) => row * 7 % 997 / 997);
  return { activeMask: new Uint32Array(Math.ceil(count / 32)).fill(0x7777_7777), ids: [], x: numbers, y: { y: numbers, z: numbers.map((value) => 1 - value) }, ...(sourceIndex && { sourceIndex }) };
};
const bounds = { x: { max: 0.7, min: 0.2 }, y: { max: 0.75, min: 0.25 } };

for (const kind of ['points', 'heatmap', 'line', 'lines'] as const) {
  for (const count of [300, 40_003]) {
    const [plain, numbered] = [openPlot(kind, createColumns(count)), openPlot(kind, createColumns(count, countUp(count)))];
    const request = { bounds: { ...bounds, ...(kind === 'points' && { yKey: 'y' }) }, plotId: 'a' } as never;
    for (const select of [
      (plot: typeof plain) => plot.commands.selectRectangle(request),
      (plot: typeof plain) => plot.commands.selectRectangle({ ...request as object, bounds: { ...bounds, x: { max: 0.9, min: 0.6 } }, kind: 'append' } as never),
      (plot: typeof plain) => plot.commands.selectRectangleAsync(request),
    ]) {
      const [expected, event] = [(await select(plain))!, (await select(numbered))!];
      assert.ok(expected.selectedCount > 0, kind);
      assert.equal(event.selectedCount, expected.selectedCount);
      assert.deepEqual(event.sampleIds, expected.sampleIds);
      assert.deepEqual(getSelectedRowMask(event, count), getSelectedRowMask(expected, count));
      assert.deepEqual(event.sourceIndices, expected.sourceIndices, `${kind}, ${count} rows`);
    }
    // An application can fill the array again and pass it in a new object.
    const shifted = countUp(count);
    const plot = openPlot(kind, createColumns(count, shifted));
    plot.commands.selectRectangle(request);
    for (let row = 0; row < count; row += 1) shifted[row]! += 1000;
    plot.update({ columns: createColumns(count, shifted) as never });
    const [event, expected] = [plot.commands.selectRectangle(request)!, plain.commands.selectRectangle(request)!];
    assert.deepEqual(event.sourceIndices, expected.sourceIndices.map((row) => row + 1000), `${kind}, other numbers`);
  }
}

// Numbers of an application keep the order that they always had: the one of the rows in a heat map and their own elsewhere.
// Several lines list a number once, one line lists it for every row that has it.
{
  const pick = (kind: Parameters<typeof openPlot>[0], sourceIndex: Uint32Array) => {
    const places = Float64Array.of(0.4, 0.6);
    const plot = openPlot(kind, { ids: [], sourceIndex, x: places, y: { y: places, z: places } });
    return [...plot.commands.selectRectangle({ bounds: { x: unit, y: unit, ...(kind === 'points' && { yKey: 'y' }) }, plotId: 'a' } as never)!.sourceIndices];
  };
  assert.deepEqual(pick('heatmap', Uint32Array.of(1, 0)), [1, 0]);
  assert.deepEqual(pick('points', Uint32Array.of(1, 0)), [0, 1]);
  assert.deepEqual(pick('line', Uint32Array.of(0, 0)), [0, 0]);
  assert.deepEqual(pick('lines', Uint32Array.of(0, 0)), [0]);
}

// The renderers mark the same rows, whether they get a list or a mask.
{
  const count = 5000;
  const columns = { sourceIndex: countUp(count), x: new Float64Array(count) };
  const mask = createRowMask(countUp(count).filter((row) => row % 4 !== 3), count);
  const rows = runNow(findVisibleRows(mask, columns));
  assert.ok(rows instanceof RowList);
  const list = rows.read();
  const expected = createSelectionBits(list, count, columns.sourceIndex);
  for (const isKept of [false, true]) {
    for (const selected of [rows, list]) {
      const { bitset, count: found } = runNow(new SelectedRows(isKept).find(selected, columns));
      assert.equal(found, expected.count);
      assert.deepEqual(bitset.subarray(0, expected.bitset.length), expected.bitset);
    }
  }
}

console.log('Rows that are their own source stay a mask.');
