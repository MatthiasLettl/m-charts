import {
  SCATTER_DENSITY_MAX_LONE, SCATTER_DENSITY_MAX_LONE_REACH, SCATTER_DENSITY_MIN_ALPHA,
  SCATTER_DENSITY_MIN_SELECTED_ALPHA,
} from '../densityOverview.js';
import type { FastScatterPlotRect } from '../transforms.js';
import type { FastScatterRange, FastScatterTheme } from '../types.js';
import { SCATTER_MASK_GLSL, toGlRect, type ScatterWebglPoints } from './pointLayer.js';
import { createProgram } from './programs.js';

const glsl = (value: number) => value.toFixed(8);

// One texel per point, added up with float blending.
const ACCUMULATE_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in float a_x;
layout(location = 1) in float a_y;
layout(location = 2) in vec4 a_color;
uniform vec2 u_xRange;
uniform vec2 u_yRange;
uniform vec2 u_size;
uniform vec4 u_tint;
uniform float u_colorMixAmount;
uniform vec3 u_colorMixColor;
uniform bool u_hasSelected;
flat out vec4 v_color;
flat out float v_selected;
${SCATTER_MASK_GLSL}
void main() {
  vec2 span = max(vec2(u_xRange.y - u_xRange.x, u_yRange.y - u_yRange.x), vec2(0.000000001));
  vec2 position = (vec2(a_x, a_y) - vec2(u_xRange.x, u_yRange.x)) / span;
  bool inside = position.x >= 0.0 && position.x <= 1.0 && position.y >= 0.0 && position.y <= 1.0;
  bool hidden = u_hasActive && !isMarked(u_active, gl_VertexID);
  // Keep points on the upper bounds inside the last texel.
  vec2 clip = (min(position * u_size, u_size - 0.5) / u_size) * 2.0 - 1.0;
  gl_PointSize = 1.0;
  gl_Position = inside && !hidden ? vec4(clip, 0.0, 1.0) : vec4(2.0, 2.0, 0.0, 1.0);
  vec4 color = a_color * u_tint;
  v_color = vec4(mix(color.rgb, u_colorMixColor, clamp(u_colorMixAmount, 0.0, 1.0)), color.a);
  v_selected = u_hasSelected && isMarked(u_selected, gl_VertexID) ? 1.0 : 0.0;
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

// One mark per sum, of which only those of lone points are inside the view.
const LONE_VERTEX_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_colorSum;
uniform highp sampler2D u_selectedSum;
uniform ivec2 u_size;
uniform int u_reach;
// Bottom left corner and size of the plot in the target.
uniform vec4 u_plot;
uniform float u_radius;
uniform float u_opacity;
uniform vec4 u_selectedColor;
flat out vec4 v_color;
flat out vec2 v_center;
void main() {
  gl_PointSize = 1.0;
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  ivec2 texel = ivec2(gl_VertexID % u_size.x, gl_VertexID / u_size.x);
  vec4 sum = texelFetch(u_colorSum, texel, 0);
  if (sum.a <= 0.0) return;
  float count = 0.0;
  ivec2 first = max(texel - u_reach, 0);
  ivec2 last = min(texel + u_reach, u_size - 1);
  for (int y = first.y; y <= last.y && count < ${glsl(SCATTER_DENSITY_MAX_LONE)}; y++) {
    for (int x = first.x; x <= last.x; x++) count += texelFetch(u_colorSum, ivec2(x, y), 0).a;
  }
  float share = clamp((${glsl(SCATTER_DENSITY_MAX_LONE)} - count) / ${glsl(SCATTER_DENSITY_MAX_LONE - 1)}, 0.0, 1.0);
  if (share <= 0.0) return;
  v_color = texelFetch(u_selectedSum, texel, 0).r > 0.0
    ? u_selectedColor : vec4(sum.rgb / sum.a, clamp(sum.a * u_opacity, 0.0, 1.0));
  v_color.a *= share;
  vec2 center = (vec2(texel) + 0.5) / vec2(u_size);
  v_center = u_plot.xy + center * u_plot.zw;
  gl_PointSize = u_radius * 2.0 + 2.0;
  gl_Position = vec4(center * 2.0 - 1.0, 0.0, 1.0);
}
`;

const LONE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform float u_radius;
flat in vec4 v_color;
flat in vec2 v_center;
out vec4 outColor;
void main() {
  if (distance(gl_FragCoord.xy, v_center) > u_radius) discard;
  outColor = v_color;
}
`;

export interface DensityPlot {
  readonly deviceRect: FastScatterPlotRect;
  readonly fullCount: number;
  readonly xRange: FastScatterRange;
  readonly yKey: string;
  readonly yRange: FastScatterRange;
}

/** One sum per CSS pixel. */
function sumSize(rect: FastScatterPlotRect, pixelRatio: number): [number, number] {
  return [
    Math.max(1, Math.round(rect.widthCssPx / pixelRatio)),
    Math.max(1, Math.round(rect.heightCssPx / pixelRatio)),
  ];
}

export interface DensityOptions {
  readonly opacity: number;
  readonly pixelRatio: number;
  readonly points: ScatterWebglPoints;
  readonly theme: FastScatterTheme;
}

/** Adds up every point per CSS pixel, then colors the pixels by their sums. */
export class ScatterWebglDensityLayer {
  private readonly accumulateProgram: WebGLProgram;
  private readonly loneProgram: WebGLProgram;
  private readonly emptyVertexArray: WebGLVertexArrayObject;
  private readonly framebuffer: WebGLFramebuffer;
  private height = 0;
  private textures: readonly WebGLTexture[] = [];
  private readonly toneProgram: WebGLProgram;
  private readonly uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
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
    this.loneProgram = createProgram(gl, LONE_VERTEX_SHADER, LONE_FRAGMENT_SHADER).program;
    this.framebuffer = gl.createFramebuffer();
    this.emptyVertexArray = gl.createVertexArray();
  }

  /** Adds rows of one plot to the sums. `isFirst` starts new sums. */
  accumulate(
    { deviceRect, xRange, yKey, yRange }: DensityPlot,
    { pixelRatio, points, theme }: DensityOptions,
    { firstRow, isFirst, rowCount }: { readonly firstRow: number; readonly isFirst: boolean; readonly rowCount: number },
  ): void {
    const { gl } = this;
    const [width, height] = sumSize(deviceRect, pixelRatio);
    this.ensureSize(width, height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.scissor(0, 0, width, height);
    if (isFirst) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const accumulate = (name: string) => this.uniform(this.accumulateProgram, name);
    gl.useProgram(this.accumulateProgram);
    const { hasActive, hasSelected, xOrigin, yOrigin } = points.bindRows(yKey);
    gl.uniform2f(accumulate('u_xRange'), xRange.min - xOrigin, xRange.max - xOrigin);
    gl.uniform2f(accumulate('u_yRange'), yRange.min - yOrigin, yRange.max - yOrigin);
    gl.uniform2f(accumulate('u_size'), width, height);
    gl.uniform1i(accumulate('u_active'), 0);
    gl.uniform1i(accumulate('u_selected'), 1);
    gl.uniform1i(accumulate('u_hasActive'), hasActive ? 1 : 0);
    gl.uniform1i(accumulate('u_hasSelected'), hasSelected ? 1 : 0);
    const [r, g, b, a] = theme.defaultPointColor;
    gl.uniform4f(accumulate('u_tint'), ...points.getTint({ defaultColor: [r / 255, g / 255, b / 255, a / 255] }));
    gl.uniform1f(accumulate('u_colorMixAmount'), theme.colorMixAmount ?? 0);
    const [red, green, blue] = theme.colorMixColor ?? [255, 255, 255];
    gl.uniform3f(accumulate('u_colorMixColor'), red / 255, green / 255, blue / 255);
    gl.drawArrays(gl.POINTS, firstRow, rowCount);
  }

  /** Colors one plot by its sums, and draws lone points with `radius` pixels. The caller binds the target. Leaves blending as `drawPoints` needs it. */
  tone(
    { deviceRect, fullCount }: DensityPlot, { opacity, pixelRatio, theme }: DensityOptions,
    { radius, targetHeight }: { readonly radius: number; readonly targetHeight: number },
  ): void {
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

    const lone = (name: string) => this.uniform(this.loneProgram, name);
    const rect = toGlRect(deviceRect, targetHeight);
    gl.useProgram(this.loneProgram);
    gl.uniform1i(lone('u_colorSum'), 0);
    gl.uniform1i(lone('u_selectedSum'), 1);
    gl.uniform2i(lone('u_size'), width, height);
    gl.uniform4f(lone('u_plot'), rect.x, rect.y, rect.width, rect.height);
    gl.uniform1i(lone('u_reach'), Math.min(SCATTER_DENSITY_MAX_LONE_REACH, Math.ceil(radius / pixelRatio)));
    gl.uniform1f(lone('u_radius'), radius);
    gl.uniform1f(lone('u_opacity'), opacity);
    gl.uniform4f(lone('u_selectedColor'), ...theme.selectedOverlayColor);
    gl.drawArrays(gl.POINTS, 0, width * height);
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
    gl.deleteProgram(this.loneProgram);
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
    let locations = this.uniforms.get(program);
    if (locations === undefined) this.uniforms.set(program, locations = new Map());
    let location = locations.get(name);
    if (location === undefined) locations.set(name, location = this.gl.getUniformLocation(program, name));
    return location;
  }
}
