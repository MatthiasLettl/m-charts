import { COVERAGE_BLOCK_ROWS, COVERED_ALPHA, type CoveragePhasePart, type CoverageWordPhase } from '../../plot-engine/core/coverage.js';

const DEPTH_FORMAT = 'depth16unorm';
const LAYER_FORMAT = 'rgba16float';
const PHASE_BYTES = 256;
/** What shaders read of them. */
const PHASE_SIZE = 48;
const WORDS_PER_BLOCK = COVERAGE_BLOCK_ROWS / 32;
const PHASE_WGSL = /* wgsl */ `
struct CoveragePhase {
  start: u32,
  count: u32,
  levelCount: u32,
  step: u32,
  run: u32,
  // Rows from one run of words to the next one.
  stride: u32,
  // How far the largest mark reaches from its center.
  reach: f32,
  tileLayer: u32,
  // Leaves out every so many rows, a power of two, or none for 0, beginning with this one.
  skippedStep: u32,
  skippedRow: u32,
};
`;

/** Pixels of a tile next to and above each other. */
const TILE_PX = 8;

/** The first one of 32 rows of the phase. */
const FIRST_ROW_WGSL = /* wgsl */ `
fn getFirstRow(word: u32) -> u32 {
  return phase.start + (word / phase.run) * phase.stride + (word % phase.run) * 32u * phase.step;
}
`;

/**
 * Whether later marks cover the square around a mark. Four squares with a power
 * of two as size cover any square. `levelCount` is 0 while nothing is covered,
 * else that of `getCoverageLevels`, which starts with pairs of pixels. This pyramid has one level more.
 * Level 0 has the pixels, and level n tells whether a square of 2^n pixels is covered.
 * Each word of `coveredLevels` has 32 of them next to each other.
 */
export const createCoverageTest = (levelCount: string): string => /* wgsl */ `
fn isCoveredAt(texel: vec2i, level: u32) -> bool {
  return (textureLoad(coveredLevels, vec2i(texel.x >> 5u, texel.y), level, 0).r & (1u << u32(texel.x & 31))) != 0u;
}

fn isCovered(center: vec2f, radius: f32) -> bool {
  if (${levelCount} == 0u) { return false; }
  // The pixels whose centers can be in the mark, with some room for rounding.
  let low = vec2i(ceil(center - radius - 0.52));
  let high = vec2i(floor(center + radius - 0.48));
  let side = u32(max(1, max(high.x - low.x, high.y - low.y) + 1));
  let level = 31u - countLeadingZeros(side);
  if (level > ${levelCount}) { return false; }
  let limit = vec2i(textureDimensions(coveredLevels)) * vec2i(32, 1) - 1;
  let start = clamp(low, vec2i(0), limit);
  let end = clamp(high - (1i << level) + 1, vec2i(0), limit);
  return isCoveredAt(start, level) && isCoveredAt(end, level) &&
    isCoveredAt(vec2i(end.x, start.y), level) && isCoveredAt(vec2i(start.x, end.y), level);
}
`;

/**
 * Goes in front of a shader that defines `fn getMarkedRows(word: u32) -> u32` for 32
 * rows at once, and for each of the marked ones `fn isVisibleMark(row: u32) -> bool`,
 * which may call `isCovered`, and `fn getRoughCenter(row: u32) -> vec2f`, which may be
 * a quarter of a pixel off. Most rows of large plots lie in a tile that is covered so far
 * around that not even the largest mark could show. They need nothing but their center.
 * Uses the bindings of group 1.
 */
