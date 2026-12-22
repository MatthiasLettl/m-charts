const contexts = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();

/** @internal `canvas.getContext('webgl2')` for canvases that `releaseCanvasContext` frees later. */
export function acquireWebgl2(
  canvas: HTMLCanvasElement,
  attributes: WebGLContextAttributes,
): WebGL2RenderingContext | null {
  const gl = canvas.getContext('webgl2', attributes);
  if (gl) contexts.set(canvas, gl);
  return gl;
}

/**
 * @internal Frees the context of a canvas that is never drawn again.
 *
 * Browsers keep only 8 to 16 contexts alive and drop the oldest one beyond
 * that. Without this, removed plots count until they are garbage collected, and
 * replacing plots a few times blanks the ones that are still visible.
 */
export function releaseCanvasContext(canvas: HTMLCanvasElement): void {
  contexts.get(canvas)?.getExtension('WEBGL_lose_context')?.loseContext();
  contexts.delete(canvas);
}
