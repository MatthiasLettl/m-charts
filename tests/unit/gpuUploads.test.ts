import assert from 'node:assert/strict';

import { writeData, writeWords } from '../../packages/m-charts/src/plot-engine-webgpu/core/upload.ts';

/** Has the words of a buffer. `takesShared` is false for a browser that only takes memory of the page itself. */
function createQueue(byteLength: number, takesShared: boolean) {
  const bytes = new Uint8Array(byteLength);
  const calls = { refused: 0, written: 0 };
  const writeBuffer = (_buffer: GPUBuffer, at: number, data: Uint8Array): void => {
    if (!takesShared && data.buffer instanceof SharedArrayBuffer) {
      calls.refused += 1;
      throw new TypeError('The provided value is not of type ArrayBufferView.');
    }
    if (at + data.byteLength > byteLength) throw new RangeError('This is behind the end of the buffer.');
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at);
    calls.written += 1;
  };
  return { bytes, calls, queue: { writeBuffer } as unknown as GPUQueue };
}
const buffer = {} as GPUBuffer;

const shared = new Uint32Array(new SharedArrayBuffer(12_000_000)).map((_, index) => index * 7);
assert.ok(shared.buffer instanceof ArrayBuffer);
const words = new Uint32Array(new SharedArrayBuffer(12_000_000));
words.set(shared);
for (const takesShared of [true, false]) {
  const { bytes, calls, queue } = createQueue(12_000_000, takesShared);
  writeWords(queue, buffer, words.subarray(3), 12);
  writeData(queue, buffer, 0, words.subarray(0, 3));
  assert.ok(Buffer.from(bytes.buffer).equals(Buffer.from(words.buffer)), 'all words are there');
  // The browser is asked once.
  assert.deepEqual(calls, { refused: takesShared ? 0 : 1, written: 13 });
  writeData(queue, buffer, 4, Uint16Array.of(1, 2));
  assert.deepEqual([...bytes.subarray(4, 8)], [1, 0, 2, 0]);
  // Other errors have nothing to do with the memory.
  assert.throws(() => { writeData(queue, buffer, 12_000_000, Uint8Array.of(1, 2, 3, 4)); }, RangeError);
  assert.throws(() => { writeData(queue, buffer, 12_000_000, words); }, RangeError);
}
{
  // They also do not make later writes slower.
  const { calls, queue } = createQueue(16, true);
  assert.throws(() => { writeData(queue, buffer, 16, words.subarray(0, 4)); }, RangeError);
  const own = words.subarray(0, 4);
  own.slice = () => assert.fail('No copy is needed.');
  writeData(queue, buffer, 0, own);
  assert.equal(calls.written, 1);
}

{
  // A page that may not share memory hides its constructor, but WebAssembly still has some.
  const Memory = globalThis.SharedArrayBuffer;
  const { bytes, calls, queue } = createQueue(16, true);
  const writeBuffer = queue.writeBuffer.bind(queue) as (target: GPUBuffer, at: number, data: Uint8Array) => void;
  const picky = { writeBuffer: (target: GPUBuffer, at: number, data: Uint8Array) => {
    if (data.buffer instanceof Memory) throw new TypeError('The provided value is not of type ArrayBufferView.');
    writeBuffer(target, at, data);
  } } as unknown as GPUQueue;
  try {
    Object.assign(globalThis, { SharedArrayBuffer: undefined });
    writeData(picky, buffer, 0, words.subarray(4, 8));
  } finally {
    Object.assign(globalThis, { SharedArrayBuffer: Memory });
  }
  assert.deepEqual([...new Uint32Array(bytes.buffer)], [28, 35, 42, 49]);
  assert.equal(calls.written, 1);
}

console.log('GPU uploads: ok');
