import assert from 'node:assert/strict';
import { createSelectionBits } from '../../packages/m-charts/src/m-scatter/core/selectionBits.js';
import { getVisibleRows } from '../../packages/m-charts/src/m-scatter/core/visibleRows.js';
import { createColorPacker, getCommonForm, packForm } from '../../packages/m-charts/src/m-scatter/core/pointStyles.js';
import { ScatterPointStyles } from '../../packages/m-charts/src/m-scatter-webgpu/core/pointStyles.js';

/** What `unpackHalf2x16` does in the shader. */
function readHalf(bits: number): number {
  const exponent = (bits >>> 10) & 31;
  const fraction = (bits & 1023) / 1024;
  return exponent === 0 ? fraction * 2 ** -14 : (1 + fraction) * 2 ** (exponent - 15);
}
const read = (form: number) => ({ rotation: ((form >>> 3) & 8191) * Math.PI * 2 / 8192, shape: form & 7, size: readHalf(form >>> 16) });

for (const size of [0.5, 1, 3.3, 4, 17.25, 250, 65_504]) {
  assert.ok(Math.abs(read(packForm(0, 0, size)).size / size - 1) <= 2 ** -11, `size ${size}`);
}
for (const size of [0, -3, Number.NaN]) assert.equal(read(packForm(0, 0, size)).size, 0, `size ${size}`);
assert.equal(read(packForm(0, 0, Infinity)).size, 65_504);
for (const rotation of [0, 0.7, 3, 6.2]) {
  const form = read(packForm(4, rotation, 9.5));
  assert.ok(Math.abs(form.rotation - rotation) <= Math.PI / 8192, `rotation ${rotation}`);
  assert.deepEqual([form.shape, form.size], [4, 9.5]);
}
assert.ok(Math.abs(read(packForm(1, -Math.PI / 2, 4)).rotation - Math.PI * 1.5) < 1e-3, 'negative rotations');

const x = Float64Array.of(1, 2, 2, 3, 5, 8, Number.NaN);
assert.deepEqual(getVisibleRows(x, { max: 5, min: 2 }, true), { end: 5, start: 1 });
assert.deepEqual(getVisibleRows(x, { max: 2, min: 5 }, true), { end: 5, start: 1 }, 'reversed axis');
assert.deepEqual(getVisibleRows(x, { max: 99, min: -99 }, true), { end: 6, start: 0 });
assert.deepEqual(getVisibleRows(x, { max: 7, min: 6 }, true), { end: 5, start: 5 });
assert.deepEqual(getVisibleRows(x, { max: 2, min: 1 }, false), { end: 7, start: 0 });

const selection = createSelectionBits(Uint32Array.of(1, 33, 33, 70), 40, undefined, undefined, 96);
assert.deepEqual([[...selection.bitset], selection.count, selection.pending], [[2, 2, 64], 2, true]);
const mapped = createSelectionBits(Uint32Array.of(500, 7), 3, Uint32Array.of(7, 8, 500));
assert.deepEqual([[...mapped.bitset], mapped.count, mapped.pending], [[5], 2, false]);

const words = new Uint32Array(2);
const readBytes = (values: Uint32Array) => [...new Uint8Array(values.buffer, values.byteOffset, values.byteLength)];
createColorPacker({ color: Uint32Array.of(0, 0x11223344, 0x556677ff), colorFormat: 'rgba32', x: new Float32Array(3) })(words, 1, 2);
assert.deepEqual(readBytes(words), [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0xff]);
createColorPacker({ color: Uint8Array.of(1, 2, 3, 200, 4, 5, 6, 100), opacity: Float32Array.of(0.5, 7), x: new Float32Array(2) })(words, 0, 2);
assert.deepEqual(readBytes(words), [1, 2, 3, 100, 4, 5, 6, 100]);
createColorPacker({ opacity: Float32Array.of(0.2, Number.NaN), x: new Float32Array(2) })(words, 0, 2);
assert.deepEqual(readBytes(words), [255, 255, 255, 51, 255, 255, 255, 0], 'white takes the color of the theme');

