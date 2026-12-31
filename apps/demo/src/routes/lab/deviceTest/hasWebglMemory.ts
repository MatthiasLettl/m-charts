import { waitForWebgl } from './measureStep.ts';

/** The width of the texture with one byte of light per point, and the colors in front of them. */
const TEXTURE_WIDTH = 8192;
const COLOR_TEXELS = 65_536;

/** Asks the graphics card for the memory that the points take with WebGL2, and gives it back. */
export async function hasWebglMemory(count: number, signal: AbortSignal): Promise<boolean> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext('webgl2', { powerPreference: 'high-performance' });
  if (gl === null) throw new Error('WebGL2 is unavailable in this browser.');
  try {
    const height = Math.ceil((COLOR_TEXELS + count / 4) / TEXTURE_WIDTH);
    const hasTexture = Math.max(TEXTURE_WIDTH, height) <= Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    // The chart turns both coordinates into numbers of four bytes, and the light into a color when the texture is too large.
    for (let column = 0; column < (hasTexture ? 2 : 3); column++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, count * 4, gl.STATIC_DRAW);
    }
    if (hasTexture) {
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, TEXTURE_WIDTH, height);
    }
    await waitForWebgl(gl, signal);
    return gl.getError() === gl.NO_ERROR;
  } finally {
    // Its memory goes with it.
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
