import {
  SCATTER_DENSITY_MAX_LONE, SCATTER_DENSITY_MAX_LONE_REACH, SCATTER_DENSITY_MIN_ALPHA,
  SCATTER_DENSITY_MIN_SELECTED_ALPHA,
} from '../../m-scatter/core/densityOverview.js';

const UNIFORM_BYTES = 64;

const TONE_SHADER = /* wgsl */ `
struct ToneUniforms {
  canvasSize: vec2f,
  textureSize: vec2f,
  selectedColor: vec4f,
  fullCount: f32,
  opacity: f32,
  radius: f32,
  reach: f32,
  // The sums of this plot: the first ones, then how many.
  sums: vec4i,
};

@group(0) @binding(0) var<uniform> uniforms: ToneUniforms;
@group(0) @binding(1) var colorSum: texture_2d<f32>;
@group(0) @binding(2) var selectedSum: texture_2d<f32>;

@vertex
fn toneVertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  return vec4f(f32(index & 1u) * 4.0 - 1.0, f32(index >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn level(count: f32) -> f32 {
  return clamp(log2(1.0 + count) / log2(1.0 + uniforms.fullCount), 0.0, 1.0);
}

@fragment
fn toneFragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let texel = vec2i(position.xy / uniforms.canvasSize * uniforms.textureSize);
  let sum = textureLoad(colorSum, texel, 0);
  let selected = textureLoad(selectedSum, texel, 0).r;
  if (sum.a <= 0.0) { discard; }
  let alpha = min(sum.a, 1.0) * uniforms.opacity * mix(${SCATTER_DENSITY_MIN_ALPHA}, 1.0, level(sum.a));
  let base = vec4f(sum.rgb / sum.a, clamp(alpha, 0.0, 1.0));
  if (selected <= 0.0) { return base; }
  let over = uniforms.selectedColor.a * mix(${SCATTER_DENSITY_MIN_SELECTED_ALPHA}, 1.0, level(selected));
  let combined = over + base.a * (1.0 - over);
  return vec4f(mix(base.rgb * base.a, uniforms.selectedColor.rgb, over) / combined, combined);
}

struct LoneOutput {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec4f,
  @location(1) @interpolate(flat) center: vec2f,
};

// A triangle around one mark per sum, of which only those of lone points are inside the view.
@vertex
fn loneVertex(@builtin(vertex_index) index: u32, @builtin(instance_index) instance: u32) -> LoneOutput {
  var output: LoneOutput;
  output.position = vec4f(2.0, 2.0, 0.0, 1.0);
  let texel = uniforms.sums.xy + vec2i(i32(instance) % uniforms.sums.z, i32(instance) / uniforms.sums.z);
  let sum = textureLoad(colorSum, texel, 0);
  if (sum.a <= 0.0) { return output; }
  let first = max(texel - i32(uniforms.reach), uniforms.sums.xy);
  let last = min(texel + i32(uniforms.reach), uniforms.sums.xy + uniforms.sums.zw - 1);
  var count = 0.0;
  for (var y = first.y; y <= last.y && count < ${SCATTER_DENSITY_MAX_LONE}.0; y++) {
    for (var x = first.x; x <= last.x; x++) { count += textureLoad(colorSum, vec2i(x, y), 0).a; }
  }
  let share = clamp((${SCATTER_DENSITY_MAX_LONE}.0 - count) / ${SCATTER_DENSITY_MAX_LONE - 1}.0, 0.0, 1.0);
  if (share <= 0.0) { return output; }
  let color = select(
    vec4f(sum.rgb / sum.a, clamp(sum.a * uniforms.opacity, 0.0, 1.0)), uniforms.selectedColor,
    textureLoad(selectedSum, texel, 0).r > 0.0,
  );
  output.color = vec4f(color.rgb, color.a * share);
  output.center = (vec2f(texel) + 0.5) / uniforms.textureSize * uniforms.canvasSize;
  let corners = array<vec2f, 3>(vec2f(-1.7321, -1.0), vec2f(1.7321, -1.0), vec2f(0.0, 2.0));
  let position = output.center + corners[index] * (uniforms.radius + 1.0);
  output.position = vec4f(position / uniforms.canvasSize * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  return output;
}

@fragment
fn loneFragment(input: LoneOutput) -> @location(0) vec4f {
  if (distance(input.position.xy, input.center) > uniforms.radius) { discard; }
  return input.color;
}
`;

