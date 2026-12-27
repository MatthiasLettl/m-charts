import assert from 'node:assert/strict';

import { LINE_BLOCK_1 as K, LINE_BLOCK_2 as L, LINE_COUNT_LIMIT, LINE_EDGE_LINES } from '../../packages/m-charts/src/m-parallel/core/lineDrawing.ts';
import { markLine, MAX_MARKS } from '../../packages/m-charts/src/m-parallel/core/lineMarks.ts';
import { createLinePainter, STROKE_NUMBERS, type PaintTable, type PaintView } from '../../packages/m-charts/src/m-parallel/core/linePainter.ts';

// Compares the pictures of the kernel with the shaders of `webglLineImages.ts`, written as plain loops.

let seed = 7;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

/** A table with the sums of lines between two axes, with an empty entry first. */
function createTable(entries: number, lineEntries: number, channels: 1 | 4, count: number, spread: number): Uint32Array {
  const table = new Uint32Array(entries * lineEntries * channels);
  for (let line = 0; line < count; line++) {
    const a = random();
    const b = Math.min(0.9999, Math.max(0, a + (random() - 0.5) * spread));
    const cell = (1 + Math.floor(b * (lineEntries - 1))) * entries + 1 + Math.floor(a * (entries - 1));
    const color = channels === 1 ? [1] : [a * 255, b * 255, 90, 255].map(Math.floor);
    color.forEach((value, channel) => { table[cell * channels + channel]! += value; });
  }
  for (let y = 0; y < lineEntries; y++) for (let channel = 0; channel < channels; channel++) {
    let sum = 0;
    for (let x = 0; x < entries; x++) {
      const at = (y * entries + x) * channels + channel;
      sum += table[at]!;
      table[at] = sum + (y === 0 ? 0 : table[at - entries * channels]!);
    }
  }
  return table;
}

