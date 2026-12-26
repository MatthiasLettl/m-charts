import {
  getScatterDensityBlockSize, SCATTER_DENSITY_MIN_ALPHA, SCATTER_DENSITY_MIN_SELECTED_ALPHA,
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
  blockSize: f32,
  // The sums of this plot: the first ones, then how many.
  sums: vec4i,
};

@group(0) @binding(0) var<uniform> uniforms: ToneUniforms;
@group(0) @binding(1) var colorSum: texture_2d<f32>;
@group(0) @binding(2) var selectedSum: texture_2d<f32>;
@group(0) @binding(3) var blocks: texture_2d<f32>;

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

struct GlyphOutput {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec4f,
  @location(1) @interpolate(flat) center: vec2f,
  @location(2) @interpolate(flat) radius: f32,
};

// Points per block of sums. Half floats end soon after the limit.
@fragment
fn blockFragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let size = i32(uniforms.blockSize);
  let first = vec2i(position.xy) * size;
  let end = min(first + size, uniforms.sums.zw);
  var count = 0.0;
  for (var y = first.y; y < end.y; y++) {
    for (var x = first.x; x < end.x; x++) { count += textureLoad(colorSum, uniforms.sums.xy + vec2i(x, y), 0).a; }
  }
  return vec4f(min(count, 60000.0));
}

// Without the points of this sum itself.
fn readBlock(block: vec2i, own: vec2i, count: f32) -> f32 {
  if (any(block < vec2i(0)) || any(block >= vec2i(textureDimensions(blocks)))) { return 0.0; }
  return textureLoad(blocks, block, 0).r - select(0.0, count, all(block == own));
}