export interface ScatterDensityPlot {
  readonly bindGroup: GPUBindGroup;
  readonly fullCount: number;
  readonly id: string;
  /** In pixels of the canvas that the counts are drawn to. */
  readonly rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number };
}

export interface ScatterDensityLook {
  readonly opacity: number;
  /** Of the marks of lone points, in pixels of the canvas. */
  readonly radius: number;
  readonly selectedColor: readonly [number, number, number, number];
}

/** Adds up every point per CSS pixel, then colors the pixels by their sums. */
export class ScatterDensityLayer {
  private readonly accumulatePipeline: GPURenderPipeline;
  private readonly bytesPerTexel: number;
  private canvasSize: readonly [number, number] = [0, 0];
  private color: GPUTexture | null = null;
  private readonly formats: readonly [GPUTextureFormat, GPUTextureFormat];
  private readonly lonePipeline: GPURenderPipeline;
  private readonly plots = new Map<string, { bindGroup: GPUBindGroup | null; uniforms: GPUBuffer }>();
  private selected: GPUTexture | null = null;
  private readonly toneLayout: GPUBindGroupLayout;
  private readonly tonePipeline: GPURenderPipeline;

  constructor(private readonly device: GPUDevice, { format, layout, module }: {
    format: GPUTextureFormat;
    layout: GPUPipelineLayout;
    module: GPUShaderModule;
  }) {
    // Colors of many points in one pixel get darker with 16 bits, as small parts round away.
    const precise = device.features.has('float32-blendable');
    this.formats = precise ? ['rgba32float', 'r32float'] : ['rgba16float', 'r16float'];
    this.bytesPerTexel = precise ? 20 : 10;
    const add = { dstFactor: 'one', operation: 'add', srcFactor: 'one' } as const;
    const blend = { alpha: add, color: add };
    this.accumulatePipeline = device.createRenderPipeline({
      fragment: {
        entryPoint: 'densityFragment', module,
        targets: this.formats.map((target) => ({ blend, format: target })),
      },
      label: 'm-scatter-webgpu/density-accumulate',
      layout,
      primitive: { topology: 'point-list' },
      vertex: { entryPoint: 'densityVertex', module },
    });
    const toneModule = device.createShaderModule({ code: TONE_SHADER, label: 'm-scatter-webgpu/density-tone' });
    this.toneLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, buffer: {}, visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX },
        ...[1, 2].map((binding) => ({
          binding, texture: { sampleType: 'unfilterable-float' as const }, visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
        })),
      ],
      label: 'm-scatter-webgpu/density-tone',
    });
    const createTonePipeline = (name: 'lone' | 'tone') => device.createRenderPipeline({
      fragment: {
        entryPoint: `${name}Fragment`, module: toneModule,
        targets: [{
          blend: {
            alpha: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
            color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'src-alpha' },
          },
          format,
        }],
      },
      label: `m-scatter-webgpu/density-${name}`,
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.toneLayout] }),
      primitive: { topology: 'triangle-list' },
      vertex: { entryPoint: `${name}Vertex`, module: toneModule },
    });
    this.tonePipeline = createTonePipeline('tone');
    this.lonePipeline = createTonePipeline('lone');
  }

  get byteLength(): number {
    return this.color === null ? 0 : this.color.width * this.color.height * this.bytesPerTexel;
  }

  resize(canvasWidth: number, canvasHeight: number, devicePixelRatio: number): void {
    const width = Math.max(1, Math.ceil(canvasWidth / devicePixelRatio));
    const height = Math.max(1, Math.ceil(canvasHeight / devicePixelRatio));
    this.canvasSize = [canvasWidth, canvasHeight];
    if (this.color?.width === width && this.color.height === height) return;
    this.deleteTextures();
    const createTexture = (format: GPUTextureFormat, label: string) => this.device.createTexture({
      format, label: `m-scatter-webgpu/density-${label}`, size: [width, height],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.color = createTexture(this.formats[0], 'color');
    this.selected = createTexture(this.formats[1], 'selected');
    for (const plot of this.plots.values()) plot.bindGroup = null;
  }

  accumulate(
    encoder: GPUCommandEncoder,
    plots: readonly ScatterDensityPlot[],
    pointCount: number,
    timestampWrites?: GPURenderPassTimestampWrites,
  ): void {
    const { color, selected } = this;
    if (color === null || selected === null) return;
    const attachment = (texture: GPUTexture) => ({
      clearValue: { a: 0, b: 0, g: 0, r: 0 }, loadOp: 'clear', storeOp: 'store', view: texture.createView(),
    } as const);
    const pass = encoder.beginRenderPass({
      colorAttachments: [attachment(color), attachment(selected)],
      label: 'm-scatter-webgpu/density-pass',
      timestampWrites,
    });
    pass.setPipeline(this.accumulatePipeline);
    for (const { bindGroup, rect } of plots) {
      const [left, top, width, height] = this.getSums(rect);
      if (width <= 0 || height <= 0) continue;
      pass.setScissorRect(left, top, width, height);
      pass.setBindGroup(0, bindGroup);
      pass.draw(pointCount);
    }
    pass.end();
  }

  draw(
    pass: GPURenderPassEncoder,
    { fullCount, id, rect }: ScatterDensityPlot,
    { opacity, radius, selectedColor }: ScatterDensityLook,
  ): void {
    if (this.color === null || this.selected === null) return;
    const sums = this.getSums(rect);
    if (sums[2] <= 0 || sums[3] <= 0) return;
    let plot = this.plots.get(id);
    if (plot === undefined) {
      plot = {
        bindGroup: null,
        uniforms: this.device.createBuffer({
          label: 'm-scatter-webgpu/density-uniforms',
          size: UNIFORM_BYTES,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
        }),
      };
      this.plots.set(id, plot);
    }
    plot.bindGroup ??= this.device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: plot.uniforms } },
        { binding: 1, resource: this.color.createView() },
        { binding: 2, resource: this.selected.createView() },
      ],
      layout: this.toneLayout,
    });
    this.device.queue.writeBuffer(plot.uniforms, 0, new Float32Array([
      ...this.canvasSize, this.color.width, this.color.height, ...selectedColor, fullCount, opacity, radius,
      Math.min(SCATTER_DENSITY_MAX_LONE_REACH, Math.ceil(radius * this.color.width / this.canvasSize[0])),
    ]));
    this.device.queue.writeBuffer(plot.uniforms, UNIFORM_BYTES - 16, new Int32Array(sums));
    pass.setPipeline(this.tonePipeline);
    pass.setBindGroup(0, plot.bindGroup);
    pass.draw(3);
    pass.setPipeline(this.lonePipeline);
    pass.draw(3, sums[2] * sums[3]);
  }

  /** The sums of a plot: the first column and row, then how many. */
  private getSums({ height, width, x, y }: ScatterDensityPlot['rect']): [number, number, number, number] {
    const { color, canvasSize } = this;
    if (color === null) return [0, 0, 0, 0];
    const left = Math.max(0, Math.floor(x / canvasSize[0] * color.width));
    const top = Math.max(0, Math.floor(y / canvasSize[1] * color.height));
    const right = Math.min(color.width, Math.ceil((x + width) / canvasSize[0] * color.width));
    const bottom = Math.min(color.height, Math.ceil((y + height) / canvasSize[1] * color.height));
    return [left, top, right - left, bottom - top];
  }

  destroy(): void {
    this.deleteTextures();
    for (const { uniforms } of this.plots.values()) uniforms.destroy();
    this.plots.clear();
  }

  private deleteTextures(): void {
    this.color?.destroy();
    this.selected?.destroy();
    this.color = null;
    this.selected = null;
  }
}
