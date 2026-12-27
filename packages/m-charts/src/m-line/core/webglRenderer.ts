import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { writeToBuffer } from '../../plot-engine/core/webglBuffer.js';
import { WebglRecords, WebglStrips } from '../../plot-engine/core/webglRecords.js';
import { createWebglGpuTimer, type WebglGpuTimer } from '../../plot-engine/core/webglTimer.js';
import { LINE_POINT_BYTES, LINE_POINT_WORDS, type LinePoints } from './linePoints.js';
import { LineRenderer, MAX_PENDING_FRAMES, type LineDrawMetrics, type LineRendererOptions } from './lineRenderer.js';
import type { LineDraw, LineFrame } from './lineScene.js';
import {
  AREA_FRAGMENT_SHADER, AREA_VERTEX_SHADER, LINE_END_STEPS, LINE_FRAGMENT_SHADER, LINE_VERTEX_SHADER, MARK_END_STEPS,
  SOLID_LINE_FRAGMENT_SHADER, THIN_LINE_PX, withRecords,
} from './shaders.js';
import type { LineColor } from './types.js';
import { WebglPicture } from './webglPicture.js';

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
  /** Number of points, and what they belong to. */
  count: number;
  generation: number;
  version: number;
}

/** The lines of the last frame. */
interface KnownLines {
  readonly background: LineColor;
  readonly draws: readonly LineDraw[];
  readonly picture: WebglPicture;
  readonly size: string;
  readonly versions: readonly number[];
}

export class LineWebglRenderer extends LineRenderer {
  private readonly areaProgram: Program;
  private readonly buffers = new Map<LinePoints, PointBuffer>();
  /** Not every plot has dashes. */
  private dashProgram: Program | null = null;
  private readonly gl: WebGL2RenderingContext;
  private readonly gpuTimer: WebglGpuTimer;
  /** Only without a GPU, which needs long to draw them again. */
  private lines: KnownLines | null = null;
  private readonly lineProgram: Program;
  /** Only without a GPU, where every instance costs as much as a draw. The points are in textures then. */
  private readonly records: Map<LinePoints, { readonly records: WebglRecords; version: number }> | null;
  private readonly strips: WebglStrips;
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
    this.records = this.getGpuInfo().software === true ? new Map() : null;
    this.strips = new WebglStrips(gl);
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

