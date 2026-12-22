import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { viewportNormalizedValue } from './inspection.js';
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

// Stream large overlap groups in bounded batches instead of expanding the
// Cartesian product of axes and records in host and graphics memory.
const MAX_BATCH_SEGMENTS = 65_536;
const VERTEX_SHADER_SOURCE = `#version 300 es
in vec2 a_position;

uniform float u_axisSpan;

void main() {
  float x = u_axisSpan <= 0.0 ? 0.0 : (a_position.x / u_axisSpan) * 2.0 - 1.0;
  float y = a_position.y * 2.0 - 1.0;
  gl_Position = vec4(x, y, 0.0, 1.0);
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
  private hoverRecordIndex: number | null = null;
  private hoverSegmentCount = 0;
  private hoverVertexCount = 0;
  private readonly positionBuffer: WebGLBuffer;
  private readonly positionLocation: number;
  private positionsScratch: Float32Array;
  private sourceIndices: Uint32Array = new Uint32Array(0);
  private viewports: ParallelAxisViewports = {};
  private buffers: ParallelBuffers;
  private dirty = false;
  private readonly program: WebGLProgram;
  private theme: ParallelFastTheme;
  private readonly uniforms: {
    axisSpan: WebGLUniformLocation;
    color: WebGLUniformLocation;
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
    this.positionsScratch = new Float32Array(Math.max(0, buffers.axisCount - 1) * 4);

    const gl = acquireWebgl2(canvas, {
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer === true,
    });

    if (!gl) {
      throw new Error('WebGL2 is unavailable for the parallel hover overlay.');
    }

    const program = createProgram(gl, VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE);
    const positionLocation = gl.getAttribLocation(program, 'a_position');
    const axisSpanLocation = gl.getUniformLocation(program, 'u_axisSpan');
    const colorLocation = gl.getUniformLocation(program, 'u_color');
    const positionBuffer = gl.createBuffer();

    if (positionLocation < 0 || !axisSpanLocation || !colorLocation) {
      gl.deleteProgram(program);
      throw new Error('WebGL2 hover overlay shader bindings could not be resolved.');
    }
    if (!positionBuffer) {
      gl.deleteProgram(program);
      throw new Error('WebGL2 hover overlay buffers could not be allocated.');
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      this.positionsScratch.byteLength,
      gl.DYNAMIC_DRAW,
    );
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.gl = gl;
    this.positionBuffer = positionBuffer;
    this.positionLocation = positionLocation;
    this.program = program;
    this.uniforms = {
      axisSpan: axisSpanLocation,
      color: colorLocation,
    };
  }

  clear(): ParallelWebgl2HoverDrawMetrics | null {
    this.sourceIndices = new Uint32Array(0);
    this.hoverRecordIndex = null;
    this.hoverSegmentCount = 0;
    this.hoverVertexCount = 0;
    return this.draw();
  }

  dispose(): void {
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
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.sourceIndices.length === 0 || !this.axisSpan) {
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
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(this.positionLocation);
    gl.vertexAttribPointer(this.positionLocation, 2, gl.FLOAT, false, 0, 0);
    gl.lineWidth(this.sourceIndices.length > 1 ? 1 : 2);
    let drawCallCount = 0;
    const capacity = Math.max(1, Math.floor(MAX_BATCH_SEGMENTS / this.axisSpan));
    const batched = this.sourceIndices.length > capacity;
    for (let start = 0; start < this.sourceIndices.length; start += capacity) {
      if (batched || this.dirty) this.upload(start, Math.min(this.sourceIndices.length, start + capacity));
      if (this.hoverVertexCount > 0) {
        gl.drawArrays(gl.LINES, 0, this.hoverVertexCount);
        drawCallCount++;
      }
    }
    gl.lineWidth(1);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.flush();

    return { drawCallCount, redrawMs: performance.now() - redrawStartedAt };
  }

  updateAxisViewports(viewports: ParallelAxisViewports) {
    this.viewports = viewports;
    this.dirty = true;
  }

  private upload(start: number, end: number) {
    const gl = this.gl;
    const { axisOrder, recordCount, activeMask } = this.buffers;
    const required = (end - start) * this.axisSpan * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    if (required > this.positionsScratch.length) {
      this.positionsScratch = new Float32Array(required);
      gl.bufferData(gl.ARRAY_BUFFER, this.positionsScratch.byteLength, gl.DYNAMIC_DRAW);
    }
    const target = this.positionsScratch;
    const expanded = this.expandedRouting && Object.values(this.viewports).every((viewport) => viewport == null);
    let offset = 0;
    for (let i = start; i < end; i++) {
      const row = this.sourceIndices[i]!;
      if (row >= recordCount || !clientRowIsActive(activeMask, row)) continue;
      if (expanded) {
        // Original full-range segments skip missing endpoints and reconnect
        // interior gaps via the missing-value rail.
        const count = writeOneRecordSegmentPositions(this.buffers, row, offset ? target.subarray(offset) : target);
        for (let j = offset + 1; j < offset + count; j += 2) {
          target[j] = parallelRenderedNormalizedValueToDisplayValue(target[j]!);
        }
        offset += count;
        continue;
      }
      let previous = 0;
      for (let axis = 0; axis < axisOrder.length; axis++) {
        const y = parallelRenderedNormalizedValueToDisplayValue(
          viewportNormalizedValue(this.buffers, axisOrder[axis]!, row, this.viewports),
        );
        if (axis > 0) {
          target[offset++] = axis - 1;
          target[offset++] = previous;
          target[offset++] = axis;
          target[offset++] = y;
        }
        previous = y;
      }
    }
    if (offset > 0) gl.bufferSubData(gl.ARRAY_BUFFER, 0, target, 0, offset);
    this.hoverSegmentCount = offset / 4;
    this.hoverVertexCount = offset / 2;
    this.dirty = false;
    return offset * Float32Array.BYTES_PER_ELEMENT;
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
    const started = performance.now();
    const changed = this.dirty || this.buffers !== buffers || (this.sourceIndices !== sourceIndices &&
      (sourceIndices.length !== this.sourceIndices.length || sourceIndices.length >= 4096 ||
        sourceIndices.some((row, i) => row !== this.sourceIndices[i])));
    this.buffers = buffers;
    this.sourceIndices = sourceIndices;
    this.hoverRecordIndex = sourceIndices[0] ?? null;
    let uploadBytes = 0;
    if (changed) {
      this.hoverSegmentCount = sourceIndices.length * this.axisSpan;
      this.hoverVertexCount = this.hoverSegmentCount * 2;
      if (this.hoverSegmentCount > 0 && this.hoverSegmentCount <= MAX_BATCH_SEGMENTS) {
        uploadBytes = this.upload(0, sourceIndices.length);
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null);
      }
    }
    return {
      changed,
      gpuUploadMs: uploadBytes ? performance.now() - started : 0,
      hoverRecordIndex: this.hoverRecordIndex,
      hoverSegmentCount: this.hoverSegmentCount,
      hoverVertexCount: this.hoverVertexCount,
      updateMs: performance.now() - started,
      uploadBytes,
    };
  }

  updateTheme(theme: ParallelFastTheme | undefined): void {
    this.theme = theme ?? DEFAULT_THEME;
  }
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
