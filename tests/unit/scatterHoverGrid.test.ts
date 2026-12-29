import assert from 'node:assert/strict';

import { continueHoverGrids, findHoverRows, getHoverRows, prepareHoverGrid } from '../../packages/m-charts/src/m-scatter/core/hoverGrid.js';
import { getHoverBox, lookupFastScatterNearestPoint, prepareScatterHover } from '../../packages/m-charts/src/m-scatter/core/hoverLookup.js';
import { invalidateScatterXOrder } from '../../packages/m-charts/src/m-scatter/core/xOrder.js';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.js';

const ROWS = 150_000;
const PLOT = { heightCssPx: 500, id: 'p', label: 'y', widthCssPx: 800, xCssPx: 40, yCssPx: 20, yKey: 'y' };
const NEAR = 18;

let seed = 7;
const random = (): number => {
  seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fff_ffff;
  return seed / 2_147_483_648;
};

/** A dense cloud with far outliers and rows without a value. */
function createValues(rows: number): { x: Float32Array; y: Float32Array } {
  const x = new Float32Array(rows);
  const y = new Float32Array(rows);
  for (let row = 0; row < rows; row += 1) {
    const far = random() < 0.002 ? 40 : 1;
    x[row] = (random() + random() - 1) * far;
    y[row] = random() < 0.01 ? Number.NaN : (random() + random() - 1) * far;
  }
  return { x, y };
}

const createColumns = ({ x, y }: { x: Float32Array; y: Float32Array }, activeMask?: Uint32Array): FastScatterPointColumns => ({
  ...(activeMask && { activeMask }), ids: [], x, y: { y },
});

function getNearest(columns: FastScatterPointColumns, pointer: { x: number; y: number }, span: number, center: { x: number; y: number }) {
  const viewport = {
    x: { max: center.x + span / 2, min: center.x - span / 2 },
    yByPlot: { p: { max: center.y + span / 2, min: center.y - span / 2 } },
  };
  const { hit } = lookupFastScatterNearestPoint({
    columns, maxDistanceCssPx: NEAR, plotRects: [PLOT], pointerCssX: pointer.x, pointerCssY: pointer.y,
    spec: { plots: [PLOT], xLabel: 'x' }, viewport,
  });
  const { x } = columns;
  const y = columns.y.y!;
  let best = Infinity;
  for (let row = 0; row < x.length; row += 1) {
    if (columns.activeMask && (columns.activeMask[row >>> 5]! & (1 << (row & 31))) === 0) continue;
    const across = PLOT.xCssPx + (x[row]! - viewport.x.min) / span * PLOT.widthCssPx;
    const down = PLOT.yCssPx + (viewport.yByPlot.p.max - y[row]!) / span * PLOT.heightCssPx;
    if (across < PLOT.xCssPx || across > PLOT.xCssPx + PLOT.widthCssPx || down < PLOT.yCssPx || down > PLOT.yCssPx + PLOT.heightCssPx) continue;
    const distance = Math.hypot(across - pointer.x, down - pointer.y);
    if (distance < best) best = distance;
  }
  return { expected: best <= NEAR ? best : null, found: hit?.distancePx ?? null };
}

function check(columns: FastScatterPointColumns, name: string): void {
  let hits = 0;
  for (const span of [100, 10, 2, 0.05]) {
    for (let index = 0; index < 25; index += 1) {
      const pointer = { x: 440 + (random() - 0.5) * 300, y: 270 + (random() - 0.5) * 300 };
      // Every fourth view looks at an outlier.
      let row = Math.floor(random() * columns.x.length);
      while (Number.isNaN(columns.y.y![row]!) || (index % 4 === 0 && Math.abs(columns.x[row]!) < 5)) row = (row + 1) % columns.x.length;
      const center = { x: columns.x[row]!, y: columns.y.y![row]! };
      if (index % 4 === 0) Object.assign(pointer, { x: 445, y: 265 });
      const { expected, found } = getNearest(columns, pointer, span, center);
      if (expected === null || found === null) assert.equal(found, expected, `${name}, span ${span}`);
      else {
        hits += 1;
        assert(Math.abs(found - expected) < 1e-3, `${name}, span ${span}: ${found} instead of ${expected}`);
      }
    }
  }
  assert(hits > 40, `${name}: ${hits} hits`);
}

const values = createValues(ROWS);
const columns = createColumns(values);
check(columns, 'without a grid');
await prepareHoverGrid(columns, values.y, 'y');
assert.equal(prepareHoverGrid(columns, values.y, 'y'), null, 'the grid is kept');
check(columns, 'with a grid');
check(createColumns(values, new Uint32Array(Math.ceil(ROWS / 32)).fill(0xaaaa5555)), 'filtered');

