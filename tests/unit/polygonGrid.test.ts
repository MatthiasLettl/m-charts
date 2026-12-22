import assert from 'node:assert/strict';

import {
  isFastScatterPointInPolygon,
  selectFastScatterSourceIndicesInBounds,
  selectFastScatterSourceIndicesInPolygon,
  type FastScatterPointColumns,
} from '../../packages/m-charts/src/m-scatter/core/index.ts';
import {
  classifyPolygonCell,
  createPolygonGrid,
  POLYGON_CELL_EDGE,
  POLYGON_CELL_INSIDE,
} from '../../packages/m-charts/src/m-scatter/core/polygonGrid.ts';

let seed = 7;
const random = () => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32;

type Point = { x: number; y: number };
const blob = (count: number, wobble: number): Point[] => Array.from({ length: count }, (_, index) => {
  const angle = (index / count) * Math.PI * 2;
  const radius = 0.25 + wobble * random();
  return { x: 0.5 + radius * Math.cos(angle), y: 0.5 + radius * Math.sin(angle) };
});
const polygons: Record<string, Point[]> = {
  lasso: blob(120, 0.05),
  spiky: blob(40, 0.25),
  // Crosses itself, so the middle is outside under the even-odd rule.
  star: [0, 2, 4, 1, 3].map((i) => ({ x: 0.5 + 0.4 * Math.sin(i * 1.2566), y: 0.5 + 0.4 * Math.cos(i * 1.2566) })),
  random: Array.from({ length: 24 }, () => ({ x: random(), y: random() })),
  rectangle: [{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.3 }, { x: 0.8, y: 0.6 }, { x: 0.2, y: 0.6 }],
  sliver: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.9, y: 0.901 }],
  repeated: [{ x: 0.2, y: 0.2 }, { x: 0.2, y: 0.2 }, { x: 0.8, y: 0.2 }, { x: 0.5, y: 0.8 }, { x: 0.5, y: 0.8 }],
};

// A cell without a side must agree with the exact test for every point in it.
for (const [name, points] of Object.entries(polygons)) {
  for (const size of [64, 256]) {
    const grid = createPolygonGrid(points, size);
    assert.ok(grid, name);
    let edges = 0;
    for (let sample = 0; sample < 30_000; sample += 1) {
      const point = { x: random() * 1.2 - 0.1, y: random() * 1.2 - 0.1 };
      const cell = classifyPolygonCell(grid, point.x, point.y);
      if (cell === POLYGON_CELL_EDGE) edges += 1;
      else assert.equal(cell === POLYGON_CELL_INSIDE, isFastScatterPointInPolygon(point, points), `${name} ${size}`);
    }
    if (name === 'lasso') assert.ok(edges < 30_000 * (size === 64 ? 0.2 : 0.06), 'few rows need the exact test');
    for (const point of points) assert.equal(classifyPolygonCell(grid, point.x, point.y), POLYGON_CELL_EDGE);
  }
}

// Inputs whose exact test the cells cannot reproduce fall back to it.
assert.equal(createPolygonGrid([...polygons.lasso!, { x: NaN, y: 0 }], 64), null);
assert.equal(createPolygonGrid(polygons.lasso!.map(({ x, y }) => ({ x: x * 1e-7, y })), 64), null);
assert.equal(createPolygonGrid([{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }], 64), null);

// Selections match a row-by-row scan for sorted, unsorted, mapped and masked rows.
const count = 20_000;
const scatterX = Float64Array.from({ length: count }, () => random());
const y = Float32Array.from({ length: count }, (_, i) => i % 997 === 0 ? NaN : random());
const activeMask = Uint32Array.from({ length: Math.ceil(count / 32) }, () => random() * 2 ** 32);
const sourceIndex = Uint32Array.from({ length: count }, (_, i) => (i * 7919) % 1_000_003);
const base = { ids: Array.from({ length: count }, String), y: { a: y } };
const variants: Record<string, FastScatterPointColumns> = {
  unsorted: { ...base, x: scatterX },
  sorted: { ...base, x: scatterX.slice().sort() },
  masked: { ...base, activeMask, x: scatterX.slice() },
  mapped: { ...base, sourceIndex, x: scatterX.slice().sort() },
  ordered: {
    ...base, x: scatterX.slice(),
    xOrder: Uint32Array.from({ length: count }, (_, i) => i).sort((l, r) => scatterX[l]! - scatterX[r]!),
  },
};
for (const [name, columns] of Object.entries(variants)) {
  const expected = (matches: (point: Point) => boolean) => Uint32Array.from(
    Array.from({ length: count }, (_, row) => row).filter((row) => {
      const active = !columns.activeMask || (columns.activeMask[row >>> 5]! & (1 << (row & 31))) !== 0;
      return active && matches({ x: columns.x[row]!, y: y[row]! });
    }).map((row) => columns.sourceIndex?.[row] ?? row),
  ).sort();
  for (const points of [polygons.lasso!, polygons.star!]) {
    const result = selectFastScatterSourceIndicesInPolygon(columns, { points, yKey: 'a' });
    assert.deepEqual(result.sourceIndices, expected((point) => isFastScatterPointInPolygon(point, points)), name);
    assert.ok(result.sourceIndices.length > 0 && result.diagnostics.candidateCount >= result.sourceIndices.length);
  }
  assert.deepEqual(
    selectFastScatterSourceIndicesInBounds(columns, { x: { min: 0.7, max: 0.2 }, y: { min: 0.1, max: 0.6 }, yKey: 'a' }),
    expected((point) => point.x >= 0.2 && point.x <= 0.7 && point.y >= 0.1 && point.y <= 0.6), name,
  );
}
