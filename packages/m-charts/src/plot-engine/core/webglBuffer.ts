/** For smaller buffers, the copy that this avoids takes less than a frame notices. */
const MIN_STAGED_BYTES = 1 << 24;

/**
 * Writes `length` values from `first` on into the array buffer that is bound and has `bufferBytes`. Chromium copies a
 * whole buffer before it writes to it, if the last frames have drawn from it. So values for a large one go to a small
 * one first, and from there to their place on the GPU.
 */
export function writeToBuffer(
  gl: WebGL2RenderingContext, bufferBytes: number, byteOffset: number, values: Float32Array | Uint8Array | Uint32Array, first: number, length: number,
): void {
  if (bufferBytes < MIN_STAGED_BYTES) {
    gl.bufferSubData(gl.ARRAY_BUFFER, byteOffset, values, first, length);
    return;
  }
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
  gl.bufferData(gl.COPY_READ_BUFFER, values, gl.STREAM_COPY, first, length);
  gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.ARRAY_BUFFER, 0, byteOffset, length * values.BYTES_PER_ELEMENT);
  gl.deleteBuffer(buffer);
}
