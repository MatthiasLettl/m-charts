import { SCATTER_DENSITY_MIN_ALPHA, SCATTER_DENSITY_MIN_SELECTED_ALPHA } from '../densityOverview.js';
import type { FastScatterPlotRect } from '../transforms.js';
import type { FastScatterRange, FastScatterTheme } from '../types.js';
import { createProgram } from './programs.js';

const glsl = (value: number) => value.toFixed(8);

// One texel per point, added up with float blending.
const ACCUMULATE_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in float a_x;
layout(location = 1) in float a_y;
layout(location = 2) in vec4 a_color;
layout(location = 3) in float a_opacity;
uniform vec2 u_xRange;
uniform vec2 u_yRange;
uniform vec2 u_size;
uniform sampler2D u_mask;
uniform int u_maskWidth;
uniform float u_colorMixAmount;
uniform vec3 u_colorMixColor;
flat out vec4 v_color;
flat out float v_selected;

void main() {
  // The mask stores hidden (64), visible (0), or selected (255).
  float mask = texelFetch(u_mask, ivec2(gl_VertexID % u_maskWidth, gl_VertexID / u_maskWidth), 0).r;
  vec2 span = max(vec2(u_xRange.y - u_xRange.x, u_yRange.y - u_yRange.x), vec2(0.000000001));
  vec2 position = (vec2(a_x, a_y) - vec2(u_xRange.x, u_yRange.x)) / span;
  bool inside = position.x >= 0.0 && position.x <= 1.0 && position.y >= 0.0 && position.y <= 1.0;
  bool hidden = mask > 0.0 && mask < 0.5;
  // Keep points on the upper bounds inside the last texel.
  vec2 clip = (min(position * u_size, u_size - 0.5) / u_size) * 2.0 - 1.0;
  gl_PointSize = 1.0;
  gl_Position = inside && !hidden ? vec4(clip, 0.0, 1.0) : vec4(2.0, 2.0, 0.0, 1.0);
  v_color = vec4(
    mix(a_color.rgb, u_colorMixColor, clamp(u_colorMixAmount, 0.0, 1.0)),
    a_color.a * clamp(a_opacity, 0.0, 1.0)
  );
  v_selected = mask > 0.5 ? 1.0 : 0.0;
}
`;

const ACCUMULATE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
flat in vec4 v_color;
flat in float v_selected;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outSelected;
void main() {
  outColor = vec4(v_color.rgb * v_color.a, v_color.a);
  outSelected = vec4(v_selected);
}
`;

const TONE_VERTEX_SHADER = `#version 300 es
out vec2 v_position;
void main() {
  v_position = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0;
  gl_Position = vec4(v_position * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Same formula as the WebGPU density layer.
const TONE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_colorSum;
uniform highp sampler2D u_selectedSum;
uniform vec2 u_size;
uniform float u_fullCount;
uniform float u_opacity;
uniform vec4 u_selectedColor;
in vec2 v_position;
out vec4 outColor;

float level(float count) {
  return clamp(log2(1.0 + count) / log2(1.0 + u_fullCount), 0.0, 1.0);
}

void main() {
  ivec2 texel = ivec2(v_position * u_size);
  vec4 sum = texelFetch(u_colorSum, texel, 0);
  float selected = texelFetch(u_selectedSum, texel, 0).r;
  if (sum.a <= 0.0) discard;
  float alpha = min(sum.a, 1.0) * u_opacity * mix(${glsl(SCATTER_DENSITY_MIN_ALPHA)}, 1.0, level(sum.a));
  vec4 base = vec4(sum.rgb / sum.a, clamp(alpha, 0.0, 1.0));
  if (selected <= 0.0) {
    outColor = base;
    return;
  }
  float over = u_selectedColor.a * mix(${glsl(SCATTER_DENSITY_MIN_SELECTED_ALPHA)}, 1.0, level(selected));
  float combined = over + base.a * (1.0 - over);
  outColor = vec4(mix(base.rgb * base.a, u_selectedColor.rgb, over) / combined, combined);
}
`;

interface DensityPlot {
  readonly deviceRect: FastScatterPlotRect;
  readonly fullCount: number;
  readonly vertexArray: WebGLVertexArrayObject;
  /** Relative to the origins of the stored columns. */
  readonly xRange: FastScatterRange;
  readonly yRange: FastScatterRange;
}

/** One sum per CSS pixel. */
function sumSize(rect: FastScatterPlotRect, pixelRatio: number): [number, number] {
  return [
    Math.max(1, Math.round(rect.widthCssPx / pixelRatio)),
    Math.max(1, Math.round(rect.heightCssPx / pixelRatio)),
  ];
}

interface DensityOptions {
  readonly mask: WebGLTexture;
  readonly maskWidth: number;
  readonly opacity: number;
  readonly pixelRatio: number;
  readonly theme: FastScatterTheme;
}

/** Adds up every point per CSS pixel, then colors the pixels by their sums. */
export class ScatterWebglDensityLayer {
  private readonly accumulateProgram: WebGLProgram;
  private readonly emptyVertexArray: WebGLVertexArrayObject;
  private readonly framebuffer: WebGLFramebuffer;
  private height = 0;
  private textures: readonly WebGLTexture[] = [];
  private readonly toneProgram: WebGLProgram;
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>();
  private width = 0;

