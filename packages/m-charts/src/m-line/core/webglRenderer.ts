import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { createWebglGpuTimer, type WebglGpuTimer } from '../../plot-engine/core/webglTimer.js';
import { LINE_POINT_BYTES, type LinePoints } from './linePoints.js';
import { LineRenderer, MAX_PENDING_FRAMES, type LineDrawMetrics, type LineRendererOptions } from './lineRenderer.js';
import type { LineDraw, LineFrame } from './lineScene.js';
import {
  AREA_FRAGMENT_SHADER, AREA_VERTEX_SHADER, LINE_END_STEPS, LINE_FRAGMENT_SHADER, LINE_VERTEX_SHADER, MARK_END_STEPS,
  THIN_LINE_PX,
} from './shaders.js';

export interface LineWebglRendererOptions extends LineRendererOptions {
  readonly preserveDrawingBuffer?: boolean;
}

interface Program {
  readonly program: WebGLProgram;
  uniform(name: string): WebGLUniformLocation | null;
}

interface PointBuffer {
  readonly buffer: WebGLBuffer;
  byteLength: number;
}

export class LineWebglRenderer extends LineRenderer {
  private readonly areaProgram: Program;
  private readonly gl: WebGL2RenderingContext;
  private readonly gpuTimer: WebglGpuTimer;
  private readonly hoverBuffer: PointBuffer;
  private readonly lineProgram: Program;
  /** Signals of the frames that the GPU has not finished. */
  private pendingFrames: WebGLSync[] = [];
  private readonly pointBuffer: PointBuffer;
  private uploadedVersion = -1;
  private readonly vertexArray: WebGLVertexArrayObject;

  constructor({ preserveDrawingBuffer = false, ...options }: LineWebglRendererOptions) {
    super(options);
    // Smooth edges come from the samples of the canvas. Together with the depth
    // test they keep transparent lines even where two segments meet.
    const gl = acquireWebgl2(options.canvas, {
      alpha: false, antialias: true, depth: true, powerPreference: 'high-performance', preserveDrawingBuffer,
    });
    if (gl === null) throw new Error('WebGL2 is unavailable in this browser.');
    this.gl = gl;
    const startedAt = performance.now();
    this.areaProgram = createProgram(gl, AREA_VERTEX_SHADER, AREA_FRAGMENT_SHADER);
    this.lineProgram = createProgram(gl, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
    this.gpuTimer = createWebglGpuTimer(gl);
    this.hoverBuffer = createBuffer(gl);
    this.pointBuffer = createBuffer(gl);
    const vertexArray = gl.createVertexArray();
    if (vertexArray === null) throw new Error('The line vertex array could not be allocated.');
    this.vertexArray = vertexArray;
    gl.bindVertexArray(vertexArray);
    for (let location = 0; location < 5; location += 1) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);
    this.emitMetrics({
      durationMs: performance.now() - startedAt, gpuTimerSupported: this.gpuTimer.supported, phase: 'init',
      pointCount: options.columns.x.length,
    });
  }

  /** GPU behind this renderer, as the browser reports it. */
  getGpuInfo(): GpuInfo {
    return readWebglGpuInfo(this.gl);
  }

