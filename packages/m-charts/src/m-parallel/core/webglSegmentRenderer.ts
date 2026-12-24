import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { webglMaskDimensions } from '../../plot-engine/core/webglMask.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { inspectParallelColumns, projectParallelDisplayColumn, type ParallelInspectionQuery } from './inspection.js';
import {
  normalizeParallelBrushIntervals,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
  type ParallelAxisViewports,
  type ParallelBrushIntervals,
  type ParallelBuffers,
} from './buffers.js';
import {
  normalizeParallelDensityBinResolution,
  PARALLEL_DENSITY_BASE_ALPHA,
  PARALLEL_DENSITY_REPRESENTATIVE_ALPHA,
  PARALLEL_DENSITY_REPRESENTATIVE_FOCUS_ALPHA,
  PARALLEL_DENSITY_SELECTED_ALPHA,
  PARALLEL_DENSITY_SPECIAL_BIN_COUNT,
  quantizeParallelDensityColor,
  resolveParallelDirectRecordCount,
  resolveParallelRenderMode,
  resolveParallelRepresentativeRecordCount,
  type ParallelDensityDiagnostics,
  type ParallelRenderMode,
  type ParallelResolvedRenderMode,
} from './density.js';
import { resolveParallelRepresentativeSourceIndices } from './representativeSampling.js';
import { ParallelWebgl2DensityLayer } from './webglDensityLayer.js';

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
  /** Pairwise screen-bin resolution of the density modes. */
  binResolution?: number;
  /** Adjacent-axis segments drawn directly before `auto` switches to hybrid. */
  directSegmentLimit?: number;
  lineOpacityScale?: number;
  preserveDrawingBuffer?: boolean;
  /** `auto` (default) draws directly up to `directSegmentLimit`, hybrid above it. */
  renderMode?: ParallelRenderMode;
  /** Exact records drawn over the density in hybrid mode. */
  representativeRecordLimit?: number;
  theme?: ParallelFastTheme;
}

export interface ParallelWebgl2DensityDiagnostics extends ParallelDensityDiagnostics {
  backend: 'webgl2';
  /** Why a requested density mode drew directly instead, such as a missing float-blend extension. */
  densityFallbackReason?: string;
  lastAggregationMs: number;
  lastAggregationPairCount: number;
}

export interface ParallelFastTheme {
  /** Background of the whole chart, as RGBA with channels from 0 to 1. */
  backgroundColor: readonly [number, number, number, number];
  /** Color of lines without their own, with channels from 0 to 1. */
  lineColor: readonly [number, number, number, number];
  /** Color of highlighted rows, with channels from 0 to 1. */
  preselectedColor: readonly [number, number, number, number];
  /** Color of selected rows, with channels from 0 to 1. */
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
uniform bool u_indexed;
uniform vec4 u_color;
uniform sampler2D u_style;
uniform sampler2D u_mask;

out vec4 v_color;

void main() {
  // A negative pair draws a caller's existing expanded WebGL segment buffer.
  bool expanded = u_pair < 0;
  // Indexed draws read the row from a list, such as hybrid representatives.
  int row = expanded || u_indexed ? int(a_sourceIndex) : gl_VertexID >> 1;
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
const BIN_DENSITY_MODE = 'webgl2-pairwise-screen-bin-continuous-color';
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
  private readonly uniforms: Record<'axisSpan' | 'pair' | 'width' | 'left' | 'right' | 'style' | 'useStyle' | 'mask' | 'overlay' | 'indexed' | 'color', WebGLUniformLocation>;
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
  readonly renderMode: ParallelResolvedRenderMode;
  private readonly density: ParallelWebgl2DensityLayer | null = null;
  private readonly densityFallbackReason?: string;
  private readonly binResolution: number;
  private readonly representativeLimit: number;
  private readonly directSegmentLimit?: number;
  private representatives: { buffer: WebGLBuffer; vao: WebGLVertexArrayObject; count: number } | null = null;
  private representativeVersion = 0;
  private brushActive = false;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private buffers: ParallelBuffers,
    options: ParallelWebgl2SegmentRendererOptions = {},
  ) {
    this.theme = options.theme ?? DEFAULT_THEME;
    this.lineOpacityScale = normalizeLineOpacityScale(options.lineOpacityScale);
    const gl = acquireWebgl2(canvas, {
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
      indexed: uniform('indexed'),
    };
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('WebGL2 could not allocate a parallel vertex array.');
    this.vao = vao;
    this.selected = this.createTexture(gl.R8);
    this.preselected = this.createTexture(gl.R8);
    this.style = this.createTexture(gl.RGBA8);
    this.uploadStyle();

    const pairCount = Math.max(0, buffers.axisCount - 1);
    this.binResolution = normalizeParallelDensityBinResolution(options.binResolution);
    this.directSegmentLimit = options.directSegmentLimit;
    this.representativeLimit = resolveParallelRepresentativeRecordCount(buffers.recordCount, options.representativeRecordLimit);
    const requestedMode = resolveParallelRenderMode(buffers.recordCount, buffers.axisCount, options);
    if (requestedMode !== 'direct' && pairCount > 0) {
      const density = ParallelWebgl2DensityLayer.create(gl, {
        pairCount, recordTextureWidth: this.width, resolution: this.binResolution,
      });
      if (typeof density === 'string') this.densityFallbackReason = density;
      else {
        this.density = density;
        this.selectedLineAlpha = PARALLEL_DENSITY_SELECTED_ALPHA;
      }
    }
    this.renderMode = this.density ? requestedMode : 'direct';

    // Preserve prebuilt input and its original segment routing. Compact inputs
    // share a single float texture per axis across adjacent pairs. Density
    // bins and representatives read those per-axis textures too.
    const segments = buffers.activeMask || this.density ? undefined : buffers.webglSegmentBuffers;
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
      blendMode: BLEND_MODE, densityMode: this.density ? BIN_DENSITY_MODE : DENSITY_MODE,
      lineAlpha: this.density ? PARALLEL_DENSITY_BASE_ALPHA : resolveAdaptiveAlpha(
        buffers.recordCount, MIN_BACKGROUND_LINE_ALPHA, MAX_BACKGROUND_LINE_ALPHA, BACKGROUND_LINE_ALPHA_BUDGET),
      lineOpacityScale: this.lineOpacityScale, selectedLineAlpha: this.selectedLineAlpha,
      segmentCount, vertexCount: segmentCount * 2, uploadMs: performance.now() - uploadStartedAt,
    };
    if (this.renderMode === 'hybrid') this.sampleRepresentatives();
  }

