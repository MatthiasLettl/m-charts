import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { getListedRows, InspectionColumn } from './inspection.js';
import { hasSameHover, type MarkedRows } from './markedRows.js';
import {
  type ParallelAxisViewports,
  parallelRenderedNormalizedValueToDisplayValue,
  forEachParallelRoutedSegment,
  type ParallelBuffers,
} from './buffers.js';
import type { ParallelFastTheme } from './webglSegmentRenderer.js';

export interface ParallelWebgl2HoverDrawMetrics {
  drawCallCount: number;
  redrawMs: number;
}

export interface ParallelWebgl2HoverUpdateMetrics {
  baseRedrawMs?: number | null;
  changed: boolean;
  gpuUploadMs: number;
  hoverRecordIndex: number | null;
  hoverSegmentCount: number;
  hoverVertexCount: number;
  skipped?: boolean;
  updateMs: number;
  uploadBytes: number;
}

export interface ParallelWebgl2HoverOverlayRendererOptions {
  preserveDrawingBuffer?: boolean;
  theme?: ParallelFastTheme;
}

/** Large groups go to the graphics card in parts with this many heights. */
const MAX_BATCH_PLACES = 2 ** 22;
/** Starts another line in a strip. */
const RESTART = 65_535;
const VERTEX_SHADER_SOURCE = `#version 300 es
layout(location = 0) in float a_height;
layout(location = 1) in float a_axis;

uniform float u_axisSpan;
/** Whether the heights of a row follow each other, one for every axis. */
uniform bool u_hasAll;

void main() {
  float axis = u_hasAll ? float(gl_VertexID % (int(u_axisSpan) + 1)) : a_axis;
  gl_Position = vec4(axis / u_axisSpan * 2.0 - 1.0, a_height * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision mediump float;

uniform vec4 u_color;

out vec4 outColor;

void main() {
  outColor = u_color;
}
`;

const NO_ROWS = new Uint32Array(0);

const DEFAULT_THEME: ParallelFastTheme = {
  backgroundColor: [1, 1, 1, 1],
  lineColor: [25 / 255, 95 / 255, 170 / 255, 1],
  preselectedColor: [234 / 255, 179 / 255, 8 / 255, 0.7],
  selectedColor: [0.98, 0.72, 0.08, 0.95],
};

export class ParallelWebgl2HoverOverlayRenderer {
  private readonly axisSpan: number;
  private readonly expandedRouting: boolean;
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly indexBuffer: WebGLBuffer;
  private readonly positionBuffer: WebGLBuffer;
  /** The rows in the buffer, or null if they come in several parts. */
  private uploaded: { readonly count: number; readonly isExpanded: boolean } | null = null;
  private rows: MarkedRows = getListedRows(NO_ROWS);
  private viewports: ParallelAxisViewports = {};
  private buffers: ParallelBuffers;
  private dirty = false;
  private readonly program: WebGLProgram;
  private theme: ParallelFastTheme;
  private readonly uniforms: {
    axisSpan: WebGLUniformLocation;
    color: WebGLUniformLocation;
    hasAll: WebGLUniformLocation;
  };

