import {
  createMapBuffer, getPartWords, PART_FLAG_WORDS, PART_ROWS, STROKE_WORDS, UploadedRows, visitParts, type MapBuffer, type MapRowValues,
} from '../../m-map/core/buffers.js';
import type { MovingImagePurpose, MovingImageStep } from '../../m-map/core/movingImages.js';
import type { PointImageStep } from '../../m-map/core/pointImages.js';
import { MapRenderer, MAX_PENDING_FRAMES, type MapDrawMetrics } from '../../m-map/core/renderer.js';
import type { RowFlags } from '../../m-map/core/rowFlags.js';
import type { MapFrame, MapImage, MapImagePart, MapPart, MapPointPart } from '../../m-map/core/scene.js';
import { getStrokeEndSteps, MAP_UNIFORM_BYTES, writeMapUniforms } from '../../m-map/core/uniforms.js';
import { readWebgpuGpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { leaseWebgpuContext, type LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { createDeviceRestart } from '../../plot-engine-webgpu/core/deviceRestart.js';
import { WebgpuCoverage, type WebgpuCoverageImage } from '../../plot-engine-webgpu/core/coverage.js';
import { waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { writeData } from '../../plot-engine-webgpu/core/upload.js';
import { WebgpuTimestampProfiler } from '../../plot-engine-webgpu/core/timestampProfiler.js';
import { WebgpuMovingTarget } from './movingTarget.js';
import { MAP_WEBGPU_SHADER } from './shaders.js';
import type { MapWebgpuDiagnostics, MapWebgpuRendererOptions } from './types.js';

const DEPTH_FORMAT = 'depth24plus';
/** Lines need samples for smooth edges, points calculate them. */
const STROKE_SAMPLES = 4;
const STROKE_BYTES = STROKE_WORDS * 4;
const PART_FLAG_BYTES = PART_FLAG_WORDS * 4;

interface GpuBuffer {
  readonly buffer: GPUBuffer;
  /** Uploaded values. */
  length: number;
  usedAt: number;
  version: number;
}

/** Buffers for the rows that were visible so far. */
interface GpuRows {
  readonly parts: ({ readonly buffer: GPUBuffer; readonly uploaded: UploadedRows } | undefined)[];
  usedAt: number;
  version: number;
}

/** The bits of all rows, one part after the other. */
interface GpuFlags {
  readonly buffer: GPUBuffer;
  /** Rows with room in the buffer. */
  readonly capacity: number;
  readonly group: GPUBindGroup;
  readonly uploaded: UploadedRows;
  usedAt: number;
}

/** A value of the shaders per part, each at a place of its own. */
interface GpuUniforms {
  readonly buffer: GPUBuffer;
  readonly group: GPUBindGroup;
}

interface WebgpuImage extends MapImage {
  readonly image: WebgpuCoverageImage;
}

interface WebgpuMovingImage extends MapImage {
  readonly target: WebgpuMovingTarget;
  readonly texture: GPUTexture;
}

interface GpuResources {
  readonly buffers: Map<MapBuffer, GpuBuffer>;
  readonly flagLayout: GPUBindGroupLayout;
  readonly flags: Map<RowFlags, GpuFlags>;
  readonly layout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  /** Stands for no filter. */
  readonly noFlags: Pick<GpuFlags, 'buffer' | 'group'>;
  readonly pipelines: Map<string, GPURenderPipeline>;
  readonly rowValues: Map<MapRowValues, GpuRows>;
  readonly uniformLayout: GPUBindGroupLayout;
  readonly uniformStride: number;
  color: GPUTexture | null;
  /** Only for images of many rows. */
  coverage: WebgpuCoverage | null;
  depth: GPUTexture | null;
  imageUniforms: GpuUniforms | null;
  /** Only for gestures on a slow GPU. */
  /** Each with the uniforms of its last step. */
  readonly moving: Map<MovingImagePurpose, { readonly target: WebgpuMovingTarget; uniforms: GpuUniforms | null }>;
  pendingFrames: number;
  uniforms: GpuUniforms | null;
}

export class MapWebgpuRenderer extends MapRenderer {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  private context: LeasedWebgpuContext | null = null;
  private frameNumber = 0;
  private gpu: GpuResources | null = null;
  private gpuTimer: WebgpuTimestampProfiler | null = null;
  private image: { hasLevels: boolean; hasMarks: boolean; readonly levelCount: number } | null = null;
  /** The height of flat layers. */
  private readonly noAltitude = createMapBuffer(new Float32Array(1));
  private readonly restart: ReturnType<typeof createDeviceRestart>;
  private readonly settings: Pick<MapWebgpuRendererOptions, 'requestTimestampQuery' | 'sharedGpu'>;
  private uploadBytes = 0;

  constructor({ lifecycle, requestTimestampQuery, sharedGpu, ...options }: MapWebgpuRendererOptions) {
    super(options);
    this.restart = createDeviceRestart(() => this.initialize(), lifecycle);
    this.settings = { requestTimestampQuery, sharedGpu };
    this.interactive = this.initialize();
    this.ready = this.interactive;
    this.interactive.catch((error: unknown) => {
      if (!this.isDisposed) lifecycle?.onError?.(error);
    });
  }

  getDiagnostics(): MapWebgpuDiagnostics {
    return {
      canvasFormat: this.context?.format,
      initialized: this.gpu !== null,
      timestampQuerySupported: this.context?.timestampQuerySupported ?? false,
      uploadBytes: this.uploadBytes,
      ...readWebgpuGpuInfo(this.context?.adapter),
    };
  }

  /** Wait for work already submitted to this plot's GPU queue. */
  async waitForGpuIdle(): Promise<void> {
    await this.ready;
    if (this.context !== null) await waitForGpuWork(this.context.device.queue);
  }

  protected canDraw(): boolean {
    return this.context !== null && this.gpu !== null;
  }

  protected drawFrame(frame: MapFrame): MapDrawMetrics | null {
    const { context, gpu } = this;
    if (context === null || gpu === null) return null;
    const { canvasContext, device } = context;
    this.frameNumber += 1;
    this.uploadBytes = 0;
    const samples = getSamples(frame.parts);
    this.resizeTargets(device, gpu, context.format, samples);
    gpu.uniforms = writeUniforms(device, gpu, gpu.uniforms, frame, frame.parts);
    const encoder = device.createCommandEncoder({ label: 'map frame encoder' });
    const timing = this.gpuTimer?.beginFrame();
    const target = canvasContext.getCurrentTexture().createView();
    const [r, g, b, a] = this.scene.theme.backgroundColor;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        clearValue: { a, b: b * a, g: g * a, r: r * a },
        loadOp: 'clear',
        ...(gpu.color === null
          ? { storeOp: 'store', view: target }
          : { resolveTarget: target, storeOp: 'discard', view: gpu.color.createView() }),
      }],
      ...(gpu.depth && {
        depthStencilAttachment: {
          depthClearValue: 1, depthLoadOp: 'clear' as const, depthStoreOp: 'discard' as const, view: gpu.depth.createView(),
        },
      }),
      ...(timing ? { timestampWrites: timing.timestampWrites } : {}),
    });
    let drawCalls = 0;
    frame.parts.forEach((part, index) => {
      if (part.kind === 'image') {
        const target = { depthFormat: samples > 1 ? DEPTH_FORMAT : undefined, format: context.format, samples } as const;
        if (part.ground === undefined) gpu.coverage!.drawImage(pass, target, (part.image as WebgpuImage).image, 0, 0);
        else (part.image as WebgpuMovingImage).target.draw(pass, samples, (part.image as WebgpuMovingImage).texture, part.ground);
        for (const own of [...part.parts, ...part.kept ?? []]) this.keepRows(gpu, own);
        drawCalls += 1;
        return;
      }
      pass.setBindGroup(0, gpu.uniforms!.group, [index * gpu.uniformStride]);
      drawCalls += this.drawPart(device, gpu, pass, context.format, frame, part, part.kind === 'point' ? part.runs : [0, part.count - 1], samples);
    });
    pass.end();
    timing?.resolve(encoder);
    device.queue.submit([encoder.finish()]);
    timing?.submitted();
    for (const [source, { buffer, usedAt }] of gpu.buffers) {
      if (usedAt === this.frameNumber) continue;
      buffer.destroy();
      gpu.buffers.delete(source);
    }
    for (const [source, rows] of gpu.rowValues) {
      if (rows.usedAt === this.frameNumber) continue;
      destroyParts(rows);
      gpu.rowValues.delete(source);
    }
    for (const [source, { buffer, usedAt }] of gpu.flags) {
      if (usedAt === this.frameNumber) continue;
      buffer.destroy();
      gpu.flags.delete(source);
    }
    gpu.pendingFrames += 1;
    void waitForGpuWork(device.queue).catch(() => undefined).then(() => { gpu.pendingFrames -= 1; });
    return {
      drawCalls,
      gpuDurationMs: this.gpuTimer?.lastDurationMs,
      gpuTimerSupported: context.timestampQuerySupported,
      uploadBytes: this.uploadBytes,
    };
  }

  protected override isGpuBehind(): boolean {
    return (this.gpu?.pendingFrames ?? 0) >= MAX_PENDING_FRAMES;
  }

  uploadRows({ altitudes, flags, looks, positions }: MapPointPart, part: number, first: number, count: number): void {
    const { context, gpu } = this;
    if (context === null || gpu === null) return;
    const { device } = context;
    for (const values of [positions, looks, altitudes]) if (values !== null && 'write' in values) this.uploadPart(device, gpu, values, part, first, count);
    if (flags !== null) this.uploadFlags(device, this.getFlags(device, gpu, flags), flags, part * PART_ROWS + first, count);
  }

  async prepareImage(parts: readonly MapPointPart[]): Promise<void> {
    const { context, gpu } = this;
    if (context === null || gpu === null) return;
    const { device } = context;
    gpu.coverage ??= new WebgpuCoverage(device);
    await Promise.all(parts.map(async ({ altitudes, looks }) => {
      const options = [WebgpuCoverage.format, 'image', 1, !('data' in looks), altitudes !== null] as const;
      const key = getPipelineKey(options);
      if (!gpu.pipelines.has(key)) gpu.pipelines.set(key, await device.createRenderPipelineAsync(describePipeline(device, gpu, options)));
    })).catch(() => undefined);
  }

  beginImage({ heightPx, widthPx }: MapFrame, { levelCount }: { readonly levelCount: number }): void {
    const { context, gpu } = this;
    if (context === null || gpu === null) return;
    gpu.coverage ??= new WebgpuCoverage(context.device);
    gpu.coverage.prepareImage(widthPx, heightPx, levelCount);
    this.image = { hasLevels: false, hasMarks: false, levelCount };
  }

  drawImageStep(frame: MapFrame, { draws, isLast, isNext, isRefreshed }: PointImageStep): void {
    const { context, gpu } = this;
    if (context === null || gpu === null) return;
    const { device } = context;
    const coverage = gpu.coverage!;
    const image = this.image!;
    const encoder = device.createCommandEncoder({ label: 'map image encoder' });
    if (isRefreshed) coverage.encodeLevels(encoder, image.levelCount);
    image.hasLevels ||= isRefreshed;
    gpu.imageUniforms = writeUniforms(device, gpu, gpu.imageUniforms, frame, draws.map(({ part }) => part), image.hasLevels ? image.levelCount : 0);
    const { group } = gpu.imageUniforms;
    coverage.encodeMarks(encoder, { isFirst: !image.hasMarks, isLast, isNext }, (pass) => {
      pass.setBindGroup(2, coverage.vertexGroup);
      draws.forEach(({ part, runs }, index) => {
        pass.setBindGroup(0, group, [index * gpu.uniformStride]);
        const pipeline = getPipeline(device, gpu, WebgpuCoverage.format, 'image', 1, !('data' in part.looks), part.altitudes !== null);
        this.drawPoints(device, gpu, pass, part, runs, pipeline);
      });
    });
    image.hasMarks ||= isLast;
    device.queue.submit([encoder.finish()]);
  }

  endImage(): WebgpuImage {
    const image = this.gpu!.coverage!.takeImage();
    return { dispose: () => image.texture.destroy(), image };
  }

  releaseImageWork(): void {
    this.gpu?.coverage?.release();
  }

  beginMovingImage({ heightPx, parts, widthPx }: MapFrame, purpose: MovingImagePurpose): boolean {
    const { context, gpu } = this;
    if (context === null || gpu === null) return false;
    let own = gpu.moving.get(purpose);
    if (own === undefined) {
      own = { target: new WebgpuMovingTarget(context.device, context.format, DEPTH_FORMAT), uniforms: null };
      gpu.moving.set(purpose, own);
    }
    own.target.begin(widthPx, heightPx, getSamples(parts));
    return true;
  }

  drawMovingImageStep(frame: MapFrame, { draws }: MovingImageStep, purpose: MovingImagePurpose): void {
    const { context, gpu } = this;
    if (context === null || gpu === null) return;
    const { device } = context;
    const own = gpu.moving.get(purpose)!;
    const { target } = own;
    const encoder = device.createCommandEncoder({ label: 'map moving image encoder' });
    own.uniforms = writeUniforms(device, gpu, own.uniforms, frame, draws.map(({ part }) => part));
    const { group } = own.uniforms;
    const pass = target.beginStep(encoder);
    draws.forEach(({ part, runs }, index) => {
      pass.setBindGroup(0, group, [index * gpu.uniformStride]);
      this.drawPart(device, gpu, pass, context.format, frame, part, runs, target.samples);
    });
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  endMovingImage(purpose: MovingImagePurpose): WebgpuMovingImage {
    const { target } = this.gpu!.moving.get(purpose)!;
    const texture = target.end();
    return { dispose: () => texture.destroy(), target, texture };
  }

  releaseMovingImageWork(purpose: MovingImagePurpose): void {
    this.gpu?.moving.get(purpose)?.target.release();
  }

  async waitForGpu(): Promise<void> {
    if (this.context !== null) await waitForGpuWork(this.context.device.queue).catch(() => undefined);
  }

  protected release(): void {
    this.destroyResources();
    this.context?.release();
    this.context = null;
  }

  private drawPart(
    device: GPUDevice, gpu: GpuResources, pass: GPURenderPassEncoder, format: GPUTextureFormat, { pixelRatio, sizeScale }: MapFrame,
    part: MapPart, runs: readonly number[], samples: number,
  ): number {
    if (part.kind === 'stroke') {
      if (part.count < 2) return 0;
      const buffer = this.upload(device, gpu, part.points);
      pass.setPipeline(getPipeline(device, gpu, format, part.isPath ? 'path' : 'stroke', samples, true, true));
      pass.setBindGroup(1, gpu.noFlags.group, [0]);
      pass.setVertexBuffer(0, buffer);
      // The next point is the end of the stroke.
      pass.setVertexBuffer(1, buffer, STROKE_BYTES);
      const corners = 4 * (getStrokeEndSteps(part.maxWidth * sizeScale * pixelRatio) + 1);
      for (let index = 0; index < runs.length; index += 2) pass.draw(corners, runs[index + 1]!, 0, runs[index]!);
      return 1;
    }
    this.keepRows(gpu, part);
    if (runs.length === 0) return 0;
    return this.drawPoints(
      device, gpu, pass, part, runs, getPipeline(device, gpu, format, 'point', samples, !('data' in part.looks), part.altitudes !== null),
    );
  }

  /** Rows of an image stay on the GPU, since the next view needs them again. */
  private keepRows(gpu: GpuResources, part: MapPart): void {
    if (part.kind === 'stroke') {
      const buffer = gpu.buffers.get(part.points);
      if (buffer !== undefined) buffer.usedAt = this.frameNumber;
      return;
    }
    const { altitudes, flags, kept, looks, positions } = part;
    for (const values of [altitudes, looks, positions, ...kept]) {
      const rows = values !== null && 'write' in values ? gpu.rowValues.get(values) : undefined;
      if (rows !== undefined) rows.usedAt = this.frameNumber;
    }
    const target = flags === null ? undefined : gpu.flags.get(flags);
    if (target !== undefined) target.usedAt = this.frameNumber;
  }

  private drawPoints(
    device: GPUDevice, gpu: GpuResources, pass: GPURenderPassEncoder, { altitudes, flags, looks, positions }: MapPointPart, runs: readonly number[],
    pipeline: GPURenderPipeline,
  ): number {
    const isUniform = 'data' in looks;
    pass.setPipeline(pipeline);
    if (isUniform) pass.setVertexBuffer(1, this.upload(device, gpu, looks));
    if (altitudes === null) pass.setVertexBuffer(2, this.upload(device, gpu, this.noAltitude));
    const own = flags && this.getFlags(device, gpu, flags);
    let drawCalls = 0;
    let bound = -1;
    visitParts(runs, (index, first, count) => {
      if (own !== null) this.uploadFlags(device, own, flags!, index * PART_ROWS + first, count);
      const buffers = [positions, looks, altitudes].map((values) => (
        values !== null && 'write' in values ? this.uploadPart(device, gpu, values, index, first, count) : null));
      if (index !== bound) {
        bound = index;
        // The shader counts the rows from the start of the part.
        pass.setBindGroup(1, own?.group ?? gpu.noFlags.group, [own === null ? 0 : index * PART_FLAG_BYTES]);
        buffers.forEach((buffer, slot) => { if (buffer !== null) pass.setVertexBuffer(slot, buffer); });
      }
      pass.draw(4, count, 0, first);
      drawCalls += 1;
    });
    return drawCalls;
  }

  private getFlags(device: GPUDevice, gpu: GpuResources, source: RowFlags): GpuFlags {
    let target = gpu.flags.get(source);
    if (target === undefined || target.capacity < source.length) {
      target?.buffer.destroy();
      const { capacity } = source;
      target = { ...createFlagBuffer(device, gpu.flagLayout, capacity / 8), capacity, uploaded: new UploadedRows(capacity), usedAt: 0 };
      gpu.flags.set(source, target);
    }
    target.usedAt = this.frameNumber;
    return target;
  }

  private uploadFlags(device: GPUDevice, { buffer, uploaded }: GpuFlags, source: RowFlags, firstRow: number, rowCount: number): void {
    uploaded.complete(firstRow, rowCount, source.length, (first, count) => {
      const from = first - first % 32;
      const words = source.readRange(from, first + count);
      writeData(device.queue, buffer, from / 8, words);
      this.uploadBytes += words.byteLength;
    });
  }

  private upload(device: GPUDevice, gpu: GpuResources, source: MapBuffer): GPUBuffer {
    let target = gpu.buffers.get(source);
    const byteLength = Math.max(1, source.length) * 4;
    if (target === undefined || target.buffer.size < byteLength) {
      const isGrowing = target !== undefined;
      target?.buffer.destroy();
      target = {
        buffer: device.createBuffer({
          label: 'map values',
          // Leaves room only when more values followed before.
          size: isGrowing ? Math.min(device.limits.maxBufferSize, Math.ceil(byteLength * 1.5 / 4) * 4) : byteLength,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX,
        }),
        length: 0,
        usedAt: 0,
        version: 0,
      };
      gpu.buffers.set(source, target);
    }
    target.usedAt = this.frameNumber;
    if (target.version === source.version && target.length === source.length) return target.buffer;
    const from = target.version === source.version ? target.length : 0;
    if (source.length > from) {
      writeData(device.queue, target.buffer, from * 4, source.data.subarray(from, source.length));
    }
    this.uploadBytes += (source.length - from) * 4;
    target.length = source.length;
    target.version = source.version;
    return target.buffer;
  }

  /** The buffer of a part, with the values of some rows. */
  private uploadPart(device: GPUDevice, gpu: GpuResources, source: MapRowValues, part: number, firstRow: number, rowCount: number): GPUBuffer {
    let rows = gpu.rowValues.get(source);
    if (rows === undefined) gpu.rowValues.set(source, rows = { parts: [], usedAt: 0, version: source.version });
    if (rows.version !== source.version) {
      destroyParts(rows);
      rows.version = source.version;
    }
    rows.usedAt = this.frameNumber;
    const { size } = source;
    const length = Math.min(PART_ROWS, source.length - part * PART_ROWS);
    let target = rows.parts[part];
    if (target === undefined || target.buffer.size < length * size * 4) {
      target?.buffer.destroy();
      rows.parts[part] = target = {
        buffer: device.createBuffer({
          label: 'map rows',
          // Leaves room only when more values followed before.
          size: (target === undefined ? length : PART_ROWS) * size * 4,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX,
        }),
        uploaded: new UploadedRows(PART_ROWS),
      };
    }
    const { buffer, uploaded } = target;
    const partWords = getPartWords();
    uploaded.complete(firstRow, rowCount, length, (first, count) => {
      source.write(part * PART_ROWS + first, count, partWords);
      device.queue.writeBuffer(buffer, first * size * 4, partWords, 0, count * size);
      this.uploadBytes += count * size * 4;
    });
    return buffer;
  }

  private async initialize(): Promise<void> {
    const startedAt = performance.now();
    const { requestTimestampQuery, sharedGpu } = this.settings;
    const context = await leaseWebgpuContext({
      alphaMode: 'premultiplied',
      canvas: this.canvas,
      onDeviceLost: (info) => {
        if (this.isDisposed) return;
        this.destroyResources();
        this.context = null;
        void this.restart(info);
      },
      requestTimestampQuery,
      sharedGpu,
    });
    if (this.isDisposed) {
      context.release();
      return;
    }
    this.context = context;
    this.gpuTimer = new WebgpuTimestampProfiler(context.device, context.timestampQuerySupported);
    this.gpu = createResources(context.device);
    this.useSoftware(readWebgpuGpuInfo(context.adapter));
    this.emitMetrics({
      durationMs: performance.now() - startedAt, gpuTimerSupported: context.timestampQuerySupported, phase: 'init',
    });
    this.draw(false);
    await waitForGpuWork(context.device.queue);
  }

  private destroyResources(): void {
    const { gpu } = this;
    this.resetImages();
    this.gpuTimer?.dispose();
    this.gpuTimer = null;
    this.gpu = null;
    if (gpu === null) return;
    gpu.color?.destroy();
    gpu.depth?.destroy();
    gpu.uniforms?.buffer.destroy();
    gpu.imageUniforms?.buffer.destroy();
    gpu.coverage?.destroy();
    for (const { target, uniforms } of gpu.moving.values()) {
      target.destroy();
      uniforms?.buffer.destroy();
    }
    for (const { buffer } of [...gpu.buffers.values(), ...gpu.flags.values(), gpu.noFlags]) buffer.destroy();
    for (const rows of gpu.rowValues.values()) destroyParts(rows);
  }

  private resizeTargets(device: GPUDevice, gpu: GpuResources, format: GPUTextureFormat, samples: number): void {
    const { height, width } = this.canvas;
    const needsTargets = samples > 1;
    if (needsTargets === (gpu.color !== null) && (gpu.color === null || (gpu.color.width === width && gpu.color.height === height))) return;
    gpu.color?.destroy();
    gpu.depth?.destroy();
    const settings = { sampleCount: samples, size: { height, width }, usage: GPUTextureUsage.RENDER_ATTACHMENT };
    gpu.color = needsTargets ? device.createTexture({ ...settings, format, label: 'map samples' }) : null;
    gpu.depth = needsTargets ? device.createTexture({ ...settings, format: DEPTH_FORMAT, label: 'map order' }) : null;
  }
}