  /** GPU behind this renderer, as the browser reports it. */
  getGpuInfo(): GpuInfo {
    return readWebglGpuInfo(this.gl);
  }

  getDensityDiagnostics(): ParallelWebgl2DensityDiagnostics {
    const { buffers } = this;
    const pairCount = Math.max(0, buffers.axisCount - 1);
    return {
      backend: 'webgl2',
      binCount: pairCount * (this.binResolution + PARALLEL_DENSITY_SPECIAL_BIN_COUNT) ** 2,
      binResolution: this.binResolution,
      ...(this.densityFallbackReason === undefined ? {} : { densityFallbackReason: this.densityFallbackReason }),
      densityVisible: this.density?.aggregated === true,
      directRecordCount: resolveParallelDirectRecordCount(buffers.recordCount, buffers.axisCount, this.directSegmentLimit),
      lastAggregationMs: this.density?.lastAggregationMs ?? 0,
      lastAggregationPairCount: this.density?.lastAggregationPairCount ?? 0,
      renderMode: this.renderMode,
      representativeRecordCount: this.representativeLimit,
    };
  }

  /** Samples exact-style lines for hybrid mode off the critical path, then redraws. */
  private sampleRepresentatives() {
    const version = ++this.representativeVersion;
    const buffers = this.buffers;
    void resolveParallelRepresentativeSourceIndices(buffers, this.representativeLimit).then((indices) => {
      if (this.disposed || version !== this.representativeVersion) return;
      const gl = this.gl;
      const rows = new Uint32Array(indices.length * 2);
      for (let i = 0; i < indices.length; i++) rows[i * 2] = rows[i * 2 + 1] = indices[i]!;
      let representatives = this.representatives;
      if (!representatives) {
        const vao = gl.createVertexArray();
        const buffer = gl.createBuffer();
        if (!vao || !buffer) return;
        representatives = { buffer, vao, count: 0 };
        this.representatives = representatives;
      }
      gl.bindVertexArray(representatives.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, representatives.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, rows, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      representatives.count = indices.length;
      this.draw();
    }, () => undefined);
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
    if (this.density) {
      // Only the pairs next to a zoomed axis change their bins.
      const pairs: number[] = [];
      this.buffers.axisOrder.forEach((axis, index) => {
        if (previous[axis]?.min !== next[axis]?.min || previous[axis]?.max !== next[axis]?.max) pairs.push(index - 1, index);
      });
      this.density.invalidate(pairs);
    }
    this.uploadColumns(previous);
  }

  updateBrushIntervals(brushIntervals: ParallelBrushIntervals) {
    this.brushActive = normalizeParallelBrushIntervals(brushIntervals, this.buffers.axisOrder).length > 0;
  }

  async updateClientViewBuffers(next: ParallelBuffers) {
    const previous = this.buffers;
    this.version++;
    this.buffers = next;
    if (previous.rawValuesByAxis !== next.rawValuesByAxis) this.uploadColumns();
    if (previous.styleBuffers !== next.styleBuffers || previous.activeMask !== next.activeMask) this.uploadStyle();
    if (this.density && (previous.rawValuesByAxis !== next.rawValuesByAxis ||
        previous.styleBuffers !== next.styleBuffers || previous.activeMask !== next.activeMask)) {
      this.density.invalidate();
    }
    if (this.renderMode === 'hybrid' && (previous.activeMask !== next.activeMask ||
        previous.rawValuesByAxis !== next.rawValuesByAxis)) {
      this.sampleRepresentatives();
    }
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
    // Bins ignore hover focus; the engine dims the whole canvas instead.
    if (this.density) return false;
    const changed = this.hoverFocusActive !== active;
    this.hoverFocusActive = active;
    return changed;
  }

  dispose() {
    this.version++;
    this.disposed = true;
    const gl = this.gl;
    this.density?.dispose();
    if (this.representatives) {
      gl.deleteBuffer(this.representatives.buffer);
      gl.deleteVertexArray(this.representatives.vao);
      this.representatives = null;
    }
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
    this.density?.invalidate(undefined, { base: false, marked: true });
  }

  updateSelectedSourceIndices(buffers: ParallelBuffers, indices: Uint32Array): ParallelWebgl2SelectedUpdateMetrics {
    const start = performance.now();
    const { count, maskBuildMs, maskGpuUploadMs } = this.updateMask(buffers, indices, this.selected);
    this.selectedCount = count;
    this.density?.invalidate(undefined, { base: false, marked: true });
    const segments = count * Math.max(0, buffers.axisCount - 1);
    this.selectedLineAlpha = this.density ? PARALLEL_DENSITY_SELECTED_ALPHA
      : resolveAdaptiveAlpha(count, MIN_SELECTED_LINE_ALPHA, MAX_SELECTED_LINE_ALPHA, SELECTED_LINE_ALPHA_BUDGET);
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
    if (this.density) return this.drawDensity(width, height, started);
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
    gl.uniform1i(u.indexed, 0);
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

  /** Background bins, then hybrid representatives, then preselected and selected bins. */
  private drawDensity(width: number, height: number, started: number): ParallelWebgl2RendererDrawMetrics {
    const gl = this.gl;
    const density = this.density!;
    const pairCount = this.buffers.axisCount - 1;
    // A client view can add or drop record colors; its update invalidates all pairs.
    const styled = this.buffers.styleBuffers !== undefined;
    density.aggregate({
      columns: (axis) => this.columns[axis]!.texture!,
      preselected: this.preselected,
      recordCount: this.buffers.recordCount,
      selected: this.selected,
      selectionVisible: this.selectedCount > 0 || this.preselectedCount > 0,
      style: this.style,
      styled,
    });
    gl.viewport(0, 0, width, height);
    gl.clearColor(...this.theme.backgroundColor);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const selectionActive = this.brushActive || this.selectedCount > 0;
    const bins = {
      axisSpan: Math.max(1, pairCount), opacityScale: this.lineOpacityScale, selectionActive, styled,
    };
    let drawCallCount = density.draw({
      ...bins, mode: 0,
      color: styled ? this.theme.lineColor : quantizeParallelDensityColor(this.theme.lineColor),
    });
    const representatives = this.representatives;
    if (this.renderMode === 'hybrid' && representatives && representatives.count > 0) {
      const u = this.uniforms;
      const [red, green, blue, alpha] = this.theme.lineColor;
      gl.useProgram(this.program);
      gl.bindVertexArray(representatives.vao);
      gl.uniform1f(u.axisSpan, Math.max(1, pairCount));
      gl.uniform1i(u.width, this.width);
      gl.uniform1i(u.useStyle, styled ? 1 : 0);
      gl.uniform1i(u.indexed, 1);
      gl.uniform1i(u.overlay, 0);
      gl.uniform4f(u.color, red, green, blue, PARALLEL_DENSITY_REPRESENTATIVE_ALPHA * this.lineOpacityScale *
        (selectionActive ? PARALLEL_DENSITY_REPRESENTATIVE_FOCUS_ALPHA : 1) * (styled ? 1 : alpha));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.selected);
      gl.uniform1i(u.mask, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.style);
      gl.uniform1i(u.style, 1);
      gl.uniform1i(u.left, 2);
      gl.uniform1i(u.right, 3);
      for (let pair = 0; pair < pairCount; pair++) {
        gl.uniform1i(u.pair, pair);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.columns[pair]!.texture!);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.columns[pair + 1]!.texture!);
        gl.drawArrays(gl.LINES, 0, representatives.count * 2);
        drawCallCount++;
      }
      gl.activeTexture(gl.TEXTURE0);
    }
    if (this.preselectedCount) {
      drawCallCount += density.draw({ ...bins, mode: 1, color: this.theme.preselectedColor });
    }
    if (this.selectedCount) {
      drawCallCount += density.draw({ ...bins, mode: 2, color: this.theme.selectedColor });
    }
    gl.bindVertexArray(null);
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