export const COVERAGE_CULL_WGSL = /* wgsl */ `
${PHASE_WGSL}
@group(1) @binding(0) var<uniform> phase: CoveragePhase;
@group(1) @binding(1) var coveredLevels: texture_2d_array<u32>;
@group(1) @binding(2) var<storage, read_write> visibleBits: array<u32>;
@group(1) @binding(3) var<storage, read_write> blockCounts: array<u32>;

var<workgroup> blockCount: atomic<u32>;
var<workgroup> firstRows: array<u32, ${WORDS_PER_BLOCK}>;
var<workgroup> marked: array<u32, ${WORDS_PER_BLOCK}>;
/** Rows whose tile is not covered. */
var<workgroup> open: array<atomic<u32>, ${WORDS_PER_BLOCK}>;

${FIRST_ROW_WGSL}
${createCoverageTest('phase.levelCount')}
fn isInCoveredTile(row: u32) -> bool {
  let tile = vec2u(clamp(getRoughCenter(row) * ${1 / TILE_PX}, vec2f(0.0), vec2f(textureDimensions(coveredLevels)) * vec2f(${32 / TILE_PX}.0, ${1 / TILE_PX}) - 0.01));
  return (textureLoad(coveredLevels, vec2u(tile.x >> 5u, tile.y), phase.tileLayer, 0).r & (1u << (tile.x & 31u))) != 0u;
}

// The next 32 rows without those that are there already.
fn getOtherRows(row: u32) -> u32 {
  let first = (phase.skippedRow - row) & (phase.skippedStep - 1u);
  if (phase.skippedStep < 32u) { return ~((0xffffffffu / ((1u << phase.skippedStep) - 1u)) << first); }
  return select(0xffffffffu, ~(1u << (first & 31u)), first < 32u);
}

@compute @workgroup_size(${WORDS_PER_BLOCK})
fn cullMarks(
  @builtin(global_invocation_id) invocation: vec3u,
  @builtin(local_invocation_index) local: u32,
  @builtin(workgroup_id) block: vec3u,
) {
  let first = invocation.x * 32u;
  let start = getFirstRow(invocation.x);
  let hasWords = phase.step == 1u && (phase.start & 31u) == 0u;
  var rest = 0u;
  if (first < phase.count) {
    rest = 0xffffffffu >> (32u - min(32u, phase.count - first));
    if (hasWords) { rest &= getMarkedRows(start >> 5u); }
    if (phase.step == 1u && phase.skippedStep != 0u) { rest &= getOtherRows(start); }
  }
  if (phase.levelCount != 0u) {
    firstRows[local] = start;
    marked[local] = rest;
    workgroupBarrier();
    // Neighbors read rows next to each other. That is twice as fast as a word for each of them.
    for (var row = local; row < ${COVERAGE_BLOCK_ROWS}u; row += ${WORDS_PER_BLOCK}u) {
      let bit = row & 31u;
      if ((marked[row >> 5u] & (1u << bit)) != 0u && !isInCoveredTile(firstRows[row >> 5u] + bit * phase.step)) {
        atomicOr(&open[row >> 5u], 1u << bit);
      }
    }
    workgroupBarrier();
    rest = atomicLoad(&open[local]);
  }
  var word = 0u;
  for (; rest != 0u; rest &= rest - 1u) {
    let bit = countTrailingZeros(rest);
    let row = start + bit * phase.step;
    if (!hasWords && (getMarkedRows(row >> 5u) & (1u << (row & 31u))) == 0u) { continue; }
    if (isVisibleMark(row)) { word |= 1u << bit; }
  }
  visibleBits[invocation.x] = word;
  atomicAdd(&blockCount, countOneBits(word));
  workgroupBarrier();
  if (local == 0u) { blockCounts[block.x] = atomicLoad(&blockCount); }
}
`;

const LIST_WGSL = /* wgsl */ `
${PHASE_WGSL}
struct Draw { vertexCount: u32, count: u32, firstVertex: u32, firstInstance: u32 };
@group(0) @binding(0) var<uniform> phase: CoveragePhase;
@group(0) @binding(2) var<storage, read_write> visibleBits: array<u32>;
@group(0) @binding(3) var<storage, read_write> blockCounts: array<u32>;
@group(0) @binding(4) var<storage, read_write> visibleRows: array<u32>;
@group(0) @binding(5) var<storage, read_write> drawn: Draw;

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
  drawn = Draw(4u, next, 0u, 0u);
}

${FIRST_ROW_WGSL}
// Lists the visible rows in their order.
@compute @workgroup_size(${WORDS_PER_BLOCK})
fn listRows(
  @builtin(global_invocation_id) invocation: vec3u,
  @builtin(local_invocation_index) local: u32,
  @builtin(workgroup_id) block: vec3u,
) {
  var word = 0u;
  if (invocation.x * 32u < phase.count) { word = visibleBits[invocation.x]; }
  wordCounts[local] = countOneBits(word);
  workgroupBarrier();
  if (word == 0u) { return; }
  let start = getFirstRow(invocation.x);
  var next = blockCounts[block.x];
  for (var index = 0u; index < local; index += 1u) { next += wordCounts[index]; }
  while (word != 0u) {
    visibleRows[next] = start + countTrailingZeros(word) * phase.step;
    next += 1u;
    word &= word - 1u;
  }
}
`;

