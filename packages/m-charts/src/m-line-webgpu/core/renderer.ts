import { getLineEndSteps } from '../../m-line/core/webglRenderer.js';
import { LINE_POINT_BYTES, type LinePoints } from '../../m-line/core/linePoints.js';
import { isWorthKeeping, LineRenderer, type DrawnFrame, type LineDrawMetrics, type LineDrawTask } from '../../m-line/core/lineRenderer.js';
import type { LineDraw } from '../../m-line/core/lineScene.js';
import { readWebgpuGpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { leaseWebgpuContext, type LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { createDeviceRestart } from '../../plot-engine-webgpu/core/deviceRestart.js';
import { waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { writeData } from '../../plot-engine-webgpu/core/upload.js';
import { WebgpuTimestampProfiler } from '../../plot-engine-webgpu/core/timestampProfiler.js';
import { LINE_WEBGPU_SHADER, PICTURE_WEBGPU_SHADER } from './shaders.js';
import type { LineWebgpuDiagnostics, LineWebgpuRendererOptions } from './types.js';

const SAMPLE_COUNT = 4;
const DEPTH_FORMAT = 'depth24plus';
const UNIFORM_BYTES = 48;

interface PointBuffer {
  readonly buffer: GPUBuffer;
  version: number;
}

interface GpuResources {
  readonly areaPipeline: GPURenderPipeline;
  readonly bindGroupLayout: GPUBindGroupLayout;
  readonly buffers: Map<LinePoints, PointBuffer>;
  readonly dashPipeline: GPURenderPipeline;
  readonly linePipeline: GPURenderPipeline;
  readonly uniformStride: number;
  bindGroup: GPUBindGroup | null;
  /** The lines while only the pointer moves, since many of them take long to draw again. */
  picture: { readonly bindGroup: GPUBindGroup; readonly texture: GPUTexture } | null;
  readonly picturePipeline: GPURenderPipeline;
  color: GPUTexture | null;
  depth: GPUTexture | null;
  uniforms: GPUBuffer | null;
  pendingFrames: number;
}

export class LineWebgpuRenderer extends LineRenderer {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  private context: LeasedWebgpuContext | null = null;
  private gpu: GpuResources | null = null;
  private gpuTimer: WebgpuTimestampProfiler | null = null;
  private readonly restart: ReturnType<typeof createDeviceRestart>;
  private readonly settings: Pick<LineWebgpuRendererOptions, 'requestTimestampQuery' | 'sharedGpu'>;
  private uploadBytes = 0;

  constructor({ lifecycle, requestTimestampQuery, sharedGpu, ...options }: LineWebgpuRendererOptions) {
    super(options);
    this.restart = createDeviceRestart(() => this.initialize(), lifecycle);
    this.settings = { requestTimestampQuery, sharedGpu };
    this.interactive = this.initialize();
    this.ready = this.interactive;
    this.interactive.catch((error: unknown) => {
      if (!this.isDisposed) lifecycle?.onError?.(error);
    });
  }

  getDiagnostics(): LineWebgpuDiagnostics {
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

  protected drawFrame({ draws, hoverDraws }: DrawnFrame, { hasSameLines }: LineDrawTask): LineDrawMetrics | null {
    const { context, gpu } = this;
    if (context === null || gpu === null) return null;
    const { canvasContext, device } = context;
    for (const [points, { buffer }] of gpu.buffers) {
      if (!points.isReleased) continue;
      buffer.destroy();
      gpu.buffers.delete(points);
    }
    const all = [...draws, ...hoverDraws];
    let uploadBytes = 0;
    for (const { points } of all) uploadBytes += upload(device, gpu.buffers, points);
    this.uploadBytes = uploadBytes;
    this.resizeTargets(device, gpu, context.format);
    this.writeUniforms(device, gpu, all);

    const encoder = device.createCommandEncoder({ label: 'line frame encoder' });
    const timing = this.gpuTimer?.beginFrame();
    const [r, g, b, a] = this.theme.backgroundColor;
    const target = canvasContext.getCurrentTexture();
    const drawPass = (texture: GPUTexture, timestampWrites: GPURenderPassTimestampWrites | undefined, drawParts: (pass: GPURenderPassEncoder) => void) => {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ clearValue: { a, b, g, r }, loadOp: 'clear', resolveTarget: texture.createView(), storeOp: 'discard', view: gpu.color!.createView() }],
        depthStencilAttachment: { depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard', view: gpu.depth!.createView() },
        ...(timestampWrites && { timestampWrites }),
      });
      drawParts(pass);
      pass.end();
    };
    const drawParts = (pass: GPURenderPassEncoder, from: number, end: number) => {
      for (let index = from; index < end; index += 1) {
        const { count, first, kind, points, scissor } = all[index]!;
        const [x, y, width, height] = clipScissor(scissor, this.canvas);
        if (width <= 0 || height <= 0) continue;
        const { buffer } = gpu.buffers.get(points)!;
        pass.setPipeline(kind === 'area' ? gpu.areaPipeline : points.hasDashes ? gpu.dashPipeline : gpu.linePipeline);
        pass.setBindGroup(0, gpu.bindGroup, [index * gpu.uniformStride]);
        pass.setScissorRect(x, y, width, height);
        pass.setVertexBuffer(0, buffer, first * LINE_POINT_BYTES);
        pass.setVertexBuffer(1, buffer, (first + 1) * LINE_POINT_BYTES);
        pass.draw(kind === 'area' ? 6 : 4 * (getLineEndSteps(kind, points.maxWidthPx) + 1), count - 1);
      }
    };
    if (!hasSameLines || !isWorthKeeping(draws)) {
      gpu.picture?.texture.destroy();
      gpu.picture = null;
      drawPass(target, timing?.timestampWrites, (pass) => { drawParts(pass, 0, all.length); });
    } else {
      if (gpu.picture === null) {
        gpu.picture = createPicture(device, gpu.picturePipeline, target);
        drawPass(gpu.picture.texture, undefined, (pass) => { drawParts(pass, 0, draws.length); });
      }
      const { bindGroup } = gpu.picture;
      drawPass(target, timing?.timestampWrites, (pass) => {
        pass.setPipeline(gpu.picturePipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3);
        drawParts(pass, draws.length, all.length);
      });
    }
    timing?.resolve(encoder);
    device.queue.submit([encoder.finish()]);
    timing?.submitted();
    gpu.pendingFrames += 1;
    void waitForGpuWork(device.queue).catch(() => undefined).then(() => { gpu.pendingFrames -= 1; });
    return {
      drawCalls: all.length,
      gpuDurationMs: this.gpuTimer?.lastDurationMs,
      gpuTimerSupported: context.timestampQuerySupported,
      uploadBytes,
    };
  }

  protected countPendingFrames(): number {
    return this.gpu?.pendingFrames ?? 0;
  }

  protected release(): void {
    this.destroyResources();
    this.context?.release();
    this.context = null;
  }

  private async initialize(): Promise<void> {
    const startedAt = performance.now();
    const { requestTimestampQuery, sharedGpu } = this.settings;
    const context = await leaseWebgpuContext({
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
    this.gpu = createResources(context);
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
    // Their points were only on the GPU.
    this.scene.releasePictures();
    gpu.color?.destroy();
    gpu.depth?.destroy();
    gpu.picture?.texture.destroy();
    for (const { buffer } of gpu.buffers.values()) buffer.destroy();
    gpu.uniforms?.destroy();
  }

  private resizeTargets(device: GPUDevice, gpu: GpuResources, format: GPUTextureFormat): void {
    const { height, width } = this.canvas;
    if (gpu.color?.width === width && gpu.color.height === height) return;
    gpu.color?.destroy();
    gpu.depth?.destroy();
    const settings = { sampleCount: SAMPLE_COUNT, size: { height, width }, usage: GPUTextureUsage.RENDER_ATTACHMENT };
    gpu.color = device.createTexture({ ...settings, format, label: 'line samples' });
    gpu.depth = device.createTexture({ ...settings, format: DEPTH_FORMAT, label: 'line order' });
  }

  private writeUniforms(
    device: GPUDevice, gpu: GpuResources, all: readonly LineDraw[],
  ): void {
    const size = Math.max(1, all.length) * gpu.uniformStride;
    if (gpu.uniforms === null || gpu.uniforms.size < size) {
      gpu.uniforms?.destroy();
      gpu.uniforms = device.createBuffer({ label: 'line uniforms', size: size * 2, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
      gpu.bindGroup = device.createBindGroup({
        entries: [{ binding: 0, resource: { buffer: gpu.uniforms, size: UNIFORM_BYTES } }],
        layout: gpu.bindGroupLayout,
      });
    }
    const data = new DataView(new ArrayBuffer(size));
    all.forEach(({ baselinePx, kind, opacity, points, transform }, index) => {
      const at = index * gpu.uniformStride;
      data.setFloat32(at, this.canvas.width, true);
      data.setFloat32(at + 4, this.canvas.height, true);
      data.setFloat32(at + 8, opacity, true);
      data.setFloat32(at + 12, baselinePx, true);
      data.setFloat32(at + 16, transform.scaleX, true);
      data.setFloat32(at + 20, transform.scaleY, true);
      data.setFloat32(at + 24, transform.x, true);
      data.setFloat32(at + 28, transform.y, true);
      data.setInt32(at + 32, getLineEndSteps(kind, points.maxWidthPx), true);
    });
    device.queue.writeBuffer(gpu.uniforms, 0, data.buffer);
  }
}

function createResources({ device, format }: LeasedWebgpuContext): GpuResources {
  const module = device.createShaderModule({ code: LINE_WEBGPU_SHADER, label: 'line shader' });
  const pictureModule = device.createShaderModule({ code: PICTURE_WEBGPU_SHADER, label: 'line picture shader' });
  const bindGroupLayout = device.createBindGroupLayout({
    entries: [{
      binding: 0,
      buffer: { hasDynamicOffset: true, minBindingSize: UNIFORM_BYTES, type: 'uniform' },
      visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
    }],
  });
  const createPipeline = (name: 'area' | 'line', topology: GPUPrimitiveTopology, fragment = `${name}Fragment`) => device.createRenderPipeline({
    depthStencil: { depthCompare: 'less', depthWriteEnabled: true, format: DEPTH_FORMAT },
    fragment: {
      entryPoint: fragment,
      module,
      targets: [{
        blend: {
          alpha: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
          color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'src-alpha' },
        },
        format,
      }],
    },
    label: `${name} pipeline`,
    layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
    multisample: { count: SAMPLE_COUNT },
    primitive: { topology },
    vertex: {
      buffers: [
        {
          arrayStride: LINE_POINT_BYTES,
          attributes: [
            { format: 'float32x2', offset: 0, shaderLocation: 0 },
            { format: 'unorm8x4', offset: 8, shaderLocation: 1 },
            { format: 'uint32', offset: 12, shaderLocation: 2 },
            { format: 'float32', offset: 16, shaderLocation: 3 },
          ],
          stepMode: 'instance',
        },
        // The next point is the end of the segment.
        {
          arrayStride: LINE_POINT_BYTES,
          attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 4 }],
          stepMode: 'instance',
        },
      ],
      entryPoint: `${name}Vertex`,
      module,
    },
  });
  return {
    areaPipeline: createPipeline('area', 'triangle-list'),
    bindGroup: null,
    bindGroupLayout,
    buffers: new Map(),
    color: null,
    dashPipeline: createPipeline('line', 'triangle-strip'),
    depth: null,
    linePipeline: createPipeline('line', 'triangle-strip', 'solidFragment'),
    uniforms: null,
    uniformStride: Math.max(UNIFORM_BYTES, device.limits.minUniformBufferOffsetAlignment),
    pendingFrames: 0,
    picture: null,
    picturePipeline: device.createRenderPipeline({
      depthStencil: { depthCompare: 'always', depthWriteEnabled: false, format: DEPTH_FORMAT },
      fragment: { entryPoint: 'pictureFragment', module: pictureModule, targets: [{ format }] },
      label: 'line picture pipeline', layout: 'auto', multisample: { count: SAMPLE_COUNT }, vertex: { entryPoint: 'pictureVertex', module: pictureModule },
    }),
  };
}

function createPicture(device: GPUDevice, pipeline: GPURenderPipeline, { format, height, width }: GPUTexture): NonNullable<GpuResources['picture']> {
  const texture = device.createTexture({
    format, label: 'line picture', size: { height, width }, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  return { bindGroup: device.createBindGroup({ entries: [{ binding: 0, resource: texture.createView() }], layout: pipeline.getBindGroupLayout(0) }), texture };
}

/** Brings changed points to the GPU. */
function upload(device: GPUDevice, buffers: Map<LinePoints, PointBuffer>, points: LinePoints): number {
  let target = buffers.get(points);
  if (target?.version === points.version) return 0;
  const byteLength = points.count * LINE_POINT_BYTES;
  if (target === undefined || target.buffer.size < byteLength) {
    target?.buffer.destroy();
    // Points per frame change while zooming, so leave some room.
    const count = Math.ceil(Math.max(points.count, 64) * (points.isFinal ? 1 : 1.5));
    const buffer = device.createBuffer({
      label: 'line points', size: count * LINE_POINT_BYTES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX,
    });
    buffers.set(points, target = { buffer, version: -1 });
  }
  target.version = points.version;
  if (byteLength > 0) writeData(device.queue, target.buffer, 0, points.getUpload().subarray(0, byteLength / 4));
  if (points.isFinal) points.dropCopy();
  return byteLength;
}

/** A scissor outside of the canvas is an error in WebGPU. */
function clipScissor(
  { height, width, x, y }: LineDraw['scissor'], canvas: HTMLCanvasElement,
): [x: number, y: number, width: number, height: number] {
  const left = Math.min(canvas.width, Math.max(0, x));
  const top = Math.min(canvas.height, Math.max(0, y));
  return [left, top, Math.max(0, Math.min(canvas.width, x + width) - left), Math.max(0, Math.min(canvas.height, y + height) - top)];
}
