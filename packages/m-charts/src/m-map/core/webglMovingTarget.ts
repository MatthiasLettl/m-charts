import { createWebglProgram } from '../../plot-engine/core/webglProgram.js';

const VERTEX_SHADER = `#version 300 es
uniform vec4 u_ground[4];
out vec3 v_place;
out float v_front;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 4.0 - 1.0;
  gl_Position = vec4(corner, 0.0, 1.0);
  vec3 position = vec3(corner, 1.0);
  v_place = vec3(dot(u_ground[0].xyz, position), dot(u_ground[1].xyz, position), dot(u_ground[2].xyz, position));
  v_front = dot(u_ground[3].xyz, position);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_image;
in vec3 v_place;
in float v_front;
out vec4 outColor;
void main() {
  // The view can show ground that was behind the camera of the image, and sky.
  if (v_front <= 0.0 || v_place.z <= 0.0) discard;
  vec2 place = v_place.xy / v_place.z * 0.5 + 0.5;
  if (any(lessThan(place, vec2(0.0))) || any(greaterThan(place, vec2(1.0)))) discard;
  outColor = textureLod(u_image, place, 0.0);
}
`;

interface Target {
  readonly color: WebGLRenderbuffer;
  readonly depth: WebGLRenderbuffer;
  readonly framebuffer: WebGLFramebuffer;
  readonly height: number;
  readonly width: number;
}

/** Draws images in steps with the smooth edges of the canvas, and shows them on the ground of other views, see `movingImages.ts`. */
export class WebglMovingTarget {
  private readonly ground: WebGLUniformLocation | null;
  private readonly program: WebGLProgram;
  private readonly samples: number;
  private target: Target | null = null;
  private readonly vertexArray: WebGLVertexArrayObject;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createWebglProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
    this.ground = gl.getUniformLocation(this.program, 'u_ground');
    this.samples = gl.getContextAttributes()?.antialias === true ? Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number) : 0;
    this.vertexArray = gl.createVertexArray();
  }

  /** Starts an empty image. */
  begin(width: number, height: number): void {
    const { gl } = this;
    if (this.target?.width !== width || this.target.height !== height) {
      this.release();
      this.target = this.createTarget(width, height);
    }
    this.bind();
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  bind(): void {
    const { gl } = this;
    const { framebuffer, height, width } = this.target!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, width, height);
  }

  /** Hands over the image. */
  end(): WebGLTexture {
    const { gl } = this;
    const { framebuffer, height, width } = this.target!;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const result = gl.createFramebuffer();
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, result);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(result);
    return texture;
  }

  /** Draws the image over the bound target. */
  draw(image: WebGLTexture, ground: Float32Array): void {
    const { gl } = this;
    gl.useProgram(this.program);
    gl.uniform4fv(this.ground, ground);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, image);
    gl.bindVertexArray(this.vertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Frees what only drawing an image needs. */
  release(): void {
    const { gl, target } = this;
    if (target === null) return;
    gl.deleteFramebuffer(target.framebuffer);
    gl.deleteRenderbuffer(target.color);
    gl.deleteRenderbuffer(target.depth);
    this.target = null;
  }

  dispose(): void {
    this.release();
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vertexArray);
  }

  private createTarget(width: number, height: number): Target {
    const { gl, samples } = this;
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    const [color, depth] = ([[gl.RGBA8, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]] as const).map(([format, attachment]) => {
      const buffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
      return buffer;
    });
    return { color: color!, depth: depth!, framebuffer, height, width };
  }
}