function plainPicture({ channels, columns, rows, shares, width }: PaintView, table: PaintTable | null, strokes: Float32Array): Float64Array {
  const out = new Float64Array(columns * rows * channels);
  const mixed = new Float64Array(shares ? out.length : 0);
  const edgePixels = new Uint8Array(columns * rows);
  // The number of lines comes last and decides which pixels need a second look.
  if (table !== null) for (let channel = channels - 1; channel >= 0; channel--) for (const swap of [false, true]) {
    const { crowd, edges, entries, fine, lines, samples, scale, table: sums } = table;
    const read = (x: number, y: number) => sums[(edges[rows + 1 + y]! * entries + edges[x]!) * channels + channel]!;
    const cells = new Float64Array(rows * rows);
    for (let y = 0; y < rows; y++) for (let x = 0; x < rows; x++) {
      cells[swap ? x * rows + y : y * rows + x] = ((read(x + 1, y + 1) - read(x, y + 1) - read(x + 1, y) + read(x, y)) >>> 0) * scale * Math.max(1, Math.abs(x - y) / width);
    }
    const blocks = Math.ceil(rows / K);
    const firstHeight = (rows + K) * fine;
    const first = new Float64Array(blocks * (K + 1) * firstHeight);
    for (let block = 0; block < blocks; block++) for (let slope = 0; slope <= K; slope++) for (let y = 0; y < firstHeight; y++) for (let i = 0; i < K; i++) {
      const along = block * K + i;
      const low = y / fine - K / 2 - slope / K * (i + 0.5 - K / 2);
      const cross = Math.ceil(low - 0.5);
      if (along < rows && cross >= 0 && cross < rows && cross + 0.5 < low + 1 / fine) first[(block * (K + 1) + slope) * firstHeight + y]! += cells[along * rows + cross]!;
    }
    const secondHeight = (rows + L) * fine;
    const second = new Float64Array(Math.ceil(rows / L) * (L + 1) * secondHeight);
    for (let block = 0; block * L < rows; block++) for (let slope = 0; slope <= L; slope++) for (let y = 0; y < secondHeight; y++) for (let i = 0; i < L / K; i++) {
      const along = block * (L / K) + i;
      const cross = y - L / 2 * fine + K / 2 * fine + Math.floor(0.5 - slope / L * ((i + 0.5) * K - L / 2) * fine);
      if (along < blocks && cross >= 0 && cross < firstHeight) second[(block * (L + 1) + slope) * secondHeight + y]! += first[(along * (K + 1) + Math.floor(slope / L * K + 0.5)) * firstHeight + cross]!;
    }
    const middle = Math.ceil(width / 2 - 0.5);
    for (let x = swap ? middle : 0; x < (swap ? columns : middle); x++) {
      const places = Array.from({ length: samples }, (_, i) => Math.min(1, (x + (i + 0.5) / samples) / width)).map((t) => swap ? 1 - t : t);
      const blockSum = (row: number, withShares: boolean) => {
        const reach = withShares ? fine / 2 : 0;
        let sum = 0;
        for (const t of places) {
          const stretch = 1 / (1 - t);
          const slope = Math.floor(Math.min(1, t * stretch) * L + 0.5);
          for (let block = 0; block * L < rows; block++) {
            const low = (row - t * (block * L + L / 2)) * stretch * fine;
            const high = low + stretch * fine;
            const to = Math.min(secondHeight, Math.ceil(high + reach - 0.5) + L / 2 * fine);
            for (let cross = Math.max(0, Math.ceil(low - reach - 0.5) + L / 2 * fine); cross < to; cross++) {
              const center = cross - L / 2 * fine + 0.5;
              sum += second[(block * (L + 1) + slope) * secondHeight + cross]! * (withShares ? Math.max(0, Math.min(center + reach, high) - Math.max(center - reach, low)) / fine : 1);
            }
          }
        }
        return sum;
      };
      const exactSum = (row: number) => {
        let sum = 0;
        for (const t of places) for (let along = 0; along < rows; along++) {
          const low = (row - t * (along + 0.5)) / (1 - t);
          const to = Math.min(rows, Math.ceil(low + 1 / (1 - t) - 0.5));
          for (let cross = Math.max(0, Math.ceil(low - 0.5)); cross < to; cross++) sum += cells[along * rows + cross]!;
        }
        return sum;
      };
      const all = Array.from({ length: rows + 2 }, (_, row) => blockSum(row - 1, false));
      for (let row = 0; row < rows; row++) {
        const at = (row * columns + x) * channels + channel;
        if (channel === channels - 1) {
          const [below, here, above] = all.slice(row, row + 3).map((sum) => sum * lines) as [number, number, number];
          if (here < crowd && (here === 0 ? Math.max(below, above) >= LINE_EDGE_LINES : here >= LINE_EDGE_LINES && Math.min(below, above) === 0)) edgePixels[row * columns + x] = 1;
        }
        out[at] = Math.min(LINE_COUNT_LIMIT, (edgePixels[row * columns + x] === 1 ? exactSum(row) : all[row + 1]!) / samples);
        if (shares) mixed[at] = Math.min(LINE_COUNT_LIMIT, blockSum(row, true) / samples);
      }
    }
  }
  for (let line = 0; line < strokes.length; line += STROKE_NUMBERS) {
    const [left, right] = [strokes[line]! * rows, strokes[line + 1]! * rows];
    const color = strokes.subarray(line + 4, line + 4 + channels);
    const mark = (x: number, row: number) => {
      if (x >= 0 && x < columns && row >= 0 && row < rows) color.forEach((value, channel) => { out[(row * columns + x) * channels + channel]! += value; });
    };
    if (Math.abs(right - left) > width) {
      for (let row = 0; row < rows; row++) if (row + 0.5 >= Math.min(left, right) && row + 0.5 < Math.max(left, right)) mark(Math.floor((row + 0.5 - left) / (right - left) * width), row);
    } else for (let x = 0; x < columns; x++) mark(x, Math.floor(left + (right - left) * Math.min(1, (x + 0.5) / width)));
    if (!shares) continue;
    const steep = Math.max(1, Math.abs(right - left) / width);
    const steps = Math.ceil(steep);
    for (let x = 0; x < columns; x++) for (let row = 0; row < rows; row++) {
      let share = 0;
      for (let step = 0; step < steps; step++) {
        const t = (x + (step + 0.5) / steps) / width;
        const wide = Math.max(t, 1 - t);
        const from = left + (right - left) * t - row - 0.5 - wide / 2;
        share += Math.max(0, Math.min(from + wide, 0.5) - Math.max(from, -0.5)) / wide;
      }
      color.forEach((value, channel) => { mixed[(row * columns + x) * 4 + channel]! += value * share * steep / steps; });
    }
  }
  if (shares) for (let at = 0; at < out.length; at += 4) if (mixed[at + 3]! > 0) for (let channel = 0; channel < 3; channel++) out[at + channel] = mixed[at + channel]! * out[at + 3]! / mixed[at + 3]!;
  return out;
}

