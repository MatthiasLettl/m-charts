import { COVERAGE_BLOCK_ROWS, COVERED_ALPHA, type CoveragePhase } from '../../plot-engine/core/coverage.js';

const LAYER_FORMAT = 'rgba16float';
const PHASE_BYTES = 256;
const WORDS_PER_BLOCK = COVERAGE_BLOCK_ROWS / 32;

/**
 * Whether later marks cover the square around a mark. Four squares with a power
 * of two as size cover any square. `levelCount` is 0 while nothing is covered.
 */
export const createCoverageTest = (levelCount: string): string => /* wgsl */ `
fn isCovered(center: vec2f, radius: f32) -> bool {
  if (${levelCount} == 0u) { return false; }
  let low = vec2i(floor((center - radius) * 0.5));
  let high = vec2i(ceil((center + radius) * 0.5)) - 1;
  let side = u32(max(1, max(high.x - low.x, high.y - low.y) + 1));
  let level = 31u - countLeadingZeros(side);
  if (level >= ${levelCount}) { return false; }
  let limit = vec2i(textureDimensions(coveredLevels)) - 1;
  let start = clamp(low, vec2i(0), limit);
  let end = clamp(high - (1i << level) + 1, vec2i(0), limit);
  return textureLoad(coveredLevels, start, level, 0).r > 0.5 &&
    textureLoad(coveredLevels, end, level, 0).r > 0.5 &&
    textureLoad(coveredLevels, vec2i(end.x, start.y), level, 0).r > 0.5 &&
    textureLoad(coveredLevels, vec2i(start.x, end.y), level, 0).r > 0.5;
}
`;

/**
 * Goes in front of a shader that defines `fn isVisibleMark(row: u32) -> bool`,
 * which may call `isCovered`. Uses the bindings of group 1.
 */
export const COVERAGE_CULL_WGSL = /* wgsl */ `
struct CoveragePhase { start: u32, count: u32, levelCount: u32, step: u32 };
@group(1) @binding(0) var<uniform> phase: CoveragePhase;
@group(1) @binding(1) var coveredLevels: texture_2d_array<f32>;
@group(1) @binding(2) var<storage, read_write> visibleBits: array<u32>;
@group(1) @binding(3) var<storage, read_write> blockCounts: array<u32>;

var<workgroup> blockCount: atomic<u32>;

${createCoverageTest('phase.levelCount')}
@compute @workgroup_size(${WORDS_PER_BLOCK})
fn cullMarks(
  @builtin(global_invocation_id) invocation: vec3u,
  @builtin(local_invocation_index) local: u32,
  @builtin(workgroup_id) block: vec3u,
) {
  let first = invocation.x * 32u;
  var word = 0u;
  if (first < phase.count) {
    let count = min(32u, phase.count - first);
    for (var bit = 0u; bit < count; bit += 1u) {
      if (isVisibleMark(phase.start + (first + bit) * phase.step)) { word |= 1u << bit; }
    }
  }
  visibleBits[invocation.x] = word;
  atomicAdd(&blockCount, countOneBits(word));
  workgroupBarrier();
  if (local == 0u) { blockCounts[block.x] = atomicLoad(&blockCount); }
}
`;

const LIST_WGSL = /* wgsl */ `
struct CoveragePhase { start: u32, count: u32, levelCount: u32, step: u32 };
@group(0) @binding(0) var<uniform> phase: CoveragePhase;
@group(0) @binding(2) var<storage, read_write> visibleBits: array<u32>;
@group(0) @binding(3) var<storage, read_write> blockCounts: array<u32>;
@group(0) @binding(4) var<storage, read_write> visibleRows: array<u32>;
@group(0) @binding(5) var<storage, read_write> drawArguments: array<u32>;

var<workgroup> wordCounts: array<u32, ${WORDS_PER_BLOCK}>;

@compute @workgroup_size(1)
fn sumBlocks() {
  let blocks = (phase.count + ${COVERAGE_BLOCK_ROWS - 1}u) / ${COVERAGE_BLOCK_ROWS}u;
  var next = 0u;
  for (var block = 0u; block < blocks; block += 1u) {
    let count = blockCounts[block];
    blockCounts[block] = next;
    next += count;
  }
  drawArguments[0] = 4u;
  drawArguments[1] = next;
  drawArguments[2] = 0u;
  drawArguments[3] = 0u;
}

// Lists the visible rows in their order.
@compute @workgroup_size(${WORDS_PER_BLOCK})
fn listRows(
  @builtin(global_invocation_id) invocation: vec3u,
  @builtin(local_invocation_index) local: u32,
  @builtin(workgroup_id) block: vec3u,
) {
  let first = invocation.x * 32u;
  var word = 0u;
  if (first < phase.count) { word = visibleBits[invocation.x]; }
  wordCounts[local] = countOneBits(word);
  workgroupBarrier();
  var next = blockCounts[block.x];
  for (var index = 0u; index < local; index += 1u) { next += wordCounts[index]; }
  while (word != 0u) {
    visibleRows[next] = phase.start + (first + countTrailingZeros(word)) * phase.step;
    next += 1u;
    word &= word - 1u;
  }
}
`;