  protected drawFrame({ draws, hoverDraws, hoverPoints, points, version }: LineFrame): LineDrawMetrics | null {
    const { gl } = this;
    if (gl.isContextLost()) return null;
    const timing = this.gpuTimer.poll();
    let uploadBytes = 0;
    if (version !== this.uploadedVersion) {
      uploadBytes = this.upload(this.pointBuffer, points);
      this.uploadedVersion = version;
    }
    if (hoverDraws.length > 0) uploadBytes += this.upload(this.hoverBuffer, hoverPoints);
    this.gpuTimer.begin();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    const [red, green, blue, alpha] = this.theme.backgroundColor;
    gl.clearColor(red, green, blue, alpha);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vertexArray);
    for (const draw of draws) this.drawPart(draw, this.pointBuffer, points);
    for (const draw of hoverDraws) this.drawPart(draw, this.hoverBuffer, hoverPoints);
    gl.bindVertexArray(null);
    this.gpuTimer.end();
    const signal = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (signal !== null) this.pendingFrames.push(signal);
    gl.flush();
    return {
      drawCalls: draws.length + hoverDraws.length,
      gpuDurationMs: timing?.disjoint ? undefined : timing?.durationMs,
      gpuTimerSupported: this.gpuTimer.supported,
      uploadBytes,
    };
  }

  protected override isGpuBehind(): boolean {
    const { gl } = this;
    if (gl.isContextLost()) this.pendingFrames = [];
    while (this.pendingFrames.length > 0 && gl.getSyncParameter(this.pendingFrames[0]!, gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(this.pendingFrames.shift()!);
    }
    return this.pendingFrames.length >= MAX_PENDING_FRAMES;
  }

  protected release(): void {
    const { gl } = this;
    for (const signal of this.pendingFrames) gl.deleteSync(signal);
    this.gpuTimer.dispose();
    gl.deleteBuffer(this.hoverBuffer.buffer);
    gl.deleteBuffer(this.pointBuffer.buffer);
    gl.deleteVertexArray(this.vertexArray);
    gl.deleteProgram(this.areaProgram.program);
    gl.deleteProgram(this.lineProgram.program);
  }

  private drawPart({ baselinePx, count, first, kind, opacity, scissor }: LineDraw, { buffer }: PointBuffer, points: LinePoints): void {
    const { gl } = this;
    const { program, uniform } = kind === 'area' ? this.areaProgram : this.lineProgram;
    gl.useProgram(program);
    gl.scissor(scissor.x, this.canvas.height - scissor.y - scissor.height, scissor.width, scissor.height);
    gl.uniform2f(uniform('u_canvas'), this.canvas.width, this.canvas.height);
    gl.uniform1f(uniform('u_opacity'), opacity);
    const start = first * LINE_POINT_BYTES;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, LINE_POINT_BYTES, start);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, LINE_POINT_BYTES, start + 8);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, LINE_POINT_BYTES, start + 12);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, LINE_POINT_BYTES, start + 16);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, LINE_POINT_BYTES, start + LINE_POINT_BYTES);
    if (kind === 'area') {
      gl.uniform1f(uniform('u_baseline'), baselinePx);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count - 1);
      return;
    }
    const steps = getLineEndSteps(kind, points.maxWidthPx);
    gl.uniform1i(uniform('u_steps'), steps);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4 * (steps + 1), count - 1);
  }

  private upload(target: PointBuffer, { count, floats }: LinePoints): number {
    const { gl } = this;
    const byteLength = count * LINE_POINT_BYTES;
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    if (byteLength > target.byteLength) {
      // Points per frame change while zooming, so leave some room.
      target.byteLength = Math.min(floats.byteLength, Math.ceil(byteLength * 1.5));
    }
    // New storage, so that the GPU can finish the last frame with the old one.
    gl.bufferData(gl.ARRAY_BUFFER, target.byteLength, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, floats, 0, byteLength / 4);
    return byteLength;
  }
}

/** @internal Corners of a round line end. */
export function getLineEndSteps(kind: LineDraw['kind'], maxWidthPx: number): number {
  return kind === 'mark' ? MARK_END_STEPS : maxWidthPx > THIN_LINE_PX ? LINE_END_STEPS : 0;
}

function createBuffer(gl: WebGL2RenderingContext): PointBuffer {
  const buffer = gl.createBuffer();
  if (buffer === null) throw new Error('The line buffers could not be allocated.');
  return { buffer, byteLength: 0 };
}

function createProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): Program {
  const program = gl.createProgram();
  const shaders = ([[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const).map(([type, source]) => {
    const shader = gl.createShader(type);
    if (shader === null || program === null) throw new Error('The line shaders could not be created.');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = [...shaders.map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)].filter(Boolean).join('\n');
    gl.deleteProgram(program);
    throw new Error(`The line shaders failed: ${log}`);
  }
  for (const shader of shaders) gl.deleteShader(shader);
  const locations = new Map<string, WebGLUniformLocation | null>();
  return {
    program,
    uniform(name) {
      let location = locations.get(name);
      if (location === undefined) {
        location = gl.getUniformLocation(program, name);
        locations.set(name, location);
      }
      return location;
    },
  };
}
