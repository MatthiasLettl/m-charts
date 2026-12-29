import assert from 'node:assert/strict';

import { RowList } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { LineScene, type LineSceneOptions } from '../../packages/m-charts/src/m-line/core/lineScene.ts';
import { resolveLineSpec } from '../../packages/m-charts/src/m-line/core/spec.ts';
import type { LineColumns } from '../../packages/m-charts/src/m-line/core/types.ts';
import { boundColumns } from '../../packages/m-charts/src/xy-plot/core/columnCache.ts';
import type { XyColumns } from '../../packages/m-charts/src/xy-plot/core/types.ts';

let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const total = 1_200_000;
const spec = resolveLineSpec({ plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }] }], xLabel: 'X' });
const viewport = { x: { max: total, min: 0 }, yByPlot: { p: { max: 2, min: -1 } } };
const y = Float32Array.from({ length: total }, (_, row) => row % 9_001 === 0 ? Number.NaN : Math.sin(row / 90_000) + random() * 0.2);
const other = Float32Array.from(y, (value) => 1 - value);
const inTurn = Uint8Array.from({ length: total }, (_, row) => row % 24);
const mixed = Float64Array.from({ length: total }, () => Math.floor(random() * total));
const ascending = Float64Array.from({ length: total }, (_, row) => row);
const filter = Uint32Array.from({ length: Math.ceil(total / 32) }, (_, word) => word % 700 < 200 ? 0 : 0xffff_ffff);

/** As the columns of a client view, which never change in place. */
const bind = <T extends LineColumns>(columns: T): T => {
  boundColumns.add(columns as unknown as XyColumns);
  return columns;
};
const create = (columns: LineColumns, onTable?: () => void, options: Partial<LineSceneOptions> = {}) => {
  const scene = new LineScene({ columns, spec, viewport, ...options }, onTable);
  scene.resize(900, 400, 900);
  return scene;
};
/** The points of each kind, however many draw calls they take. */
function getWords(scene: LineScene, deadline?: number) {
  const words: Record<string, number[][]> = {};
  for (const { count, first, kind, points } of scene.getFrame(deadline).draws) (words[kind] ??= []).push([...points.words.subarray(first * 5, (first + count) * 5)]);
  return Object.entries(words).map(([kind, parts]) => [kind, parts.flat()]);
}

// A large table shows some of its rows until all of them are in order. Whatever happens meanwhile, the end is the same as for a new plot.
for (const [name, x, series] of [['one line in no order', mixed, undefined], ['rows in turn', ascending, inTurn], ['many lines in no order', mixed, inTurn]] as const) {
  for (const change of ['none', 'filter', 'values', 'rows', 'selection', 'all rows', 'at once'] as const) {
    const read = (count: number): LineColumns => bind({
      ids: [], x: x.subarray(0, count), y: { a: y.subarray(0, count), b: other.subarray(0, count) }, ...(series && { series: series.subarray(0, count) }),
    });
    let tableCount = 0;
    const count = change === 'rows' ? total - 30_000 : total;
    let columns = read(count);
    const scene = create(columns, () => { tableCount += 1; });
    assert.ok(getWords(scene, performance.now() + 30).length > 1, `${name}, ${change}`);
    // Rows in turn can be ready at once on a fast computer.
    const isWaiting = scene.isCoarse;
    assert.ok(isWaiting || name === 'rows in turn');
    assert.equal(scene.getLines().length, series ? 24 : 1);
    const hover = scene.lookup({ pointerCssX: 450, pointerCssY: 200, source: 'pointer' });
    if (hover !== null) assert.equal(hover.line.y, y[hover.sourcePointIndex]);
    let options: Partial<LineSceneOptions> = {};
    if (change === 'filter') scene.update({ columns: columns = bind({ ...columns, activeMask: filter }) });
    if (change === 'values') scene.update({ columns: columns = bind({ ...columns, y: { ...columns.y, a: columns.y.b! } }) });
    if (change === 'all rows') scene.update({ columns: columns = bind({ ...columns, x: Float64Array.from(columns.x).reverse() }) });
    if (change === 'selection') scene.update(options = { selectedSourceIndices: Uint32Array.from({ length: 4_000 }, (_, index) => index * 250) });
    if (change === 'rows') {
      for (const next of [total - 20_000, total - 19_999, total]) scene.append(columns = read(next));
    }
    if (change !== 'at once') {
      while (scene.isCoarse) {
        await new Promise((resolve) => { setTimeout(resolve); });
        scene.getFrame(performance.now() + 5);
      }
      // The order is found once. New values are read again, beside the page when that takes a while.
      if (isWaiting && change !== 'all rows' && name !== 'rows in turn') assert.ok(tableCount === 1 || (change === 'values' && tableCount === 2), `${name}, ${change}`);
    }
    // Rows that were added can be in another place, so only their picture is the same.
    const fresh = create({ ...columns }, undefined, options);
    if (change === 'rows') assert.deepEqual(readRows(scene), readRows(fresh), `${name}, ${change}`);
    else assert.deepEqual(getWords(scene), getWords(fresh), `${name}, ${change}`);
  }
}