const IMAGE_WGSL = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;

override REACH: i32 = 0;

struct Corner {
  @builtin(position) position: vec4f,
  @location(0) place: vec2f,
};

@vertex fn fullVertex(@builtin(vertex_index) index: u32) -> Corner {
  let corner = vec2f(f32(index & 1u), f32(index >> 1u)) * 2.0;
  return Corner(vec4f(corner * 2.0 - 1.0, 0.0, 1.0), vec2f(corner.x, 1.0 - corner.y));
}

// Everything outside of the image counts as covered.
fn isOpaque(pixel: vec2i) -> bool {
  return any(pixel >= vec2i(textureDimensions(source))) || textureLoad(source, pixel, 0).a >= ${COVERED_ALPHA};
}

@fragment fn firstLevel(@builtin(position) position: vec4f) -> @location(0) f32 {
  let pixel = vec2i(position.xy) * 2;
  return select(0.0, 1.0, isOpaque(pixel) && isOpaque(pixel + vec2i(1, 0)) &&
    isOpaque(pixel + vec2i(0, 1)) && isOpaque(pixel + vec2i(1, 1)));
}

fn read(texel: vec2i) -> f32 {
  if (any(texel >= vec2i(textureDimensions(source)))) { return 1.0; }
  return textureLoad(source, texel, 0).r;
}

@fragment fn nextLevel(@builtin(position) position: vec4f) -> @location(0) f32 {
  let texel = vec2i(position.xy);
  return min(min(read(texel), read(texel + vec2i(REACH, 0))),
    min(read(texel + vec2i(0, REACH)), read(texel + vec2i(REACH, REACH))));
}

