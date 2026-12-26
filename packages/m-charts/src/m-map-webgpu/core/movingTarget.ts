const SHADER = `
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) place: vec3f,
  @location(1) front: f32,
}

@group(0) @binding(0) var<uniform> ground: array<vec4f, 4>;
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var imageSampler: sampler;

@vertex fn vertexMain(@builtin(vertex_index) index: u32) -> VertexOutput {
  let corner = vec2f(f32(index & 1u), f32(index >> 1u)) * 4.0 - 1.0;
  let position = vec3f(corner, 1.0);
  var out: VertexOutput;
  out.position = vec4f(corner, 0.0, 1.0);
  out.place = vec3f(dot(ground[0].xyz, position), dot(ground[1].xyz, position), dot(ground[2].xyz, position));
  out.front = dot(ground[3].xyz, position);
  return out;
}

@fragment fn fragmentMain(in: VertexOutput) -> @location(0) vec4f {
  let place = in.place.xy / in.place.z * vec2f(0.5, -0.5) + 0.5;
  // The view can show ground that was behind the camera of the image, and sky.
  if (in.front <= 0.0 || in.place.z <= 0.0 || any(place < vec2f(0.0)) || any(place > vec2f(1.0))) {
    discard;
  }
  return textureSampleLevel(image, imageSampler, place, 0.0);
}
`;
const GROUND_BYTES = 64;

interface Target {
  /** Only with more than one sample per pixel. */
  readonly color: GPUTexture | null;
  readonly depth: GPUTexture | null;
  readonly height: number;
  isEmpty: boolean;
  result: GPUTexture | null;
  readonly samples: number;
  readonly width: number;
}

/** Draws images in steps, and shows them on the ground of other views, see `movingImages.ts`. */
export class WebgpuMovingTarget {
  private readonly ground: GPUBuffer;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipelines = new Map<number, GPURenderPipeline>();
  private readonly sampler: GPUSampler;
  private target: Target | null = null;

  constructor(private readonly device: GPUDevice, private readonly format: GPUTextureFormat, private readonly depthFormat: GPUTextureFormat) {
    this.ground = device.createBuffer({ label: 'map ground', size: GROUND_BYTES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, buffer: { type: 'uniform' }, visibility: GPUShaderStage.VERTEX },
        { binding: 1, texture: {}, visibility: GPUShaderStage.FRAGMENT },
        { binding: 2, sampler: {}, visibility: GPUShaderStage.FRAGMENT },
      ],
    });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  }

  get samples(): number {
    return this.target!.samples;
  }

  /** Starts an empty image. */
  begin(width: number, height: number, samples: number): void {
    const { target } = this;
    if (target?.width !== width || target.height !== height || target.samples !== samples) {
      this.release();
      const settings = { sampleCount: samples, size: { height, width }, usage: GPUTextureUsage.RENDER_ATTACHMENT };
      this.target = {
        color: samples > 1 ? this.device.createTexture({ ...settings, format: this.format, label: 'map image samples' }) : null,
        depth: samples > 1 ? this.device.createTexture({ ...settings, format: this.depthFormat, label: 'map image order' }) : null,
        height, isEmpty: true, result: null, samples, width,
      };
    }
    const own = this.target!;
    own.isEmpty = true;
    own.result ??= this.device.createTexture({
      format: this.format, label: 'map image', size: { height, width }, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  /** `isLast` turns the samples into the image. */
  beginStep(encoder: GPUCommandEncoder, isLast = false): GPURenderPassEncoder {
    const target = this.target!;
    const loadOp = target.isEmpty ? 'clear' as const : 'load' as const;
    target.isEmpty = false;
    const result = target.result!.createView();
    return encoder.beginRenderPass({
      colorAttachments: [{
        clearValue: { a: 0, b: 0, g: 0, r: 0 }, loadOp, storeOp: 'store',
        ...(target.color === null ? { view: result } : { ...(isLast && { resolveTarget: result }), view: target.color.createView() }),
      }],
      ...(target.depth && { depthStencilAttachment: { depthClearValue: 1, depthLoadOp: loadOp, depthStoreOp: 'store' as const, view: target.depth.createView() } }),
    });
  }

  /** Hands over the image. */
  end(): GPUTexture {
    const target = this.target!;
    const encoder = this.device.createCommandEncoder({ label: 'map image end encoder' });
    this.beginStep(encoder, true).end();
    this.device.queue.submit([encoder.finish()]);
    const { result } = target;
    target.result = null;
    return result!;
  }

  /** Has to come before the pass is submitted. A frame moves one image. */
  draw(pass: GPURenderPassEncoder, samples: number, image: GPUTexture, ground: Float32Array): void {
    const { device } = this;
    device.queue.writeBuffer(this.ground, 0, ground as Float32Array<ArrayBuffer>);
    pass.setPipeline(this.getPipeline(samples));
    pass.setBindGroup(0, device.createBindGroup({
      entries: [{ binding: 0, resource: { buffer: this.ground } }, { binding: 1, resource: image.createView() }, { binding: 2, resource: this.sampler }],
      layout: this.layout,
    }));
    pass.draw(3);
  }

  /** Frees what only drawing an image needs. */
  release(): void {
    for (const texture of [this.target?.color, this.target?.depth, this.target?.result]) texture?.destroy();
    this.target = null;
  }

  destroy(): void {
    this.release();
    this.ground.destroy();
  }

  private getPipeline(samples: number): GPURenderPipeline {
    let pipeline = this.pipelines.get(samples);
    if (pipeline === undefined) {
      const module = this.device.createShaderModule({ code: SHADER, label: 'map ground shader' });
      const blend = { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' } as const;
      pipeline = this.device.createRenderPipeline({
        ...(samples > 1 && { depthStencil: { depthCompare: 'always' as const, depthWriteEnabled: false, format: this.depthFormat } }),
        fragment: { entryPoint: 'fragmentMain', module, targets: [{ blend: { alpha: blend, color: blend }, format: this.format }] },
        label: 'map ground',
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
        multisample: { count: samples },
        vertex: { entryPoint: 'vertexMain', module },
      });
      this.pipelines.set(samples, pipeline);
    }
    return pipeline;
  }
}
