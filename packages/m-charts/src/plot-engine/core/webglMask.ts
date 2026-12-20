/** Use one texel per row and stay within both dimensions of the device limit. */
export function webglMaskDimensions(rows: number, limit: number) {
  if (limit < 1 || rows > limit * limit) {
    throw new RangeError('Dataset exceeds the WebGL2 texture size limit.');
  }
  const width = Math.min(limit, Math.max(4096, Math.ceil(rows / limit)));
  return { width, height: Math.max(1, Math.ceil(rows / width)) };
}
