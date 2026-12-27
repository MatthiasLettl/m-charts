import { writeToBuffer } from '../../packages/m-charts/src/plot-engine/core/webglBuffer.ts';

/** Writes parts of a buffer and reads all of it. Returns how many values are wrong. */
export function writeParts(length: number): { readonly error: number; readonly isBound: boolean; readonly wrong: number } {
  const gl = document.createElement('canvas').getContext('webgl2')!;
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, length * 4, gl.DYNAMIC_DRAW);
  const expected = new Float32Array(length);
  const values = Float32Array.from({ length: 5000 }, (_, index) => index + 1);
  for (const [at, first, count] of [[0, 0, 5000], [length - 700, 4300, 700], [777, 3, 1], [length >> 1, 100, 4000]] as const) {
    writeToBuffer(gl, length * 4, at * 4, values, first, count);
    expected.set(values.subarray(first, first + count), at);
  }
  // A part of the bytes, from an array that starts within its memory.
  const bytes = new Uint8Array(new Uint8Array(64).map((_, index) => index).buffer, 5);
  writeToBuffer(gl, length * 4, 4096, bytes, 3, 8);
  new Uint8Array(expected.buffer).set(bytes.subarray(3, 11), 4096);
  const written = new Uint32Array(length);
  gl.getBufferSubData(gl.ARRAY_BUFFER, 0, written);
  const words = new Uint32Array(expected.buffer);
  return {
    error: gl.getError(), isBound: gl.getParameter(gl.ARRAY_BUFFER_BINDING) === buffer,
    wrong: written.reduce((count, word, index) => count + Number(word !== words[index]), 0),
  };
}
