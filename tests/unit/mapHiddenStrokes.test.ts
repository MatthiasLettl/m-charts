import assert from 'node:assert/strict';

import { createHiddenStrokes, NO_WAY, SKIPPED } from '../../packages/m-charts/src/m-map/core/hiddenStrokes.ts';
import { STROKE_START } from '../../packages/m-charts/src/m-map/core/pathBlock.ts';

let state = 7;
/** Without the gaps that simpler generators leave between pairs of numbers. */
function random(): number {
  let value = state = (state + 0x6d2b_79f5) | 0;
  value = Math.imul(value ^ value >>> 15, value | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 2 ** 32;
}

interface Row {
  readonly isSkipped: boolean;
  readonly isStart: boolean;
  readonly path: number;
  readonly x: number;
  readonly y: number;
}

/** Paths around a center, with several strokes, dots, long ways and rows outside of the view. */
function createRows(count: number, step: number, centerX: number): readonly Row[] {
  const rows: Row[] = [];
  for (let path = 0; rows.length < count; path += random() < 0.9 ? 1 : 65_536) {
    let [x, y] = [(random() - 0.5) * 6e8, 2 ** 31 + (random() - 0.5) * 6e8];
    const length = 1 + Math.floor(random() * 40);
    for (let index = 0; index < length && rows.length < count; index += 1) {
      const isFar = random() < 0.02;
      x += (random() - 0.5) * step * (isFar ? 400 : 1);
      y = Math.min(2 ** 32 - 1, Math.max(0, y + (random() - 0.5) * step * (isFar ? 400 : 1)));
      rows.push({ isSkipped: random() < 0.05, isStart: index === 0 || random() < 0.1, path, x: (centerX + Math.round(x)) >>> 0, y: Math.floor(y) });
    }
  }
  return rows;
}

interface Way {
  readonly from: number;
  readonly rank: number;
  readonly to: number;
}

/** The visible ways of paths from the last to the first, one pixel after the other. */
function findWays(rows: readonly Row[], grid: Parameters<typeof createHiddenStrokes>[0]): { readonly counts: Uint8Array; readonly ways: readonly Way[] } {
  const { centerX, columns, halfWidth, layers, lines, minY, scale } = grid;
  const counts = new Uint8Array(columns * lines);
  const isFull = (column: number, line: number) => {
    for (let y = line - line % 16; y < Math.min(lines, line - line % 16 + 16); y += 1) {
      for (let x = column - column % 16; x < Math.min(columns, column - column % 16 + 16); x += 1) if (counts[y * columns + x]! < layers) return false;
    }
    return true;
  };
  const ways: Way[] = [];
  const paths = Map.groupBy(rows.keys(), (row) => rows[row]!.path);
  for (const own of [...paths.values()].reverse()) {
    const visits = new Map<number, number>();
    let [last, lastRank] = [-1, NO_WAY];
    for (const row of own) {
      const { isSkipped, isStart, x, y } = rows[row]!;
      const next = rows[row + 1];
      const to = next !== undefined && next.path === rows[row]!.path && !next.isStart ? row + 1 : row;
      if (isSkipped || (to === row && !isStart)) continue;
      const [fromX, fromY] = [(((x - centerX) | 0) + halfWidth) * scale, (y - minY) * scale];
      const [wayX, wayY] = [((rows[to]!.x - x) | 0) * scale, (rows[to]!.y - y) * scale];
      const steps = Math.ceil(Math.max(Math.abs(wayX), Math.abs(wayY)));
      let rank = NO_WAY;
      for (let step = 0; step <= steps; step += 1) {
        const [column, line] = [Math.floor(fromX + wayX * step / (steps || 1)), Math.floor(fromY + wayY * step / (steps || 1))];
        if (column < 0 || column >= columns || line < 0 || line >= lines) continue;
        // Long ways go faster through squares where nothing more is visible.
        if (steps > 16 && isFull(column, line)) {
          last = -1;
          step += 7;
          continue;
        }
        const pixel = line * columns + column;
        if (pixel !== last) {
          const count = visits.get(pixel) ?? 0;
          lastRank = NO_WAY;
          if (count === 1) lastRank = counts[pixel]! - 1;
          else if (count === 0 && counts[pixel]! < layers) lastRank = counts[pixel]!++;
          if (lastRank !== NO_WAY) visits.set(pixel, count + 1);
          last = pixel;
        }
        rank = Math.min(rank, lastRank);
      }
      if (rank !== NO_WAY) ways.push({ from: row, rank, to });
    }
  }
  return { counts, ways: ways.sort((left, right) => left.from - right.from) };
}

/** The same in calls of `size` rows. */
function cull(rows: readonly Row[], grid: Parameters<typeof createHiddenStrokes>[0], size: number, hasKernels: boolean) {
  const strokes = createHiddenStrokes(grid, hasKernels);
  const parts: { readonly pixels: Uint32Array; readonly ranks: Uint8Array; readonly rows: Uint32Array; readonly x: Uint32Array; readonly y: Uint32Array }[] = [];
  for (let end = rows.length; end > 0;) {
    // Whole paths in a call.
    let from = Math.max(0, end - size);
    while (from > 0 && rows[from]!.path === rows[from - 1]!.path) from -= 1;
    const count = end - from;
    const ways = strokes.open(count);
    for (let index = 0; index < count; index += 1) {
      const { isSkipped, isStart, path, x, y } = rows[from + index]!;
      ways.rows[index] = from + index + (isStart ? STROKE_START : 0);
      ways.paths[index] = path + (isSkipped ? SKIPPED : 0);
      [ways.x[index], ways.y[index]] = [x, y];
    }
    const kept = strokes.cull(count, false, true, NO_WAY);
    parts.unshift({ pixels: ways.pixels.slice(0, kept), ranks: ways.ranks.slice(0, kept), rows: ways.rows.slice(0, kept), x: ways.x.slice(0, kept), y: ways.y.slice(0, kept) });
    end = from;
  }
  return { parts, strokes };
}

for (const [step, layers, centerX] of [[2e6, 3, 0], [3e7, 6, 2 ** 31], [2e8, 2, 12_345]] as const) {
  const rows = createRows(40_000, step, centerX);
  const grid = { centerX, columns: 210, halfWidth: 2.2e8, layers, lines: 175, minY: 2 ** 31 - 1.8e8, scale: 210 / 4.4e8 };
  const expected = findWays(rows, grid);
  assert.ok(expected.ways.length > 1000 && expected.ways.length < rows.length * 0.9, `${expected.ways.length} ways`);
  for (const hasKernels of [true, false]) {
    for (const size of [900, 9000]) {
      const { parts, strokes } = cull(rows, grid, size, hasKernels);
      const ways: Way[] = [];
      for (const part of parts) {
        for (const [index, entry] of part.rows.entries()) {
          const row = entry % STROKE_START;
          assert.deepEqual([part.x[index], part.y[index]], [rows[row]!.x, rows[row]!.y]);
          if (part.ranks[index] === NO_WAY) continue;
          const isDot = index + 1 === part.rows.length || part.rows[index + 1]! >= STROKE_START;
          ways.push({ from: row, rank: part.ranks[index]!, to: isDot ? row : part.rows[index + 1]! });
        }
      }
      assert.deepEqual(ways, expected.ways, `the visible ways ${hasKernels ? 'with' : 'without'} kernels`);
      assert.deepEqual(Uint8Array.from({ length: grid.columns * grid.lines }, (_, pixel) => strokes.getCount(pixel)), expected.counts);
    }
  }
}

// A long path in pieces that share a row is the same as in one call.
{
  const path = createRows(3000, 2e7, 0).map((row, index) => ({ ...row, isStart: index === 0 || (index % 977) === 0, path: 4 }));
  const grid = { centerX: 0, columns: 210, halfWidth: 2.2e8, layers: 3, lines: 175, minY: 2 ** 31 - 1.8e8, scale: 210 / 4.4e8 };
  const { parts: [whole] } = cull(path, grid, 5000, true);
  for (const hasKernels of [true, false]) {
    const strokes = createHiddenStrokes(grid, hasKernels);
    const ranks = new Map<number, number>();
    for (let from = 0; from < path.length - 1; from += 500) {
      const count = Math.min(path.length - from, 501);
      const ways = strokes.open(count);
      for (let index = 0; index < count; index += 1) {
        const { isSkipped, isStart, x, y } = path[from + index]!;
        ways.rows[index] = from + index + (isStart ? STROKE_START : 0);
        ways.paths[index] = 4 + (isSkipped ? SKIPPED : 0);
        [ways.x[index], ways.y[index]] = [x, y];
      }
      const kept = strokes.cull(count, from > 0, from + count === path.length, NO_WAY);
      for (let index = 0; index < kept; index += 1) if (ways.ranks[index] !== NO_WAY) ranks.set(ways.rows[index]! % STROKE_START, ways.ranks[index]!);
    }
    assert.deepEqual(ranks, new Map([...whole!.rows].flatMap((entry, index) => (whole!.ranks[index] === NO_WAY ? [] : [[entry % STROKE_START, whole!.ranks[index]!]]))));
  }
}

assert.throws(() => createHiddenStrokes({ centerX: 0, columns: 4, halfWidth: 2, layers: 1, lines: 4, minY: 0, scale: 1 }).open(1e6), RangeError);
console.log('map hidden strokes: OK');