assert.equal(getCommonForm({ size: Float32Array.of(4, 4, 5) }), null);
assert.deepEqual(getCommonForm({ size: Float32Array.of(4, 5, 5), shape: Uint8Array.of(0, 2, 2) }, 1), { form: packForm(2, 0, 5), size: 5 });

// Styles on the GPU, with buffers that only exist here.
class FakeBuffer {
  readonly data: ArrayBuffer;
  constructor(readonly size: number) { this.data = new ArrayBuffer(size); }
  destroy() {}
  getMappedRange() { return this.data; }
  unmap() {}
}
const device = {
  createBuffer: ({ size }: { size: number }) => new FakeBuffer(size),
  limits: { maxBufferSize: 1e9, maxStorageBufferBindingSize: 1e9 },
  queue: {
    writeBuffer(buffer: FakeBuffer, offset: number, values: Uint32Array) { new Uint32Array(buffer.data).set(values, offset / 4); },
  },
} as unknown as GPUDevice;
const readWords = (buffer: GPUBuffer | null) => [...new Uint32Array((buffer as unknown as FakeBuffer).data)];
Object.assign(globalThis, { GPUBufferUsage: { COPY_DST: 1, COPY_SRC: 2, STORAGE: 4 } });
const rows = (count: number, styles: object) => ({ ids: [], x: new Float32Array(count), y: {}, ...styles });

const plain = await ScatterPointStyles.fromColumns(device, rows(3, { size: new Float32Array(3).fill(4) }), 3);
assert.deepEqual([plain.colors, plain.forms, plain.byteLength, plain.mode], [null, null, 0, 'constant'], 'equal sizes take no memory');
assert.deepEqual(plain.getTint([255, 0, 0, 51]), [1, 0, 0, 0.2]);
const streamed = plain.append({ capacity: 5, columns: rows(5, { size: Float32Array.of(4, 4, 4, 4, 9) }), start: 3 });
assert.deepEqual([streamed.isRebound, plain.maxPointSize], [true, 9]);
assert.deepEqual(readWords(plain.forms), [4, 4, 4, 4, 9].map((size) => packForm(0, 0, size)), 'the first other size brings all rows');

const colored = await ScatterPointStyles.fromColumns(device, rows(2, { color: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }), 3);
assert.deepEqual(readWords(colored.colors), [0x04030201, 0x08070605, 0]);
assert.deepEqual(colored.getTint([255, 0, 0, 51]), [1, 1, 1, 1]);
assert.equal(colored.append({ capacity: 3, columns: rows(3, { color: Uint8Array.from({ length: 12 }, (_, i) => i + 1) }), start: 2 }).isRebound, false);
assert.equal(readWords(colored.colors)[2], 0x0c0b0a09);

const word = (0xffff | (15 << 16) | (2 << 20) | (32 << 23) | (6 << 29)) >>> 0;
const compact = await ScatterPointStyles.fromPacked(device, { data: Uint32Array.of(word, 5), maxPointSize: 7 }, 2, 2);
assert.deepEqual([readWords(compact.colors), compact.forms, compact.maxPointSize], [[word, 5], null, 7], 'packed words stay as they are');
const wide = Uint32Array.of(0x80ff0000, (128 | (2 << 8) | (512 << 11) | (30 << 21)) >>> 0);
const unpacked = await ScatterPointStyles.fromPacked(device, { data: wide, maxPointSize: 8, styleStrideBytes: 8 }, 1, 1);
assert.deepEqual([readWords(unpacked.colors), readWords(unpacked.forms)], [[0x40ff0000], [packForm(2, 0, 7.5)]]);
await assert.rejects(
  ScatterPointStyles.fromPacked(device, { async *createPages() { yield { data: Uint32Array.of(1), startPoint: 0 }; }, maxPointSize: 4, pointCount: 2 }, 2, 2),
  /ended after 1 points/u,
);