/** What the pointer finds in many places. */
function readRows(scene: LineScene) {
  return Array.from({ length: 40 }, (_, index) => {
    const event = scene.lookup({ pointerCssX: 40 + index * 21, pointerCssY: 60 + index * 7, source: 'pointer' });
    return event && [event.sourcePointIndex, event.line.lineId, event.values.map(({ sourceIndex }) => sourceIndex)];
  });
}

// Another column of a table whose rows are in order already does not wait for them again.
{
  const columns: LineColumns = { ids: [], series: inTurn, x: ascending, y: { a: y, b: other } };
  const scene = create(columns);
  scene.getFrame();
  assert.equal(scene.isCoarse, false);
  const next = resolveLineSpec({ plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'b' }] }], xLabel: 'X' });
  scene.update({ spec: next });
  scene.getFrame(performance.now());
  while (scene.isCoarse) {
    await new Promise((resolve) => { setTimeout(resolve); });
    scene.getFrame(performance.now() + 5);
  }
  assert.deepEqual(getWords(scene), getWords(create(columns, undefined, { spec: next })));
}

// Time runs out while the peaks of a single line are read. The picture before stays until then.
{
  const count = 12_000_000;
  const x = Float64Array.from({ length: count }, (_, row) => row);
  const columns: LineColumns = bind({ ids: [], x, y: { a: Float32Array.from({ length: count }, (_, row) => row % 1_000) } });
  const view = { x: { max: count, min: 0 }, yByPlot: { p: { max: 1_000, min: 0 } } };
  // So few points need no picture, also with a selection.
  const open = (own: LineColumns, options: Partial<LineSceneOptions> = {}) => {
    const next = create(own, undefined, { viewport: view, ...options });
    next.resize(300, 400, 300);
    return next;
  };
  const scene = open(columns);
  const before = getWords(scene);
  const filtered = bind({ ...columns, activeMask: new Uint32Array(count / 32).fill(0x0f0f_0f0f) });
  scene.update({ columns: filtered });
  assert.deepEqual(getWords(scene, performance.now()), before);
  assert.equal(scene.isCoarse, true);
  // Another filter comes before all rows are read. Some of them show it soon, and all of them once the filter stays.
  const startedAt = performance.now();
  let hasSample = false;
  for (let step = 0; !hasSample && performance.now() - startedAt < 5_000; step += 1) {
    const activeMask = new Uint32Array(count / 32).fill(step % 2 === 0 ? 0xffff_0000 : 0x0f0f_0f0f, 0, count / 64);
    scene.update({ columns: bind({ ...columns, activeMask }) });
    const words = getWords(scene, performance.now());
    hasSample = words.length > 0 && scene.isCoarse && JSON.stringify(words) !== JSON.stringify(before);
  }
  assert.ok(hasSample);
  scene.update({ columns: filtered });
  for (let step = 0; step < 100 && scene.isCoarse; step += 1) scene.getFrame(performance.now());
  assert.equal(scene.isCoarse, false);
  const lines = getWords(scene);
  assert.deepEqual(lines, getWords(open({ ...filtered })));
  // The lines do not wait for the selected rows either.
  const mask = new Uint32Array(count / 32).fill(0x3c3c_3c3c, count / 128, count / 40);
  scene.update({ selectedSourceIndices: new RowList(mask, count) });
  assert.deepEqual(getWords(scene, performance.now()), lines);
  assert.equal(scene.isCoarse, true);
  for (let step = 0; step < 100 && scene.isCoarse; step += 1) scene.getFrame(performance.now());
  assert.equal(scene.isCoarse, false);
  const words = getWords(scene);
  assert.notDeepEqual(words, lines);
  assert.deepEqual(words, getWords(open({ ...filtered }, { selectedSourceIndices: rowMaskToIndices(mask) })));
}

// A window that moves over the rows only changes a few of them at its ends.
for (const [name, x, series] of [['one line', ascending, undefined], ['one line in no order', mixed, undefined], ['rows in turn', ascending, inTurn]] as const) {
  const columns = bind({ ids: [], x, y: { a: y }, ...(series && { series }) }) as LineColumns;
  const scene = create(columns);
  scene.getFrame();
  const createWindow = (from: number, end: number) => {
    const mask = new Uint32Array(Math.ceil(total / 32));
    for (let row = from; row < end; row += 1) mask[row >>> 5]! |= 1 << (row & 31);
    return mask;
  };
  for (const [from, end] of [[100_000, 400_000], [100_300, 400_300], [103_000, 430_000], [90_007, 412_001], [90_007, 412_001], [700_000, 1_000_000], [699_999, total], [0, total]] as const) {
    const filtered = bind({ ...columns, activeMask: createWindow(from, end) });
    scene.update({ columns: filtered });
    // Not every filter is drawn.
    if (from === 100_300) continue;
    assert.deepEqual(getWords(scene), getWords(create({ ...filtered })), `${name} from ${from} to ${end}`);
  }
}

console.log('line table tests passed');