  constructor(
    canvas: HTMLCanvasElement,
    buffers: ParallelBuffers,
    options: ParallelWebgl2HoverOverlayRendererOptions = {},
  ) {
    this.axisSpan = Math.max(0, buffers.axisCount - 1);
    this.expandedRouting = buffers.webglSegmentBuffers !== undefined && buffers.activeMask === undefined;
    this.canvas = canvas;
    this.buffers = buffers;
    this.theme = options.theme ?? DEFAULT_THEME;

    const gl = acquireWebgl2(canvas, {
      alpha: true,
      antialias: false,
      depth: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer === true,
      stencil: true,
    });

    if (!gl) {
      throw new Error('WebGL2 is unavailable for the parallel hover overlay.');
    }

    const program = createProgram(gl, VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE);
    const axisSpanLocation = gl.getUniformLocation(program, 'u_axisSpan');
    const colorLocation = gl.getUniformLocation(program, 'u_color');
    const hasAllLocation = gl.getUniformLocation(program, 'u_hasAll');
    const indexBuffer = gl.createBuffer();
    const positionBuffer = gl.createBuffer();

    if (!axisSpanLocation || !colorLocation || !hasAllLocation) {
      gl.deleteProgram(program);
      throw new Error('WebGL2 hover overlay shader bindings could not be resolved.');
    }
    if (!indexBuffer || !positionBuffer) {
      gl.deleteProgram(program);
      throw new Error('WebGL2 hover overlay buffers could not be allocated.');
    }

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, createStripIndices(this.axisSpan + 1), gl.STATIC_DRAW);
    this.gl = gl;
    this.indexBuffer = indexBuffer;
    this.positionBuffer = positionBuffer;
    this.program = program;
    this.uniforms = {
      axisSpan: axisSpanLocation,
      color: colorLocation,
      hasAll: hasAllLocation,
    };
  }

  clear(): ParallelWebgl2HoverDrawMetrics | null {
    this.rows = getListedRows(NO_ROWS);
    return this.draw();
  }

  dispose(): void {
    this.gl.deleteBuffer(this.indexBuffer);
    this.gl.deleteBuffer(this.positionBuffer);
    this.gl.deleteProgram(this.program);
  }

  draw(): ParallelWebgl2HoverDrawMetrics | null {
    const rect = this.canvas.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    const redrawStartedAt = performance.now();
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(rect.width * pixelRatio));
    const height = Math.max(1, Math.floor(rect.height * pixelRatio));
    const gl = this.gl;

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (this.rows.count === 0 || !this.axisSpan) {
      gl.flush();
      return {
        drawCallCount: 0,
        redrawMs: performance.now() - redrawStartedAt,
      };
    }

    gl.useProgram(this.program);
    gl.uniform1f(this.uniforms.axisSpan, this.axisSpan);
    gl.uniform4f(
      this.uniforms.color,
      this.theme.selectedColor[0],
      this.theme.selectedColor[1],
      this.theme.selectedColor[2],
      0.95,
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // Two lines hide all but 1/400 of what is below, so more of them on a pixel cost time and change nothing.
    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.GREATER, 2, 255);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.lineWidth(this.rows.count > 1 ? 1 : 2);
    let drawCallCount = 0;
    if (this.uploaded !== null && !this.dirty) drawCallCount = this.drawUploaded(this.uploaded);
    else this.uploadParts((part) => { drawCallCount += this.drawUploaded(part); });
    gl.lineWidth(1);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.flush();

    return { drawCallCount, redrawMs: performance.now() - redrawStartedAt };
  }

  updateAxisViewports(viewports: ParallelAxisViewports) {
    this.viewports = viewports;
    this.dirty = true;
  }

  /** Without instances, each of which a computer without a graphics card runs as a draw of its own. */
  private drawUploaded({ count, isExpanded }: { readonly count: number; readonly isExpanded: boolean }): number {
    const { axisSpan, gl, uniforms } = this;
    if (count === 0) return 0;
    gl.uniform1i(uniforms.hasAll, Number(!isExpanded));
    gl.enableVertexAttribArray(0);
    if (isExpanded) {
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 8, 0);
      gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 8, 4);
      gl.drawArrays(gl.LINES, 0, count * 2);
      return 1;
    }
    gl.disableVertexAttribArray(1);
    const axisCount = axisSpan + 1;
    const stripRows = Math.floor(RESTART / axisCount);
    for (let from = 0; from < count; from += stripRows) {
      gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, from * axisCount * 4);
      gl.drawElements(gl.LINE_STRIP, Math.min(stripRows, count - from) * (axisCount + 1), gl.UNSIGNED_SHORT, 0);
    }
    return Math.ceil(count / stripRows);
  }

  /** Writes all rows to the buffer, one part after the other. Returns the number of bytes. */
  private uploadParts(draw?: (part: { readonly count: number; readonly isExpanded: boolean }) => void): number {
    const { buffers, gl, viewports } = this;
    const { activeMask, axisOrder, recordCount } = buffers;
    let { rows } = this.rows;
    if (this.rows.activeMask !== activeMask || activeMask === undefined) {
      rows = rows.filter((row) => row < recordCount && clientRowIsActive(activeMask, row));
    }
    // Original full-range segments skip missing endpoints and reconnect
    // interior gaps via the missing-value rail.
    const isExpanded = this.expandedRouting && Object.values(viewports).every((viewport) => viewport == null);
    const columns = axisOrder.map((axis) => new InspectionColumn(buffers, axis, viewports));
    const partRows = Math.max(1, Math.floor(MAX_BATCH_PLACES / axisOrder.length));
    let bytes = 0;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    this.uploaded = null;
    for (let from = 0; from < rows.length; from += partRows) {
      const part = rows.subarray(from, from + partRows);
      const data = isExpanded ? writeExpanded(buffers, part, this.axisSpan) : writeHeights(columns, part);
      const uploaded = { count: isExpanded ? data.length / 4 : part.length, isExpanded };
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      bytes += data.byteLength;
      if (rows.length <= partRows) this.uploaded = uploaded;
      draw?.(uploaded);
    }
    this.dirty = false;
    return bytes;
  }

  setHoverSourceIndex(
    buffers: ParallelBuffers,
    sourceIndex: number | null,
  ): ParallelWebgl2HoverUpdateMetrics {
    const row = normalizeHoverSourceIndex(sourceIndex, buffers.recordCount);
    return this.setHoverSourceIndices(buffers, row === null ? new Uint32Array(0) : new Uint32Array([row]));
  }

  setHoverSourceIndices(
    buffers: ParallelBuffers,
    sourceIndices: Uint32Array,
  ): ParallelWebgl2HoverUpdateMetrics {
    return this.setHoverRows(buffers, getListedRows(sourceIndices));
  }

  /** @internal */
  setHoverRows(buffers: ParallelBuffers, rows: MarkedRows): ParallelWebgl2HoverUpdateMetrics {
    const started = performance.now();
    const changed = this.dirty || this.buffers !== buffers || !hasSameHover(this.rows, rows);
    this.buffers = buffers;
    this.rows = rows;
    const hoverSegmentCount = rows.count * this.axisSpan;
    let uploadBytes = 0;
    if (changed) {
      this.uploaded = null;
      if (rows.count > 0 && rows.count * buffers.axisCount <= MAX_BATCH_PLACES) {
        uploadBytes = this.uploadParts();
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null);
      }
    }
    return {
      changed,
      gpuUploadMs: uploadBytes ? performance.now() - started : 0,
      hoverRecordIndex: rows.count === 0 ? null : rows.first,
      hoverSegmentCount,
      hoverVertexCount: hoverSegmentCount * 2,
      updateMs: performance.now() - started,
      uploadBytes,
    };
  }

  updateTheme(theme: ParallelFastTheme | undefined): void {
    this.theme = theme ?? DEFAULT_THEME;
  }
}

