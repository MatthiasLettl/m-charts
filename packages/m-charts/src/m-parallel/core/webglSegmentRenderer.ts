import { webglMaskDimensions } from '../../plot-engine/core/webglMask.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { inspectParallelColumns, projectParallelDisplayColumn, type ParallelInspectionQuery } from './inspection.js';
import {
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
  type ParallelAxisViewports,
  type ParallelBuffers,
} from './buffers.js';

export interface ParallelWebgl2RendererSetupMetrics {
  blendMode: string;
  densityMode: string;
  lineAlpha: number;
  lineOpacityScale: number;
  selectedLineAlpha: number;
  segmentCount: number;
  uploadMs: number;
  vertexCount: number;
}

export interface ParallelWebgl2RendererDrawMetrics {
  drawCallCount: number;
  redrawMs: number;
}

export interface ParallelWebgl2SelectedUpdateMetrics {
  bufferCreationMs: number;
  gpuUploadMs: number;
  maskBuildMs: number;
  maskGpuUploadMs: number;
  selectedLineAlpha: number;
  selectedRecordCount: number;
  selectedSegmentCount: number;
  selectedVertexCount: number;
  updateMs: number;
}

export interface ParallelWebgl2SegmentRendererOptions {
  lineOpacityScale?: number;
  preserveDrawingBuffer?: boolean;
  theme?: ParallelFastTheme;
}

export interface ParallelFastTheme {
  backgroundColor: readonly [number, number, number, number];
  lineColor: readonly [number, number, number, number];
  preselectedColor: readonly [number, number, number, number];
  selectedColor: readonly [number, number, number, number];
}

const VERTEX_SHADER_SOURCE = `#version 300 es
layout(location = 0) in vec2 a_position;
layout(location = 1) in uint a_sourceIndex;
uniform highp sampler2D u_left;
uniform highp sampler2D u_right;

uniform float u_axisSpan;
uniform int u_pair;
uniform int u_width;
uniform bool u_useStyle;
uniform bool u_overlay;
uniform vec4 u_color;
uniform sampler2D u_style;
uniform sampler2D u_mask;

out vec4 v_color;

void main() {
  // A negative pair draws a caller's existing expanded WebGL segment buffer.
  bool expanded = u_pair < 0;
  int row = expanded ? int(a_sourceIndex) : gl_VertexID >> 1;
  ivec2 pixel = ivec2(row % u_width, row / u_width);
  vec4 style = texelFetch(u_style, pixel, 0);
  bool visible = u_overlay ? texelFetch(u_mask, pixel, 0).r > 0.5 : style.a > 0.0;
  if (!visible) {
    gl_Position = vec4(2., 2., 0., 1.);
    v_color = vec4(0.);
    return;
  }
  v_color = u_overlay ? u_color : vec4(u_useStyle ? style.rgb : u_color.rgb, u_color.a * style.a);
  int side = gl_VertexID & 1;
  float x = expanded ? a_position.x : float(u_pair + side);
  float y;
  if (expanded) {
    y = a_position.y < 0.0 ? ${PARALLEL_MISSING_AXIS_DISPLAY_VALUE.toFixed(8)} :
      mix(${PARALLEL_AXIS_MIN_DISPLAY_VALUE.toFixed(8)}, ${PARALLEL_AXIS_MAX_DISPLAY_VALUE.toFixed(8)}, a_position.y);
  } else {
    y = side == 0 ? texelFetch(u_left, pixel, 0).r : texelFetch(u_right, pixel, 0).r;
  }
  gl_Position = vec4(2.0 * x / max(1.0, u_axisSpan) - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 outColor;
void main() { outColor = v_color; }
`;

const DENSITY_MODE = 'adaptive-alpha-source-over';
const BLEND_MODE = 'src-alpha-one-minus-src-alpha';
const BACKGROUND_LINE_ALPHA_BUDGET = 6_000;
const SELECTED_LINE_ALPHA_BUDGET = 38_000;
const MIN_BACKGROUND_LINE_ALPHA = 0.0035;
const MAX_BACKGROUND_LINE_ALPHA = 0.055;
const MIN_SELECTED_LINE_ALPHA = 0.16;
const MAX_SELECTED_LINE_ALPHA = 0.72;
const HOVER_BACKGROUND_OPACITY_MULTIPLIER = 0.67;
const DEFAULT_THEME: ParallelFastTheme = {
  backgroundColor: [1, 1, 1, 1],
  lineColor: [25 / 255, 95 / 255, 170 / 255, 1],
  preselectedColor: [234 / 255, 179 / 255, 8 / 255, 0.7],
  selectedColor: [0.98, 0.72, 0.08, 0.95],
};

