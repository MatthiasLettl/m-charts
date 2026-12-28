import assert from 'node:assert/strict';
import test from 'node:test';
import { createLineCounter } from '../../packages/m-charts/src/plot-engine/core/rowKernels.js';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';
import { countDensity, DENSITY_BORDER, getDensityTableSize, type DensityCells, type DensityRows } from '../../packages/m-charts/src/m-scatter/core/densityCounts.js';

const counter = createLineCounter()!;
const cells: DensityCells = { height: 30, width: 50, xRange: { max: 0.8, min: 0.1 }, yRange: { max: 5, min: -5 } };

function createRows(rowCount: number) {
  const x = Float32Array.from({ length: rowCount }, (_, row) => (row * 0.618_033_988_75) % 1);
  const y = Float64Array.from({ length: rowCount }, (_, row) => Math.sin(row) * 6);
  // The corners of the view, and rows without a place.
  x.set([0.1, 0.8, Number.NaN, 0.5, Infinity]);
  y.set([-5, 5, 0, Number.NaN, 0]);
  return { x, y };
}

/** Counts per pixel as the graphics card reads them from the table. */
function read(table: Uint32Array, channel = 0, channels = 1): number[] {
  const { width } = getDensityTableSize(cells);
  const get = (column: number, line: number) => table[((line + DENSITY_BORDER) * width + column + DENSITY_BORDER) * channels + channel]!;
  return Array.from({ length: cells.height * cells.width }, (_, cell) => {
    const [column, line] = [cell % cells.width, Math.floor(cell / cells.width)];
    const columns = column === cells.width - 1 ? [column, column + 1] : [column];
    const lines = line === cells.height - 1 ? [line, line + 1] : [line];
    return lines.reduce((sum, at) => sum + columns.reduce((part, place) => part + get(place, at), 0), 0);
  });
}

function count(rows: Partial<DensityRows> & Pick<DensityRows, 'columns'>) {
  return runNow(countDensity(cells, { end: rows.columns.x.length, masks: [], painting: null, start: 0, yKey: 'y', ...rows }, counter, false))!;
}

test('the processor counts rows by pixel, with both ends of each axis', () => {
  const { x, y } = createRows(100_000);
  const expected = new Array<number>(cells.height * cells.width).fill(0);
  const add = (target: number[], isWanted: (row: number) => boolean, start = 0) => {
    for (let row = start; row < x.length; row += 1) {
      const [xValue, yValue] = [x[row]!, y[row]!];
      // The float next to the minimum is below it.
      if (!(xValue >= 0.1 && xValue <= 0.8 && yValue >= -5 && yValue <= 5) || !isWanted(row)) continue;
      const column = Math.min(cells.width - 1, Math.floor((xValue - 0.1) * (cells.width / (0.8 - 0.1))));
      const line = Math.min(cells.height - 1, Math.floor((yValue + 5) * (cells.height / 10)));
      target[line * cells.width + column]! += 1;
    }
    return target;
  };
  const columns = { ids: [], x, y: { y } };
  assert.deepEqual(read(count({ columns }).table), add([...expected], () => true));

  // The first mask is too short, and all rows past it are hidden.
  const [first, second] = [new Uint32Array(2_000).fill(0xf0f0_f0f0), new Uint32Array(3_125).fill(0x3333_3333)];
  const isMarked = (mask: Uint32Array, row: number) => ((mask[row >>> 5] ?? 0) & (1 << (row & 31))) !== 0;
  assert.deepEqual(read(count({ columns, masks: [first, second] }).table), add([...expected], (row) => isMarked(first, row) && isMarked(second, row)));
  assert.deepEqual(read(count({ columns, end: 70_000, start: 64 }).table), add([...expected], (row) => row < 70_000, 64));
});

test('sums of colors stay exact until one pixel has more rows than fit', () => {
  const { x, y } = createRows(20_000);
  const colors = Uint32Array.from(x, (_, row) => (row % 3 === 0 ? 0xff10_20f0 : row % 3 === 1 ? 0x0012_3456 : 0xffff_0001));
  const { channels, table: colored, unit } = count({ columns: { ids: [], x, y: { y } }, painting: { base: colors, isRedFirst: true, isBaseRedFirst: true, paints: [] } });
  const table = colored.slice();
  assert.deepEqual([channels, unit], [4, 1 / 255]);
  const rows = (isWanted: (row: number) => boolean) => {
    const mask = new Uint32Array(625);
    for (let row = 0; row < x.length; row += 1) if (isWanted(row)) mask[row >>> 5]! |= 1 << (row & 31);
    return read(count({ columns: { ids: [], x, y: { y } }, masks: [mask] }).table);
  };
  // Rows without any opacity add nothing.
  const [thirds, others] = [rows((row) => row % 3 === 0), rows((row) => row % 3 === 2)];
  assert.deepEqual(read(table, 0, 4), thirds.map((rowCount, cell) => rowCount * 0xf0 + others[cell]!));
  assert.deepEqual(read(table, 3, 4), thirds.map((rowCount, cell) => (rowCount + others[cell]!) * 255));

  // All rows in one pixel: 2^24 of them would already be the most.
  const rowCount = 2 ** 25;
  const same = new Uint8Array(rowCount);
  const crowded = runNow(countDensity(
    { ...cells, xRange: { max: 1, min: 0 }, yRange: { max: 1, min: 0 } },
    { columns: { ids: [], x: same, y: { y: same } }, end: rowCount, masks: [], painting: { base: 0xffff_ffff, paints: [] }, start: 0, yKey: 'y' }, counter, false,
  ))!;
  assert.equal(Math.round(read(crowded.table, 3, 4)[0]! * crowded.unit / rowCount * 1e4) / 1e4, 1);
});

test('columns that only a loop can read stay with the graphics card', () => {
  assert.equal(runNow(countDensity(cells, { columns: { ids: [], x: [1, 2], y: { y: [1, 2] } }, end: 2, masks: [], painting: null, start: 0, yKey: 'y' }, counter, false)), null);
});