// A stream keeps the grid, and finds its new rows without it.
const added = createValues(20_000);
const join = (first: Float32Array, second: Float32Array): Float32Array => {
  const joined = new Float32Array(first.length + second.length);
  joined.set(first);
  joined.set(second, first.length);
  return joined;
};
const longer = { x: join(values.x, added.x), y: join(values.y, added.y) };
const next = createColumns(longer);
continueHoverGrids(columns, next);
assert.equal(prepareHoverGrid(next, longer.y, 'y'), null, 'a stream continues the grid');
check(next, 'streamed');

// All rows at one place, and none with a value.
const same = createColumns({ x: new Float32Array(ROWS).fill(2), y: new Float32Array(ROWS).fill(3) });
same.x[0] = 5;
await prepareHoverGrid(same, same.y.y!, 'y');
assert.equal(getNearest(same, { x: 440, y: 270 }, 10, { x: 2, y: 3 }).found, 0);
const none = createColumns({ x: createValues(ROWS).x, y: new Float32Array(ROWS).fill(Number.NaN) });
await prepareHoverGrid(none, none.y.y!, 'y');
assert.equal(getNearest(none, { x: 440, y: 270 }, 10, { x: 0, y: 0 }).found, null);

// Before there is a grid, the closest rows are found in steps. A search through all rows finds the same one.
const MANY = 2 ** 23 + 1_000;
const many = createValues(MANY);
const coarse = {
  x: Uint16Array.from(many.x, (value) => 100 + value * 40), y: Uint8Array.from(many.y, (value) => 100 + value * 40),
};
const few = { x: Uint8Array.from(many.x, () => random() * 3), y: Int8Array.from(many.y, () => random() * 3 - 1) };
const third = new Uint32Array(Math.ceil(MANY / 32)).fill(0x92492492);
const cases: [name: string, columns: FastScatterPointColumns, size: number][] = [
  ['many', createColumns(many), 1],
  ['many filtered', createColumns(many, third), 1],
  ['coarse', { ids: [], x: coarse.x, y: { y: coarse.y } }, 40],
  ['coarse with source rows', { ids: [], sourceIndex: Uint32Array.from(coarse.x, (_, row) => MANY - row), x: coarse.x, y: { y: coarse.y } }, 40],
  ['few places', { ids: [], x: few.x, y: { y: few.y } }, 1],
  ['few places filtered', { activeMask: third, ids: [], x: few.x, y: { y: few.y } }, 1],
  ['sorted', createColumns({ x: many.x.slice().sort(), y: many.y }, third), 1],
  ['plain numbers', { ids: [], x: Array.from(many.x.subarray(0, ROWS)), y: { y: Array.from(many.y.subarray(0, ROWS)) } }, 1],
];
for (const [name, large, size] of cases) {
  let hits = 0;
  for (const share of [40, 4, 1, 0.01]) {
    for (let index = 0; index < 3; index += 1) {
      const span = share * size;
      const row = Math.floor(random() * large.x.length);
      const middle = Number.isFinite(large.y.y![row]!) ? row : 1;
      const viewport = {
        x: { max: large.x[middle]! + span / 2, min: large.x[middle]! - span / 2 },
        yByPlot: { p: { max: large.y.y![middle]! + span / 2, min: large.y.y![middle]! - span / 2 } },
      };
      const pointer = { maxDistanceCssPx: NEAR, pointerCssX: 440 + (index - 1) * 5.3, pointerCssY: 270 + index * 3.1 };
      const box = getHoverBox(PLOT, viewport.x, viewport.yByPlot.p, pointer);
      const look = (options: Partial<Parameters<typeof lookupFastScatterNearestPoint>[0]> = {}) => lookupFastScatterNearestPoint({
        ...pointer, columns: large, plotRects: [PLOT], spec: { plots: [PLOT], xLabel: 'x' }, viewport, ...options,
      }).hit;
      // Forgets the grid and the rows of the last place.
      invalidateScatterXOrder(large.x);
      const expected = look();
      invalidateScatterXOrder(large.x);
      const preparation = prepareScatterHover(large, 'y', box);
      if (name === 'sorted' && share < 40) assert.equal(preparation, null, 'a short part of sorted rows is fast');
      await preparation;
      const near = getHoverRows(large, large.y.y!, box);
      // Few rows already have their grid by now.
      if (preparation !== null && large.x.length === MANY) assert(near !== null && near.rows.length < 200, `${name}, span ${span}: ${near?.rows.length} rows`);
      const found = look();
      assert.deepEqual([found?.pointIndex, found?.distancePx], [expected?.pointIndex, expected?.distancePx], `${name}, span ${span}`);
      hits += Number(found !== null);
      if (found === null || index > 0) continue;
      const afterClosest = look({ isPointEligible: (candidate) => candidate !== found.pointIndex });
      // Without the closest row, the next one follows, whether a mask or a renderer leaves it out.
      invalidateScatterXOrder(large.x);
      const closest = found.pointIndex;
      const others = large.activeMask?.slice() ?? new Uint32Array(Math.ceil(large.x.length / 32)).fill(0xffffffff);
      others[closest >>> 5]! &= ~(1 << (closest & 31));
      const [masked, eligible] = [
        look({ columns: { ...large, activeMask: others } }), look({ isPointEligible: (candidate) => candidate !== closest }),
      ];
      assert.notEqual(eligible?.pointIndex, closest);
      assert.deepEqual([eligible?.pointIndex, eligible?.distancePx], [masked?.pointIndex, masked?.distancePx], `${name}, span ${span}, without the closest row`);
      assert.deepEqual([afterClosest?.pointIndex, afterClosest?.distancePx], [masked?.pointIndex, masked?.distancePx], `${name}, span ${span}, prepared before`);
    }
  }
  invalidateScatterXOrder(large.x);
  assert(hits > 6, `${name}: ${hits} hits`);
}