const LEVEL_WGSL = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var covered: texture_storage_2d<r32uint, write>;
@group(0) @binding(2) var before: texture_2d<u32>;

// Texels to the next squares of the level before.
override REACH: u32 = 1;

@compute @workgroup_size(8, 8)
fn firstLevel(@builtin(global_invocation_id) place: vec3u) {
  if (any(place.xy >= textureDimensions(covered))) { return; }
  var word = 0u;
  for (var bit = 0; bit < 32; bit += 1) {
    let pixel = vec2i(place.xy) * vec2i(32, 1) + vec2i(bit, 0);
    // Everything outside of the image counts as covered.
    if (any(pixel >= vec2i(textureDimensions(source))) || textureLoad(source, pixel, 0).a >= ${COVERED_ALPHA}) { word |= 1u << u32(bit); }
  }
  textureStore(covered, place.xy, vec4u(word));
}

fn read(place: vec2u) -> u32 {
  if (any(place >= textureDimensions(before))) { return 0xffffffffu; }
  return textureLoad(before, place, 0).r;
}

fn readPairs(place: vec2u) -> u32 {
  let own = read(place);
  let next = read(place + vec2u(max(1u, REACH / 32u), 0u));
  if (REACH >= 32u) { return own & next; }
  // The constant 32 is no valid shift, even where the code does not run.
  return own & ((own >> (REACH & 31u)) | (next << ((32u - REACH) & 31u)));
}

