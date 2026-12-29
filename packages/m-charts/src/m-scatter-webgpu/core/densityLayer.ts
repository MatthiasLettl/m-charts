import {
  getScatterDensityBlockSize, SCATTER_DENSITY_MIN_ALPHA, SCATTER_DENSITY_MIN_SELECTED_ALPHA,
} from '../../m-scatter/core/densityOverview.js';
import {
  createScatterPointGroup, CULL_BINDINGS, getPointConstants, type ScatterPointBuffers, ScatterRowPipelines,
} from './pointLayer.js';
import { DENSITY_BLOCK_ROWS, DENSITY_STEPS, FAST_SCATTER_WEBGPU_DENSITY_SHADER } from './shaders.js';

const UNIFORM_BYTES = 64;
/** Of `Counts` and `Sums` in the shaders. */
const COUNT_UNIFORM_BYTES = 48;
const COUNT_UNIFORM_STRIDE = 256;
const SUM_UNIFORM_BYTES = 48;
/** Words per pixel, see `sums` in the shader. */
const COUNT_WORDS = 2;
const COLOR_WORDS = 7;
const FORMATS = ['rgba32float', 'r32float'] as const;

const SUM_SHADER = /* wgsl */ `
struct Sums {
  // Of all points, when they share one.
  color: vec4f,
  // Takes the place of a part of every color.
  mix: vec4f,
  width: u32,
  hasColors: u32,
};
@group(0) @binding(0) var<uniform> uniforms: Sums;
@group(0) @binding(1) var<storage, read> sums: array<u32>;

struct Output {
  @location(0) color: vec4f,
  @location(1) selected: f32,
};

struct Corner {
  @builtin(position) position: vec4f,
  // The buffer begins with this line of the image.
  @location(0) @interpolate(flat) firstLine: u32,
};

@vertex
fn sumVertex(@builtin(vertex_index) index: u32, @builtin(instance_index) firstLine: u32) -> Corner {
  return Corner(vec4f(f32(index & 1u) * 4.0 - 1.0, f32(index >> 1u) * 4.0 - 1.0, 0.0, 1.0), firstLine);
}

@fragment
fn sumFragment(corner: Corner) -> Output {
  let pixel = (u32(corner.position.y) - corner.firstLine) * uniforms.width + u32(corner.position.x);
  let first = pixel * select(${COUNT_WORDS}u, ${COLOR_WORDS}u, uniforms.hasColors != 0u);
  var sum = vec4f(uniforms.color.rgb * uniforms.color.a, uniforms.color.a) * f32(sums[first + 1u]);
  if (uniforms.hasColors != 0u) {
    let low = vec4u(sums[first + 1u], sums[first + 2u], sums[first + 3u], sums[first + 4u]);
    let high = vec2u(sums[first + 5u], sums[first + 6u]);
    let carried = vec4u(high.x & 0xffffu, high.x >> 16u, high.y & 0xffffu, high.y >> 16u);
    sum = vec4f(low) / ${DENSITY_STEPS}.0 + vec4f(carried) * ${2 ** 32 / DENSITY_STEPS};
  }
  return Output(vec4f(mix(sum.rgb, uniforms.mix.rgb * sum.a, uniforms.mix.a), sum.a), f32(sums[first]));
}
`;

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
  readonly buffers: ScatterPointBuffers;
  readonly fullCount: number;
  readonly id: string;
  /** In pixels of the canvas that the counts are drawn to. */
  readonly rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number };
  readonly uniforms: GPUBuffer;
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

export interface ScatterDensityCounting {
  /** Of all points, unless `hasColors`. */
  readonly color: readonly number[];
  readonly end: number;
  readonly hasColors: boolean;
  /** Rows of one step. */
  readonly maxRows: number;
  /** Red, green and blue from 0 to 1, and their share. */
  readonly mix: readonly number[];
  readonly start: number;
}

/** Adds up every point per CSS pixel, then colors the pixels by their sums. */
export class ScatterDensityLayer {
  private canvasSize: readonly [number, number] = [0, 0];
  private color: GPUTexture | null = null;
  private readonly countLayouts: [GPUBindGroupLayout, GPUBindGroupLayout];
  private readonly countPipelines: ScatterRowPipelines;
  private countUniforms: GPUBuffer | null = null;
  private readonly glyphPipeline: GPURenderPipeline;
  private readonly blockLayout: GPUBindGroupLayout;
  private readonly blockPipeline: GPURenderPipeline;
  private readonly plots = new Map<string, PlotResources>();
  private selected: GPUTexture | null = null;
  private readonly sumPipeline: GPURenderPipeline;
  private readonly sumUniforms: GPUBuffer;
  private sums: GPUBuffer | null = null;
  private readonly toneLayout: GPUBindGroupLayout;
  private readonly tonePipeline: GPURenderPipeline;

