import {
  PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
} from './buffers.js';
import {
  createParallelDensityBinLayout,
  PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA,
  PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION,
  PARALLEL_DENSITY_BASE_ALPHA,
  PARALLEL_DENSITY_MISSING_BIN_DISPLAY_LIMIT,
  PARALLEL_DENSITY_PRESELECTED_ALPHA,
  PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA,
  PARALLEL_DENSITY_SELECTED_ALPHA,
  PARALLEL_DENSITY_VALUE_STEPS,
  type ParallelDensityBinLayout,
} from './density.js';

const glsl = (value: number) => value.toFixed(8);

// One point per record and pair, accumulated with additive float blending.
const AGGREGATE_VERTEX_SHADER = `#version 300 es
uniform highp sampler2D u_left;
uniform highp sampler2D u_right;
uniform sampler2D u_style;
uniform sampler2D u_selected;
uniform sampler2D u_preselected;
uniform int u_width;
uniform int u_resolution;
uniform ivec2 u_tile;
uniform vec2 u_target;
uniform bool u_selection;
out vec4 v_value;
out vec4 v_style;

int axisBin(float y) {
  if (y < ${glsl(PARALLEL_DENSITY_MISSING_BIN_DISPLAY_LIMIT)}) return 0;
  if (y < ${glsl(PARALLEL_AXIS_MIN_DISPLAY_VALUE)}) return 1;
  if (y > ${glsl(PARALLEL_AXIS_MAX_DISPLAY_VALUE)}) return u_resolution + 2;
  float projected = (y - ${glsl(PARALLEL_AXIS_MIN_DISPLAY_VALUE)}) /
    ${glsl(PARALLEL_AXIS_MAX_DISPLAY_VALUE - PARALLEL_AXIS_MIN_DISPLAY_VALUE)};
  // Round to the 16-bit steps WebGPU stores, so values on a bin boundary, such
  // as evenly spaced categories, land in the same bin. The slack above 0.5
  // absorbs the float32 display round trip.
  projected = floor(projected * ${glsl(PARALLEL_DENSITY_VALUE_STEPS)} + 0.51) / ${glsl(PARALLEL_DENSITY_VALUE_STEPS)};
  return 2 + clamp(int(floor(projected * float(u_resolution))), 0, u_resolution - 1);
}

// 4 bits per channel like packParallelDensityStyle, alpha in 1/127 steps.
vec4 densityStyle(vec4 style) {
  uvec4 nibbles = uvec4(style * 255.0 + 0.5) * 15u / 255u;
  return vec4(vec3(nibbles.rgb) / 15.0, float(max(nibbles.a, 1u) * 127u / 15u) / 127.0);
}

void main() {
  ivec2 pixel = ivec2(gl_VertexID % u_width, gl_VertexID / u_width);
  vec4 style = texelFetch(u_style, pixel, 0);
  float selected = 0.0;
  float preselected = 0.0;
  bool counted = style.a > 0.0;
  if (u_selection) {
    selected = texelFetch(u_selected, pixel, 0).r > 0.5 ? 1.0 : 0.0;
    preselected = texelFetch(u_preselected, pixel, 0).r > 0.5 ? 1.0 : 0.0;
    counted = selected + preselected > 0.0;
  }
  gl_PointSize = 1.0;
  if (!counted) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    v_value = vec4(0.0);
    v_style = vec4(0.0);
    return;
  }
  ivec2 bin = u_tile + ivec2(axisBin(texelFetch(u_left, pixel, 0).r), axisBin(texelFetch(u_right, pixel, 0).r));
  gl_Position = vec4((vec2(bin) + 0.5) / u_target * 2.0 - 1.0, 0.0, 1.0);
  v_value = u_selection ? vec4(selected, preselected, 0.0, 0.0) : vec4(1.0, 0.0, 0.0, 0.0);
  v_style = densityStyle(style);
}
`;

const AGGREGATE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec4 v_value;
in vec4 v_style;
layout(location = 0) out vec4 outValue;
layout(location = 1) out vec4 outStyle;
void main() {
  outValue = v_value;
  outStyle = v_style;
}
`;

// One line per bin pair; the opacity follows the WebGPU density shader.
const BIN_VERTEX_SHADER = `#version 300 es
uniform highp sampler2D u_counts;
uniform highp sampler2D u_styleSums;
uniform highp sampler2D u_marked;
uniform int u_resolution;
uniform int u_tileColumns;
uniform int u_mode;
uniform float u_axisSpan;
uniform bool u_styled;
uniform bool u_selectionActive;
uniform float u_opacityScale;
uniform vec4 u_color;
out vec4 v_color;