const painter = createLinePainter()!;
assert.ok(painter);
for (const { channels, columns, count, crowd = 0, fine = 1, partly = false, rows, shares = false, spread = 0.3, strokeCount = 0 } of [
  { channels: 1, columns: 70, count: 4_000, rows: 150 },
  { channels: 1, columns: 211, count: 900, fine: 2, rows: 90, crowd: 64, spread: 1.6 },
  { channels: 4, columns: 60, count: 5_000, crowd: 100, fine: 2, partly: true, rows: 131, shares: true, strokeCount: 30 },
  { channels: 4, columns: 90, count: 2_000, crowd: 64, fine: 1, rows: 64, strokeCount: 9 },
  { channels: 4, columns: 80, count: 0, rows: 120, shares: true, strokeCount: 5_000 },
  { channels: 1, columns: 40, count: 0, rows: 77, strokeCount: 200 },
] as { channels: 1 | 4; columns: number; count: number; crowd?: number; fine?: 1 | 2; partly?: boolean; rows: number; shares?: boolean; spread?: number; strokeCount?: number }[]) {
  // More entries than rows of pixels, and some that no row has.
  const entries = Math.ceil(rows * 1.4) + 1;
  const lineEntries = rows + 9;
  const edges = Uint32Array.from({ length: (rows + 1) * 2 }, (_, at) => at <= rows ? Math.floor(at * 1.4) : Math.min(lineEntries - 1, Math.floor((at - rows - 1) * 0.9) + 5));
  const scale = channels === 4 ? 1 / 255 : 1;
  const width = columns - (partly ? 0.4 : 0);
  const samples = Math.max(1, Math.ceil(rows / width));
  const table = count === 0 ? null : {
    crowd, edges, entries, fine, lines: 1 / samples, samples, scale, table: createTable(entries, lineEntries, channels, count, spread),
  };
  const strokes = Float32Array.from({ length: strokeCount * STROKE_NUMBERS }, () => random());
  const view = { channels, columns, rows, shares, width };
  const picture = painter.paint(view, table, strokes);
  const expected = plainPicture(view, table, strokes);
  assert.equal(picture.length, expected.length);
  let withLines = 0;
  let far = 0;
  let first = '';
  picture.forEach((value, at) => {
    if (expected[at] !== 0) withLines++;
    if (Math.abs(value - expected[at]!) <= 1e-3 + expected[at]! * 2e-3) return;
    far++;
    first ||= `pixel ${Math.floor(at / channels) % columns}, ${Math.floor(at / channels / columns)}, channel ${at % channels}: ${value} instead of ${expected[at]}`;
  });
  // A single line that meets the edge between two pixels can be on either side of it.
  assert.ok(far <= (strokeCount > 0 ? picture.length / 1_000 : 0), `${channels} channels, ${rows} rows, ${fine} steps: ${far} of ${picture.length} numbers are off, ${first}`);
  assert.ok(withLines > picture.length / 50, `${withLines} of ${picture.length} numbers have lines`);
}
painter.rest();

// Marked lines have the pixels whose middle they pass, one per column, or one per row where they are steep.
{
  const [width, height] = [60, 40];
  const marks = new Uint8Array(width * height);
  const expected = new Uint8Array(width * height);
  for (let line = 0; line < 60; line++) {
    // Some start or end outside.
    const [fromX, fromY, toX, toY] = [random() * 50 - 5, random() * 60 - 10, random() * 20 + 46, random() * 60 - 10] as const;
    markLine({ height, marks, width }, fromX, fromY, toX, toY);
    const isSteep = Math.abs(toY - fromY) > toX - fromX;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const place = isSteep ? (y + 0.5 - fromY) / (toY - fromY) : (x + 0.5 - fromX) / (toX - fromX);
      if (place < 0 || place >= 1) continue;
      const [near, pixel] = isSteep ? [fromX + place * (toX - fromX), x] : [fromY + place * (toY - fromY), y];
      if (near >= pixel && near < pixel + 1) expected[y * width + x] = Math.min(MAX_MARKS, expected[y * width + x]! + 1);
    }
  }
  assert.ok(expected.includes(MAX_MARKS));
  assert.deepEqual(marks, expected);
}