  protected drawFrame({ draws, hoverDraws }: LineFrame): LineDrawMetrics | null {
    const { gl } = this;
    if (gl.isContextLost()) return null;
    const timing = this.gpuTimer.poll();
    const startedAt = performance.now();
    for (const [points, { buffer }] of this.buffers) {
      if (!points.isReleased) continue;
      gl.deleteBuffer(buffer);
      this.buffers.delete(points);
    }
    for (const [points, { records }] of this.records ?? []) {
      if (!points.isReleased) continue;
      records.dispose();
      this.records!.delete(points);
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
    this.drawLines(draws);
    for (const draw of hoverDraws) this.drawPart(draw);
    gl.bindVertexArray(null);
    this.gpuTimer.end();
    const signal = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (signal !== null) this.pendingFrames.push(signal);
    gl.flush();
    // Waits for the processor, which has no timer.
    if (this.records !== null) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return {
      drawCalls: draws.length + hoverDraws.length,
      gpuDurationMs: this.records !== null ? performance.now() - startedAt : timing?.disjoint ? undefined : timing?.durationMs,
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
    for (const { buffer } of this.buffers.values()) gl.deleteBuffer(buffer);
    this.buffers.clear();
    for (const { records } of this.records?.values() ?? []) records.dispose();
    this.records?.clear();
    this.strips.dispose();
    this.lines?.picture.dispose();
    gl.deleteVertexArray(this.vertexArray);
    gl.deleteProgram(this.areaProgram.program);
    if (this.dashProgram !== null) gl.deleteProgram(this.dashProgram.program);
    gl.deleteProgram(this.lineProgram.program);
  }

  private drawLines(draws: readonly LineDraw[]): void {
    const { gl, lines, theme: { backgroundColor: background } } = this;
    const size = `${this.canvas.width} ${this.canvas.height}`;
    if (lines?.draws === draws && lines.background === background && lines.size === size && draws.every(({ points }, index) => points.version === lines.versions[index])) {
      gl.disable(gl.SCISSOR_TEST);
      lines.picture.draw();
      gl.enable(gl.SCISSOR_TEST);
      return;
    }
    for (const draw of draws) this.drawPart(draw);
    if (this.records === null) return;
    const picture = lines?.picture ?? new WebglPicture(gl);
    picture.take();
    this.lines = { background, draws, picture, size, versions: draws.map(({ points }) => points.version) };
  }

  private drawPart({ baselinePx, count, first, kind, opacity, points, scissor, transform }: LineDraw): void {
    const { gl } = this;
    if (scissor.width <= 0 || scissor.height <= 0) return;
    const { program, uniform } = kind === 'area' ? this.areaProgram : !points.hasDashes ? this.lineProgram
      : this.dashProgram ??= this.createProgram(LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
    gl.useProgram(program);
    gl.scissor(scissor.x, this.canvas.height - scissor.y - scissor.height, scissor.width, scissor.height);
    gl.uniform2f(uniform('u_canvas'), this.canvas.width, this.canvas.height);
    gl.uniform4f(uniform('u_transform'), transform.scaleX, transform.scaleY, transform.x, transform.y);
    gl.uniform1f(uniform('u_opacity'), opacity);
    const steps = kind === 'area' ? 0 : getLineEndSteps(kind, points.maxWidthPx);
    if (kind === 'area') gl.uniform1f(uniform('u_baseline'), baselinePx);
    else gl.uniform1i(uniform('u_steps'), steps);
    if (this.records !== null) {
      const corners = kind === 'area' ? 6 : 4 * (steps + 1);
      gl.uniform1i(uniform('u_corners'), corners);
      this.records.get(points)!.records.bind(0);
      const setFirst = (start: number) => gl.uniform1i(uniform('u_first'), first + start);
      if (kind !== 'area') {
        this.strips.draw(count - 1, corners, setFirst);
        return;
      }
      setFirst(0);
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES, 0, corners * (count - 1));
      return;
    }
    gl.bindVertexArray(this.vertexArray);
    const start = first * LINE_POINT_BYTES;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.get(points)!.buffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, LINE_POINT_BYTES, start);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, LINE_POINT_BYTES, start + 8);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, LINE_POINT_BYTES, start + 12);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, LINE_POINT_BYTES, start + 16);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, LINE_POINT_BYTES, start + LINE_POINT_BYTES);
    if (kind === 'area') gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count - 1);
    else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4 * (steps + 1), count - 1);
  }

  private createProgram(vertexShader: string, fragmentShader: string): Program {
    return createProgram(this.gl, this.records === null ? vertexShader : withRecords(vertexShader), fragmentShader);
  }

  private writeRecords(target: NonNullable<LineWebglRenderer['records']>, points: LinePoints): number {
    let entry = target.get(points);
    if (entry === undefined) target.set(points, entry = { records: new WebglRecords(this.gl, 'The line points', true), version: -1 });
    if (entry.version === points.version) return 0;
    entry.version = points.version;
    const { buffer, byteOffset } = points.getUpload();
    entry.records.write(new Uint32Array(buffer, byteOffset, points.count * LINE_POINT_WORDS));
    if (points.isFinal) points.dropCopy();
    return points.count * LINE_POINT_BYTES;
  }

  /** Brings changed points to the GPU. */
  private upload(points: LinePoints): number {
    if (this.records !== null) return this.writeRecords(this.records, points);
    const { gl } = this;
    let target = this.buffers.get(points);
    if (target === undefined) {
      const buffer = gl.createBuffer();
      if (buffer === null) throw new Error('The line buffers could not be allocated.');
      this.buffers.set(points, target = { buffer, byteLength: 0, count: 0, generation: -1, version: -1 });
    }
    if (target.version === points.version) return 0;
    target.version = points.version;
    const byteLength = points.count * LINE_POINT_BYTES;
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    const firstNew = points.getFirstNew(target.generation, target.count);
    target.count = points.count;
    target.generation = points.generation;
    if (firstNew > 0 && !points.isFinal && byteLength <= target.byteLength) {
      const start = firstNew * LINE_POINT_WORDS;
      if (points.count > firstNew) writeToBuffer(gl, target.byteLength, start * 4, points.floats, start, points.count * LINE_POINT_WORDS - start);
      return byteLength - start * 4;
    }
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