@compute @workgroup_size(8, 8)
fn nextLevel(@builtin(global_invocation_id) place: vec3u) {
  if (any(place.xy >= textureDimensions(covered))) { return; }
  textureStore(covered, place.xy, vec4u(readPairs(place.xy) & readPairs(place.xy + vec2u(0u, REACH))));
}
`;

const TILE_WGSL = /* wgsl */ `
${PHASE_WGSL}
@group(0) @binding(0) var<uniform> phase: CoveragePhase;
@group(0) @binding(1) var covered: texture_storage_2d<r32uint, write>;
@group(0) @binding(2) var coveredLevels: texture_2d_array<u32>;
${createCoverageTest('phase.levelCount')}
@compute @workgroup_size(8, 8)
fn markTiles(@builtin(global_invocation_id) place: vec3u) {
  var word = 0u;
  for (var bit = 0u; bit < 32u; bit += 1u) {
    let center = (vec2f(vec2u(place.x * 32u + bit, place.y)) + 0.5) * ${TILE_PX}.0;
    if (isCovered(center, phase.reach + ${TILE_PX / 2 + 0.25})) { word |= 1u << bit; }
  }
  textureStore(covered, place.xy, vec4u(word));
}
`;

const IMAGE_WGSL = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;

struct Corner {
  @builtin(position) position: vec4f,
  @location(0) place: vec2f,
};

@vertex fn fullVertex(@builtin(vertex_index) index: u32) -> Corner {
  let corner = vec2f(f32(index & 1u), f32(index >> 1u)) * 2.0;
  return Corner(vec4f(corner * 2.0 - 1.0, 0.0, 1.0), vec2f(corner.x, 1.0 - corner.y));
}

// Marks lie behind the covered pixels, so the graphics card leaves those out before it shades them.
@fragment fn hidePixels(@location(0) place: vec2f) {
  if (textureLoad(source, vec2i(place * vec2f(textureDimensions(source))), 0).a < ${COVERED_ALPHA}) { discard; }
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
  /** 0 where pixels are covered, else 1. */
  depth: GPUTexture | null;
  readonly height: number;
  readonly layer: WebgpuCoverageImage;
  /** One for each level after the first one, which reads the result instead. */
  readonly levelGroups: readonly GPUBindGroup[];
  /** The last layer has the tiles. */
  readonly levels: GPUTexture;
  result: WebgpuCoverageImage | null;
  /** For vertex shaders with `createCoverageTest`. */
  vertexGroup?: GPUBindGroup;
  readonly width: number;
}

interface Lists {
  readonly blockCounts: GPUBuffer;
  /** Rows of the largest phase. */
  readonly capacity: number;
  readonly drawArguments: GPUBuffer;
  readonly rows: GPUBuffer;
  readonly visibleBits: GPUBuffer;
}

const createLevelView = (levels: GPUTexture, baseArrayLayer: number): GPUTextureView =>
  levels.createView({ arrayLayerCount: 1, baseArrayLayer, dimension: '2d' });

/** See `plot-engine/core/coverage.ts`. Holds the images and the list of visible rows of one plot at a time. */
export class WebgpuCoverage {
  static readonly format: GPUTextureFormat = LAYER_FORMAT;
  /** For pipelines of `encodePhase` that leave out covered pixels. */
  static readonly depthStencil: GPUDepthStencilState = { depthCompare: 'less', depthWriteEnabled: false, format: DEPTH_FORMAT };
  /** Group 1 of a pipeline with `COVERAGE_CULL_WGSL`. */
  readonly cullLayout: GPUBindGroupLayout;
  /** Bindings of a vertex shader with `createCoverageTest` and the levels at binding 0. */
  readonly vertexLayout: GPUBindGroupLayout;
  private readonly copyPipelines = new Map<string, GPURenderPipeline>();
  private cullGroup: GPUBindGroup | null = null;
  private depthPipeline: GPURenderPipeline | null = null;
  private images: Images | null = null;
  private readonly imageLayout: GPUBindGroupLayout;
  private readonly imageModule: GPUShaderModule;
  private firstLevelGroup: GPUBindGroup | null = null;
  private readonly levelLayouts: readonly GPUBindGroupLayout[];
  private levelModule: GPUShaderModule | null = null;
  private readonly levelPipelines: GPUComputePipeline[] = [];
  private readonly listLayout: GPUBindGroupLayout;
  private readonly listPipeline: GPUComputePipeline;
  private listGroup: GPUBindGroup | null = null;
  private lists: Lists | null = null;
  private readonly mergePipeline: GPURenderPipeline;
  private phases: GPUBuffer | null = null;
  private readonly sumPipeline: GPUComputePipeline;
  private tileGroup: GPUBindGroup | null = null;
  private readonly tilePipeline: GPUComputePipeline;
  private warmLevel = 0;

  constructor(private readonly device: GPUDevice) {
    const { COMPUTE, FRAGMENT } = GPUShaderStage;
    const storage = (binding: number) => ({ binding, buffer: { type: 'storage' as const }, visibility: COMPUTE });
    const phase = { binding: 0, buffer: { hasDynamicOffset: true }, visibility: COMPUTE };
    this.cullLayout = device.createBindGroupLayout({
      entries: [
        phase, { binding: 1, texture: { sampleType: 'uint', viewDimension: '2d-array' }, visibility: COMPUTE },
        storage(2), storage(3),
      ],
      label: 'coverage cull',
    });
    this.vertexLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, texture: { sampleType: 'uint', viewDimension: '2d-array' }, visibility: GPUShaderStage.VERTEX }],
      label: 'coverage vertex',
    });
    this.levelLayouts = ([[0, 'unfilterable-float'], [2, 'uint']] as const).map(([binding, sampleType]) => device.createBindGroupLayout({
      entries: [
        { binding, texture: { sampleType }, visibility: COMPUTE },
        { binding: 1, storageTexture: { format: 'r32uint' }, visibility: COMPUTE },
      ],
      label: 'coverage level',
    }));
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
    this.tilePipeline = device.createComputePipeline({
      compute: { module: device.createShaderModule({ code: TILE_WGSL, label: 'coverage tiles' }) }, label: 'coverage tiles',
      layout: device.createPipelineLayout({
        bindGroupLayouts: [device.createBindGroupLayout({
          entries: [
            phase, { binding: 1, storageTexture: { format: 'r32uint' }, visibility: COMPUTE },
            { binding: 2, texture: { sampleType: 'uint', viewDimension: '2d-array' }, visibility: COMPUTE },
          ],
          label: 'coverage tiles',
        })],
      }),
    });
    this.imageModule = device.createShaderModule({ code: IMAGE_WGSL, label: 'coverage image' });
    this.mergePipeline = this.createImagePipeline('copyImage', LAYER_FORMAT, { dstFactor: 'one', srcFactor: 'one-minus-dst-alpha' });
  }

  get byteLength(): number {
    const { images, lists } = this;
    return (images === null ? 0 : images.width * images.height * (images.depth === null ? 16 : 18) + images.levels.width * images.levels.height * images.levels.depthOrArrayLayers * 4) +
      (lists === null ? 0 : lists.rows.size + lists.visibleBits.size + lists.blockCounts.size);
  }

  /** Rows of the current phase that need drawing. */
  get rows(): GPUBuffer {
    return this.lists!.rows;
  }

  /** Prepares an image. No mark reaches further than `reachPx` from its center, and they need at most `levelCount` levels. */
  prepare(width: number, height: number, levelCount: number, phases: readonly CoverageWordPhase[], reachPx: number): void {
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
      this.tileGroup = null;
    }
    const words = new Uint32Array(size / 4);
    const reaches = new Float32Array(words.buffer);
    const tileLayer = this.images!.levels.depthOrArrayLayers - 1;
    let hasLevels = false;
    phases.forEach(({ count, isRefreshed, run = 0xffff_ffff, skippedStep = 0, start, skippedRow = start, step, stride = 0 }, index) => {
      hasLevels ||= isRefreshed;
      const at = index * PHASE_BYTES / 4;
      words.set([start, count, hasLevels ? levelCount : 0, step, run, stride * 32, 0, tileLayer, skippedStep, skippedRow], at);
      reaches[at + 6] = reachPx;
    });
    device.queue.writeBuffer(this.phases, 0, words);
  }

  /** The same without a list of rows, for `encodeMarks`. */
  prepareImage(width: number, height: number, levelCount: number): void {
    if (this.images === null || this.images.width !== width || this.images.height !== height || this.images.levels.depthOrArrayLayers <= levelCount + 1) {
      this.destroyImages();
      this.images = this.createImages(width, height, levelCount + 1);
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

  /** Draws the visible marks of a part. */
  encodePhase(
    encoder: GPUCommandEncoder, index: number, { count, isAbove, isLast, isNext, isRefreshed }: CoveragePhasePart,
    { cull, cullPipeline, draw, hidesPixels = false, isFirst, levelCount }: {
      /** Group 0 of `cullPipeline`. */
      readonly cull: GPUBindGroup;
      readonly cullPipeline: GPUComputePipeline;
      /** Sets the pipeline and the groups to draw the marks of `rows`. */
      readonly draw: (pass: GPURenderPassEncoder) => void;
      /** Whether to leave out covered pixels of marks that show in others. The pipeline needs `depthStencil` for it. */
      readonly hidesPixels?: boolean;
      /** Whether it belongs to the first phase. */
      readonly isFirst: boolean;
      readonly levelCount: number;
    },
  ): void {
    const offsets = [index * PHASE_BYTES];
    const blocks = Math.ceil(count / COVERAGE_BLOCK_ROWS);
    const compute = encoder.beginComputePass({ label: 'coverage cull' });
    if (isRefreshed) {
      this.dispatchLevels(compute, levelCount);
      const { height, width } = this.images!;
      compute.setPipeline(this.tilePipeline);
      compute.setBindGroup(0, this.getTileGroup(), offsets);
      compute.dispatchWorkgroups(Math.ceil(width / TILE_PX / 32 / 8), Math.ceil(height / TILE_PX / 8));
    }
    compute.setPipeline(cullPipeline);
    compute.setBindGroup(0, cull);
    compute.setBindGroup(1, this.getCullGroup(), offsets);
    compute.dispatchWorkgroups(blocks);
    compute.setBindGroup(0, this.getListGroup(), offsets);
    compute.setPipeline(this.sumPipeline);
    compute.dispatchWorkgroups(1);
    compute.setPipeline(this.listPipeline);
    compute.dispatchWorkgroups(blocks);
    compute.end();
    if (hidesPixels && (isRefreshed || index === 0)) this.encodeDepth(encoder, isRefreshed);
    this.encodeMarks(encoder, { hidesPixels, isAbove, isFirst, isLast, isNext }, (pass) => {
      draw(pass);
      pass.drawIndirect(this.lists!.drawArguments, 0);
    });
  }

  /** Tells the graphics card which pixels are covered. A mark that shows in a few pixels then only costs those. */
  private encodeDepth(encoder: GPUCommandEncoder, hasCovered: boolean): void {
    const images = this.images!;
    images.depth ??= this.device.createTexture({
      format: DEPTH_FORMAT, label: 'coverage depth', size: [images.width, images.height], usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: { depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store', view: images.depth.createView() },
      label: 'coverage depth',
    });
    if (hasCovered) {
      this.depthPipeline ??= this.device.createRenderPipeline({
        depthStencil: { depthCompare: 'always', depthWriteEnabled: true, format: DEPTH_FORMAT },
        fragment: { entryPoint: 'hidePixels', module: this.imageModule, targets: [] },
        label: 'coverage depth', layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.imageLayout] }),
        vertex: { module: this.imageModule },
      });
      pass.setPipeline(this.depthPipeline);
      pass.setBindGroup(0, images.result!.group);
      pass.draw(3);
    }
    pass.end();
  }

  /**
   * Draws marks below the ones before them, or above them. The first ones have nothing above them.
   * A phase can have several calls: `isNext` goes on with the last one, and only `isLast` ends it.
   */
  encodeMarks(
    encoder: GPUCommandEncoder,
    { hidesPixels = false, isAbove = false, isFirst, isLast = true, isNext = false }: {
      readonly hidesPixels?: boolean; readonly isAbove?: boolean; readonly isFirst: boolean; readonly isLast?: boolean; readonly isNext?: boolean;
    },
    draw: (pass: GPURenderPassEncoder) => void,
  ): void {
    const images = this.images!;
    const isLayer = !isFirst && !isAbove;
    const target = isLayer ? images.layer : images.result!;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        clearValue: [0, 0, 0, 0], loadOp: !isNext && (isFirst || isLayer) ? 'clear' : 'load', storeOp: 'store', view: target.texture.createView(),
      }],
      ...(hidesPixels && { depthStencilAttachment: { depthReadOnly: true, view: images.depth!.createView() } }),
      label: 'coverage marks',
    });
    draw(pass);
    pass.end();
    if (!isLayer || !isLast) return;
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
      pipeline = this.createImagePipeline('copyImage', format, { dstFactor: 'one-minus-src-alpha', srcFactor: 'one' }, target);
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
    this.firstLevelGroup = null;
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
    const pass = encoder.beginComputePass({ label: 'coverage levels' });
    this.dispatchLevels(pass, levelCount);
    pass.end();
  }

  private dispatchLevels(pass: GPUComputePassEncoder, levelCount: number): void {
    const { levelGroups, levels, result } = this.images!;
    for (let level = 0; level <= levelCount; level += 1) {
      pass.setPipeline(this.levelPipelines[level] ??= this.device.createComputePipeline(this.describeLevelPipeline(level)));
      pass.setBindGroup(0, level === 0 ? this.firstLevelGroup ??= this.createLevelGroup(levels, 0, result!.texture.createView()) : levelGroups[level - 1]!);
      pass.dispatchWorkgroups(Math.ceil(levels.width / 8), Math.ceil(levels.height / 8));
    }
    this.warmUpLevel(levelCount + 1);
  }

  /** Larger marks, for example selected ones, need another level. It should not have to compile in their first frame. */
  private warmUpLevel(level: number): void {
    if (this.warmLevel >= level || this.levelPipelines[level] !== undefined) return;
    this.warmLevel = level;
    void this.device.createComputePipelineAsync(this.describeLevelPipeline(level))
      .then((pipeline) => { this.levelPipelines[level] ??= pipeline; }, () => undefined);
  }

  private describeLevelPipeline(level: number): GPUComputePipelineDescriptor {
    const { device } = this;
    return {
      compute: {
        constants: level === 0 ? {} : { REACH: 2 ** (level - 1) }, entryPoint: level === 0 ? 'firstLevel' : 'nextLevel',
        module: this.levelModule ??= device.createShaderModule({ code: LEVEL_WGSL, label: 'coverage levels' }),
      },
      label: 'coverage level',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.levelLayouts[Math.min(1, level)]!] }),
    };
  }

  private createLevelGroup(levels: GPUTexture, level: number, source: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({
      entries: [{ binding: level === 0 ? 0 : 2, resource: source }, { binding: 1, resource: createLevelView(levels, level) }],
      layout: this.levelLayouts[Math.min(1, level)]!,
    });
  }

  private createImagePipeline(
    entryPoint: string, format: GPUTextureFormat, blend?: GPUBlendComponent,
    { depthFormat, samples = 1 }: Partial<WebgpuCoverageTarget> = {},
  ): GPURenderPipeline {
    return this.device.createRenderPipeline({
      ...(depthFormat && { depthStencil: { depthCompare: 'always' as const, depthWriteEnabled: false, format: depthFormat } }),
      fragment: { entryPoint, module: this.imageModule, targets: [{ format, ...(blend && { blend: { alpha: blend, color: blend } }) }] },
      label: `coverage ${entryPoint}`,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.imageLayout] }),
      multisample: { count: samples },
      vertex: { module: this.imageModule },
    });
  }

  private createImages(width: number, height: number, levelCount: number): Images {
    const { device } = this;
    const levels = device.createTexture({
      format: 'r32uint', label: 'coverage levels', size: [Math.ceil(width / 32), height, levelCount + 1],
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    return {
      depth: null, height, layer: this.createImage('coverage layer', width, height),
      levelGroups: Array.from({ length: levelCount - 1 }, (_, index) =>
        this.createLevelGroup(levels, index + 1, createLevelView(levels, index))),
      levels, result: null, width,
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
      drawArguments: create('arguments', 4, GPUBufferUsage.INDIRECT),
      rows: create('rows', capacity), visibleBits: create('bits', capacity / 32),
    };
  }

  private getCullGroup(): GPUBindGroup {
    const { blockCounts, visibleBits } = this.lists!;
    return this.cullGroup ??= this.device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: this.phases!, size: PHASE_SIZE } },
        { binding: 1, resource: this.images!.levels.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: { buffer: visibleBits } },
        { binding: 3, resource: { buffer: blockCounts } },
      ],
      layout: this.cullLayout,
    });
  }

  private getTileGroup(): GPUBindGroup {
    const { levels } = this.images!;
    const tileLayer = levels.depthOrArrayLayers - 1;
    return this.tileGroup ??= this.device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: this.phases!, size: PHASE_SIZE } },
        { binding: 1, resource: createLevelView(levels, tileLayer) },
        { binding: 2, resource: levels.createView({ arrayLayerCount: tileLayer, dimension: '2d-array' }) },
      ],
      layout: this.tilePipeline.getBindGroupLayout(0),
    });
  }

  private getListGroup(): GPUBindGroup {
    const { blockCounts, drawArguments, rows, visibleBits } = this.lists!;
    return this.listGroup ??= this.device.createBindGroup({
      entries: [
        { binding: 0, resource: { buffer: this.phases!, size: PHASE_SIZE } },
        ...[visibleBits, blockCounts, rows, drawArguments].map((buffer, index) => ({ binding: index + 2, resource: { buffer } })),
      ],
      layout: this.listLayout,
    });
  }

  private destroyImages(): void {
    const { images } = this;
    if (images === null) return;
    for (const texture of [images.depth, images.layer.texture, images.levels, images.result?.texture]) texture?.destroy();
    this.images = null;
    this.cullGroup = null;
    this.firstLevelGroup = null;
    this.tileGroup = null;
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
