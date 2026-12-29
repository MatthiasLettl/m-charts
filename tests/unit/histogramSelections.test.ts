import assert from 'node:assert/strict';

import { getSelectedRowMask } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { createRowMask, rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { SelectedRows } from '../../packages/m-charts/src/m-histogram/core/selectedRows.ts';
import { createHistogramPlot, type HistogramPlotOptions } from '../../packages/m-charts/src/m-histogram/engine/index.ts';
import { mountHistogramStream } from '../../packages/m-charts/src/m-histogram-webgpu/adapters/streaming.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

const rect = { bottom: 180, height: 180, left: 0, right: 320, top: 0, width: 320, x: 0, y: 0 };
const createElement = (): object => ({
  addEventListener() {}, append() {}, classList: { add() {}, remove() {} }, className: '', dataset: {}, getBoundingClientRect: () => rect, getContext: () => null, ownerDocument: document,
  remove() {}, removeEventListener() {}, setAttribute() {}, style: {},
});
const document = { createElement };
Object.assign(globalThis, { cancelAnimationFrame: clearTimeout, devicePixelRatio: 1, document, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), window: { addEventListener() {}, removeEventListener() {} } });
const renderer = new Proxy({}, { get: () => () => null });
const mount = (host: HTMLElement, options: HistogramPlotOptions) =>
  Object.assign(createHistogramPlot(host, { ...options, rendererFactory: () => renderer as never }), { interactive: Promise.resolve() });
const spec = { mode: 'histogram', parameters: [{ key: 'y', kind: 'numeric', label: 'Y' }], subplots: [{ id: 'a', label: 'A', parameterKey: 'y' }] };

// A row mask from outside keeps selected bars, and an own filter of the view ends their selection, whatever the batches were.
for (const rows of [64, KERNEL_ROWS + 640]) {
  for (const batch of [rows, rows / 2]) {
    async function* batches() {
      for (let start = 0; start < rows; start += batch) {
        const values = Float64Array.from({ length: batch }, (_, row) => (start + row) % 10);
        yield { columns: { ids: Array.from(values, (_, row) => String(start + row)), valuesByParameter: { y: values } } };
      }
    }
    const plot = await mountHistogramStream(createElement() as HTMLElement, {
      clientView: { state: { filters: [{ id: 'all', predicate: { field: 'y', op: 'gte', value: 0 } }] } }, dataSource: { batches: batches(), spec },
    } as never, mount as never);
    await plot.streaming.done;
    const name = `${rows} rows in batches of ${batch}`;
    const { view } = plot.streaming;
    assert.equal(plot.commands.selectBins({ sourceIndices: Uint32Array.from({ length: rows }, (_, row) => row) })!.selectedSourceCount, rows, name);
    view!.setRowMask(createRowMask(Uint32Array.from({ length: rows / 2 }, (_, row) => row * 2), rows));
    assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices.length, rows, `${name}, row mask`);
    view!.replaceState({ ...view!.exportState(), filters: [{ id: 'all', predicate: { field: 'y', op: 'gte', value: 5 } }] });
    assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices.length, 0, `${name}, filter`);
    plot.dispose();
  }
}

// Nobody has to list the rows of selected bars for their mask, also not after more bars.
{
  const rows = 100_000;
  const values = Float64Array.from({ length: rows }, (_, row) => row % 10);
  const plot = mount(createElement() as HTMLElement, { columns: { ids: [], valuesByParameter: { y: values } }, spec } as never);
  const { getList } = SelectedRows.prototype;
  let lists = 0;
  SelectedRows.prototype.getList = function (this: SelectedRows) {
    lists += 1;
    return getList.call(this);
  };
  const events = [plot.commands.selectBins({ binIndices: [0], subplotId: 'a' })!, plot.commands.selectBins({ binIndices: Array.from({ length: 20 }, (_, index) => index), kind: 'append', subplotId: 'a' })!];
  const masks = events.map((event) => getSelectedRowMask(event, rows));
  assert.equal(lists, 0);
  SelectedRows.prototype.getList = getList;
  for (const [index, event] of events.entries()) {
    assert.ok(event.sourceIndicesAvailable && event.sourceIndices.length > 0 && event.sourceIndices.length === event.selectedSourceCount);
    assert.deepEqual(rowMaskToIndices(masks[index]!), event.sourceIndices);
  }
  assert.ok(events[1]!.selectedSourceCount > events[0]!.selectedSourceCount);
  plot.dispose();
}

console.log('Selected bars keep their rows.');

// The rows of all bars, by bar and value, stay the same list for another selection. Other filters pick from the same order.
for (const rows of [200, 40_000]) {
  const values = Float64Array.from({ length: rows }, (_, row) => row * 7919 % 1009 / 10);
  const columns = { ids: { length: rows } as string[], sourceIndex: Uint32Array.from(values, (_, row) => row * 3), valuesByParameter: { y: values } };
  const create = (activeMask?: Uint32Array) => mount(createElement() as HTMLElement, { columns: { ...columns, activeMask }, spec } as never);
  const read = (plot: ReturnType<typeof create>) => plot.commands.getStateSnapshot().aggregation.subplots[0]!;
  const plot = create();
  const { bins, sourceIndices } = read(plot);
  const list = Array.from(sourceIndices!, (id) => id / 3);
  assert.equal(new Set(list).size, rows);
  for (const [bin, { descriptor, membership: { count, offset } }] of bins.entries()) {
    const own = list.slice(offset, offset + count);
    assert.ok(own.every((row, index) => values[row]! >= descriptor.min! && (index === 0 || values[own[index - 1]!]! <= values[row]!)), `bar ${bin}`);
  }
  plot.commands.selectBins({ binIndices: [1], subplotId: 'a' });
  assert.equal(read(plot).sourceIndices, sourceIndices);
  for (const [part, divisor] of [2, 5, 3].entries()) {
    const mask = createRowMask(Uint32Array.from({ length: Math.ceil(rows / divisor) }, (_, index) => index * divisor), rows);
    plot.update({ columns: { ...columns, activeMask: mask } });
    const expected = list.filter((row) => row % divisor === 0).map((row) => row * 3);
    assert.deepEqual([...read(plot).sourceIndices!], expected, `${rows} rows, filter ${part}`);
    const other = create(mask);
    assert.deepEqual([...read(other).sourceIndices!], expected);
    other.dispose();
  }
  plot.dispose();
}
