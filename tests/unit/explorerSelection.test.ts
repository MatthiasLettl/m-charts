import assert from 'node:assert/strict';

import { createRowMask, rowMaskToIndices, type PlotLink, type RowMask } from '@matthiaslettl/m-charts';
import type { TableColumn } from '../../apps/demo/src/data/explorerTable.ts';
import { createRowFinder } from '../../apps/demo/src/routes/explorer/rowFinder.ts';
import { createSelection } from '../../apps/demo/src/routes/explorer/selection.ts';

let frame: FrameRequestCallback | null = null;
Object.assign(globalThis, {
  cancelAnimationFrame: () => { frame = null; },
  // No WebGL2 at all counts as no GPU.
  document: { createElement: () => ({ getContext: () => null }) },
  requestAnimationFrame: (next: FrameRequestCallback) => { frame = next; return 1; },
});
const nextFrame = () => { frame?.(0); frame = null; };
const area = (max: number) => ({ id: 'scatter', x: { key: 'x', max, min: 0 } });

function create(rowCount: number, visible: RowMask | null = null) {
  const column = { key: 'x', values: Float64Array.from({ length: rowCount }, (_, row) => row) } as unknown as TableColumn;
  const link = { getRowMask: () => visible, on: () => () => {} } as unknown as PlotLink;
  const selection = createSelection({ findRows: createRowFinder([column], rowCount), link, rowCount });
  const marks: number[] = [];
  selection.show((rows) => { marks.push(rows.selectedSourceIndices.length); });
  return { marks, selection };
}

{
  // Marking many rows takes long without a GPU, so a drag that is still too short must not mark them again.
  const { marks, selection } = create(30_000);
  selection.cancel();
  assert.deepEqual(marks, []);
  selection.commit(area(9), 'replace');
  selection.preview(area(4), 'replace');
  nextFrame();
  assert.equal(selection.get().isReplacing, true);
  selection.cancel();
  assert.equal(selection.get().isReplacing, false);
  assert.deepEqual(marks, [10]);
  assert.equal(selection.get().count, 10);
}

{
  // Where the marks follow a drag, one that shrinks to nothing gives the selection back.
  const { marks, selection } = create(100);
  selection.preview(area(4), 'replace');
  nextFrame();
  selection.cancel();
  assert.deepEqual(marks, [5, 0]);
  assert.equal(selection.get().count, null);
  selection.commit(area(9), 'replace');
  selection.preview(area(4), 'replace');
  nextFrame();
  selection.cancel();
  selection.cancel();
  assert.deepEqual(marks, [5, 0, 10, 5, 10]);
}

{
  // Every chart marks many rows in a task of its own. A newer selection takes over, and a chart that is gone gets no rows.
  const { marks, selection } = create(700_000);
  const others: string[] = [];
  const end = () => new Promise((resolve) => { setTimeout(resolve, 30); });
  const removeSecond = selection.show((rows) => { others.push(`second ${rows.selectedSourceIndices.length}`); });
  selection.show((rows) => { others.push(`third ${rows.selectedSourceIndices.length}`); });
  selection.commit(area(599_999), 'replace');
  assert.deepEqual([marks, others, selection.get().count], [[600_000], [], 600_000]);
  await end();
  assert.deepEqual(others.splice(0), ['second 600000', 'third 600000']);
  selection.commit(area(649_999), 'replace');
  selection.commit(area(9), 'replace');
  assert.deepEqual([marks, others.splice(0)], [[600_000, 650_000, 10], ['second 10', 'third 10']]);
  await end();
  assert.deepEqual(others, []);
  selection.commit(area(599_999), 'replace');
  removeSecond();
  await end();
  assert.deepEqual(others, ['third 600000']);
}

{
  // The table picks rows instead of values. Areas of the charts add to them.
  const { selection } = create(100);
  selection.commit({ id: 'table', rows: createRowMask([3, 50, 99], 100) }, 'replace');
  assert.equal(selection.get().count, 3);
  selection.commit(area(9), 'append');
  assert.equal(selection.get().count, 12);
  selection.drop('scatter');
  assert.deepEqual([...rowMaskToIndices(selection.getRows()!)], [3, 50, 99]);
  selection.commit({ id: 'table', rows: createRowMask([], 100) }, 'replace');
  assert.equal(selection.get().count, null);
}

{
  // A filter hides selected rows from the charts. The table gets all of them, so that a click on one row keeps the others.
  const { selection } = create(100, createRowMask([1, 2], 100));
  const shown: number[][] = [];
  selection.show((rows, getAll) => { shown.push([...rows.selectedSourceIndices], [...getAll().selectedSourceIndices]); });
  selection.commit(area(3), 'replace');
  assert.deepEqual(shown, [[1, 2], [0, 1, 2, 3]]);
}

{
  // An area of a map can reach over the antimeridian, and one over several worlds has every place.
  const x = { key: 'x', values: Float32Array.from([-179, -90, 0, 90, 179]) } as unknown as TableColumn;
  const y = { key: 'y', values: Float32Array.from([0, 0, 0, 0, 0]) } as unknown as TableColumn;
  const link = { getRowMask: () => null, on: () => () => {} } as unknown as PlotLink;
  const selection = createSelection({ findRows: createRowFinder([x, y], 5), link, rowCount: 5 });
  const find = (min: number, max: number, isFree = false) => {
    const points = [{ x: min, y: -1 }, { x: max, y: -1 }, { x: max, y: 1 }, { x: min, y: 1 }];
    selection.commit({ id: 'map', ...(isFree && { points }), x: { key: 'x', max, min, turn: 360 }, y: { key: 'y', max: 1, min: -1 } }, 'replace');
    return [...rowMaskToIndices(selection.getRows() ?? new Uint32Array(1))];
  };
  for (const isFree of [false, true]) {
    assert.deepEqual(find(170, 190, isFree), [0, 4]);
    assert.deepEqual(find(-460, -260, isFree), [1, 2, 3]);
    assert.deepEqual(find(-400, 400, isFree), [0, 1, 2, 3, 4]);
    assert.deepEqual(find(350, 380, isFree), [2]);
  }
  // Bars do not contain their upper end.
  selection.commit({ id: 'histogram', x: { isOpen: true, key: 'x', max: 90, min: 0 } }, 'replace');
  assert.deepEqual([...rowMaskToIndices(selection.getRows()!)], [2]);
}

console.log('Explorer selection tests passed');

// Other tests in this process bring their own page.
for (const name of ['cancelAnimationFrame', 'document', 'requestAnimationFrame']) Reflect.deleteProperty(globalThis, name);