// A triangle around one mark per sum, of which only those with few neighbors are inside the view.
@vertex
fn glyphVertex(@builtin(vertex_index) index: u32, @builtin(instance_index) instance: u32) -> GlyphOutput {
  var output: GlyphOutput;
  output.position = vec4f(2.0, 2.0, 0.0, 1.0);
  let texel = uniforms.sums.xy + vec2i(i32(instance) % uniforms.sums.z, i32(instance) / uniforms.sums.z);
  let sum = textureLoad(colorSum, texel, 0);
  if (sum.a <= 0.0) { return output; }
  let pixelRatio = uniforms.canvasSize.x / uniforms.textureSize.x;
  // Of a glyph, in CSS pixels.
  var area = ${Math.PI} * uniforms.radius * uniforms.radius / (pixelRatio * pixelRatio);
  // The four nearest blocks, the closer ones count more.
  let sumInPlot = texel - uniforms.sums.xy;
  let place = (vec2f(sumInPlot) + 0.5) / uniforms.blockSize - 0.5;
  let block = vec2i(floor(place));
  let share = place - vec2f(block);
  let own = sumInPlot / i32(uniforms.blockSize);
  let neighbors = 4.0 * mix(
    mix(readBlock(block, own, sum.a), readBlock(block + vec2i(1, 0), own, sum.a), share.x),
    mix(readBlock(block + vec2i(0, 1), own, sum.a), readBlock(block + 1, own, sum.a), share.x), share.y);
  area *= sum.a / (sum.a + max(neighbors, 0.0));
  if (area <= ${SCATTER_DENSITY_MIN_ALPHA}) { return output; }
  let color = select(
    vec4f(sum.rgb / sum.a, clamp(sum.a * uniforms.opacity, 0.0, 1.0)), uniforms.selectedColor,
    textureLoad(selectedSum, texel, 0).r > 0.0,
  );
  // A mark of one pixel fades into the density.
  output.color = vec4f(color.rgb, color.a * min(1.0, (area - ${SCATTER_DENSITY_MIN_ALPHA}) / ${1 - SCATTER_DENSITY_MIN_ALPHA}));
  output.center = (vec2f(texel) + 0.5) / uniforms.textureSize * uniforms.canvasSize;
  output.radius = sqrt(max(1.0, area) / ${Math.PI}) * pixelRatio;
  let corners = array<vec2f, 3>(vec2f(-1.7321, -1.0), vec2f(1.7321, -1.0), vec2f(0.0, 2.0));
  let position = output.center + corners[index] * (output.radius + 1.5);
  output.position = vec4f(position / uniforms.canvasSize * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  return output;
}

@fragment
fn glyphFragment(input: GlyphOutput) -> @location(0) vec4f {
  let cover = clamp(input.radius + 0.5 - distance(input.position.xy, input.center), 0.0, 1.0);
  if (cover <= 0.0) { discard; }
  return vec4f(input.color.rgb, input.color.a * cover);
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
  /** Of the glyph of a point without neighbors, in pixels of the canvas. */
  readonly radius: number;
  readonly selectedColor: readonly [number, number, number, number];
}

interface PlotResources {
  bindGroup: GPUBindGroup | null;
  blockGroup: GPUBindGroup | null;
  blocks: GPUTexture | null;
  readonly uniforms: GPUBuffer;
}

/** Adds up every point per CSS pixel, then colors the pixels by their sums. */
export class ScatterDensityLayer {
  private readonly accumulatePipeline: GPURenderPipeline;
  private readonly bytesPerTexel: number;
  private canvasSize: readonly [number, number] = [0, 0];
  private color: GPUTexture | null = null;
  private readonly formats: readonly [GPUTextureFormat, GPUTextureFormat];
  private readonly glyphPipeline: GPURenderPipeline;
  private readonly blockLayout: GPUBindGroupLayout;
  private readonly blockPipeline: GPURenderPipeline;
  private readonly plots = new Map<string, PlotResources>();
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
    const createLayout = (textures: readonly number[]) => device.createBindGroupLayout({
      entries: [
        { binding: 0, buffer: {}, visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX },
        ...textures.map((binding) => ({
          binding, texture: { sampleType: 'unfilterable-float' as const }, visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
        })),
      ],
      label: 'm-scatter-webgpu/density-tone',
    });
    this.blockLayout = createLayout([1]);
    this.toneLayout = createLayout([1, 2, 3]);
    const createPipeline = (
      name: 'block' | 'glyph' | 'tone', vertex: 'glyph' | 'tone', bindings: GPUBindGroupLayout, target: GPUColorTargetState,
    ) => device.createRenderPipeline({
      fragment: { entryPoint: `${name}Fragment`, module: toneModule, targets: [target] },
      label: `m-scatter-webgpu/density-${name}`,
      layout: device.createPipelineLayout({ bindGroupLayouts: [bindings] }),
      primitive: { topology: 'triangle-list' },
      vertex: { entryPoint: `${vertex}Vertex`, module: toneModule },
    });
    const over: GPUColorTargetState = {
      blend: {
        alpha: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
        color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'src-alpha' },
      },
      format,
    };
    this.blockPipeline = createPipeline('block', 'tone', this.blockLayout, { format: this.formats[1] });
    this.tonePipeline = createPipeline('tone', 'tone', this.toneLayout, over);
    this.glyphPipeline = createPipeline('glyph', 'glyph', this.toneLayout, over);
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
  }

  /** Adds some points of each plot. The first ones of a frame replace the sums of the last one. */
  accumulate(
    encoder: GPUCommandEncoder,
    plots: readonly ScatterDensityPlot[],
    { count, first }: { readonly count: number; readonly first: number },
    timestampWrites?: GPURenderPassTimestampWrites,
  ): void {
    const { color, selected } = this;
    if (color === null || selected === null) return;
    const attachment = (texture: GPUTexture) => ({
      clearValue: { a: 0, b: 0, g: 0, r: 0 }, loadOp: first === 0 ? 'clear' : 'load', storeOp: 'store', view: texture.createView(),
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
      pass.draw(count, 1, first);
    }
    pass.end();
  }

  /** Call it once all points are added. Glyphs look at the sums around them. */
  countBlocks(
    encoder: GPUCommandEncoder, { fullCount, id, rect }: ScatterDensityPlot, { opacity, radius, selectedColor }: ScatterDensityLook,
  ): void {
    const { color, device } = this;
    const sums = this.getSums(rect);
    if (color === null || sums[2] <= 0 || sums[3] <= 0) return;
    let plot = this.plots.get(id);
    if (plot === undefined) {
      const uniforms = device.createBuffer({
        label: 'm-scatter-webgpu/density-uniforms', size: UNIFORM_BYTES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
      });
      this.plots.set(id, plot = { bindGroup: null, blockGroup: null, blocks: null, uniforms });
    }
    const blockSize = getScatterDensityBlockSize(radius * color.width / this.canvasSize[0]);
    const [width, height] = [Math.ceil(sums[2] / blockSize), Math.ceil(sums[3] / blockSize)];
    if (plot.blocks?.width !== width || plot.blocks.height !== height) {
      plot.blocks?.destroy();
      plot.bindGroup = null;
      plot.blocks = device.createTexture({
        format: this.formats[1], label: 'm-scatter-webgpu/density-blocks', size: [width, height],
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
    }
    plot.blockGroup ??= device.createBindGroup({
      entries: [{ binding: 0, resource: { buffer: plot.uniforms } }, { binding: 1, resource: color.createView() }],
      layout: this.blockLayout,
    });
    device.queue.writeBuffer(plot.uniforms, 0, new Float32Array([
      ...this.canvasSize, color.width, color.height, ...selectedColor, fullCount, opacity, radius, blockSize,
    ]));
    device.queue.writeBuffer(plot.uniforms, UNIFORM_BYTES - 16, new Int32Array(sums));
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store', view: plot.blocks.createView() }],
      label: 'm-scatter-webgpu/density-blocks',
    });
    pass.setPipeline(this.blockPipeline);
    pass.setBindGroup(0, plot.blockGroup);
    pass.draw(3);
    pass.end();
  }

  /** Call `accumulate` and `countBlocks` before. */
  draw(pass: GPURenderPassEncoder, { id, rect }: ScatterDensityPlot): void {
    const { color, device, selected } = this;
    const plot = this.plots.get(id);
    if (color === null || selected === null || plot === undefined || plot.blocks === null) return;
    const [, , width, height] = this.getSums(rect);
    plot.bindGroup ??= device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: plot.uniforms } },
        ...[color, selected, plot.blocks].map((texture, index) => ({ binding: index + 1, resource: texture.createView() })),
      ],
      layout: this.toneLayout,
    });
    pass.setPipeline(this.tonePipeline);
    pass.setBindGroup(0, plot.bindGroup);
    pass.draw(3);
    pass.setPipeline(this.glyphPipeline);
    pass.draw(3, width * height);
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
    for (const plot of this.plots.values()) {
      plot.blocks?.destroy();
      plot.bindGroup = plot.blockGroup = plot.blocks = null;
    }
  }
}
