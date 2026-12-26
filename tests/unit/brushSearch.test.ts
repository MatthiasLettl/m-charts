import assert from 'node:assert/strict';

import {
  CELL_EDGE, CELL_INSIDE, createCellSearch, createRowsTest,
} from '../../packages/m-charts/src/client-data-view/core/cellSearch.ts';
import { createRowMask, rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { createBrushSearch } from '../../packages/m-charts/src/xy-plot/core/brushSearch.ts';
import { isPointInPolygon, type RowShape } from '../../packages/m-charts/src/xy-plot/core/selection.ts';

let seed = 11;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};

async function waitFor(isReady: () => boolean): Promise<void> {
  for (let turn = 0; !isReady(); turn += 1) {
    assert.ok(turn < 1000, 'the rows are grouped after a while');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

// Cells of 0 to 9, and rows that no shape has.
{
  const cellOf = Uint16Array.from({ length: 500 }, () => Math.floor(random() * 11));
  const search = createCellSearch(500, {
    cellCount: 10,
    readCells: (start, count, out) => { out.set(cellOf.subarray(start, start + count)); },
  });
  const cells = new Uint8Array(10);
  assert.equal(search.find({ cells, testRows: () => undefined }), null, 'not before the rows are grouped');
  await waitFor(search.isReady);
  for (let turn = 0; turn < 50; turn += 1) {
    const classes = Uint8Array.from(cells, () => Math.floor(random() * 3));
    const found = search.find({ cells: classes, testRows: createRowsTest((row) => row % 3 === turn % 3) })!;
    const expected = [...cellOf.keys()].filter((row) => classes[cellOf[row]!] === CELL_INSIDE ||
      (classes[cellOf[row]!] === CELL_EDGE && row % 3 === turn % 3));
    assert.deepEqual([...rowMaskToIndices(found)], expected);
  }
  search.dispose();
  assert.equal(search.find({ cells, testRows: () => undefined }), null);
}

// Every shape of a moving brush finds the rows that a test of every row finds, before and after the rows are grouped.
{
  const rowCount = 1_000_000;
  const x = new Float32Array(rowCount);
  const y = new Float64Array(rowCount);
  for (let row = 0; row < rowCount; row += 1) {
    x[row] = random() * 1.4 - 0.2;
    y[row] = random() * 1.4 - 0.2;
  }
  x[7] = NaN;
  y[8] = Infinity;
  x[9] = -1e30;
  // On a corner and on a side of the lasso.
  [x[10], y[10], x[11], y[11]] = [0.5, 0.5, 0.625, 0.5];
  const viewport = { x: { max: 1, min: 0 }, y: { max: 1, min: 0 } };
  const search = createBrushSearch({ ids: [], x, y: { y } } as unknown as Parameters<typeof createBrushSearch>[0], y, viewport);
  const createLasso = (count: number, size: number): RowShape => {
    const points = [{ x: 0.5, y: 0.5 }, { x: 0.75, y: 0.5 }, ...Array.from({ length: count }, (_, index) => ({
      x: 0.75 + Math.sin(index * 0.3) * size, y: 0.55 + index * 0.012,
    }))];
    const [xs, ys] = [points.map((point) => point.x), points.map((point) => point.y)];
    return { points, x: { max: Math.max(...xs), min: Math.min(...xs) }, y: { max: Math.max(...ys), min: Math.min(...ys) } };
  };
  const check = (shape: RowShape, message: string) => {
    const { points } = shape;
    const [minX, maxX] = [Math.min(shape.x.min, shape.x.max), Math.max(shape.x.min, shape.x.max)];
    const [minY, maxY] = [Math.min(shape.y.min, shape.y.max), Math.max(shape.y.min, shape.y.max)];
    const rows: number[] = [];
    for (let row = 0; row < rowCount; row += 1) {
      const [px, py] = [x[row]!, y[row]!];
      if (px >= minX && px <= maxX && py >= minY && py <= maxY && (points === undefined || isPointInPolygon({ x: px, y: py }, points))) rows.push(row);
    }
    assert.ok(rows.length > 0, message);
    // Not `deepEqual`, which takes long for so many numbers.
    assert.ok(Buffer.from(search.find(shape).buffer).equals(Buffer.from(createRowMask(rows, rowCount).buffer)), message);
  };
  check(createLasso(10, 0.1), 'before the rows are grouped');
  search.prepare();
  await waitFor(search.isReady);
  check({ x: { max: 0.6, min: 0.2 }, y: { max: 0.4, min: 0.3 } }, 'box');
  check({ x: { max: 0.21, min: 0.61 }, y: { max: 0.45, min: 0.3 } }, 'moved box, from right to left');
  check({ x: { max: 5, min: 0.9 }, y: { max: 0.5, min: -1 } }, 'box beyond the viewport');
  check({ x: { max: 0.5001, min: 0.5 }, y: { max: 1, min: 0 } }, 'box within one cell');
  // A lasso grows at its end, starts over or moves as a whole.
  for (const [count, size] of [[10, 0.1], [11, 0.1], [14, 0.1], [14, 0.1], [9, 0.1], [30, 0.1], [30, 0.2], [60, 0.4]] as const) {
    check(createLasso(count, size), `lasso with ${count} points`);
  }
  check({ x: { max: 0.6, min: 0.2 }, y: { max: 0.4, min: 0.3 } }, 'box after a lasso');
  check(createLasso(12, 0.1), 'lasso after a box');
  search.dispose();
  check(createLasso(12, 0.1), 'after its end');
}

console.log('brush search tests passed');
