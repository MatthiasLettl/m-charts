import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { createWebglGpuTimer, type WebglGpuTimer } from '../../plot-engine/core/webglTimer.js';
import { LINE_POINT_BYTES, type LinePoints } from './linePoints.js';
import {
  isWorthKeeping, LineRenderer, type DrawnFrame, type LineDrawMetrics, type LineDrawTask, type LineRendererOptions,
} from './lineRenderer.js';
import type { LineDraw } from './lineScene.js';
import {
  AREA_FRAGMENT_SHADER, AREA_VERTEX_SHADER, LINE_END_STEPS, LINE_FRAGMENT_SHADER, LINE_VERTEX_SHADER, MARK_END_STEPS,
  SOLID_LINE_FRAGMENT_SHADER, THIN_LINE_PX, withRecords,
} from './shaders.js';
import { WebglPicture } from './webglPicture.js';
import { WebglSteps, type LineDrawSetup } from './webglSteps.js';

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
  version: number;
}

export class LineWebglRenderer extends LineRenderer {
  private readonly areaProgram: Program;
  private readonly buffers = new Map<LinePoints, PointBuffer>();
  /** Not every plot has dashes. */
  private dashProgram: Program | null = null;
  private readonly gl: WebGL2RenderingContext;
  private readonly gpuTimer: WebglGpuTimer;
  /** The lines while only the pointer moves, since many of them take long to draw again. */
  private picture: WebglPicture | null = null;
  private isPictureReady = false;
  private readonly lineProgram: Program;
  protected override steps: WebglSteps | null;
  /** Signals of the frames that the GPU has not finished. */
  private pendingFrames: WebGLSync[] = [];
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
    this.steps = this.getGpuInfo().software === true ? new WebglSteps(gl, this.setUp) : null;
    this.areaProgram = this.createProgram(AREA_VERTEX_SHADER, AREA_FRAGMENT_SHADER);
    this.lineProgram = this.createProgram(LINE_VERTEX_SHADER, SOLID_LINE_FRAGMENT_SHADER);
    this.gpuTimer = createWebglGpuTimer(gl);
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

