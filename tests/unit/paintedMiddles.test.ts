import assert from 'node:assert/strict';

import { createRowPainter, KERNEL_ROWS, type RowPaint } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

// Kernels round colors with 32-bit floats where these cannot miss the closest whole number. Here, many parts of a color are at the middle between two
// whole numbers or next to it, where only 64-bit floats tell the right one.
let seed = 11;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const rowCount = KERNEL_ROWS + 2011;
const all = { op: 'all' } as const;
const partsOf = (color: number) => [24, 16, 8, 0].map((shift) => color >>> shift & 255);
const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
const paint = (paints: readonly RowPaint[], fade?: readonly RowPaint[]) => {
  const out = new Uint32Array(rowCount);
  createRowPainter({ base: 0x11223380, fade: fade && { base: 0, paints: fade }, paints })!.paint(0, rowCount, out);
  return out;
};
const compare = (actual: Uint32Array, expected: (row: number) => number, name: string) => {
  for (let row = 0; row < rowCount; row += 1) {
    if (actual[row] !== expected(row)) assert.fail(`${name}: row ${row} is ${actual[row]!.toString(16)}, not ${expected(row).toString(16)}`);
  }
};

const offsets = [0, 1e-16, 1e-12, 1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 1e-3, 0.3];
const pairs = [[0x00000000, 0xffffffff], [0x102030ff, 0xffee00ff], [0xff800040, 0x017f02c0], [0x7f7f7fff, 0x80807fff]] as const;
const domains = [[0, 1], [-3, 1e-3], [1e9, 7], [5, -2], [2, 1e-300], [0, 1e300], [3, 0], [0, 5e-324]] as const;
for (const share of [0, 0.02, 1]) {
  for (const [from, to] of pairs) {
    const [first, last] = [partsOf(from), partsOf(to)];
    for (const [start, span] of domains) {
      // Some rows are close to a middle, and the others and what is out of the domain are anywhere.
      const values = Float64Array.from({ length: rowCount }, () => {
        const part = Math.floor(random() * 4);
        const change = last[part]! - first[part]! || 255;
        const middle = (Math.floor(random() * Math.abs(change)) + 0.5) / Math.abs(change);
        const offset = offsets[Math.floor(random() * offsets.length)]! * (random() < 0.5 ? -1 : 1);
        return start + (random() < share ? middle + offset : random() * 1.4 - 0.2) * span;
      });
      const ramp = { isClamped: true, span, start, to: { colors: [from, to] } } as const;
      compare(paint([{ op: 'ramp', ramp, rows: all, values }]), (row) => {
        const place = (values[row]! - start) / span;
        const position = Number.isNaN(place) ? 1 : clamp(place, 1);
        return first.reduce((color, part, at) => color * 256 + clamp(Math.round(part + (last[at]! - part) * position), 255), 0);
      }, `${from} to ${to} over ${span} from ${start}`);
    }
  }
  const alphas = Uint32Array.from({ length: 256 }, (_, alpha) => 0x33557700 + alpha);
  const codes = Uint8Array.from({ length: rowCount }, () => random() < share ? 255 - Math.floor(random() * 3) : random() * 256);
  const opacities = Float32Array.from({ length: rowCount }, (_, row) => {
    const offset = offsets[Math.floor(random() * offsets.length)]! * (random() < 0.5 ? -1 : 1);
    return random() < share ? (Math.floor(random() * 255) + 0.5) / Math.max(1, codes[row]!) + offset : random() * 1.4 - 0.2;
  });
  const identity = { isClamped: false, span: 1, start: 0, to: { max: 2, min: -1, numbers: [0, 1] } } as const;
  compare(
    paint([{ op: 'codes', palette: alphas, rows: all, values: codes }], [{ op: 'ramp', ramp: identity, rows: all, values: opacities }]),
    (row) => 0x33557700 + Math.round(codes[row]! * clamp(opacities[row]!, 1)),
    `opacities with ${share} at a middle`,
  );
}
// Codes below 16 are looked up at once, also next to larger ones and to rows that are not painted.
for (const size of [1, 2, 16, 17, 200]) {
  const palette = Uint32Array.from({ length: size }, () => random() * 2 ** 32);
  const codes = Uint8Array.from({ length: rowCount }, (_, row) => random() * (row < 5000 ? size : Math.min(size, 16)));
  const values = Float32Array.from({ length: rowCount }, random);
  const rows = { max: 0.4, min: 0, op: 'range', values } as const;
  compare(paint([{ op: 'codes', palette, rows, values: codes }]), (row) => values[row]! <= Math.fround(0.4) && values[row]! <= 0.4 ? palette[codes[row]!]! : 0x11223380, `${size} codes`);
}
console.log('Painted middle tests passed');
