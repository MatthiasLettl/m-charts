// Scatter and parallel index one texture pixel per record. Check only
// large requests, before generating a dataset or allocating its columns.
export function assertWebglDatasetFits(rows: number) {
  if (rows <= 2048 ** 2) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext('webgl2', { powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is unavailable in this browser.');
  try {
    const limit = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    if (rows > limit * limit) {
      throw new RangeError(
        `This device supports up to ${(limit * limit).toLocaleString('en-US')} rows per WebGL2 texture. Choose a smaller dataset or use WebGPU.`,
      );
    }
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
