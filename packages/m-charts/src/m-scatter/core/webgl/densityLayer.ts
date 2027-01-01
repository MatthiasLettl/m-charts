import {
  getScatterDensityBlockSize, SCATTER_DENSITY_MIN_ALPHA, SCATTER_DENSITY_MIN_BLOCK_SIZE, SCATTER_DENSITY_MIN_SELECTED_ALPHA,
} from '../densityOverview.js';
import { DENSITY_BORDER, getDensityTableSize, type DensityCells, type DensityCounts } from '../densityCounts.js';
import type { FastScatterPlotRect } from '../transforms.js';
import type { FastScatterRange, FastScatterTheme } from '../types.js';
import { SCATTER_COLOR_GLSL, SCATTER_MASK_GLSL, toGlRect, type ScatterWebglPoints } from './pointLayer.js';
import { createProgram } from './programs.js';

const glsl = (value: number) => value.toFixed(8);

// One texel per point, added up with float blending.
const ACCUMULATE_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in float a_x;
layout(location = 1) in float a_y;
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
${SCATTER_COLOR_GLSL}
void main() {
  vec2 span = max(vec2(u_xRange.y - u_xRange.x, u_yRange.y - u_yRange.x), vec2(1e-9));
  vec2 position = (vec2(a_x, a_y) - vec2(u_xRange.x, u_yRange.x)) / span;
  bool inside = position.x >= 0.0 && position.x <= 1.0 && position.y >= 0.0 && position.y <= 1.0;
  bool hidden = u_hasActive && !isMarked(u_active, gl_VertexID);
  // The middle of the texel, as a point on an edge could end up in either one. Those on the upper bounds are in the last one.
  vec2 clip = (min(floor(position * u_size), u_size - 1.0) + 0.5) / u_size * 2.0 - 1.0;
  gl_PointSize = 1.0;
  gl_Position = inside && !hidden ? vec4(clip, 0.0, 1.0) : vec4(2.0, 2.0, 0.0, 1.0);
  vec4 color = readColor(gl_VertexID) * u_tint;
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

// Adds what the processor has counted, one pixel per texel.
const LOAD_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform highp usampler2D u_counts;
uniform ivec2 u_size;
uniform bool u_isSelected;
// Zero for counts of rows that all have the same color.
uniform float u_unit;
uniform vec4 u_color;
uniform vec4 u_tint;
uniform vec4 u_colorMix;
// Half floats end soon after this.
uniform float u_limit;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outSelected;

vec4 readCounts(ivec2 texel) {
  return vec4(texelFetch(u_counts, texel + ${DENSITY_BORDER}, 0));
}

void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  // Values on the upper bounds belong to the last pixel.
  ivec2 beyond = ivec2(equal(texel, u_size - 1));
  vec4 counts = readCounts(texel);
  if (beyond.x == 1) counts += readCounts(texel + ivec2(1, 0));
  if (beyond.y == 1) counts += readCounts(texel + ivec2(0, 1));
  if (beyond.x * beyond.y == 1) counts += readCounts(texel + 1);
  outColor = vec4(0.0);
  outSelected = vec4(0.0);
  if (u_isSelected) {
    outSelected = vec4(min(counts.r, u_limit));
    return;
  }
  vec4 sum = u_unit > 0.0 ? counts * u_unit : vec4(u_color.rgb * u_color.a, u_color.a) * counts.r;
  sum = vec4(mix(sum.rgb * u_tint.rgb, u_colorMix.rgb * sum.a, u_colorMix.a), sum.a) * u_tint.a;
  outColor = sum * min(1.0, u_limit / max(sum.a, 1e-9));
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

// Points per block of sums.
const BLOCK_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_colorSum;
uniform ivec2 u_size;
uniform int u_blockSize;
out vec4 outColor;
void main() {
  ivec2 first = ivec2(gl_FragCoord.xy) * u_blockSize;
  ivec2 end = min(first + u_blockSize, u_size);
  float count = 0.0;
  for (int y = first.y; y < end.y; y++) {
    for (int x = first.x; x < end.x; x++) count += texelFetch(u_colorSum, ivec2(x, y), 0).a;
  }
  // Half floats end soon after this.
  outColor = vec4(min(count, 60000.0));
}
`;

// One mark per sum, of which only those with few neighbors are inside the view. Same formula as the WebGPU density layer.
const GLYPH_VERTEX_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_colorSum;
uniform highp sampler2D u_selectedSum;
uniform highp sampler2D u_blocks;
uniform ivec2 u_size;
uniform int u_blockSize;
// Bottom left corner and size of the plot in the target.
uniform vec4 u_plot;
uniform float u_pixelRatio;
uniform float u_radius;
uniform float u_opacity;
uniform vec4 u_selectedColor;
flat out vec4 v_color;
flat out vec3 v_mark;

// Without the points of this sum itself.
float readBlock(ivec2 block, ivec2 own, float count) {
  if (any(lessThan(block, ivec2(0))) || any(greaterThan(block, (u_size - 1) / u_blockSize))) return 0.0;
  return texelFetch(u_blocks, block, 0).r - (block == own ? count : 0.0);
}

void main() {
  gl_PointSize = 1.0;
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  ivec2 texel = ivec2(gl_VertexID % u_size.x, gl_VertexID / u_size.x);
  vec4 sum = texelFetch(u_colorSum, texel, 0);
  if (sum.a <= 0.0) return;
  // Of a glyph, in CSS pixels.
  float area = ${glsl(Math.PI)} * u_radius * u_radius / (u_pixelRatio * u_pixelRatio);
  // The four nearest blocks, the closer ones count more.
  vec2 place = (vec2(texel) + 0.5) / float(u_blockSize) - 0.5;
  ivec2 block = ivec2(floor(place));
  vec2 share = place - vec2(block);
  ivec2 own = texel / u_blockSize;
  float neighbors = 4.0 * mix(
    mix(readBlock(block, own, sum.a), readBlock(block + ivec2(1, 0), own, sum.a), share.x),
    mix(readBlock(block + ivec2(0, 1), own, sum.a), readBlock(block + 1, own, sum.a), share.x), share.y);
  area *= sum.a / (sum.a + max(neighbors, 0.0));
  if (area <= ${glsl(SCATTER_DENSITY_MIN_ALPHA)}) return;
  v_color = texelFetch(u_selectedSum, texel, 0).r > 0.0
    ? u_selectedColor : vec4(sum.rgb / sum.a, clamp(sum.a * u_opacity, 0.0, 1.0));
  // A mark of one pixel fades into the density.
  v_color.a *= min(1.0, (area - ${glsl(SCATTER_DENSITY_MIN_ALPHA)}) / ${glsl(1 - SCATTER_DENSITY_MIN_ALPHA)});
  vec2 center = (vec2(texel) + 0.5) / vec2(u_size);
  v_mark = vec3(u_plot.xy + center * u_plot.zw, sqrt(max(1.0, area) / ${glsl(Math.PI)}) * u_pixelRatio);
  gl_PointSize = v_mark.z * 2.0 + 3.0;
  gl_Position = vec4(center * 2.0 - 1.0, 0.0, 1.0);
}
`;

const GLYPH_FRAGMENT_SHADER = `#version 300 es
precision highp float;
flat in vec4 v_color;
flat in vec3 v_mark;
out vec4 outColor;
void main() {
  float cover = clamp(v_mark.z + 0.5 - distance(gl_FragCoord.xy, v_mark.xy), 0.0, 1.0);
  if (cover <= 0.0) discard;
  outColor = vec4(v_color.rgb, v_color.a * cover);
}
`;

export interface DensityPlot {
  readonly deviceRect: FastScatterPlotRect;
  readonly fullCount: number;
  readonly xRange: FastScatterRange;
  readonly plotId: string;
  readonly yRange: FastScatterRange;
}

/** One sum per CSS pixel. */
function sumSize(rect: FastScatterPlotRect, pixelRatio: number): [number, number] {
  return [
    Math.max(1, Math.round(rect.widthCssPx / pixelRatio)),
    Math.max(1, Math.round(rect.heightCssPx / pixelRatio)),
  ];
}

type Color = readonly [number, number, number, number];

export interface DensityOptions {
  readonly opacity: number;
  readonly pixelRatio: number;
  readonly points: ScatterWebglPoints;
  readonly theme: FastScatterTheme;
}

/** What a plot shows. While all parts are the same, so are the sums. */
export type DensityKey = readonly unknown[];

const isSameKey = (left: DensityKey | null, right: DensityKey): boolean =>
  left?.length === right.length && left.every((part, index) => Object.is(part, right[index]));

/** Half floats end at 65504. */
const MAX_HALF_SUM = 60_000;
const MAX_SUM = 3e38;

/** Adds up every point per CSS pixel, then colors the pixels by their sums. */
export class ScatterWebglDensityLayer {
  private readonly accumulateProgram: WebGLProgram;
  private readonly blockFramebuffer: WebGLFramebuffer;
  private readonly blockProgram: WebGLProgram;
  private blocks: WebGLTexture | null = null;
  private readonly glyphProgram: WebGLProgram;
  private readonly emptyVertexArray: WebGLVertexArrayObject;
  private readonly framebuffer: WebGLFramebuffer;
  private height = 0;
  /** What the sums belong to, of the colors and of the selected points. */
  private keys: { readonly colors: DensityKey; readonly selected: DensityKey } | null = null;
  private readonly loadProgram: WebGLProgram;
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
    return new ScatterWebglDensityLayer(gl, precise);
  }

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly isPrecise: boolean,
  ) {
    this.loadProgram = createProgram(gl, TONE_VERTEX_SHADER, LOAD_FRAGMENT_SHADER).program;
    this.accumulateProgram = createProgram(gl, ACCUMULATE_VERTEX_SHADER, ACCUMULATE_FRAGMENT_SHADER).program;
    this.toneProgram = createProgram(gl, TONE_VERTEX_SHADER, TONE_FRAGMENT_SHADER).program;
    this.glyphProgram = createProgram(gl, GLYPH_VERTEX_SHADER, GLYPH_FRAGMENT_SHADER).program;
    this.blockProgram = createProgram(gl, TONE_VERTEX_SHADER, BLOCK_FRAGMENT_SHADER).program;
    this.framebuffer = gl.createFramebuffer();
    this.blockFramebuffer = gl.createFramebuffer();
    this.emptyVertexArray = gl.createVertexArray();
  }

  /** The cells that the processor counts in. */
  getCells({ deviceRect, xRange, yRange }: DensityPlot, { pixelRatio }: Pick<DensityOptions, 'pixelRatio'>): DensityCells {
    const [width, height] = sumSize(deviceRect, pixelRatio);
    return { height, width, xRange, yRange };
  }

  hasColors(key: DensityKey): boolean {
    return isSameKey(this.keys?.colors ?? null, key);
  }

  hasSelected(key: DensityKey): boolean {
    return isSameKey(this.keys?.selected ?? null, key);
  }

  /** Tells what the sums belong to. */
  keep(colors: DensityKey, selected: DensityKey): void {
    this.keys = { colors, selected };
  }

  /** Names the same values in other arrays. */
  renameValues(find: <V>(values: V) => V): void {
    if (this.keys !== null) this.keys = { colors: this.keys.colors?.map(find) ?? null, selected: this.keys.selected?.map(find) ?? null };
  }

  /** Replaces the sums of the colors, or of the selected points, by what the processor has counted. Null stands for no points. */
  load(cells: DensityCells, counts: DensityCounts | null, look: { readonly color: Color; readonly theme: FastScatterTheme; readonly tint: Color } | null): void {
    const { gl, loadProgram } = this;
    const { height, width } = cells;
    this.keys = null;
    this.ensureSize(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.scissor(0, 0, width, height);
    gl.clearBufferfv(gl.COLOR, look === null ? 1 : 0, [0, 0, 0, 0]);
    if (counts === null) return;
    const size = getDensityTableSize(cells);
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    const [internalFormat, format] = counts.channels === 1 ? [gl.R32UI, gl.RED_INTEGER] : [gl.RGBA32UI, gl.RGBA_INTEGER];
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, size.width, size.height, 0, format, gl.UNSIGNED_INT, counts.table);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const load = (name: string) => this.uniform(loadProgram, name);
    gl.useProgram(loadProgram);
    gl.uniform1i(load('u_counts'), 0);
    gl.uniform2i(load('u_size'), width, height);
    gl.uniform1i(load('u_isSelected'), look === null ? 1 : 0);
    gl.uniform1f(load('u_limit'), this.isPrecise ? MAX_SUM : MAX_HALF_SUM);
    if (look !== null) {
      const { color, theme: { colorMixAmount = 0, colorMixColor: [red, green, blue] = [255, 255, 255] }, tint } = look;
      gl.uniform1f(load('u_unit'), counts.channels === 1 ? 0 : counts.unit);
      gl.uniform4f(load('u_color'), ...color);
      gl.uniform4f(load('u_tint'), ...tint);
      gl.uniform4f(load('u_colorMix'), red / 255, green / 255, blue / 255, Math.min(1, Math.max(0, colorMixAmount)));
    }
    gl.bindVertexArray(this.emptyVertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteTexture(texture);
  }

  /** Adds rows of one plot to the sums. `isFirst` starts new sums. */
  accumulate(
    { deviceRect, plotId, xRange, yRange }: DensityPlot,
    { pixelRatio, points, theme }: DensityOptions,
    { firstRow, isFirst, rowCount }: { readonly firstRow: number; readonly isFirst: boolean; readonly rowCount: number },
  ): void {
    const { gl } = this;
    const [width, height] = sumSize(deviceRect, pixelRatio);
    this.keys = null;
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
    const { hasActive, hasSelected, xOrigin, yOrigin } = points.bindRows(plotId, (name) => accumulate(`u_${name}`));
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

  /** Counts the points per block of sums, which `tone` needs. Glyphs have up to `radius` pixels. */
  countBlocks({ deviceRect }: DensityPlot, { pixelRatio }: DensityOptions, radius: number): void {
    const { blockProgram, gl } = this;
    const [width, height] = sumSize(deviceRect, pixelRatio);
    const size = getScatterDensityBlockSize(radius / pixelRatio);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.blockFramebuffer);
    gl.viewport(0, 0, Math.ceil(width / size), Math.ceil(height / size));
    gl.scissor(0, 0, Math.ceil(width / size), Math.ceil(height / size));
    gl.disable(gl.BLEND);
    gl.useProgram(blockProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[0]!);
    gl.uniform1i(this.uniform(blockProgram, 'u_colorSum'), 0);
    gl.uniform2i(this.uniform(blockProgram, 'u_size'), width, height);
    gl.uniform1i(this.uniform(blockProgram, 'u_blockSize'), size);
    gl.bindVertexArray(this.emptyVertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
  }

  /**
   * Colors one plot by its sums, and draws points with few neighbors as glyphs of up to `radius` pixels.
   * The caller binds the target. Leaves blending as `drawPoints` needs it.
   */
  tone(
    { deviceRect, fullCount }: DensityPlot, { opacity, pixelRatio, theme }: DensityOptions,
    { radius, targetHeight }: { readonly radius: number; readonly targetHeight: number },
  ): void {
    const { gl } = this;
    const [width, height] = sumSize(deviceRect, pixelRatio);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const tone = (name: string) => this.uniform(this.toneProgram, name);
    gl.useProgram(this.toneProgram);
    [...this.textures, this.blocks].forEach((texture, unit) => {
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

    const glyph = (name: string) => this.uniform(this.glyphProgram, name);
    const rect = toGlRect(deviceRect, targetHeight);
    gl.useProgram(this.glyphProgram);
    gl.uniform1i(glyph('u_colorSum'), 0);
    gl.uniform1i(glyph('u_selectedSum'), 1);
    gl.uniform2i(glyph('u_size'), width, height);
    gl.uniform4f(glyph('u_plot'), rect.x, rect.y, rect.width, rect.height);
    gl.uniform1i(glyph('u_blocks'), 2);
    gl.uniform1i(glyph('u_blockSize'), getScatterDensityBlockSize(radius / pixelRatio));
    gl.uniform1f(glyph('u_pixelRatio'), pixelRatio);
    gl.uniform1f(glyph('u_radius'), radius);
    gl.uniform1f(glyph('u_opacity'), opacity);
    gl.uniform4f(glyph('u_selectedColor'), ...theme.selectedOverlayColor);
    gl.drawArrays(gl.POINTS, 0, width * height);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    const { gl } = this;
    for (const texture of [...this.textures, this.blocks]) gl.deleteTexture(texture);
    for (const framebuffer of [this.framebuffer, this.blockFramebuffer]) gl.deleteFramebuffer(framebuffer);
    gl.deleteVertexArray(this.emptyVertexArray);
    gl.deleteProgram(this.accumulateProgram);
    gl.deleteProgram(this.loadProgram);
    gl.deleteProgram(this.toneProgram);
    gl.deleteProgram(this.glyphProgram);
    gl.deleteProgram(this.blockProgram);
  }

  private ensureSize(width: number, height: number): void {
    if (width <= this.width && height <= this.height) return;
    const { gl } = this;
    this.width = Math.max(width, this.width);
    this.height = Math.max(height, this.height);
    for (const texture of [...this.textures, this.blocks]) gl.deleteTexture(texture);
    const createTexture = (format: number, columns: number, rows: number, attachment: number) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, columns, rows);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0);
      return texture;
    };
    const formats = this.isPrecise ? [gl.RGBA32F, gl.R32F] : [gl.RGBA16F, gl.R16F];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.blockFramebuffer);
    this.blocks = createTexture(
      formats[1]!, Math.ceil(this.width / SCATTER_DENSITY_MIN_BLOCK_SIZE), Math.ceil(this.height / SCATTER_DENSITY_MIN_BLOCK_SIZE),
      gl.COLOR_ATTACHMENT0,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    this.textures = formats.map((format, index) => createTexture(format, this.width, this.height, gl.COLOR_ATTACHMENT0 + index));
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
