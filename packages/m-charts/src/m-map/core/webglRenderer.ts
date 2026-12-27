import { acquireWebgl2 } from '../../plot-engine/core/canvasContext.js';
import { readWebglGpuInfo, type GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { WebglCoverage, type WebglCoverageImage } from '../../plot-engine/core/webglCoverage.js';
import { createWebglProgram } from '../../plot-engine/core/webglProgram.js';
import { WebglRecords, WebglStrips } from '../../plot-engine/core/webglRecords.js';
import { createWebglGpuTimer, type WebglGpuTimer } from '../../plot-engine/core/webglTimer.js';
import { PART_FLAG_WORDS, PART_ROWS, partWords, STROKE_WORDS, UploadedRows, visitParts, type MapBuffer, type MapRowValues } from './buffers.js';
import type { MovingImagePurpose, MovingImageStep } from './movingImages.js';
import { getReachPx, type PointImageStep } from './pointImages.js';
import { MapRenderer, MAX_PENDING_FRAMES, type MapDrawMetrics, type MapRendererOptions } from './renderer.js';
import type { RowFlags } from './rowFlags.js';
import type { MapFrame, MapImage, MapPart, MapPointPart, MapStrokePart } from './scene.js';
import { createPointShaders, createStrokeShaders } from './shaders.js';
import { getStrokeEndSteps, MAP_UNIFORM_BYTES, writeMapUniforms } from './uniforms.js';
import { WebglMovingTarget } from './webglMovingTarget.js';

const STROKE_BYTES = STROKE_WORDS * 4;
const FLAG_WIDTH = 2048;
const FLAG_LINE_ROWS = FLAG_WIDTH * 32;
/** Lines of the texture with the flags of one part. */
const FLAG_LINES = PART_FLAG_WORDS / FLAG_WIDTH;
const COVERAGE_UNIT = 1;
const RECORDS_UNIT = 2;
/** Larger points need more room around the image than a viewport can have. */
const MAX_POINT_PX = 1024;
/** Between two looks at the GPU. */
const POLL_MS = 2;

export interface MapWebglRendererOptions extends MapRendererOptions {
  /** Smooth edges for lines. By default when the first layers have some, since a canvas cannot change it later. */
  readonly antialias?: boolean;
  readonly preserveDrawingBuffer?: boolean;
}

interface GpuBuffer {
  readonly buffer: WebGLBuffer;
  byteLength: number;
  /** Uploaded values. */
  length: number;
  usedAt: number;
  version: number;
}

/** Buffers for the rows that were visible so far. */
interface GpuRows {
  readonly parts: ({ readonly buffer: WebGLBuffer; byteLength: number; readonly uploaded: UploadedRows } | undefined)[];
  usedAt: number;
  version: number;
}

interface FlagTexture {
  /** Rows with room in the texture. */
  readonly capacity: number;
  readonly texture: WebGLTexture;
  readonly uploaded: UploadedRows;
  usedAt: number;
}

interface Program {
  readonly first: WebGLUniformLocation | null;
  readonly program: WebGLProgram;
}

/** Draws points of images with many rows. */
interface MarkProgram extends Program {
  readonly coveredLevelCount: WebGLUniformLocation | null;
  /** One vertex per row instead of one instance. */
  readonly isPoint: boolean;
  readonly padding: WebGLUniformLocation | null;
}

/** Strokes without instances, each of which costs as much as a draw without a GPU. */
interface StrokeRecords {
  readonly program: Program;
  readonly records: WebglRecords;
  readonly strips: WebglStrips;
  /** What the records are. */
  source: Pick<MapBuffer, 'length' | 'version'>;
}

interface WebglImage extends MapImage {
  readonly image: WebglCoverageImage;
}

interface WebglMovingImage extends MapImage {
  readonly target: WebglMovingTarget;
  readonly texture: WebGLTexture;
}

export class MapWebglRenderer extends MapRenderer {
  private readonly buffers = new Map<MapBuffer, GpuBuffer>();
  private coverage: WebglCoverage | null = null;
  private readonly flags = new Map<RowFlags, FlagTexture>();
  private frameNumber = 0;
  private readonly gl: WebGL2RenderingContext;
  private readonly gpuTimer: WebglGpuTimer;
  private markArray: WebGLVertexArrayObject | null = null;
  private marks: { readonly paddingPx: number; readonly program: MarkProgram } | null = null;
  private maxPointPx: number | undefined;
  private readonly markPrograms = new Map<boolean, MarkProgram>();
  private readonly movingTargets = new Map<MovingImagePurpose, WebglMovingTarget>();
  /** Signals of the frames that the GPU has not finished. */
  private pendingFrames: WebGLSync[] = [];
  private readonly points: Program;
  private readonly pointArray: WebGLVertexArrayObject;
  private readonly rowValues = new Map<MapRowValues, GpuRows>();
  /** Only without a GPU. */
  private strokeRecords: StrokeRecords | null = null;
  private readonly strokes: Program;
  private readonly strokeArray: WebGLVertexArrayObject;
  private readonly uniforms: WebGLBuffer;
  private readonly uniformData = new ArrayBuffer(MAP_UNIFORM_BYTES);
  private uploadBytes = 0;

  constructor({ antialias, preserveDrawingBuffer = false, ...options }: MapWebglRendererOptions) {
    super(options);
    const gl = acquireWebgl2(options.canvas, {
      alpha: true, antialias: antialias ?? options.spec.layers.some(({ type }) => type !== 'point'), depth: true,
      powerPreference: 'high-performance', premultipliedAlpha: true, preserveDrawingBuffer,
    });
    if (gl === null) throw new Error('WebGL2 is unavailable in this browser.');
    this.gl = gl;
    const gpuInfo = this.getGpuInfo();
    this.useSoftware(gpuInfo);
    const startedAt = performance.now();
    if (gpuInfo.software === true) this.strokeRecords = createStrokeRecords(gl);
    this.points = createProgram(gl, ...createPointShaders());
    this.strokes = createProgram(gl, ...createStrokeShaders());
    this.gpuTimer = createWebglGpuTimer(gl);
    this.pointArray = createVertexArray(gl, 3);
    this.strokeArray = createVertexArray(gl, 6);
    const uniforms = gl.createBuffer();
    if (uniforms === null) throw new Error('The map buffers could not be allocated.');
    this.uniforms = uniforms;
    this.emitMetrics({
      durationMs: performance.now() - startedAt, gpuTimerSupported: this.gpuTimer.supported, phase: 'init',
      pointCount: options.columns.x.length,
    });
  }

  /** GPU behind this renderer, as the browser reports it. */
  getGpuInfo(): GpuInfo {
    return readWebglGpuInfo(this.gl);
  }

  protected canDraw(): boolean {
    return !this.gl.isContextLost();
  }

  protected drawFrame(frame: MapFrame): MapDrawMetrics | null {
    const { gl } = this;
    if (gl.isContextLost()) return null;
    const timing = this.gpuTimer.poll();
    this.frameNumber += 1;
    this.uploadBytes = 0;
    this.gpuTimer.begin();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.depthMask(true);
    const [red, green, blue, alpha] = this.scene.theme.backgroundColor;
    gl.clearColor(red * alpha, green * alpha, blue * alpha, alpha);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthFunc(gl.LESS);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.uniforms);
    let drawCalls = 0;
    for (const part of frame.parts) {
      if (part.kind === 'image') {
        gl.disable(gl.DEPTH_TEST);
        if (part.ground === undefined) this.coverage!.draw(0, 0, (part.image as WebglImage).image);
        else (part.image as WebglMovingImage).target.draw((part.image as WebglMovingImage).texture, part.ground);
        for (const own of [...part.parts, ...part.kept ?? []]) this.keepRows(own);
        drawCalls += 1;
        continue;
      }
      this.setUniforms(frame, part);
      this.keepRows(part);
      drawCalls += part.kind === 'point' ? this.drawPointsDirectly(frame, part, part.runs) : this.drawStrokes(frame, part, 0, part.count - 1);
    }
    gl.bindVertexArray(null);
    this.gpuTimer.end();
    this.deleteUnused();
    const signal = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (signal !== null) this.pendingFrames.push(signal);
    gl.flush();
    return {
      drawCalls,
      gpuDurationMs: timing?.disjoint ? undefined : timing?.durationMs,
      gpuTimerSupported: this.gpuTimer.supported,
      uploadBytes: this.uploadBytes,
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

  uploadRows({ altitudes, flags, looks, positions }: MapPointPart, part: number, first: number, count: number): void {
    if (this.gl.isContextLost()) return;
    for (const values of [positions, looks, altitudes]) if (values !== null && 'write' in values) this.bindPart(values, part, first, count);
    if (flags !== null) this.uploadFlags(this.bindFlags(flags), flags, part * PART_ROWS + first, count);
  }

  beginImage({ heightPx, widthPx }: MapFrame, { levelCount, maxReachPx }: { readonly levelCount: number; readonly maxReachPx: number }): void {
    const { gl } = this;
    this.coverage ??= WebglCoverage.create(gl, { canUseBytes: true });
    this.coverage.begin(widthPx, heightPx, levelCount);
    this.marks = this.getMarks(maxReachPx);
  }

  /** Room for marks with their center next to the image. */
  private getMarks(maxReachPx: number): NonNullable<MapWebglRenderer['marks']> {
    const { gl } = this;
    this.maxPointPx ??= Math.min((gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1]!, MAX_POINT_PX);
    const isPoint = maxReachPx * 2 <= this.maxPointPx;
    return { paddingPx: isPoint ? Math.ceil(maxReachPx) + 1 : 0, program: this.getMarkProgram(isPoint) };
  }

  drawImageStep(frame: MapFrame, { draws, isRefreshed }: PointImageStep): void {
    const { gl } = this;
    const coverage = this.coverage!;
    const { levelCount } = coverage.beginPhase({ isRefreshed }, COVERAGE_UNIT);
    gl.disable(gl.DEPTH_TEST);
    this.useMarks(frame, this.marks!, levelCount);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.uniforms);
    for (const { part, runs } of draws) {
      this.setUniforms(frame, part);
      this.drawPoints(part, runs, this.marks!.program);
    }
    coverage.endPhase();
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  endImage(): WebglImage {
    const { coverage } = this;
    const image = coverage!.takeImage();
    return { dispose: () => coverage!.deleteImage(image), image };
  }

  releaseImageWork(): void {
    this.coverage?.release();
  }

  beginMovingImage({ heightPx, widthPx }: MapFrame, purpose: MovingImagePurpose): boolean {
    const { gl } = this;
    if (gl.isContextLost()) return false;
    let target = this.movingTargets.get(purpose);
    if (target === undefined) this.movingTargets.set(purpose, target = new WebglMovingTarget(gl));
    target.begin(widthPx, heightPx);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  drawMovingImageStep(frame: MapFrame, { draws }: MovingImageStep, purpose: MovingImagePurpose): void {
    const { gl } = this;
    this.movingTargets.get(purpose)!.bind();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthFunc(gl.LESS);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.uniforms);
    for (const { part, runs } of draws) {
      this.setUniforms(frame, part);
      if (part.kind === 'point') this.drawPointsDirectly(frame, part, runs);
      else for (let index = 0; index < runs.length; index += 2) this.drawStrokes(frame, part, runs[index]!, runs[index + 1]!);
    }
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  endMovingImage(purpose: MovingImagePurpose): WebglMovingImage {
    const target = this.movingTargets.get(purpose)!;
    const texture = target.end();
    return { dispose: () => this.gl.deleteTexture(texture), target, texture };
  }

  releaseMovingImageWork(purpose: MovingImagePurpose): void {
    this.movingTargets.get(purpose)?.release();
  }

  waitForGpu(): Promise<void> {
    const { gl } = this;
    const signal = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return new Promise((resolve) => {
      const check = () => {
        if (signal !== null && !this.isDisposed && !gl.isContextLost() && gl.getSyncParameter(signal, gl.SYNC_STATUS) !== gl.SIGNALED) {
          setTimeout(check, POLL_MS);
          return;
        }
        gl.deleteSync(signal);
        resolve();
      };
      setTimeout(check, POLL_MS);
    });
  }

  protected release(): void {
    const { gl } = this;
    for (const signal of this.pendingFrames) gl.deleteSync(signal);
    this.gpuTimer.dispose();
    for (const { buffer } of this.buffers.values()) gl.deleteBuffer(buffer);
    for (const rows of this.rowValues.values()) this.deleteParts(rows);
    for (const { texture } of this.flags.values()) gl.deleteTexture(texture);
    gl.deleteBuffer(this.uniforms);
    gl.deleteVertexArray(this.pointArray);
    gl.deleteVertexArray(this.strokeArray);
    gl.deleteVertexArray(this.markArray);
    this.coverage?.dispose();
    for (const target of this.movingTargets.values()) target.dispose();
    for (const { program } of this.markPrograms.values()) gl.deleteProgram(program);
    gl.deleteProgram(this.points.program);
    gl.deleteProgram(this.strokes.program);
    if (this.strokeRecords !== null) {
      const { program, records, strips } = this.strokeRecords;
      gl.deleteProgram(program.program);
      records.dispose();
      strips.dispose();
    }
  }

  private setUniforms(frame: MapFrame, part: MapPart): void {
    const { gl } = this;
    writeMapUniforms(frame, part, this.uniformData);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.uniforms);
    gl.bufferData(gl.UNIFORM_BUFFER, this.uniformData, gl.DYNAMIC_DRAW);
  }

  private getMarkProgram(isPoint: boolean): MarkProgram {
    const { gl } = this;
    let program = this.markPrograms.get(isPoint);
    if (program === undefined) {
      const base = createProgram(gl, ...createPointShaders('COVERAGE', ...(isPoint ? ['POINTS'] as const : [])));
      gl.useProgram(base.program);
      gl.uniform1i(gl.getUniformLocation(base.program, 'u_coveredLevels'), COVERAGE_UNIT);
      program = {
        ...base, coveredLevelCount: gl.getUniformLocation(base.program, 'u_coveredLevelCount'), isPoint,
        padding: gl.getUniformLocation(base.program, 'u_padding'),
      };
      this.markPrograms.set(isPoint, program);
    }
    return program;
  }

  /** Rows of an image stay on the GPU, since the next view needs them again. */
  private keepRows(part: MapPart): void {
    if (part.kind === 'stroke') {
      const buffer = this.buffers.get(part.points);
      if (buffer !== undefined) buffer.usedAt = this.frameNumber;
      return;
    }
    const { altitudes, flags, kept, looks, positions } = part;
    for (const values of [altitudes, looks, positions, ...kept]) {
      const rows = values !== null && 'write' in values ? this.rowValues.get(values) : undefined;
      if (rows !== undefined) rows.usedAt = this.frameNumber;
    }
    const target = flags === null ? undefined : this.flags.get(flags);
    if (target !== undefined) target.usedAt = this.frameNumber;
  }

  private useMarks({ heightPx, widthPx }: MapFrame, { paddingPx, program }: NonNullable<MapWebglRenderer['marks']>, coveredLevelCount: number): void {
    const { gl } = this;
    gl.viewport(-paddingPx, -paddingPx, widthPx + 2 * paddingPx, heightPx + 2 * paddingPx);
    gl.useProgram(program.program);
    gl.uniform1f(program.padding, paddingPx);
    gl.uniform1i(program.coveredLevelCount, coveredLevelCount);
  }

  /** Without looking for covered marks. */
  private drawPointsDirectly(frame: MapFrame, part: MapPointPart, runs: readonly number[]): number {
    const marks = this.strokeRecords === null ? null : this.getMarks(getReachPx(frame, part));
    if (marks === null || !marks.program.isPoint) return this.drawPoints(part, runs, this.points);
    this.useMarks(frame, marks, 0);
    const drawCalls = this.drawPoints(part, runs, marks.program);
    this.gl.viewport(0, 0, frame.widthPx, frame.heightPx);
    return drawCalls;
  }

  private drawPoints(
    { altitudes, flags, looks, positions }: MapPointPart, runs: readonly number[], { first: firstRow, isPoint = false, program }: Program & Partial<MarkProgram>,
  ): number {
    const { gl } = this;
    const isUniform = 'data' in looks;
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(program);
    const flagTexture = flags && this.bindFlags(flags);
    gl.bindVertexArray(isPoint ? this.markArray ??= createVertexArray(gl, 3, 0) : this.pointArray);
    if (isUniform) {
      gl.disableVertexAttribArray(1);
      gl.vertexAttribI4ui(1, looks.data[0]!, looks.data[1]!, 0, 0);
    } else {
      gl.enableVertexAttribArray(1);
    }
    if (altitudes === null) {
      gl.disableVertexAttribArray(2);
      gl.vertexAttrib1f(2, 0);
    } else {
      gl.enableVertexAttribArray(2);
    }
    let drawCalls = 0;
    visitParts(runs, (part, first, count) => {
      // WebGL2 has no first instance, so the attributes start there instead.
      const start = isPoint ? 0 : first;
      gl.uniform1ui(firstRow, part * PART_ROWS + start);
      if (flagTexture !== null) this.uploadFlags(flagTexture, flags!, part * PART_ROWS + first, count);
      this.bindPart(positions, part, first, count);
      gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 8, start * 8);
      if (!isUniform) {
        this.bindPart(looks, part, first, count);
        gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, 8, start * 8);
      }
      if (altitudes !== null) {
        this.bindPart(altitudes, part, first, count);
        gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 4, start * 4);
      }
      if (isPoint) gl.drawArrays(gl.POINTS, first, count);
      else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      drawCalls += 1;
    });
    return drawCalls;
  }

  private drawStrokes({ pixelRatio, sizeScale }: MapFrame, { isPath, maxWidth, points }: MapStrokePart, first: number, count: number): number {
    if (count < 1) return 0;
    const { gl, strokeRecords } = this;
    const corners = 4 * (getStrokeEndSteps(maxWidth * sizeScale * pixelRatio) + 1);
    if (isPath) gl.enable(gl.DEPTH_TEST);
    else gl.disable(gl.DEPTH_TEST);
    if (strokeRecords !== null) {
      const { program, records, strips } = strokeRecords;
      this.writeRecords(strokeRecords, points);
      gl.useProgram(program.program);
      records.bind(RECORDS_UNIT);
      return strips.draw(count, corners, (start) => gl.uniform1ui(program.first, first + start));
    }
    const buffer = this.upload(points);
    gl.useProgram(this.strokes.program);
    gl.bindVertexArray(this.strokeArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const start = first * STROKE_BYTES;
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, STROKE_BYTES, start);
    gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, STROKE_BYTES, start + 8);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, STROKE_BYTES, start + 16);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, STROKE_BYTES, start + 20);
    // The next point is the end of the stroke.
    gl.vertexAttribIPointer(4, 2, gl.UNSIGNED_INT, STROKE_BYTES, start + STROKE_BYTES);
    gl.vertexAttribPointer(5, 1, gl.FLOAT, false, STROKE_BYTES, start + STROKE_BYTES + 20);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, corners, count);
    return 1;
  }

  private writeRecords(target: StrokeRecords, source: MapBuffer): void {
    if (target.source.version === source.version && target.source.length === source.length) return;
    const { gl } = this;
    // Four values are one record.
    const end = Math.ceil(source.length / 4) * 4;
    let words = source.data.subarray(0, end) as Uint32Array;
    if (words.length < end) (words = new Uint32Array(end)).set(source.data);
    gl.activeTexture(gl.TEXTURE0 + RECORDS_UNIT);
    target.records.write(words);
    target.source = { length: source.length, version: source.version };
    this.uploadBytes += words.byteLength;
  }

  private upload(source: MapBuffer): WebGLBuffer {
    const { gl } = this;
    let target = this.buffers.get(source);
    if (target === undefined) {
      const buffer = gl.createBuffer();
      if (buffer === null) throw new Error('The map buffers could not be allocated.');
      target = { buffer, byteLength: 0, length: 0, usedAt: 0, version: 0 };
      this.buffers.set(source, target);
    }
    target.usedAt = this.frameNumber;
    const byteLength = source.length * 4;
    if (target.version === source.version && target.length === source.length) return target.buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    let from = target.version === source.version ? target.length : 0;
    if (from === 0 || byteLength > target.byteLength) {
      // Leaves room only when more values followed before.
      if (byteLength > target.byteLength) target.byteLength = target.byteLength === 0 ? byteLength : Math.ceil(byteLength * 1.5 / 4) * 4;
      // New storage, so that the GPU can finish the last frame with the old one.
      gl.bufferData(gl.ARRAY_BUFFER, target.byteLength, gl.DYNAMIC_DRAW);
      from = 0;
    }
    if (source.length > from) gl.bufferSubData(gl.ARRAY_BUFFER, from * 4, source.data, from, source.length - from);
    this.uploadBytes += byteLength - from * 4;
    target.length = source.length;
    target.version = source.version;
    return target.buffer;
  }

  /** Binds the buffer of a part, with the values of some rows. */
  private bindPart(source: MapRowValues, part: number, firstRow: number, rowCount: number): void {
    const { gl } = this;
    let rows = this.rowValues.get(source);
    if (rows === undefined) this.rowValues.set(source, rows = { parts: [], usedAt: 0, version: source.version });
    if (rows.version !== source.version) {
      this.deleteParts(rows);
      rows.version = source.version;
    }
    rows.usedAt = this.frameNumber;
    const { size } = source;
    const length = Math.min(PART_ROWS, source.length - part * PART_ROWS);
    let target = rows.parts[part];
    if (target === undefined) {
      const buffer = gl.createBuffer();
      if (buffer === null) throw new Error('The map buffers could not be allocated.');
      rows.parts[part] = target = { buffer, byteLength: 0, uploaded: new UploadedRows(PART_ROWS) };
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    if (target.byteLength < length * size * 4) {
      // Leaves room only when more values followed before.
      target.byteLength = (target.byteLength === 0 ? length : PART_ROWS) * size * 4;
      gl.bufferData(gl.ARRAY_BUFFER, target.byteLength, gl.STATIC_DRAW);
      target.uploaded.clear();
    }
    target.uploaded.complete(firstRow, rowCount, length, (first, count) => {
      source.write(part * PART_ROWS + first, count, partWords);
      gl.bufferSubData(gl.ARRAY_BUFFER, first * size * 4, partWords, 0, count * size);
      this.uploadBytes += count * size * 4;
    });
  }

  private deleteParts({ parts }: GpuRows): void {
    for (const part of parts) if (part !== undefined) this.gl.deleteBuffer(part.buffer);
    parts.length = 0;
  }

  /** One bit per row. A new filter always brings a new buffer. */
  private bindFlags(source: RowFlags): FlagTexture {
    const { gl } = this;
    let target = this.flags.get(source);
    gl.activeTexture(gl.TEXTURE0);
    if (target === undefined || target.capacity < source.length) {
      if (target !== undefined) gl.deleteTexture(target.texture);
      const { capacity } = source;
      const texture = gl.createTexture();
      if (texture === null) throw new Error('The map filter could not be allocated.');
      target = { capacity, texture, uploaded: new UploadedRows(capacity), usedAt: 0 };
      this.flags.set(source, target);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, FLAG_WIDTH, capacity / PART_ROWS * FLAG_LINES);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, target.texture);
    }
    target.usedAt = this.frameNumber;
    return target;
  }

  /** The texture has to be bound. */
  private uploadFlags({ uploaded }: FlagTexture, source: RowFlags, firstRow: number, rowCount: number): void {
    const { gl } = this;
    uploaded.complete(firstRow, rowCount, source.length, (first, count) => {
      for (let from = first - first % 32, end; from < first + count; from = end) {
        const line = Math.floor(from / FLAG_LINE_ROWS);
        end = Math.min(first + count, (line + 1) * FLAG_LINE_ROWS);
        const words = source.readRange(from, end);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, from / 32 % FLAG_WIDTH, line, words.length, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, words);
        this.uploadBytes += words.byteLength;
      }
    });
  }

  private deleteUnused(): void {
    const { gl } = this;
    for (const [source, { buffer, usedAt }] of this.buffers) {
      if (usedAt === this.frameNumber) continue;
      gl.deleteBuffer(buffer);
      this.buffers.delete(source);
    }
    for (const [source, rows] of this.rowValues) {
      if (rows.usedAt === this.frameNumber) continue;
      this.deleteParts(rows);
      this.rowValues.delete(source);
    }
    for (const [source, { texture, usedAt }] of this.flags) {
      if (usedAt === this.frameNumber) continue;
      gl.deleteTexture(texture);
      this.flags.delete(source);
    }
  }
}

function createVertexArray(gl: WebGL2RenderingContext, attributes: number, divisor = 1): WebGLVertexArrayObject {
  const vertexArray = gl.createVertexArray();
  if (vertexArray === null) throw new Error('The map vertex arrays could not be allocated.');
  gl.bindVertexArray(vertexArray);
  for (let location = 0; location < attributes; location += 1) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribDivisor(location, divisor);
  }
  gl.bindVertexArray(null);
  return vertexArray;
}

function createStrokeRecords(gl: WebGL2RenderingContext): StrokeRecords {
  const program = createProgram(gl, ...createStrokeShaders('RECORDS'));
  gl.useProgram(program.program);
  gl.uniform1i(gl.getUniformLocation(program.program, 'u_records'), RECORDS_UNIT);
  return { program, records: new WebglRecords(gl, 'The map strokes', true), source: { length: 0, version: -1 }, strips: new WebglStrips(gl) };
}

function createProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): Program {
  const program = createWebglProgram(gl, vertexSource, fragmentSource);
  gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, 'Values'), 0);
  return { first: gl.getUniformLocation(program, 'u_first'), program };
}
