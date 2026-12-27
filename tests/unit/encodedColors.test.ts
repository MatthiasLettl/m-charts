import assert from 'node:assert/strict';

import { encodeColors, type EncodedColors } from '../../packages/m-charts/src/m-histogram/core/colorClasses.ts';
import { KERNEL_ROWS, type RowPainting } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

// The kernel and the loop give the same classes, in the order of their first rows.
const rowCount = KERNEL_ROWS * 150 + 77;
let seed = 11;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = (count: number) => Math.imul(1 + Math.floor(random() * count), 0x9e37_79b1) >>> 0;
const create = (color: (row: number) => number) => Uint32Array.from({ length: rowCount }, (_, row) => color(row));
const shapes: Record<string, Uint32Array> = {
  few: create(() => pick(3)),
  // One color after the other starts, some of them in the same block.
  grouped: create((row) => Math.imul(Math.floor(row / 21_000) + 1, 0x0101_0101) >>> 0),
  late: create((row) => row === rowCount - 1 ? 7 : row === KERNEL_ROWS * 130 ? 0 : 0xff00_00ff),
  many: create((row) => row < KERNEL_ROWS * 140 ? pick(256) : pick(257)),
  most: create(() => pick(256)),
  one: create(() => 0),
};
const isEqual = (left: Uint8Array, right: Uint8Array) => Buffer.from(left.buffer, left.byteOffset, left.length).equals(Buffer.from(right.buffer, right.byteOffset, right.length));
const toResult = (encoded: EncodedColors | null) => encoded && { codes: encoded.codes.view().slice(0, encoded.rowCount), hasClasses: encoded.classes !== null, palette: [...encoded.palette] };

for (const [name, colors] of Object.entries(shapes)) {
  const read = (values: Uint32Array) => (start: number, target: Uint32Array) => { target.set(values.subarray(start, start + target.length)); };
  const expected = toResult(encodeColors(rowCount, read(colors)));
  assert.equal(expected === null, name === 'many', name);
  // Red comes first in the bytes of an image.
  const swapped = new Uint32Array(Uint8Array.from({ length: rowCount * 4 }, (_, at) => colors[at >>> 2]! >>> (24 - (at & 3) * 8)).buffer);
  const paintings: Record<string, RowPainting> = { bytes: { base: swapped, isBaseRedFirst: true, paints: [] }, words: { base: colors, paints: [] } };
  for (const [kind, painting] of Object.entries(paintings)) {
    const label = `${name} ${kind}`;
    const whole = toResult(encodeColors(rowCount, read(colors), undefined, painting));
    const half = Math.floor(rowCount / 2);
    const first = encodeColors(half, read(colors), undefined, { ...painting, base: (painting.base as Uint32Array).subarray(0, half) });
    const joined = first && toResult(encodeColors(rowCount, read(colors), first, painting));
    for (const found of name === 'many' ? [whole] : [whole, joined]) {
      assert.deepEqual(found?.palette, expected?.palette, label);
      assert.equal(found?.hasClasses, expected?.hasClasses, label);
      assert.equal(found === null || isEqual(found!.codes, expected!.codes), true, label);
    }
  }
}
