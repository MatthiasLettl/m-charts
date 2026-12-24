import { createMapBuffer, STROKE_WORDS, type MapBuffer } from '../../m-map/core/buffers.js';
import { MapRenderer, MAX_PENDING_FRAMES, type MapDrawMetrics } from '../../m-map/core/renderer.js';
import type { MapFrame, MapPart } from '../../m-map/core/scene.js';
import { getStrokeEndSteps, MAP_UNIFORM_BYTES, writeMapUniforms } from '../../m-map/core/uniforms.js';
import { readWebgpuGpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { leaseWebgpuContext, type LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { WebgpuTimestampProfiler } from '../../plot-engine-webgpu/core/timestampProfiler.js';
import { MAP_WEBGPU_SHADER } from './shaders.js';
import type { MapWebgpuDiagnostics, MapWebgpuRendererOptions } from './types.js';

const DEPTH_FORMAT = 'depth24plus';
/** Lines need samples for smooth edges, points calculate them. */
const STROKE_SAMPLES = 4;
const STROKE_BYTES = STROKE_WORDS * 4;
/** WebGPU guarantees this size. Larger tables have to ask for more. */
const DEFAULT_MAX_BUFFER_BYTES = 2 ** 28;

interface GpuBuffer {
  readonly buffer: GPUBuffer;
  /** Uploaded values. */
  length: number;
  usedAt: number;
  version: number;
}

interface GpuResources {
  readonly buffers: Map<MapBuffer, GpuBuffer>;
  readonly flagLayout: GPUBindGroupLayout;
  readonly layout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  readonly pipelines: Map<string, GPURenderPipeline>;
  readonly uniformLayout: GPUBindGroupLayout;
  readonly uniformStride: number;
  color: GPUTexture | null;
  depth: GPUTexture | null;
  pendingFrames: number;
  uniformGroup: GPUBindGroup | null;
  uniforms: GPUBuffer | null;
}

export class MapWebgpuRenderer extends MapRenderer {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  private context: LeasedWebgpuContext | null = null;
  private readonly flagGroups = new WeakMap<GPUBuffer, GPUBindGroup>();
  private frameNumber = 0;
  private gpu: GpuResources | null = null;
  private gpuTimer: WebgpuTimestampProfiler | null = null;
  /** Stands for no filter, and for the height of flat layers. */
  private readonly noFlags = createMapBuffer(new Uint32Array(1));
  private readonly noAltitude = createMapBuffer(new Float32Array(1));
  private readonly settings: Pick<MapWebgpuRendererOptions, 'lifecycle' | 'requestTimestampQuery' | 'sharedGpu'>;
  private uploadBytes = 0;

  constructor({ lifecycle, requestTimestampQuery, sharedGpu, ...options }: MapWebgpuRendererOptions) {
    super(options);
    this.settings = { lifecycle, requestTimestampQuery, sharedGpu };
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

  protected drawFrame(frame: MapFrame): MapDrawMetrics | null {
    const { context, gpu } = this;
    if (context === null || gpu === null) return null;
    const { canvasContext, device } = context;
    this.frameNumber += 1;
    this.uploadBytes = 0;
    const samples = frame.parts.some(({ kind }) => kind === 'stroke') ? STROKE_SAMPLES : 1;
    this.resizeTargets(device, gpu, context.format, samples);
    this.writeUniforms(device, gpu, frame);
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
      pass.setBindGroup(0, gpu.uniformGroup, [index * gpu.uniformStride]);
      drawCalls += this.drawPart(device, gpu, pass, context.format, frame, part, samples);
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

  protected release(): void {
    this.destroyResources();
    this.context?.release();
    this.context = null;
  }

  private drawPart(
    device: GPUDevice, gpu: GpuResources, pass: GPURenderPassEncoder, format: GPUTextureFormat, { pixelRatio, sizeScale }: MapFrame,
    part: MapPart, samples: number,
  ): number {
    if (part.kind === 'stroke') {
      if (part.count < 2) return 0;
      const buffer = this.upload(device, gpu, part.points);
      pass.setPipeline(getPipeline(device, gpu, format, part.isPath ? 'path' : 'stroke', samples, true, true));
      pass.setBindGroup(1, this.getFlags(device, gpu, this.noFlags));
      pass.setVertexBuffer(0, buffer);
      // The next point is the end of the stroke.
      pass.setVertexBuffer(1, buffer, STROKE_BYTES);
      pass.draw(4 * (getStrokeEndSteps(part.maxWidth * sizeScale * pixelRatio) + 1), part.count - 1);
      return 1;
    }
    const { altitudes, flags, looks, positions, runs } = part;
    const positionBuffer = this.upload(device, gpu, positions);
    const lookBuffer = this.upload(device, gpu, looks);
    const altitudeBuffer = this.upload(device, gpu, altitudes ?? this.noAltitude);
    const flagGroup = this.getFlags(device, gpu, flags ?? this.noFlags);
    if (runs.length === 0) return 0;
    pass.setPipeline(getPipeline(device, gpu, format, 'point', samples, looks.length > 2, altitudes !== null));
    pass.setBindGroup(1, flagGroup);
    pass.setVertexBuffer(0, positionBuffer);
    pass.setVertexBuffer(1, lookBuffer);
    pass.setVertexBuffer(2, altitudeBuffer);
    for (let index = 0; index < runs.length; index += 2) pass.draw(4, runs[index + 1]!, 0, runs[index]!);
    return runs.length / 2;
  }

  private getFlags(device: GPUDevice, gpu: GpuResources, source: MapBuffer): GPUBindGroup {
    const buffer = this.upload(device, gpu, source);
    let group = this.flagGroups.get(buffer);
    if (group === undefined) {
      group = device.createBindGroup({ entries: [{ binding: 0, resource: { buffer } }], layout: gpu.flagLayout });
      this.flagGroups.set(buffer, group);
    }
    return group;
  }

  private upload(device: GPUDevice, gpu: GpuResources, source: MapBuffer): GPUBuffer {
    let target = gpu.buffers.get(source);
    const byteLength = Math.max(4, source.length * 4);
    if (target === undefined || target.buffer.size < byteLength) {
      const isGrowing = target !== undefined;
      target?.buffer.destroy();
      target = {
        buffer: device.createBuffer({
          label: 'map values',
          // Leaves room only when more values followed before.
          size: isGrowing ? Math.min(device.limits.maxBufferSize, Math.ceil(byteLength * 1.5 / 4) * 4) : byteLength,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX,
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
      device.queue.writeBuffer(target.buffer, from * 4, source.data as Uint32Array<ArrayBuffer>, from, source.length - from);
    }
    this.uploadBytes += (source.length - from) * 4;
    target.length = source.length;
    target.version = source.version;
    return target.buffer;
  }

  private async initialize(): Promise<void> {
    const startedAt = performance.now();
    const { lifecycle, requestTimestampQuery, sharedGpu } = this.settings;
    const tableBytes = this.scene.rowCount * 8;
    const context = await leaseWebgpuContext({
      alphaMode: 'premultiplied',
      canvas: this.canvas,
      onDeviceLost: (info) => {
        if (this.isDisposed) return;
        this.destroyResources();
        this.context = null;
        lifecycle?.onContextLost?.(info);
        if (info.reason === 'destroyed') return;
        this.initialize().then(() => lifecycle?.onContextRestored?.(), (error: unknown) => lifecycle?.onError?.(error));
      },
      requestTimestampQuery,
      ...(tableBytes > DEFAULT_MAX_BUFFER_BYTES && { requiredBufferSize: tableBytes }),
      sharedGpu,
    });
    if (this.isDisposed) {
      context.release();
      return;
    }
    this.context = context;
    this.gpuTimer = new WebgpuTimestampProfiler(context.device, context.timestampQuerySupported);
    this.gpu = createResources(context.device);
    this.emitMetrics({
      durationMs: performance.now() - startedAt, gpuTimerSupported: context.timestampQuerySupported, phase: 'init',
    });
    this.render();
    await waitForGpuWork(context.device.queue);
  }

  private destroyResources(): void {
    const { gpu } = this;
    this.gpuTimer?.dispose();
    this.gpuTimer = null;
    this.gpu = null;
    if (gpu === null) return;
    gpu.color?.destroy();
    gpu.depth?.destroy();
    gpu.uniforms?.destroy();
    for (const { buffer } of gpu.buffers.values()) buffer.destroy();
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

  private writeUniforms(device: GPUDevice, gpu: GpuResources, frame: MapFrame): void {
    const size = Math.max(1, frame.parts.length) * gpu.uniformStride;
    if (gpu.uniforms === null || gpu.uniforms.size < size) {
      gpu.uniforms?.destroy();
      gpu.uniforms = device.createBuffer({ label: 'map uniforms', size: size * 2, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
      gpu.uniformGroup = device.createBindGroup({
        entries: [{ binding: 0, resource: { buffer: gpu.uniforms, size: MAP_UNIFORM_BYTES } }],
        layout: gpu.uniformLayout,
      });
    }
    const data = new ArrayBuffer(size);
    frame.parts.forEach((part, index) => writeMapUniforms(frame, part, data, index * gpu.uniformStride));
    device.queue.writeBuffer(gpu.uniforms, 0, data);
  }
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
    entries: [{ binding: 0, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX }],
  });
  return {
    buffers: new Map(),
    color: null,
    depth: null,
    flagLayout,
    layout: device.createPipelineLayout({ bindGroupLayouts: [uniformLayout, flagLayout] }),
    module: device.createShaderModule({ code: MAP_WEBGPU_SHADER, label: 'map shader' }),
    pendingFrames: 0,
    pipelines: new Map(),
    uniformGroup: null,
    uniformLayout,
    uniforms: null,
    uniformStride: Math.ceil(MAP_UNIFORM_BYTES / device.limits.minUniformBufferOffsetAlignment) *
      device.limits.minUniformBufferOffsetAlignment,
  };
}

function getPipeline(
  device: GPUDevice, gpu: GpuResources, format: GPUTextureFormat, kind: 'path' | 'point' | 'stroke', samples: number,
  hasLooks: boolean, hasAltitudes: boolean,
): GPURenderPipeline {
  const key = `${kind} ${samples} ${hasLooks} ${hasAltitudes}`;
  let pipeline = gpu.pipelines.get(key);
  if (pipeline === undefined) {
    const { layout, module } = gpu;
    const name = kind === 'point' ? 'point' : 'stroke';
    pipeline = device.createRenderPipeline({
      // Paths have one color even where they cross themselves.
      ...(samples > 1 && {
        depthStencil: {
          depthCompare: kind === 'path' ? 'less' as const : 'always' as const, depthWriteEnabled: kind === 'path', format: DEPTH_FORMAT,
        },
      }),
      fragment: {
        entryPoint: `${name}Fragment`,
        module,
        targets: [{
          blend: {
            alpha: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
            color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
          },
          format,
        }],
      },
      label: `map ${key}`,
      layout,
      multisample: { count: samples },
      primitive: { topology: 'triangle-strip' },
      vertex: {
        // A buffer with a step of 0 has one value for all rows.
        buffers: kind === 'point' ? [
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
        entryPoint: `${name}Vertex`,
        module,
      },
    });
    gpu.pipelines.set(key, pipeline);
  }
  return pipeline;
}