float displayY(int bin) {
  if (bin == 0) return ${glsl(PARALLEL_MISSING_AXIS_DISPLAY_VALUE)};
  if (bin == 1) return ${glsl(PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE)};
  if (bin == u_resolution + 2) return ${glsl(PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE)};
  return ${glsl(PARALLEL_AXIS_MIN_DISPLAY_VALUE)} + ((float(bin - 2) + 0.5) / float(u_resolution)) *
    ${glsl(PARALLEL_AXIS_MAX_DISPLAY_VALUE - PARALLEL_AXIS_MIN_DISPLAY_VALUE)};
}

void main() {
  int logical = u_resolution + 3;
  int binsPerPair = logical * logical;
  int instance = gl_VertexID >> 1;
  int pair = instance / binsPerPair;
  int cell = instance - pair * binsPerPair;
  int startBin = cell / logical;
  int endBin = cell - startBin * logical;
  ivec2 texel = ivec2((pair % u_tileColumns) * logical + startBin, (pair / u_tileColumns) * logical + endBin);
  float background = texelFetch(u_counts, texel, 0).r;
  vec2 marked = texelFetch(u_marked, texel, 0).rg;
  vec4 color = u_color;
  float count = background;
  if (u_mode == 1) {
    count = marked.g;
  } else if (u_mode == 2) {
    count = marked.r;
  } else if (u_styled && background > 0.0) {
    if (u_selectionActive) count = background - min(background, marked.r);
    color = texelFetch(u_styleSums, texel, 0) / background;
  }
  if (count < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    v_color = vec4(0.0);
    return;
  }
  float baseAlpha = u_mode == 0 ? ${glsl(PARALLEL_DENSITY_BASE_ALPHA)} :
    u_mode == 1 ? ${glsl(PARALLEL_DENSITY_PRESELECTED_ALPHA)} : ${glsl(PARALLEL_DENSITY_SELECTED_ALPHA)};
  float alpha = 1.0 - pow(max(0.0001, 1.0 - clamp(baseAlpha * color.a * u_opacityScale, 0.0, 0.98)), count);
  if (u_selectionActive && u_mode != 2) {
    alpha *= u_mode == 1 ? ${glsl(PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA)} : ${glsl(PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA)};
    if (u_mode == 0) {
      float luminance = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
      color.rgb = mix(color.rgb, vec3(luminance), ${glsl(PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION)});
    }
  }
  int side = gl_VertexID & 1;
  float x = float(pair + side);
  float y = displayY(side == 0 ? startBin : endBin);
  gl_Position = vec4(2.0 * x / max(1.0, u_axisSpan) - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
  v_color = vec4(color.rgb, alpha);
}
`;

const BIN_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 outColor;
void main() {
  if (v_color.a <= 0.00001) discard;
  outColor = v_color;
}
`;

const UNIT = { style: 1, left: 2, right: 3, selected: 4, preselected: 5, counts: 6, styleSums: 7, marked: 8 } as const;

export interface ParallelWebgl2DensityInputs {
  columns: (axisIndex: number) => WebGLTexture;
  preselected: WebGLTexture;
  recordCount: number;
  selected: WebGLTexture;
  /** Whether any selected or preselected row needs counting. */
  selectionVisible: boolean;
  style: WebGLTexture;
  /** Whether records carry their own colors; otherwise only counts are kept. */
  styled: boolean;
}

export interface ParallelWebgl2DensityDrawOptions {
  axisSpan: number;
  color: readonly number[];
  mode: 0 | 1 | 2;
  opacityScale: number;
  selectionActive: boolean;
  /** Same value as in the aggregation the bins hold. */
  styled: boolean;
}

/**
 * Pairwise screen-bin counts in float textures. Background counts and style
 * sums only change with data or axis viewports; selected and preselected
 * counts change with the selection. Both re-aggregate only invalidated pairs.
 */
export class ParallelWebgl2DensityLayer {
  readonly layout: ParallelDensityBinLayout;
  lastAggregationMs = 0;
  lastAggregationPairCount = 0;
  aggregated = false;

  private readonly baseDirty = new Set<number>();
  private readonly markedDirty = new Set<number>();
  private readonly textures: WebGLTexture[] = [];
  private readonly framebuffers: WebGLFramebuffer[] = [];
  private readonly programs: WebGLProgram[] = [];
  private readonly counts: WebGLTexture;
  /** Created with the first styled aggregation, so unstyled plots pay no extra memory. */
  private styled: { styleSums: WebGLTexture; framebuffer: WebGLFramebuffer } | null = null;
  private readonly marked: WebGLTexture;
  private readonly baseFramebuffer: WebGLFramebuffer;
  private readonly markedFramebuffer: WebGLFramebuffer;
  private readonly aggregateProgram: WebGLProgram;
  private readonly binProgram: WebGLProgram;
  private readonly aggregateUniforms: Record<'width' | 'resolution' | 'tile' | 'target' | 'selection', WebGLUniformLocation>;
  private readonly binUniforms: Record<'resolution' | 'tileColumns' | 'mode' | 'axisSpan' | 'styled' | 'selectionActive' | 'opacityScale' | 'color', WebGLUniformLocation>;
  private readonly vao: WebGLVertexArrayObject;

  /** Returns a reason instead of a layer when this context cannot aggregate density. */
  static create(
    gl: WebGL2RenderingContext,
    options: { pairCount: number; recordTextureWidth: number; resolution: number },
  ): ParallelWebgl2DensityLayer | string {
    if (gl.getExtension('EXT_color_buffer_float') === null) return 'EXT_color_buffer_float is unavailable.';
    if (gl.getExtension('EXT_float_blend') === null) return 'EXT_float_blend is unavailable.';
    const layout = createParallelDensityBinLayout(
      options.pairCount, options.resolution, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)),
    );
    if (layout === null) return 'The density bins exceed MAX_TEXTURE_SIZE.';
    try {
      return new ParallelWebgl2DensityLayer(gl, layout, options);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    layout: ParallelDensityBinLayout,
    private readonly options: { pairCount: number; recordTextureWidth: number; resolution: number },
  ) {
    this.layout = layout;
    try {
      this.counts = this.createTexture(gl.R32F);
      this.marked = this.createTexture(gl.RG32F);
      this.baseFramebuffer = this.createFramebuffer([this.counts]);
      this.markedFramebuffer = this.createFramebuffer([this.marked]);
      this.aggregateProgram = this.createProgram(AGGREGATE_VERTEX_SHADER, AGGREGATE_FRAGMENT_SHADER);
      this.binProgram = this.createProgram(BIN_VERTEX_SHADER, BIN_FRAGMENT_SHADER);
      const vao = gl.createVertexArray();
      if (!vao) throw new Error('WebGL2 could not allocate a parallel density vertex array.');
      this.vao = vao;
    } catch (error) {
      this.dispose();
      throw error;
    }
    const uniform = (program: WebGLProgram, name: string) => {
      const location = gl.getUniformLocation(program, 'u_' + name);
      if (location === null) throw new Error('Missing parallel density uniform ' + name);
      return location;
    };
    const aggregate = (name: string) => uniform(this.aggregateProgram, name);
    const bins = (name: string) => uniform(this.binProgram, name);
    gl.useProgram(this.aggregateProgram);
    for (const name of ['style', 'left', 'right', 'selected', 'preselected'] as const) gl.uniform1i(aggregate(name), UNIT[name]);
    this.aggregateUniforms = {
      width: aggregate('width'), resolution: aggregate('resolution'), tile: aggregate('tile'),
      target: aggregate('target'), selection: aggregate('selection'),
    };
    gl.useProgram(this.binProgram);
    for (const name of ['counts', 'styleSums', 'marked'] as const) gl.uniform1i(bins(name), UNIT[name]);
    this.binUniforms = {
      resolution: bins('resolution'), tileColumns: bins('tileColumns'), mode: bins('mode'),
      axisSpan: bins('axisSpan'), styled: bins('styled'), selectionActive: bins('selectionActive'),
      opacityScale: bins('opacityScale'), color: bins('color'),
    };
    gl.useProgram(null);
    this.invalidate();
  }

  private ensureStyled() {
    if (this.styled === null) {
      const styleSums = this.createTexture(this.gl.RGBA32F);
      this.styled = { styleSums, framebuffer: this.createFramebuffer([this.counts, styleSums]) };
    }
    return this.styled;
  }

  private createTexture(format: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new Error('WebGL2 could not allocate a parallel density texture.');
    this.textures.push(texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, this.layout.width, this.layout.height);
    return texture;
  }

  private createFramebuffer(attachments: WebGLTexture[]): WebGLFramebuffer {
    const gl = this.gl;
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new Error('WebGL2 could not allocate a parallel density framebuffer.');
    this.framebuffers.push(framebuffer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    attachments.forEach((texture, index) => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, texture, 0);
    });
    gl.drawBuffers(attachments.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('The parallel density framebuffer is incomplete.');
    return framebuffer;
  }

  private createProgram(vertexSource: string, fragmentSource: string): WebGLProgram {
    const gl = this.gl;
    const program = gl.createProgram();
    if (!program) throw new Error('WebGL2 could not allocate a parallel density program.');
    this.programs.push(program);
    const shaders = ([[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const).map(([type, source]) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('WebGL2 could not allocate a parallel density shader.');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const info = gl.getShaderInfoLog(shader) ?? 'unknown compile error';
        gl.deleteShader(shader);
        throw new Error(`Parallel density shader failed to compile: ${info}`);
      }
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    for (const shader of shaders) gl.deleteShader(shader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Parallel density program failed to link: ${gl.getProgramInfoLog(program) ?? 'unknown link error'}`);
    }
    return program;
  }

  /** Marks pairs for re-aggregation; omit `pairs` for all of them. */
  invalidate(pairs?: Iterable<number>, layers: { base: boolean; marked: boolean } = { base: true, marked: true }) {
    const all = pairs ?? Array.from({ length: this.options.pairCount }, (_, pair) => pair);
    for (const pair of all) {
      if (pair < 0 || pair >= this.options.pairCount) continue;
      if (layers.base) this.baseDirty.add(pair);
      if (layers.marked) this.markedDirty.add(pair);
    }
  }

  /** Brings invalidated pairs up to date. Returns the number of aggregated pairs. */
  aggregate(inputs: ParallelWebgl2DensityInputs): number {
    if (this.baseDirty.size === 0 && this.markedDirty.size === 0) return 0;
    const gl = this.gl;
    const started = performance.now();
    const { logicalResolution: size, tileColumns, width, height } = this.layout;
    const u = this.aggregateUniforms;
    const baseFramebuffer = inputs.styled ? this.ensureStyled().framebuffer : this.baseFramebuffer;
    gl.useProgram(this.aggregateProgram);
    gl.bindVertexArray(this.vao);
    gl.uniform1i(u.width, this.options.recordTextureWidth);
    gl.uniform1i(u.resolution, this.options.resolution);
    gl.uniform2f(u.target, width, height);
    const bind = (unit: number, texture: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    };
    bind(UNIT.style, inputs.style);
    bind(UNIT.selected, inputs.selected);
    bind(UNIT.preselected, inputs.preselected);
    gl.viewport(0, 0, width, height);
    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.clearColor(0, 0, 0, 0);
    const pairs = new Set([...this.baseDirty, ...this.markedDirty]);
    for (const [framebuffer, dirty, selection] of [
      [baseFramebuffer, this.baseDirty, false],
      [this.markedFramebuffer, this.markedDirty, true],
    ] as const) {
      if (dirty.size === 0) continue;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.uniform1i(u.selection, selection ? 1 : 0);
      for (const pair of dirty) {
        const x = (pair % tileColumns) * size;
        const y = Math.floor(pair / tileColumns) * size;
        gl.scissor(x, y, size, size);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (inputs.recordCount === 0 || (selection && !inputs.selectionVisible)) continue;
        gl.uniform2i(u.tile, x, y);
        bind(UNIT.left, inputs.columns(pair));
        bind(UNIT.right, inputs.columns(pair + 1));
        gl.drawArrays(gl.POINTS, 0, inputs.recordCount);
      }
      dirty.clear();
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    this.aggregated = true;
    this.lastAggregationMs = performance.now() - started;
    this.lastAggregationPairCount = pairs.size;
    return pairs.size;
  }

  /** Draws background (0), preselected (1) or selected (2) bin segments to the bound framebuffer. */
  draw(options: ParallelWebgl2DensityDrawOptions): number {
    if (this.layout.binCount === 0) return 0;
    const gl = this.gl;
    const u = this.binUniforms;
    gl.useProgram(this.binProgram);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0 + UNIT.counts);
    gl.bindTexture(gl.TEXTURE_2D, this.counts);
    gl.activeTexture(gl.TEXTURE0 + UNIT.styleSums);
    gl.bindTexture(gl.TEXTURE_2D, this.styled?.styleSums ?? this.counts);
    gl.activeTexture(gl.TEXTURE0 + UNIT.marked);
    gl.bindTexture(gl.TEXTURE_2D, this.marked);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.resolution, this.options.resolution);
    gl.uniform1i(u.tileColumns, this.layout.tileColumns);
    gl.uniform1i(u.mode, options.mode);
    gl.uniform1f(u.axisSpan, options.axisSpan);
    gl.uniform1i(u.styled, options.styled ? 1 : 0);
    gl.uniform1i(u.selectionActive, options.selectionActive ? 1 : 0);
    gl.uniform1f(u.opacityScale, options.opacityScale);
    gl.uniform4f(u.color, options.color[0]!, options.color[1]!, options.color[2]!, options.color[3]!);
    gl.drawArrays(gl.LINES, 0, this.layout.binCount * 2);
    return 1;
  }

  dispose() {
    const gl = this.gl;
    for (const framebuffer of this.framebuffers) gl.deleteFramebuffer(framebuffer);
    for (const texture of this.textures) gl.deleteTexture(texture);
    for (const program of this.programs) gl.deleteProgram(program);
    if (this.vao) gl.deleteVertexArray(this.vao);
    this.framebuffers.length = 0;
    this.textures.length = 0;
    this.programs.length = 0;
  }
}
