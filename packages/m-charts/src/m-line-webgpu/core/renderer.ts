import { getLineEndSteps } from '../../m-line/core/webglRenderer.js';
import { LINE_POINT_BYTES, type LinePoints } from '../../m-line/core/linePoints.js';
import { LineRenderer, type LineDrawMetrics } from '../../m-line/core/lineRenderer.js';
import type { LineDraw, LineFrame } from '../../m-line/core/lineScene.js';
import { readWebgpuGpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { leaseWebgpuContext, type LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { WebgpuTimestampProfiler } from '../../plot-engine-webgpu/core/timestampProfiler.js';
import { LINE_WEBGPU_SHADER } from './shaders.js';
import type { LineWebgpuDiagnostics, LineWebgpuRendererOptions } from './types.js';

const SAMPLE_COUNT = 4;
const DEPTH_FORMAT = 'depth24plus';
const UNIFORM_BYTES = 32;
const MAX_PENDING_FRAMES = 2;

interface PointBuffer {
  buffer: GPUBuffer | null;
}

interface GpuResources {
  readonly areaPipeline: GPURenderPipeline;
  readonly bindGroupLayout: GPUBindGroupLayout;
  readonly hover: PointBuffer;
  readonly linePipeline: GPURenderPipeline;
  readonly lines: PointBuffer;
  readonly uniformStride: number;
  bindGroup: GPUBindGroup | null;
  color: GPUTexture | null;
  depth: GPUTexture | null;
  uniforms: GPUBuffer | null;
  pendingFrames: number;
  uploadedVersion: number;
}

export class LineWebgpuRenderer extends LineRenderer {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  private context: LeasedWebgpuContext | null = null;
  private gpu: GpuResources | null = null;
  private gpuTimer: WebgpuTimestampProfiler | null = null;
  private readonly settings: Pick<LineWebgpuRendererOptions, 'lifecycle' | 'requestTimestampQuery' | 'sharedGpu'>;
  private uploadBytes = 0;

  constructor({ lifecycle, requestTimestampQuery, sharedGpu, ...options }: LineWebgpuRendererOptions) {
    super(options);
    this.settings = { lifecycle, requestTimestampQuery, sharedGpu };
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

  protected drawFrame({ draws, hoverDraws, hoverPoints, points, version }: LineFrame): LineDrawMetrics | null {
    const { context, gpu } = this;
    if (context === null || gpu === null) return null;
    const { canvasContext, device } = context;
    let uploadBytes = 0;
    if (version !== gpu.uploadedVersion) {
      uploadBytes = upload(device, gpu.lines, points);
      gpu.uploadedVersion = version;
    }
    if (hoverDraws.length > 0) uploadBytes += upload(device, gpu.hover, hoverPoints);
    this.uploadBytes = uploadBytes;
    this.resizeTargets(device, gpu, context.format);
    const all = [
      ...draws.map((draw) => ({ draw, points, source: gpu.lines })),
      ...hoverDraws.map((draw) => ({ draw, points: hoverPoints, source: gpu.hover })),
    ];
    this.writeUniforms(device, gpu, all);

    const encoder = device.createCommandEncoder({ label: 'line frame encoder' });
    const timing = this.gpuTimer?.beginFrame();
    const [r, g, b, a] = this.theme.backgroundColor;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        clearValue: { a, b, g, r },
        loadOp: 'clear',
        resolveTarget: canvasContext.getCurrentTexture().createView(),
        storeOp: 'discard',
        view: gpu.color!.createView(),
      }],
      depthStencilAttachment: { depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard', view: gpu.depth!.createView() },
      ...(timing ? { timestampWrites: timing.timestampWrites } : {}),
    });
    all.forEach(({ draw, points: drawn, source }, index) => {
      const { count, first, kind, scissor } = draw;
      if (source.buffer === null || scissor.width <= 0 || scissor.height <= 0) return;
      pass.setPipeline(kind === 'area' ? gpu.areaPipeline : gpu.linePipeline);
      pass.setBindGroup(0, gpu.bindGroup, [index * gpu.uniformStride]);
      pass.setScissorRect(...clipScissor(scissor, this.canvas));
      pass.setVertexBuffer(0, source.buffer, first * LINE_POINT_BYTES);
      pass.setVertexBuffer(1, source.buffer, (first + 1) * LINE_POINT_BYTES);
      pass.draw(kind === 'area' ? 6 : 4 * (getLineEndSteps(kind, drawn.maxWidthPx) + 1), count - 1);
    });
    pass.end();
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

  protected override isGpuBehind(): boolean {
    return (this.gpu?.pendingFrames ?? 0) >= MAX_PENDING_FRAMES;
  }

  protected release(): void {
    this.destroyResources();
    this.context?.release();
    this.context = null;
  }

  private async initialize(): Promise<void> {
    const startedAt = performance.now();
    const { lifecycle, requestTimestampQuery, sharedGpu } = this.settings;
    const context = await leaseWebgpuContext({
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
    gpu.color?.destroy();
    gpu.depth?.destroy();
    gpu.hover.buffer?.destroy();
    gpu.lines.buffer?.destroy();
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
    device: GPUDevice, gpu: GpuResources, all: readonly { readonly draw: LineDraw; readonly points: LinePoints }[],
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
    all.forEach(({ draw: { baselinePx, kind, opacity }, points }, index) => {
      const at = index * gpu.uniformStride;
      data.setFloat32(at, this.canvas.width, true);
      data.setFloat32(at + 4, this.canvas.height, true);
      data.setFloat32(at + 8, opacity, true);
      data.setFloat32(at + 12, baselinePx, true);
      data.setInt32(at + 16, getLineEndSteps(kind, points.maxWidthPx), true);
    });
    device.queue.writeBuffer(gpu.uniforms, 0, data.buffer);
  }
}

function createResources({ device, format }: LeasedWebgpuContext): GpuResources {
  const module = device.createShaderModule({ code: LINE_WEBGPU_SHADER, label: 'line shader' });
  const bindGroupLayout = device.createBindGroupLayout({
    entries: [{
      binding: 0,
      buffer: { hasDynamicOffset: true, minBindingSize: UNIFORM_BYTES, type: 'uniform' },
      visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
    }],
  });
  const createPipeline = (name: 'area' | 'line', topology: GPUPrimitiveTopology) => device.createRenderPipeline({
    depthStencil: { depthCompare: 'less', depthWriteEnabled: true, format: DEPTH_FORMAT },
    fragment: {
      entryPoint: `${name}Fragment`,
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
    color: null,
    depth: null,
    hover: { buffer: null },
    linePipeline: createPipeline('line', 'triangle-strip'),
    lines: { buffer: null },
    uniforms: null,
    uniformStride: Math.max(UNIFORM_BYTES, device.limits.minUniformBufferOffsetAlignment),
    pendingFrames: 0,
    uploadedVersion: -1,
  };
}

function upload(device: GPUDevice, target: PointBuffer, { count, floats }: LinePoints): number {
  const byteLength = count * LINE_POINT_BYTES;
  if (target.buffer === null || target.buffer.size < byteLength) {
    target.buffer?.destroy();
    // Points per frame change while zooming, so leave some room.
    const size = Math.ceil(Math.max(byteLength, 1024) * 1.5 / LINE_POINT_BYTES) * LINE_POINT_BYTES;
    target.buffer = device.createBuffer({ label: 'line points', size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX });
  }
  device.queue.writeBuffer(target.buffer, 0, floats as Float32Array<ArrayBuffer>, 0, byteLength / 4);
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
