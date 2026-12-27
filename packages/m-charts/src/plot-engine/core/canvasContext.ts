const contexts = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
/** Contexts that are not freed yet. An app may drop a plot without `dispose()`. */
let live: WeakRef<WebGL2RenderingContext>[] = [];

/** @internal `canvas.getContext('webgl2')` for canvases that `releaseCanvasContext` frees later. */
export function acquireWebgl2(
  canvas: HTMLCanvasElement,
  attributes: WebGLContextAttributes,
): WebGL2RenderingContext | null {
  const gl = canvas.getContext('webgl2', attributes);
  if (gl && contexts.get(canvas) !== gl) {
    contexts.set(canvas, gl);
    live.push(new WeakRef(gl));
  }
  return gl;
}

/**
 * @internal Frees the context of a canvas that is never drawn again.
 *
 * Browsers keep only 8 to 16 contexts alive and drop the oldest one beyond
 * that. Without this, removed plots count until they are garbage collected, and
 * replacing plots a few times blanks the ones that are still visible.
 *
 * Safari counts them anyway, and drops the context that has not drawn for the
 * longest time. So the others draw something now, and it drops this one first.
 */
export function releaseCanvasContext(canvas: HTMLCanvasElement): void {
  const gl = contexts.get(canvas);
  if (gl === undefined) return;
  contexts.delete(canvas);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  live = live.filter((reference) => {
    const other = reference.deref();
    if (other === undefined || other === gl) return false;
    drawUnseenPixel(other);
    return true;
  });
}

/** Draws outside of the canvas, as its picture would be gone otherwise. */
function drawUnseenPixel(gl: WebGL2RenderingContext): void {
  if (gl.isContextLost()) return;
  const framebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const renderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING) as WebGLRenderbuffer | null;
  const target = gl.createFramebuffer();
  const pixel = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, pixel);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 1, 1);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
  gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, pixel);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
  gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
  gl.deleteFramebuffer(target);
  gl.deleteRenderbuffer(pixel);
}