/** One strip per row over all axes. */
function createStripIndices(axisCount: number): Uint16Array {
  return Uint16Array.from({ length: Math.floor(RESTART / axisCount) * (axisCount + 1) }, (_, index) => {
    const row = Math.floor(index / (axisCount + 1));
    return index % (axisCount + 1) === axisCount ? RESTART : index - row;
  });
}

/** The heights of each row on all axes. */
function writeHeights(columns: readonly InspectionColumn[], rows: Uint32Array): Float32Array {
  const heights = new Float32Array(columns.length * rows.length);
  columns.forEach((column, axis) => { column.writeHeights(rows, heights, axis, columns.length); });
  return heights;
}

/** The axis and the height of both ends of each segment, for rows that skip axes without a value. */
function writeExpanded(buffers: ParallelBuffers, rows: Uint32Array, axisSpan: number): Float32Array {
  const segments = new Float32Array(rows.length * axisSpan * 4);
  let length = 0;
  for (const row of rows) length += writeOneRecordSegmentPositions(buffers, row, segments.subarray(length));
  for (let at = 1; at < length; at += 2) segments[at] = parallelRenderedNormalizedValueToDisplayValue(segments[at]!);
  return segments.subarray(0, length);
}

export function writeOneRecordSegmentPositions(
  buffers: ParallelBuffers,
  sourceIndex: number,
  target: Float32Array,
): number {
  if (
    !Number.isInteger(sourceIndex) ||
    sourceIndex < 0 ||
    sourceIndex >= buffers.recordCount
  ) {
    return 0;
  }

  let offset = 0;

  forEachParallelRoutedSegment(
    buffers.normalizedValuesByAxis,
    buffers.axisOrder,
    sourceIndex,
    (segment) => {
      if (offset + 3 >= target.length) {
        return;
      }
      target[offset] = segment.startAxisIndex;
      target[offset + 1] = segment.startNormalizedValue;
      target[offset + 2] = segment.endAxisIndex;
      target[offset + 3] = segment.endNormalizedValue;
      offset += 4;
    },
  );

  return offset;
}

function normalizeHoverSourceIndex(
  sourceIndex: number | null,
  recordCount: number,
): number | null {
  if (sourceIndex === null) {
    return null;
  }

  const normalized = Math.floor(sourceIndex);
  if (!Number.isSafeInteger(normalized) || normalized < 0 || normalized >= recordCount) {
    return null;
  }

  return normalized;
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
    throw new Error('WebGL2 hover overlay program could not be allocated.');
  }

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`WebGL2 hover overlay program failed to link: ${info}`);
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
    throw new Error('WebGL2 hover overlay shader could not be allocated.');
  }

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'unknown compile error';
    gl.deleteShader(shader);
    throw new Error(`WebGL2 hover overlay shader failed to compile: ${info}`);
  }

  return shader;
}