  constructor(private readonly device: GPUDevice, format: GPUTextureFormat) {
    const { COMPUTE } = GPUShaderStage;
    this.countLayouts = [device.createBindGroupLayout({
      entries: [
        { binding: 0, buffer: {}, visibility: COMPUTE },
        ...CULL_BINDINGS.map((binding) => ({ binding, buffer: { type: 'read-only-storage' as const }, visibility: COMPUTE })),
      ],
      label: 'm-scatter-webgpu/density-points',
    }), device.createBindGroupLayout({
      entries: [
        { binding: 0, buffer: { hasDynamicOffset: true }, visibility: COMPUTE },
        { binding: 1, buffer: { type: 'storage' }, visibility: COMPUTE },
      ],
      label: 'm-scatter-webgpu/density-counts',
    })];
    this.countPipelines = new ScatterRowPipelines(device, FAST_SCATTER_WEBGPU_DENSITY_SHADER, 'countPoints', this.countLayouts);
    this.sumUniforms = this.createUniforms(SUM_UNIFORM_BYTES);
    const sumModule = device.createShaderModule({ code: SUM_SHADER, label: 'm-scatter-webgpu/density-sum' });
    this.sumPipeline = device.createRenderPipeline({
      fragment: { entryPoint: 'sumFragment', module: sumModule, targets: FORMATS.map((target) => ({ format: target })) },
      label: 'm-scatter-webgpu/density-sum',
      layout: 'auto',
      vertex: { entryPoint: 'sumVertex', module: sumModule },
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
    this.blockPipeline = createPipeline('block', 'tone', this.blockLayout, { format: FORMATS[1] });
    this.tonePipeline = createPipeline('tone', 'tone', this.toneLayout, over);
    this.glyphPipeline = createPipeline('glyph', 'glyph', this.toneLayout, over);
  }

  get byteLength(): number {
    return (this.color === null ? 0 : this.color.width * this.color.height * 20) + (this.sums?.size ?? 0);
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
    this.color = createTexture(FORMATS[0], 'color');
    this.selected = createTexture(FORMATS[1], 'selected');
  }

  /**
   * Adds the points of each plot. Returns the rows of each step and a function
   * that adds its commands. All of them have to run before the next call.
   */
  count(
    plots: readonly ScatterDensityPlot[], { color, end, hasColors, maxRows, mix, start }: ScatterDensityCounting,
  ): { readonly rows: number; readonly encode: (encoder: GPUCommandEncoder, timestampWrites?: GPUComputePassTimestampWrites) => void }[] {
    const { device } = this;
    const { height, width } = this.color!;
    const [pointLayout, countLayout] = this.countLayouts;
    const lineBytes = width * (hasColors ? COLOR_WORDS : COUNT_WORDS) * 4;
    // A large screen can need more than fits into a buffer of this device. Then each part of its lines goes through the rows.
    const { maxBufferSize, maxStorageBufferBindingSize } = device.limits;
    const partLines = Math.min(height, Math.max(1, Math.floor(Math.min(maxBufferSize, maxStorageBufferBindingSize) / lineBytes)));
    const byteLength = partLines * lineBytes;
    if (this.sums?.size !== byteLength) {
      this.sums?.destroy();
      this.sums = device.createBuffer({
        label: 'm-scatter-webgpu/density-sums', size: byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      });
    }
    const { sums } = this;
    const sumWords = new Uint32Array(SUM_UNIFORM_BYTES / 4);
    new Float32Array(sumWords.buffer).set([...color, ...mix]);
    sumWords.set([width, Number(hasColors)], 8);
    device.queue.writeBuffer(this.sumUniforms, 0, sumWords);

    const areas = plots.map(({ rect }) => this.getSums(rect));
    const steps: { readonly count: number; readonly firstLine: number; readonly isLast: boolean; readonly plots: readonly number[]; readonly start: number }[] = [];
    for (let firstLine = 0; firstLine < height; firstLine += partLines) {
      const shown = [...areas.keys()].filter((index) => areas[index]![1] < firstLine + partLines && areas[index]![1] + areas[index]![3] > firstLine);
      for (let row = start; row < end; row += maxRows) {
        steps.push({ count: Math.min(maxRows, end - row), firstLine, isLast: row + maxRows >= end, plots: shown, start: row });
      }
    }
    const uniforms = new Uint32Array(Math.max(1, steps.length * plots.length) * COUNT_UNIFORM_STRIDE / 4);
    for (const [step, { count, firstLine, plots: shown, start: firstRow }] of steps.entries()) {
      for (const index of shown) {
        const [left, top, areaWidth, areaHeight] = areas[index]!;
        uniforms.set(
          [
            left, Math.max(top, firstLine), left + areaWidth, Math.min(top + areaHeight, firstLine + partLines),
            width, height, firstRow, count, firstLine,
          ],
          (step * plots.length + index) * COUNT_UNIFORM_STRIDE / 4,
        );
      }
    }
    if (this.countUniforms === null || this.countUniforms.size < uniforms.byteLength) {
      this.countUniforms?.destroy();
      this.countUniforms = this.createUniforms(uniforms.byteLength);
    }
    device.queue.writeBuffer(this.countUniforms, 0, uniforms);
    const countGroup = device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: this.countUniforms, size: COUNT_UNIFORM_BYTES } }, { binding: 1, resource: { buffer: sums } },
      ],
      layout: countLayout,
    });
    const parts = plots.map(({ buffers, uniforms }) => ({
      group: createScatterPointGroup(device, pointLayout, uniforms, buffers, CULL_BINDINGS),
      pipeline: this.countPipelines.get({ ...getPointConstants(buffers), HAS_COLORS_OF_ROWS: Number(hasColors) }),
    }));
    return steps.map(({ count, firstLine, isLast, plots: shown, start: firstRow }, step) => ({
      encode: (encoder, timestampWrites) => {
        if (firstRow === start) encoder.clearBuffer(sums);
        const pass = encoder.beginComputePass({ label: 'm-scatter-webgpu/density-count', timestampWrites });
        for (const index of shown) {
          const { group, pipeline } = parts[index]!;
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, group);
          pass.setBindGroup(1, countGroup, [(step * plots.length + index) * COUNT_UNIFORM_STRIDE]);
          pass.dispatchWorkgroups(Math.ceil(count / DENSITY_BLOCK_ROWS));
        }
        pass.end();
        if (isLast) this.sum(encoder, sums, firstLine, Math.min(partLines, height - firstLine));
      },
      rows: count * shown.length,
    }));
  }

  /** Turns the counts of these lines into floats that the other shaders read. */
  private sum(encoder: GPUCommandEncoder, sums: GPUBuffer, firstLine: number, lines: number): void {
    const attachment = (texture: GPUTexture) => ({
      clearValue: { a: 0, b: 0, g: 0, r: 0 }, loadOp: firstLine === 0 ? 'clear' : 'load', storeOp: 'store', view: texture.createView(),
    } as const);
    const pass = encoder.beginRenderPass({
      colorAttachments: [attachment(this.color!), attachment(this.selected!)], label: 'm-scatter-webgpu/density-sum',
    });
    pass.setPipeline(this.sumPipeline);
    pass.setBindGroup(0, this.device.createBindGroup({
      entries: [this.sumUniforms, sums].map((buffer, binding) => ({ binding, resource: { buffer } })),
      layout: this.sumPipeline.getBindGroupLayout(0),
    }));
    pass.setScissorRect(0, firstLine, this.color!.width, lines);
    pass.draw(3, 1, 0, firstLine);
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
      this.plots.set(id, plot = { bindGroup: null, blockGroup: null, blocks: null, uniforms: this.createUniforms(UNIFORM_BYTES) });
    }
    const blockSize = getScatterDensityBlockSize(radius * color.width / this.canvasSize[0]);
    const [width, height] = [Math.ceil(sums[2] / blockSize), Math.ceil(sums[3] / blockSize)];
    if (plot.blocks?.width !== width || plot.blocks.height !== height) {
      plot.blocks?.destroy();
      plot.bindGroup = null;
      plot.blocks = device.createTexture({
        format: FORMATS[1], label: 'm-scatter-webgpu/density-blocks', size: [width, height],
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

  /** Call `count` and `countBlocks` before. */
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

  private createUniforms(size: number): GPUBuffer {
    return this.device.createBuffer({
      label: 'm-scatter-webgpu/density-uniforms', size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
    });
  }

  destroy(): void {
    this.deleteTextures();
    this.countUniforms?.destroy();
    this.sumUniforms.destroy();
    for (const { uniforms } of this.plots.values()) uniforms.destroy();
    this.plots.clear();
  }

  private deleteTextures(): void {
    this.color?.destroy();
    this.selected?.destroy();
    this.sums?.destroy();
    this.color = null;
    this.selected = null;
    this.sums = null;
    for (const plot of this.plots.values()) {
      plot.blocks?.destroy();
      plot.bindGroup = plot.blockGroup = plot.blocks = null;
    }
  }
}