@fragment fn copyImage(@location(0) place: vec2f) -> @location(0) vec4f {
  return textureLoad(source, vec2i(place * vec2f(textureDimensions(source))), 0);
}
`;

/** A finished image that outlives the next one. */
export interface WebgpuCoverageImage {
  readonly group: GPUBindGroup;
  readonly texture: GPUTexture;
}

/** What the pass of the target needs from a pipeline. */
export interface WebgpuCoverageTarget {
  readonly depthFormat?: GPUTextureFormat;
  readonly format: GPUTextureFormat;
  readonly samples?: number;
}

interface Images {
  readonly height: number;
  readonly layer: WebgpuCoverageImage;
  readonly levelGroups: readonly GPUBindGroup[];
  readonly levels: GPUTexture;
  readonly levelViews: readonly GPUTextureView[];
  result: WebgpuCoverageImage | null;
  /** For vertex shaders with `createCoverageTest`. */
  vertexGroup?: GPUBindGroup;
  readonly width: number;
}

interface Lists {
  readonly blockCounts: GPUBuffer;
  readonly capacity: number;
  readonly drawArguments: GPUBuffer;
  readonly rows: GPUBuffer;
  readonly visibleBits: GPUBuffer;
}

/** See `plot-engine/core/coverage.ts`. Holds the images and the list of visible rows of one plot at a time. */
export class WebgpuCoverage {
  static readonly format: GPUTextureFormat = LAYER_FORMAT;
  /** Group 1 of a pipeline with `COVERAGE_CULL_WGSL`. */
  readonly cullLayout: GPUBindGroupLayout;
  /** Bindings of a vertex shader with `createCoverageTest` and the levels at binding 0. */
  readonly vertexLayout: GPUBindGroupLayout;
  private readonly copyPipelines = new Map<string, GPURenderPipeline>();
  private cullGroup: GPUBindGroup | null = null;
  private images: Images | null = null;
  private readonly imageLayout: GPUBindGroupLayout;
  private readonly imageModule: GPUShaderModule;
  private readonly levelPipelines: GPURenderPipeline[] = [];
  private readonly listLayout: GPUBindGroupLayout;
  private readonly listPipeline: GPUComputePipeline;
  private listGroup: GPUBindGroup | null = null;
  private lists: Lists | null = null;
  private readonly mergePipeline: GPURenderPipeline;
  private phases: GPUBuffer | null = null;
  private readonly sumPipeline: GPUComputePipeline;

  constructor(private readonly device: GPUDevice) {
    const { COMPUTE, FRAGMENT } = GPUShaderStage;
    const storage = (binding: number) => ({ binding, buffer: { type: 'storage' as const }, visibility: COMPUTE });
    const phase = { binding: 0, buffer: { hasDynamicOffset: true }, visibility: COMPUTE };
    this.cullLayout = device.createBindGroupLayout({
      entries: [
        phase, { binding: 1, texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' }, visibility: COMPUTE },
        storage(2), storage(3),
      ],
      label: 'coverage cull',
    });
    this.vertexLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' }, visibility: GPUShaderStage.VERTEX }],
      label: 'coverage vertex',
    });
    this.listLayout = device.createBindGroupLayout({ entries: [phase, storage(2), storage(3), storage(4), storage(5)], label: 'coverage list' });
    this.imageLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, texture: { sampleType: 'unfilterable-float' }, visibility: FRAGMENT }],
      label: 'coverage image',
    });
    const listModule = device.createShaderModule({ code: LIST_WGSL, label: 'coverage list' });
    const listPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.listLayout] });
    const createListPipeline = (entryPoint: string) =>
      device.createComputePipeline({ compute: { entryPoint, module: listModule }, label: entryPoint, layout: listPipelineLayout });
    this.sumPipeline = createListPipeline('sumBlocks');
    this.listPipeline = createListPipeline('listRows');
    this.imageModule = device.createShaderModule({ code: IMAGE_WGSL, label: 'coverage image' });
    this.mergePipeline = this.createImagePipeline('copyImage', LAYER_FORMAT, { dstFactor: 'one', srcFactor: 'one-minus-dst-alpha' });
  }

  get byteLength(): number {
    const { images, lists } = this;
    return (images === null ? 0 : images.width * images.height * 16 + images.levels.width * images.levels.height * images.levels.depthOrArrayLayers) +
      (lists === null ? 0 : lists.rows.size + lists.visibleBits.size + lists.blockCounts.size);
  }

  /** Rows of the current phase that need drawing. */
  get rows(): GPUBuffer {
    return this.lists!.rows;
  }

  /** Prepares an image. Each phase uses at most `maxRows` rows, and marks have at most `levelCount` levels. */
  prepare(width: number, height: number, levelCount: number, phases: readonly CoveragePhase[]): void {
    const { device } = this;
    this.prepareImage(width, height, levelCount);
    const rows = Math.max(COVERAGE_BLOCK_ROWS, ...phases.map(({ count }) => count));
    if (this.lists === null || this.lists.capacity < rows) {
      this.destroyLists();
      this.lists = this.createLists(rows);
      this.cullGroup = null;
      this.listGroup = null;
    }
    const size = Math.max(1, phases.length) * PHASE_BYTES;
    if (this.phases === null || this.phases.size < size) {
      this.phases?.destroy();
      this.phases = device.createBuffer({ label: 'coverage phases', size: size * 2, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
      this.cullGroup = null;
      this.listGroup = null;
    }
    const words = new Uint32Array(size / 4);
    let hasLevels = false;
    phases.forEach(({ count, isRefreshed, start, step }, index) => {
      hasLevels ||= isRefreshed;
      words.set([start, count, hasLevels ? levelCount : 0, step], index * PHASE_BYTES / 4);
    });
    device.queue.writeBuffer(this.phases, 0, words);
  }

  /** The same without a list of rows, for `encodeMarks`. */
  prepareImage(width: number, height: number, levelCount: number): void {
    if (this.images === null || this.images.width !== width || this.images.height !== height || this.images.levels.depthOrArrayLayers < levelCount) {
      this.destroyImages();
      this.images = this.createImages(width, height, Math.max(2, levelCount));
      this.cullGroup = null;
    }
    this.images.result ??= this.createImage('coverage result', width, height);
  }

  /** The covered pixels for a vertex shader. */
  get vertexGroup(): GPUBindGroup {
    const images = this.images!;
    return images.vertexGroup ??= this.device.createBindGroup({
      entries: [{ binding: 0, resource: images.levels.createView({ dimension: '2d-array' }) }], layout: this.vertexLayout,
    });
  }

  /** Draws the visible marks of a phase. */
  encodePhase(
    encoder: GPUCommandEncoder, index: number, { count, isAbove, isRefreshed }: CoveragePhase,
    { cull, cullPipeline, draw, levelCount }: {
      /** Group 0 of `cullPipeline`. */
      readonly cull: GPUBindGroup;
      readonly cullPipeline: GPUComputePipeline;
      /** Sets the pipeline and the groups to draw the marks of `rows`. */
      readonly draw: (pass: GPURenderPassEncoder) => void;
      readonly levelCount: number;
    },
  ): void {
    const lists = this.lists!;
    if (isRefreshed) this.encodeLevels(encoder, levelCount);
    const offset = index * PHASE_BYTES;
    const blocks = Math.ceil(count / COVERAGE_BLOCK_ROWS);
    const compute = encoder.beginComputePass({ label: 'coverage cull' });
    compute.setPipeline(cullPipeline);
    compute.setBindGroup(0, cull);
    compute.setBindGroup(1, this.getCullGroup(), [offset]);
    compute.dispatchWorkgroups(blocks);
    compute.setBindGroup(0, this.getListGroup(), [offset]);
    compute.setPipeline(this.sumPipeline);
    compute.dispatchWorkgroups(1);
    compute.setPipeline(this.listPipeline);
    compute.dispatchWorkgroups(blocks);
    compute.end();
    this.encodeMarks(encoder, index === 0, (pass) => {
      draw(pass);
      pass.drawIndirect(lists.drawArguments, 0);
    }, isAbove);
  }

  /** Draws marks below the ones before them, or above them. The first ones have nothing above them. */
  encodeMarks(encoder: GPUCommandEncoder, isFirst: boolean, draw: (pass: GPURenderPassEncoder) => void, isAbove = false): void {
    const images = this.images!;
    const isLayer = !isFirst && !isAbove;
    const target = isLayer ? images.layer : images.result!;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        clearValue: [0, 0, 0, 0], loadOp: isFirst || isLayer ? 'clear' : 'load', storeOp: 'store', view: target.texture.createView(),
      }],
      label: 'coverage marks',
    });
    draw(pass);
    pass.end();
    if (!isLayer) return;
    const merge = encoder.beginRenderPass({
      colorAttachments: [{ loadOp: 'load', storeOp: 'store', view: images.result!.texture.createView() }], label: 'coverage merge',
    });
    merge.setPipeline(this.mergePipeline);
    merge.setBindGroup(0, images.layer.group);
    merge.draw(3);
    merge.end();
  }

  /** Draws the image over the target. Its top left corner is at `x` and `y`. */
  draw(pass: GPURenderPassEncoder, format: GPUTextureFormat, x: number, y: number): void {
    this.drawImage(pass, { format }, this.images!.result!, x, y);
  }

  drawImage(
    pass: GPURenderPassEncoder, target: WebgpuCoverageTarget, { group, texture: { height, width } }: WebgpuCoverageImage, x: number, y: number,
  ): void {
    const { depthFormat, format, samples } = target;
    const key = `${format} ${samples} ${depthFormat}`;
    let pipeline = this.copyPipelines.get(key);
    if (pipeline === undefined) {
      pipeline = this.createImagePipeline('copyImage', format, { dstFactor: 'one-minus-src-alpha', srcFactor: 'one' }, undefined, target);
      this.copyPipelines.set(key, pipeline);
    }
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.setViewport(x, y, width, height, 0, 1);
    pass.draw(3);
  }

  /** Hands over the image. The next one gets a texture of its own. */
  takeImage(): WebgpuCoverageImage {
    const images = this.images!;
    const { result } = images;
    images.result = null;
    return result!;
  }

  /** Frees the images. The next `prepare` creates them again. */
  release(): void {
    this.destroyImages();
    this.destroyLists();
  }

  destroy(): void {
    this.release();
    this.phases?.destroy();
    this.phases = null;
  }

  /** Looks for the pixels that the marks so far cover. */
  encodeLevels(encoder: GPUCommandEncoder, levelCount: number): void {
    const { levelGroups, levelViews, result } = this.images!;
    for (let level = 0; level < levelCount; level += 1) {
      const pipeline = this.levelPipelines[level] ??= level === 0
        ? this.createImagePipeline('firstLevel', 'r8unorm')
        : this.createImagePipeline('nextLevel', 'r8unorm', undefined, { REACH: 2 ** (level - 1) });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store', view: levelViews[level]! }], label: 'coverage level',
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, level === 0 ? result!.group : levelGroups[level - 1]!);
      pass.draw(3);
      pass.end();
    }
  }

  private createImagePipeline(
    entryPoint: string, format: GPUTextureFormat, blend?: GPUBlendComponent, constants?: Record<string, number>,
    { depthFormat, samples = 1 }: Partial<WebgpuCoverageTarget> = {},
  ): GPURenderPipeline {
    return this.device.createRenderPipeline({
      ...(depthFormat && { depthStencil: { depthCompare: 'always' as const, depthWriteEnabled: false, format: depthFormat } }),
      fragment: { constants, entryPoint, module: this.imageModule, targets: [{ format, ...(blend && { blend: { alpha: blend, color: blend } }) }] },
      label: `coverage ${entryPoint}`,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.imageLayout] }),
      multisample: { count: samples },
      vertex: { module: this.imageModule },
    });
  }

  private createImages(width: number, height: number, levelCount: number): Images {
    const { device } = this;
    const levels = device.createTexture({
      format: 'r8unorm', label: 'coverage levels', size: [Math.ceil(width / 2), Math.ceil(height / 2), levelCount],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const levelViews = Array.from({ length: levelCount }, (_, baseArrayLayer) =>
      levels.createView({ arrayLayerCount: 1, baseArrayLayer, dimension: '2d' }));
    return {
      height, layer: this.createImage('coverage layer', width, height), levelGroups: levelViews.slice(0, -1).map((view) => this.createImageGroup(view)),
      levels, levelViews, result: null, width,
    };
  }

  private createImage(label: string, width: number, height: number): WebgpuCoverageImage {
    const texture = this.device.createTexture({
      format: LAYER_FORMAT, label, size: [width, height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    return { group: this.createImageGroup(texture.createView()), texture };
  }

  private createImageGroup(resource: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({ entries: [{ binding: 0, resource }], layout: this.imageLayout });
  }

  private createLists(rows: number): Lists {
    const capacity = Math.ceil(rows / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS;
    const create = (label: string, words: number, usage = 0) =>
      this.device.createBuffer({ label: `coverage ${label}`, size: words * 4, usage: GPUBufferUsage.STORAGE | usage });
    return {
      blockCounts: create('counts', capacity / COVERAGE_BLOCK_ROWS), capacity,
      drawArguments: create('arguments', 4, GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC),
      rows: create('rows', capacity), visibleBits: create('bits', capacity / 32),
    };
  }

  private getCullGroup(): GPUBindGroup {
    const { blockCounts, visibleBits } = this.lists!;
    return this.cullGroup ??= this.device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: this.phases!, size: 16 } },
        { binding: 1, resource: this.images!.levels.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: { buffer: visibleBits } },
        { binding: 3, resource: { buffer: blockCounts } },
      ],
      layout: this.cullLayout,
    });
  }

  private getListGroup(): GPUBindGroup {
    const { blockCounts, drawArguments, rows, visibleBits } = this.lists!;
    return this.listGroup ??= this.device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: this.phases!, size: 16 } },
        ...[visibleBits, blockCounts, rows, drawArguments].map((buffer, index) => ({ binding: index + 2, resource: { buffer } })),
      ],
      layout: this.listLayout,
    });
  }

  private destroyImages(): void {
    const { images } = this;
    if (images === null) return;
    for (const texture of [images.layer.texture, images.levels, images.result?.texture]) texture?.destroy();
    this.images = null;
    this.cullGroup = null;
  }

  private destroyLists(): void {
    const { lists } = this;
    if (lists === null) return;
    for (const buffer of [lists.blockCounts, lists.drawArguments, lists.rows, lists.visibleBits]) buffer.destroy();
    this.lists = null;
    this.cullGroup = null;
    this.listGroup = null;
  }
}