export class ParallelWebgl2SegmentRenderer {
  readonly setupMetrics: ParallelWebgl2RendererSetupMetrics;

  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly uniforms: Record<'axisSpan' | 'pair' | 'width' | 'left' | 'right' | 'style' | 'useStyle' | 'mask' | 'overlay' | 'color', WebGLUniformLocation>;
  private readonly width: number;
  private readonly height: number;
  private readonly mask: Uint8Array;
  private readonly selected: WebGLTexture;
  private readonly preselected: WebGLTexture;
  private readonly style: WebGLTexture;
  private readonly expanded: WebGLBuffer[] = [];
  private readonly columns: { data: Float32Array; texture?: WebGLTexture }[] = [];
  private viewports: ParallelAxisViewports = {};
  private version = 0;
  private selectedCount = 0;
  private preselectedCount = 0;
  private selectedLineAlpha = MAX_SELECTED_LINE_ALPHA;
  private hoverFocusActive = false;
  private lineOpacityScale: number;
  private theme: ParallelFastTheme;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private buffers: ParallelBuffers,
    options: ParallelWebgl2SegmentRendererOptions = {},
  ) {
    this.theme = options.theme ?? DEFAULT_THEME;
    this.lineOpacityScale = normalizeLineOpacityScale(options.lineOpacityScale);
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer === true,
    });
    if (!gl) throw new Error('WebGL2 is unavailable in this browser.');
    this.gl = gl;
    const uploadStartedAt = performance.now();
    const mask = webglMaskDimensions(buffers.recordCount, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)));
    this.width = mask.width;
    this.height = mask.height;
    this.mask = new Uint8Array(this.width * this.height);
    this.program = createProgram(gl, VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE);
    const uniform = (name: string) => {
      const location = gl.getUniformLocation(this.program, 'u_' + name);
      if (location === null) throw new Error('Missing parallel WebGL2 uniform ' + name);
      return location;
    };
    this.uniforms = {
      axisSpan: uniform('axisSpan'), pair: uniform('pair'), width: uniform('width'), color: uniform('color'),
      left: uniform('left'), right: uniform('right'),
      style: uniform('style'), mask: uniform('mask'), useStyle: uniform('useStyle'), overlay: uniform('overlay'),
    };
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('WebGL2 could not allocate a parallel vertex array.');
    this.vao = vao;
    this.selected = this.createTexture(gl.R8);
    this.preselected = this.createTexture(gl.R8);
    this.style = this.createTexture(gl.RGBA8);
    this.uploadStyle();

    // Preserve prebuilt input and its original segment routing. Compact inputs
    // share a single float texture per axis across adjacent pairs.
    const segments = buffers.activeMask ? undefined : buffers.webglSegmentBuffers;
    gl.bindVertexArray(vao);
    if (segments?.segmentCount) {
      this.expanded.push(this.uploadBuffer(segments.positions));
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.expanded.push(this.uploadBuffer(segments.sourceIndicesByVertex ??
        expandSegmentSourceIndicesByVertex(segments.sourceIndices)));
      gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);
    } else if (!segments) {
      this.uploadColumns();
    }
    gl.bindVertexArray(null);
    const segmentCount = segments?.segmentCount ?? buffers.recordCount * Math.max(0, buffers.axisCount - 1);
    this.setupMetrics = {
      blendMode: BLEND_MODE, densityMode: DENSITY_MODE,
      lineAlpha: resolveAdaptiveAlpha(buffers.recordCount, MIN_BACKGROUND_LINE_ALPHA, MAX_BACKGROUND_LINE_ALPHA, BACKGROUND_LINE_ALPHA_BUDGET),
      lineOpacityScale: this.lineOpacityScale, selectedLineAlpha: this.selectedLineAlpha,
      segmentCount, vertexCount: segmentCount * 2, uploadMs: performance.now() - uploadStartedAt,
    };
  }

  private createTexture(format: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new Error('WebGL2 could not allocate a parallel texture.');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, this.width, this.height);
    return texture;
  }

  private uploadBuffer(data: Float32Array | Uint32Array): WebGLBuffer {
    const gl = this.gl;
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error('WebGL2 could not allocate a parallel buffer.');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return buffer;
  }

  private displayColumn = (i: number) => {
    const axis = this.buffers.axisOrder[i]!;
    this.columns[i] ??= { data: projectParallelDisplayColumn(this.buffers, axis, this.viewports[axis], new Float32Array(this.mask.length)) };
    return this.columns[i]!.data;
  };

  private uploadColumns(previous?: ParallelAxisViewports) {
    const gl = this.gl;
    for (let i = 0; i < this.buffers.axisCount; i++) {
      const axis = this.buffers.axisOrder[i]!;
      const column = this.columns[i];
      const before = previous?.[axis];
      const after = this.viewports[axis];
      if (column?.texture && previous && before?.min === after?.min && before?.max === after?.max) continue;
      const data = projectParallelDisplayColumn(this.buffers, axis, after, column?.data ?? new Float32Array(this.mask.length));
      const texture = column?.texture ?? this.createTexture(gl.R32F);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.width, this.height, gl.RED, gl.FLOAT, data);
      this.columns[i] = { data, texture };
    }
  }

  private uploadStyle() {
    const gl = this.gl;
    const { styleBuffers, activeMask, recordCount } = this.buffers;
    const rgba = new Uint8Array(this.mask.length * 4);
    const colors = styleBuffers?.color;
    if (!colors) rgba.fill(255);
    else if (colors instanceof Uint8Array || colors instanceof Uint8ClampedArray) {
      rgba.set(colors.subarray(0, recordCount * 4));
    } else if (colors.__parallelCompactGetPackedRgba) {
      const read = colors.__parallelCompactGetPackedRgba;
      const packed = new DataView(rgba.buffer);
      for (let row = 0; row < recordCount; row++) packed.setUint32(row * 4, read(row), true);
    } else {
      for (let i = 0; i < recordCount * 4; i++) rgba[i] = colors[i] ?? 0;
    }
    if (activeMask) {
      for (let row = 0; row < recordCount; row++) {
        if (!clientRowIsActive(activeMask, row)) rgba[row * 4 + 3] = 0;
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, this.style);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  updateAxisViewports(next: ParallelAxisViewports) {
    const previous = this.viewports;
    if (this.buffers.axisOrder.every((axis) => previous[axis]?.min === next[axis]?.min &&
        previous[axis]?.max === next[axis]?.max)) return;
    this.version++;
    this.viewports = next;
    this.uploadColumns(previous);
  }

  async updateClientViewBuffers(next: ParallelBuffers) {
    const previous = this.buffers;
    this.version++;
    this.buffers = next;
    if (previous.rawValuesByAxis !== next.rawValuesByAxis) this.uploadColumns();
    if (previous.styleBuffers !== next.styleBuffers || previous.activeMask !== next.activeMask) this.uploadStyle();
  }

  resolveInspection(query: ParallelInspectionQuery) {
    const version = this.version;
    return inspectParallelColumns(this.buffers, query, this.viewports, this.displayColumn, () => this.version === version);
  }

  updateTheme(theme: ParallelFastTheme | undefined) {
    this.theme = theme ?? DEFAULT_THEME;
  }

  updateLineOpacityScale(scale: number) {
    this.lineOpacityScale = normalizeLineOpacityScale(scale);
  }

  setHoverFocusActive(active: boolean): boolean {
    const changed = this.hoverFocusActive !== active;
    this.hoverFocusActive = active;
    return changed;
  }

  dispose() {
    this.version++;
    const gl = this.gl;
    for (const buffer of this.expanded) gl.deleteBuffer(buffer);
    for (const column of this.columns) if (column?.texture) gl.deleteTexture(column.texture);
    this.columns.length = 0;
    gl.deleteTexture(this.preselected);
    gl.deleteTexture(this.selected);
    gl.deleteTexture(this.style);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }

  private updateMask(buffers: ParallelBuffers, indices: Uint32Array, texture: WebGLTexture) {
    const start = performance.now();
    this.mask.fill(0);
    let count = 0;
    for (const row of indices) {
      if (row < buffers.recordCount && !this.mask[row] && clientRowIsActive(buffers.activeMask, row)) {
        this.mask[row] = 255;
        count++;
      }
    }
    const gl = this.gl;
    const upload = performance.now();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.width, this.height, gl.RED, gl.UNSIGNED_BYTE, this.mask);
    return { count, maskBuildMs: upload - start, maskGpuUploadMs: performance.now() - upload };
  }

  updatePreselectedSourceIndices(buffers: ParallelBuffers, indices: Uint32Array) {
    this.preselectedCount = this.updateMask(buffers, indices, this.preselected).count;
  }

  updateSelectedSourceIndices(buffers: ParallelBuffers, indices: Uint32Array): ParallelWebgl2SelectedUpdateMetrics {
    const start = performance.now();
    const { count, maskBuildMs, maskGpuUploadMs } = this.updateMask(buffers, indices, this.selected);
    this.selectedCount = count;
    const segments = count * Math.max(0, buffers.axisCount - 1);
    this.selectedLineAlpha = resolveAdaptiveAlpha(count, MIN_SELECTED_LINE_ALPHA, MAX_SELECTED_LINE_ALPHA, SELECTED_LINE_ALPHA_BUDGET);
    return {
      bufferCreationMs: 0, gpuUploadMs: 0, maskBuildMs, maskGpuUploadMs,
      selectedLineAlpha: this.selectedLineAlpha, selectedRecordCount: count, selectedSegmentCount: segments,
      selectedVertexCount: segments * 2, updateMs: performance.now() - start,
    };
  }

  draw(): ParallelWebgl2RendererDrawMetrics | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const started = performance.now();
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(rect.width * pixelRatio));
    const height = Math.max(1, Math.floor(rect.height * pixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const gl = this.gl;
    const u = this.uniforms;
    gl.viewport(0, 0, width, height);
    gl.clearColor(...this.theme.backgroundColor);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1f(u.axisSpan, Math.max(1, this.buffers.axisCount - 1));
    gl.uniform1i(u.width, this.width);
    gl.uniform1i(u.useStyle, this.buffers.styleBuffers ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.style);
    gl.uniform1i(u.style, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.mask, 0);

    const expanded = this.buffers.activeMask === undefined && this.buffers.webglSegmentBuffers !== undefined &&
      Object.values(this.viewports).every((viewport) => viewport == null);
    if (expanded && this.setupMetrics.segmentCount === 0) {
      gl.bindVertexArray(null);
      return { drawCallCount: 0, redrawMs: performance.now() - started };
    }
    gl.uniform1i(u.left, expanded ? 1 : 2);
    gl.uniform1i(u.right, expanded ? 1 : 3);
    if (expanded) {
      gl.enableVertexAttribArray(0);
      gl.enableVertexAttribArray(1);
    } else {
      gl.disableVertexAttribArray(0);
      gl.disableVertexAttribArray(1);
      gl.vertexAttribI4ui(1, 0, 0, 0, 0);
    }
    let drawCallCount = 0;
    const drawLayer = (mask: WebGLTexture | null, color: readonly number[], alpha: number) => {
      gl.bindTexture(gl.TEXTURE_2D, mask ?? this.selected);
      gl.uniform1i(u.overlay, mask ? 1 : 0);
      gl.uniform4f(u.color, color[0]!, color[1]!, color[2]!, alpha);
      if (expanded) {
        gl.uniform1i(u.pair, -1);
        gl.drawArrays(gl.LINES, 0, this.setupMetrics.vertexCount);
        drawCallCount++;
      } else {
        for (let pair = 0; pair < this.buffers.axisCount - 1; pair++) {
          gl.uniform1i(u.pair, pair);
          // Avoid one two-vertex instance per row on software WebGL2.
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, this.columns[pair]!.texture!);
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, this.columns[pair + 1]!.texture!);
          gl.drawArrays(gl.LINES, 0, this.buffers.recordCount * 2);
          drawCallCount++;
        }
        gl.activeTexture(gl.TEXTURE0);
      }
    };
    drawLayer(null, this.theme.lineColor, clamp(this.setupMetrics.lineAlpha * this.lineOpacityScale *
      (this.hoverFocusActive ? HOVER_BACKGROUND_OPACITY_MULTIPLIER : 1), 0, 1));
    if (this.preselectedCount) drawLayer(this.preselected, this.theme.preselectedColor, this.theme.preselectedColor[3]);
    if (this.selectedCount) drawLayer(this.selected, this.theme.selectedColor, this.selectedLineAlpha);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.flush();
    return { drawCallCount, redrawMs: performance.now() - started };
  }
}