  /** Null when this context cannot add up floats. */
  static create(gl: WebGL2RenderingContext): ScatterWebglDensityLayer | null {
    const float = gl.getExtension('EXT_color_buffer_float') !== null;
    if (!float && gl.getExtension('EXT_color_buffer_half_float') === null) return null;
    // Colors of many points in one pixel get darker with 16 bits, as small parts round away.
    const precise = float && gl.getExtension('EXT_float_blend') !== null;
    return new ScatterWebglDensityLayer(gl, precise ? [gl.RGBA32F, gl.R32F] : [gl.RGBA16F, gl.R16F]);
  }

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly formats: readonly number[],
  ) {
    this.accumulateProgram = createProgram(gl, ACCUMULATE_VERTEX_SHADER, ACCUMULATE_FRAGMENT_SHADER).program;
    this.toneProgram = createProgram(gl, TONE_VERTEX_SHADER, TONE_FRAGMENT_SHADER).program;
    this.framebuffer = gl.createFramebuffer();
    this.emptyVertexArray = gl.createVertexArray();
  }

  createVertexArray(
    buffers: { color: WebGLBuffer; opacity: WebGLBuffer; x: WebGLBuffer; y: WebGLBuffer },
  ): WebGLVertexArrayObject {
    const { gl } = this;
    const vertexArray = gl.createVertexArray();
    gl.bindVertexArray(vertexArray);
    [buffers.x, buffers.y, buffers.color, buffers.opacity].forEach((buffer, location) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(location);
      if (buffer === buffers.color) gl.vertexAttribPointer(location, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      else gl.vertexAttribPointer(location, 1, gl.FLOAT, false, 0, 0);
    });
    gl.bindVertexArray(null);
    return vertexArray;
  }

  /** Adds rows of one plot to the sums. The first row starts new sums. */
  accumulate(
    { deviceRect, vertexArray, xRange, yRange }: DensityPlot,
    { mask, maskWidth, pixelRatio, theme }: DensityOptions,
    firstRow: number,
    rowCount: number,
  ): void {
    const { gl } = this;
    const [width, height] = sumSize(deviceRect, pixelRatio);
    this.ensureSize(width, height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.scissor(0, 0, width, height);
    if (firstRow === 0) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const accumulate = (name: string) => this.uniform(this.accumulateProgram, name);
    gl.useProgram(this.accumulateProgram);
    gl.uniform2f(accumulate('u_xRange'), xRange.min, xRange.max);
    gl.uniform2f(accumulate('u_yRange'), yRange.min, yRange.max);
    gl.uniform2f(accumulate('u_size'), width, height);
    gl.uniform1i(accumulate('u_mask'), 0);
    gl.uniform1i(accumulate('u_maskWidth'), maskWidth);
    gl.uniform1f(accumulate('u_colorMixAmount'), theme.colorMixAmount ?? 0);
    const [red, green, blue] = theme.colorMixColor ?? [255, 255, 255];
    gl.uniform3f(accumulate('u_colorMixColor'), red / 255, green / 255, blue / 255);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, mask);
    gl.bindVertexArray(vertexArray);
    gl.drawArrays(gl.POINTS, firstRow, rowCount);
  }

  /** Colors one plot by its sums. The caller binds the target. Leaves blending as `drawPoints` needs it. */
  tone({ deviceRect, fullCount }: DensityPlot, { opacity, pixelRatio, theme }: DensityOptions): void {
    const { gl } = this;
    const [width, height] = sumSize(deviceRect, pixelRatio);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const tone = (name: string) => this.uniform(this.toneProgram, name);
    gl.useProgram(this.toneProgram);
    this.textures.forEach((texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    });
    gl.uniform1i(tone('u_colorSum'), 0);
    gl.uniform1i(tone('u_selectedSum'), 1);
    gl.uniform2f(tone('u_size'), width, height);
    gl.uniform1f(tone('u_fullCount'), fullCount);
    gl.uniform1f(tone('u_opacity'), opacity);
    gl.uniform4f(tone('u_selectedColor'), ...theme.selectedOverlayColor);
    gl.bindVertexArray(this.emptyVertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    const { gl } = this;
    for (const texture of this.textures) gl.deleteTexture(texture);
    gl.deleteFramebuffer(this.framebuffer);
    gl.deleteVertexArray(this.emptyVertexArray);
    gl.deleteProgram(this.accumulateProgram);
    gl.deleteProgram(this.toneProgram);
  }

  private ensureSize(width: number, height: number): void {
    if (width <= this.width && height <= this.height) return;
    const { gl } = this;
    this.width = Math.max(width, this.width);
    this.height = Math.max(height, this.height);
    for (const texture of this.textures) gl.deleteTexture(texture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    this.textures = this.formats.map((format, index) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, this.width, this.height);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, texture, 0);
      return texture;
    });
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  }

  private uniform(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    const key = `${program === this.toneProgram ? 'tone' : 'accumulate'}/${name}`;
    let location = this.uniforms.get(key);
    if (location === undefined) {
      location = this.gl.getUniformLocation(program, name);
      this.uniforms.set(key, location);
    }
    return location;
  }
}