  protected drawFrame(frame: DrawnFrame, task: LineDrawTask): LineDrawMetrics | null {
    const { gl, steps } = this;
    const { draws, hoverDraws } = frame;
    if (gl.isContextLost()) return null;
    if (steps !== null) {
      const startedAt = performance.now();
      const uploadBytes = steps.draw(frame, task);
      return { drawCalls: draws.length + hoverDraws.length, gpuDurationMs: performance.now() - startedAt, gpuTimerSupported: this.gpuTimer.supported, uploadBytes };
    }
    const timing = this.gpuTimer.poll();
    for (const [points, { buffer }] of this.buffers) {
      if (!points.isReleased) continue;
      gl.deleteBuffer(buffer);
      this.buffers.delete(points);
    }
    let uploadBytes = 0;
    for (const { points } of [...draws, ...hoverDraws]) uploadBytes += this.upload(points);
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
    this.drawLines(draws, task.hasSameLines);
    for (const draw of hoverDraws) this.drawPart(draw);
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

  protected countPendingFrames(): number {
    const { gl } = this;
    if (gl.isContextLost()) this.pendingFrames = [];
    while (this.pendingFrames.length > 0 && gl.getSyncParameter(this.pendingFrames[0]!, gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(this.pendingFrames.shift()!);
    }
    return this.pendingFrames.length;
  }

  protected release(): void {
    const { gl } = this;
    for (const signal of this.pendingFrames) gl.deleteSync(signal);
    this.gpuTimer.dispose();
    for (const { buffer } of this.buffers.values()) gl.deleteBuffer(buffer);
    this.buffers.clear();
    this.steps?.dispose();
    this.picture?.dispose();
    gl.deleteVertexArray(this.vertexArray);
    gl.deleteProgram(this.areaProgram.program);
    if (this.dashProgram !== null) gl.deleteProgram(this.dashProgram.program);
    gl.deleteProgram(this.lineProgram.program);
  }

  private drawLines(draws: readonly LineDraw[], hasSameLines: boolean): void {
    const { gl } = this;
    if (hasSameLines && this.isPictureReady) {
      gl.disable(gl.SCISSOR_TEST);
      this.picture!.draw();
      gl.enable(gl.SCISSOR_TEST);
      return;
    }
    // Making it later would wait for the lines.
    const isWorthIt = isWorthKeeping(draws);
    if (isWorthIt) this.picture ??= new WebglPicture(gl);
    for (const draw of draws) this.drawPart(draw);
    // Only lines that stay get one.
    this.isPictureReady = isWorthIt && hasSameLines;
    if (this.isPictureReady) this.picture!.take();
  }

  /** Everything of a draw except its points. */
  private readonly setUp: LineDrawSetup = ({ baselinePx, kind, opacity, scissor, transform }, { hasDashes, maxWidthPx }) => {
    const { gl } = this;
    const { program, uniform } = kind === 'area' ? this.areaProgram : !hasDashes ? this.lineProgram
      : this.dashProgram ??= this.createProgram(LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
    gl.useProgram(program);
    gl.scissor(scissor.x, this.canvas.height - scissor.y - scissor.height, scissor.width, scissor.height);
    gl.uniform2f(uniform('u_canvas'), this.canvas.width, this.canvas.height);
    gl.uniform4f(uniform('u_transform'), transform.scaleX, transform.scaleY, transform.x, transform.y);
    gl.uniform1f(uniform('u_opacity'), opacity);
    const steps = kind === 'area' ? 0 : getLineEndSteps(kind, maxWidthPx);
    if (kind === 'area') gl.uniform1f(uniform('u_baseline'), baselinePx);
    else gl.uniform1i(uniform('u_steps'), steps);
    return { corners: kind === 'area' ? 6 : 4 * (steps + 1), uniform };
  };

  private drawPart(draw: LineDraw): void {
    const { gl } = this;
    const { count, first, kind, points, scissor } = draw;
    if (scissor.width <= 0 || scissor.height <= 0) return;
    const { corners } = this.setUp(draw, points);
    gl.bindVertexArray(this.vertexArray);
    const start = first * LINE_POINT_BYTES;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.get(points)!.buffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, LINE_POINT_BYTES, start);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, LINE_POINT_BYTES, start + 8);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, LINE_POINT_BYTES, start + 12);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, LINE_POINT_BYTES, start + 16);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, LINE_POINT_BYTES, start + LINE_POINT_BYTES);
    gl.drawArraysInstanced(kind === 'area' ? gl.TRIANGLES : gl.TRIANGLE_STRIP, 0, corners, count - 1);
  }

  private createProgram(vertexShader: string, fragmentShader: string): Program {
    return createProgram(this.gl, this.steps === null ? vertexShader : withRecords(vertexShader), fragmentShader);
  }

  /** Brings changed points to the GPU. */
  private upload(points: LinePoints): number {
    const { gl } = this;
    let target = this.buffers.get(points);
    if (target === undefined) {
      const buffer = gl.createBuffer();
      if (buffer === null) throw new Error('The line buffers could not be allocated.');
      this.buffers.set(points, target = { buffer, byteLength: 0, version: -1 });
    }
    if (target.version === points.version) return 0;
    target.version = points.version;
    const byteLength = points.count * LINE_POINT_BYTES;
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    const floats = points.getUpload();
    if (points.isFinal) {
      gl.bufferData(gl.ARRAY_BUFFER, floats, gl.STATIC_DRAW, 0, byteLength / 4);
      points.dropCopy();
      return byteLength;
    }
    // Points per frame change while zooming, so leave some room.
    if (byteLength > target.byteLength) target.byteLength = Math.ceil(byteLength * 1.5 / LINE_POINT_BYTES) * LINE_POINT_BYTES;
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