function resolveAdaptiveAlpha(
  recordCount: number,
  minAlpha: number,
  maxAlpha: number,
  alphaBudget: number,
): number {
  if (recordCount <= 0) {
    return maxAlpha;
  }

  return clamp(alphaBudget / recordCount, minAlpha, maxAlpha);
}

function normalizeLineOpacityScale(lineOpacityScale: number | undefined): number {
  return Number.isFinite(lineOpacityScale) && lineOpacityScale !== undefined
    ? Math.max(0, lineOpacityScale)
    : 1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function expandSegmentSourceIndicesByVertex(sourceIndices: Uint32Array): Uint32Array {
  const sourceIndicesByVertex = new Uint32Array(sourceIndices.length * 2);

  for (let segmentIndex = 0; segmentIndex < sourceIndices.length; segmentIndex += 1) {
    const sourceIndex = sourceIndices[segmentIndex];
    const vertexOffset = segmentIndex * 2;
    sourceIndicesByVertex[vertexOffset] = sourceIndex;
    sourceIndicesByVertex[vertexOffset + 1] = sourceIndex;
  }

  return sourceIndicesByVertex;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram {
  const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();

  if (!program) {
    throw new Error('WebGL2 renderer program could not be allocated.');
  }

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`WebGL2 renderer program failed to link: ${info}`);
  }

  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  return program;
}

function createShader(
  gl: WebGL2RenderingContext,
  shaderType: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(shaderType);

  if (!shader) {
    throw new Error('WebGL2 renderer shader could not be allocated.');
  }

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'unknown compile error';
    gl.deleteShader(shader);
    throw new Error(`WebGL2 renderer shader failed to compile: ${info}`);
  }

  return shader;
}
