import assert from 'node:assert/strict';

import { createRowMask, rowMaskToIndices, type PlotLink, type RowMask } from '@matthiaslettl/m-charts';
import type { TableColumn } from '../../apps/demo/src/data/explorerTable.ts';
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
  const selection = createSelection({ columns: [column], link, rowCount });
  const marks: number[] = [];
  selection.show((rows) => { marks.push(rows.length); });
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
  selection.show((rows, getAll) => { shown.push([...rows], [...getAll()]); });
  selection.commit(area(3), 'replace');
  assert.deepEqual(shown, [[1, 2], [0, 1, 2, 3]]);
}

console.log('Explorer selection tests passed');

// Other tests in this process bring their own page.
for (const name of ['cancelAnimationFrame', 'document', 'requestAnimationFrame']) Reflect.deleteProperty(globalThis, name);