// A row exactly as far away as a hover reaches is found among many rows as well as among a few.
{
  const count = 100_001;
  const [x, y] = [new Float64Array(count).fill(9), new Float64Array(count).fill(9)];
  [x[70_000], y[70_000]] = [0.5, 0.92];
  const plot = { ...PLOT, heightCssPx: 100, widthCssPx: 100, xCssPx: 0, yCssPx: 0 };
  for (const rows of [count, 50_000]) {
    const { hit } = lookupFastScatterNearestPoint({
      columns: { ids: [], x: x.subarray(count - rows), y: { y: y.subarray(count - rows) } }, maxDistanceCssPx: NEAR, plotRects: [plot],
      pointerCssX: 50, pointerCssY: 26, spec: { plots: [plot], xLabel: 'x' }, viewport: { x: { max: 1, min: 0 }, yByPlot: { p: { max: 1, min: 0 } } },
    });
    assert.equal(hit?.pointIndex, 70_000 - (count - rows), `${rows} rows`);
  }
}

// Of many rows at the same place, only the one that is shown stays.
{
  const count = 1_000_000;
  const [x, y] = [new Float32Array(count).fill(0.5), new Float32Array(count).fill(0.5)];
  const box = { x: { max: 0.6, min: 0.4 }, y: { max: 0.6, min: 0.4 } };
  const sourceIndex = Uint32Array.from(x, (_, row) => (row * 7919 + 13) % count);
  const { rows } = findHoverRows({ sourceIndex, x }, y, box, 0, count);
  assert.deepEqual([rows.length, rows[0]], [1, sourceIndex.indexOf(0)]);
  assert.deepEqual([...findHoverRows({ x }, y, box, 0, count).rows], [0]);
}

// Rows of a place that is far away do not keep the many rows at a closer one from being found as one.
{
  const [ring, count] = [36, 250_000];
  const [x, y] = [new Float64Array(count).fill(0.5), new Float64Array(count).fill(0.5)];
  for (let row = 0; row < ring; row += 1) {
    x[row] = 0.5 + 0.05 * Math.cos(2 * Math.PI * row / ring);
    y[row] = 0.5 + 0.05 * Math.sin(2 * Math.PI * row / ring);
  }
  const box = { x: { max: 0.6, min: 0.4 }, y: { max: 0.6, min: 0.4 } };
  const first = findHoverRows({ x }, y, box, 0, count).rows;
  assert.deepEqual([first.length, first[0]], [1, ring]);
  // Also when the rows at both places are as close as each other, with one place after the other.
  for (let row = ring; row < count; row += 1) x[row] = row % 2 === 0 ? 0.499 : 0.501;
  const { rows } = findHoverRows({ x }, y, box, 0, count);
  assert(rows.length < 1_000, `${rows.length} rows`);
}

// Other source rows change which of the rows at the same place is shown, also while there is no grid yet.
{
  const count = 2 ** 23 + 1;
  const [x, y] = [new Float32Array(count).fill(9), new Float32Array(count).fill(9)];
  x.fill(0.5, 0, 2);
  y.fill(0.5, 0, 2);
  // Not in order.
  x[count - 1] = 0;
  const viewport = { x: { max: 1, min: 0 }, yByPlot: { p: { max: 1, min: 0 } } };
  const pointer = { maxDistanceCssPx: NEAR, pointerCssX: 440, pointerCssY: 270 };
  const sourceIndex = Uint32Array.from({ length: count }, (_, row) => row);
  const look = (order: Uint32Array) => lookupFastScatterNearestPoint({
    ...pointer, columns: { ids: [], sourceIndex: order, x, y: { y } }, plotRects: [PLOT], spec: { plots: [PLOT], xLabel: 'x' }, viewport,
  }).hit?.pointIndex;
  const search = prepareScatterHover({ ids: [], sourceIndex, x, y: { y } }, 'y', getHoverBox(PLOT, viewport.x, viewport.yByPlot.p, pointer));
  assert(search !== null);
  await search;
  assert.equal(look(sourceIndex), 0);
  const swapped = sourceIndex.slice();
  [swapped[0], swapped[1]] = [1, 0];
  assert.equal(look(swapped), 1);
}

console.log('scatter hover grid tests passed');