const getSamples = (parts: MapFrame['parts']): number => (parts.some(({ kind }) => kind === 'stroke') ? STROKE_SAMPLES : 1);

/** Uses the last buffer again when it is large enough. */
function writeUniforms(
  device: GPUDevice, { uniformLayout, uniformStride }: GpuResources, last: GpuUniforms | null, frame: MapFrame,
  parts: readonly (MapImagePart | MapPart)[], levelCount = 0,
): GpuUniforms {
  const size = Math.max(1, parts.length) * uniformStride;
  let uniforms = last;
  if (uniforms === null || uniforms.buffer.size < size) {
    uniforms?.buffer.destroy();
    const buffer = device.createBuffer({ label: 'map uniforms', size: size * 2, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
    uniforms = {
      buffer, group: device.createBindGroup({ entries: [{ binding: 0, resource: { buffer, size: MAP_UNIFORM_BYTES } }], layout: uniformLayout }),
    };
  }
  const data = new ArrayBuffer(size);
  parts.forEach((part, index) => {
    if (part.kind !== 'image') writeMapUniforms(frame, part, data, index * uniformStride, levelCount);
  });
  device.queue.writeBuffer(uniforms.buffer, 0, data);
  return uniforms;
}

function destroyParts({ parts }: GpuRows): void {
  for (const part of parts) part?.buffer.destroy();
  parts.length = 0;
}

function createFlagBuffer(device: GPUDevice, layout: GPUBindGroupLayout, size: number): Pick<GpuFlags, 'buffer' | 'group'> {
  const buffer = device.createBuffer({ label: 'map flags', size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
  return { buffer, group: device.createBindGroup({ entries: [{ binding: 0, resource: { buffer, size: PART_FLAG_BYTES } }], layout }) };
}

function createResources(device: GPUDevice): GpuResources {
  const uniformLayout = device.createBindGroupLayout({
    entries: [{
      binding: 0,
      buffer: { hasDynamicOffset: true, minBindingSize: MAP_UNIFORM_BYTES, type: 'uniform' },
      visibility: GPUShaderStage.VERTEX,
    }],
  });
  const flagLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, buffer: { hasDynamicOffset: true, minBindingSize: PART_FLAG_BYTES, type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX }],
  });
  return {
    buffers: new Map(),
    color: null,
    coverage: null,
    depth: null,
    flagLayout,
    flags: new Map(),
    imageUniforms: null,
    layout: device.createPipelineLayout({ bindGroupLayouts: [uniformLayout, flagLayout] }),
    module: device.createShaderModule({ code: MAP_WEBGPU_SHADER, label: 'map shader' }),
    moving: new Map(),
    noFlags: createFlagBuffer(device, flagLayout, PART_FLAG_BYTES),
    pendingFrames: 0,
    pipelines: new Map(),
    rowValues: new Map(),
    uniformLayout,
    uniforms: null,
    uniformStride: Math.ceil(MAP_UNIFORM_BYTES / device.limits.minUniformBufferOffsetAlignment) *
      device.limits.minUniformBufferOffsetAlignment,
  };
}

type PipelineOptions = readonly [
  format: GPUTextureFormat, kind: 'image' | 'path' | 'point' | 'stroke', samples: number, hasLooks: boolean, hasAltitudes: boolean,
];

const getPipelineKey = ([, kind, samples, hasLooks, hasAltitudes]: PipelineOptions): string => `${kind} ${samples} ${hasLooks} ${hasAltitudes}`;

function getPipeline(device: GPUDevice, gpu: GpuResources, ...options: PipelineOptions): GPURenderPipeline {
  const key = getPipelineKey(options);
  let pipeline = gpu.pipelines.get(key);
  if (pipeline === undefined) gpu.pipelines.set(key, pipeline = device.createRenderPipeline(describePipeline(device, gpu, options)));
  return pipeline;
}

function describePipeline(
  device: GPUDevice, { coverage, flagLayout, layout, module, uniformLayout }: GpuResources, options: PipelineOptions,
): GPURenderPipelineDescriptor {
  const [format, kind, samples, hasLooks, hasAltitudes] = options;
  const isPoint = kind === 'image' || kind === 'point';
  return {
    // Paths have one color even where they cross themselves.
    ...(samples > 1 && {
      depthStencil: {
        depthCompare: kind === 'path' ? 'less' as const : 'always' as const, depthWriteEnabled: kind === 'path', format: DEPTH_FORMAT,
      },
    }),
    fragment: {
      entryPoint: isPoint ? 'pointFragment' : 'strokeFragment',
      module,
      targets: [{
        blend: {
          alpha: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
          color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
        },
        format,
      }],
    },
    label: `map ${getPipelineKey(options)}`,
    layout: kind === 'image' ? device.createPipelineLayout({ bindGroupLayouts: [uniformLayout, flagLayout, coverage!.vertexLayout] }) : layout,
    multisample: { count: samples },
    primitive: { topology: 'triangle-strip' },
    vertex: {
      // A buffer with a step of 0 has one value for all rows.
      buffers: isPoint ? [
        { arrayStride: 8, attributes: [{ format: 'uint32x2', offset: 0, shaderLocation: 0 }], stepMode: 'instance' },
        { arrayStride: hasLooks ? 8 : 0, attributes: [{ format: 'uint32x2', offset: 0, shaderLocation: 1 }], stepMode: 'instance' },
        { arrayStride: hasAltitudes ? 4 : 0, attributes: [{ format: 'float32', offset: 0, shaderLocation: 2 }], stepMode: 'instance' },
      ] : [
        {
          arrayStride: STROKE_BYTES,
          attributes: [
            { format: 'uint32x2', offset: 0, shaderLocation: 0 },
            { format: 'uint32x2', offset: 8, shaderLocation: 1 },
            { format: 'uint32', offset: 16, shaderLocation: 2 },
            { format: 'float32', offset: 20, shaderLocation: 3 },
          ],
          stepMode: 'instance',
        },
        {
          arrayStride: STROKE_BYTES,
          attributes: [
            { format: 'uint32x2', offset: 0, shaderLocation: 4 },
            { format: 'float32', offset: 20, shaderLocation: 5 },
          ],
          stepMode: 'instance',
        },
      ],
      entryPoint: isPoint ? `${kind}Vertex` : 'strokeVertex',
      module,
    },
  };
}
