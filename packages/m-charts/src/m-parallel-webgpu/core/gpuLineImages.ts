import { rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { createLineCounter, MIN_KERNEL_ROWS, type LineCounter } from '../../plot-engine/core/rowKernels.js';
import { BrushSelection } from '../../m-parallel/core/brushSelection.js';
import { boundParallelBuffers, KeptLineCounts, showsAllRows, type CountedRows } from '../../m-parallel/core/keptLineCounts.js';
import { countActiveRows, cpuCountMs, CpuLineCount, gatherLines, type LineCountRequest, type LineRows } from '../../m-parallel/core/lineCounting.js';
import { isNumericColumn } from '../../m-parallel/core/columnRange.js';
import { LINE_BLOCK_1, LINE_BLOCK_2, lineCrowd, lineSumScale, type LineComposite } from '../../m-parallel/core/lineDrawing.js';
import {
  LINE_LAYERS, type LineBackend, type LineCountTask, type LinePicture, type LineTable, type LineView,
} from '../../m-parallel/core/lineField.js';
import {
  heavyCellLimit, heavyThreshold, LINE_TABLE_EXTRA, lineColorShift, lineTableSize, resolveLineRange, writeEntryRows,
  type AxisSteps, type LineRange,
} from '../../m-parallel/core/lineTables.js';
import { intersectRows } from '../../m-parallel/core/markedRows.js';
import { normalizeParallelBrushIntervals, type ParallelBrushIntervals, type ParallelBuffers } from '../../m-parallel/core/buffers.js';
import { promptGpuSignal, waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { storageLimit, type PageRows, type ParallelGpuPage, type ParallelGpuPages } from './gpuPages.js';
import { GpuLinePipelines } from './gpuLinePipelines.js';
import { LINE_BRUSH_LIMIT, LINE_COUNT_LINES, LINE_VALUE_STEPS } from './lineShaders.js';

/** Fewer rows are counted on the CPU at once. */
const GPU_COUNT_ROWS = 200_000;
/** Longest share of a frame that counting may take on the GPU. */
const GPU_COUNT_MS = 6;
/** Rows that show how fast the GPU counts. */
const MEASURED_ROWS = 2 ** 20;
/** Largest number of stored value steps that may fall on one step of a table. */
const EXACT_STEPS = LINE_VALUE_STEPS / 8;
const MOTION_STEPS = LINE_VALUE_STEPS / 2;
const ARENA_BYTES = 2 ** 20;
const UNIFORM_BYTES = 128;
const BRUSH_BYTES = 16 + LINE_BRUSH_LIMIT * 16;
const WORKGROUP_ROWS = 256;
const WORKGROUP_WORDS = 128;
/** Time between two looks at how long the GPU may take. */
const PART_MS = 1;
const MASK_UPLOAD_WORDS = 2 ** 18;
/** A stream can bring thousands of small pages, and each takes a place in the arena. */
const PAGES_PER_PASS = 1024;

/** Rows of a first picture. */
const DRAFT_ROWS = 2 ** 19;

/** Groups of 32 rows from all over the data that tell whether neighbors often have the same cells, and how many cells a crowd has there. */
const CROWD_LOOKS = 64;
const CROWD_CELLS = 16;

export interface GpuLineTable extends LineTable {
  readonly buffer: GPUBuffer;
  readonly channels: 1 | 4;
  /** What an opaque line adds to its cell, less for a line that stands for others too. */
  readonly unit: number;
  /** Cells that are drawn as lines, behind the arguments of the draw call, and whether the table holds others. */
  readonly heavy: GPUBuffer;
  readonly light: boolean;
}

export interface GpuLineImage {
  readonly channels: 1 | 4;
  coarse: number;
  readonly height: number;
  /** Stored value of one line. */
  scale: number;
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly width: number;
}

/** Counts lines on the GPU, or on the CPU where 16 bits per value are not enough, and draws them with WebGPU. */
export class GpuLineImages implements LineBackend<GpuLineTable, GpuLineImage> {
  /** Uniforms and row edges of the work that is not submitted yet. */
  private readonly arena: GPUBuffer;
  private readonly afterSubmit: (() => void)[] = [];
  private readonly arenaData = new ArrayBuffer(ARENA_BYTES);
  private arenaUsed = 0;
  private readonly empty: GPUTexture;
  private encoder: GPUCommandEncoder | null = null;
  private framesBehind = 0;
  private readonly cpuCounts = new KeptLineCounts<Int32Array>(({ layer }) => cpuCountMs(layer));
  /** Memory for the table that the CPU counts at the moment. */
  private counter: LineCounter | null | undefined;
  private readonly gpuCounts = new KeptLineCounts<GPUBuffer>(({ layer }) => layer.buffers.recordCount / this.rowsPerMs, (buffer) => this.releaseCounts(buffer), true);
  private readonly masks: { bits: RowMask; buffer: GPUBuffer; version: number | undefined }[] = [];
  private readonly pipelines: GpuLinePipelines;
  private rowsPerMs = 1_000_000;
  /** When the graphics card was done with the last rows. */
  private lastDone = -Infinity;
  /** Numbers of cells with lines and of lines in the table that was counted last. */
  private readonly filledCells: GPUBuffer;
  /** Rows of a brush that the CPU has to find after all. */
  private readonly brushedRows = new WeakMap<LineRows, LineRows>();
  private spare: GPUBuffer | null = null;
  /** Arguments of a draw call with one strip per heavy cell. */
  private readonly stripArguments: GPUBuffer;
  private readonly targets = new Map<string, GPUTexture>();
  private disposed = false;
  /** The pages that the kept counts come from. */
  private countsGeneration = -1;
  gpuBytes = 0;
  /** Rows that are in graphics memory, if any. */
  pages: ParallelGpuPages | null = null;

  constructor(private readonly device: GPUDevice, private readonly format: GPUTextureFormat) {
    this.pipelines = new GpuLinePipelines(device);
    this.arena = device.createBuffer({
      label: 'parallel line arguments', size: ARENA_BYTES,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE | GPUBufferUsage.UNIFORM,
    });
    this.filledCells = this.createBuffer(8, GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE, 'parallel filled cells');
    this.stripArguments = this.createBuffer(16, GPUBufferUsage.COPY_DST | GPUBufferUsage.INDIRECT, 'parallel line strips', true);
    new Uint32Array(this.stripArguments.getMappedRange()).set([4]);
    this.stripArguments.unmap();
    this.empty = device.createTexture({ format: 'r16float', size: [1, 1], usage: GPUTextureUsage.TEXTURE_BINDING });
  }

  tableLimits(channels: 1 | 4): { cells: number; side: number } {
    return { cells: storageLimit(this.device) / (4 * channels), side: this.device.limits.maxTextureDimension2D };
  }

  isBehind(): boolean {
    return this.framesBehind >= 3;
  }

  countMs(layer: LineRows): number {
    const { buffers: { recordCount }, rows } = layer;
    const { pages } = this;
    if (pages === null || pages.clamped || rows !== undefined || recordCount < GPU_COUNT_ROWS) return cpuCountMs(layer);
    // All pairs wait for new colors together.
    return recordCount / this.rowsPerMs + pages.readyMs / Math.max(1, layer.buffers.axisCount - 1);
  }

  continues(request: LineCountRequest): boolean {
    // A sample would need the rows of a brush first.
    return request.layer.brushes !== undefined || (this.countsOnGpu(request) ? this.gpuCounts : this.cpuCounts).has(request);
  }

  count(request: LineCountRequest): LineCountTask<GpuLineTable> {
    const isDraft = request.share !== undefined;
    const sample = isDraft ? this.openSample(request) : null;
    return (isDraft ? sample !== null : this.countsOnGpu(request)) ? this.countOnGpu(request, sample)
      : this.countOnCpu(request.layer.brushes === undefined ? request : { ...request, layer: this.findBrushedRows(request.layer) });
  }

  hasQuickDraft(request: LineCountRequest): boolean {
    return this.openSample(request) !== null;
  }

  private openSample(request: LineCountRequest): readonly PageRows[] | null {
    const { layer: { buffers: { recordCount }, count, styled } } = request;
    // Some of them may be hidden.
    return this.countsOnGpu(request) ? this.pages!.openSample(DRAFT_ROWS * Math.min(2, recordCount / count), styled) : null;
  }

  private findBrushedRows(layer: LineRows): LineRows {
    let found = this.brushedRows.get(layer);
    if (found === undefined) {
      const { brushes, buffers } = layer;
      const selection = new BrushSelection(buffers, brushes!);
      selection.run(Infinity);
      const { mask } = intersectRows(selection.rows, buffers.activeMask, buffers.recordCount);
      this.brushedRows.set(layer, found = {
        ...layer, brushes: undefined, buffers: { ...buffers, activeMask: mask }, count: countActiveRows(mask, buffers.recordCount),
      });
    }
    return found;
  }

  releaseTable({ buffer, heavy }: GpuLineTable): void {
    this.releaseBuffer(heavy);
    this.releaseCounts(buffer);
  }

  private releaseCounts(buffer: GPUBuffer): void {
    if (this.spare === null) this.spare = buffer;
    else this.releaseBuffer(buffer);
  }

  private releaseBuffer(buffer: GPUBuffer): void {
    this.discard(() => {
      this.gpuBytes -= buffer.size;
      buffer.destroy();
    });
  }

  releaseImage({ channels, height, texture, width }: GpuLineImage): void {
    this.discard(() => {
      this.gpuBytes -= width * height * channels * 2;
      texture.destroy();
    });
  }

  drawLines(
    image: GpuLineImage | null, layer: LineRows, axisA: string, axisB: string, rangeA: LineRange, rangeB: LineRange, view: LineView,
  ): GpuLineImage {
    const result = this.reuseImage(image, layer.styled ? 4 : 1, view, 1);
    result.scale = 1;
    const { colors, count, positions } = gatherLines(layer, axisA, axisB, rangeA, rangeB, view.grid);
    const target = this.lineTarget(result, layer.styled);
    // Fewer lines leave most pixels to one of them.
    const shares = view.fine && target !== result.texture && count > result.height ? this.shareTarget(result) : null;
    this.reserve(256);
    const pass = this.beginPass(target, true, result);
    const vertices = count === 0 ? null : this.createBuffer(count * 16, GPUBufferUsage.VERTEX, 'parallel lines', true);
    if (vertices !== null) {
      const pipeline = this.pipelines.render('lines', result.channels, target.format);
      new Float32Array(vertices.getMappedRange(0, count * 8)).set(positions.subarray(0, count * 2));
      const packed = new Uint32Array(vertices.getMappedRange(count * 8, count * 8));
      if (colors === null) packed.fill(0xffff_ffff);
      else packed.set(colors.subarray(0, count * 2));
      vertices.unmap();
      pass.setPipeline(pipeline);
      pass.setVertexBuffer(0, vertices, 0, count * 8);
      pass.setVertexBuffer(1, vertices, count * 8, count * 8);
      pass.draw(count * 2);
      this.discard(() => vertices.destroy());
    }
    pass.end();
    if (shares !== null && vertices !== null) {
      const uniforms = { buffer: this.arena, offset: this.push(new Float32Array([1, result.height, 0, result.width])), size: 16 };
      this.drawShares(shares, 'shares', true, result, [uniforms], (strips) => {
        strips.setVertexBuffer(0, vertices, 0, count * 8);
        strips.setVertexBuffer(1, vertices, count * 8, count * 8);
        strips.draw(4, count);
      });
    }
    this.finish(target, result, shares);
    return result;
  }

  drawTable(image: GpuLineImage | null, table: GpuLineTable, layer: LineRows, edges: Uint32Array, view: LineView): GpuLineImage {
    const { channels, unit } = table;
    const { area, coarse, grid } = view;
    const result = this.reuseImage(image, channels, view, coarse);
    const size = grid.count;
    const width = (area.right - area.left) / coarse;
    const slope = 1 / width;
    const samples = Math.max(1, Math.ceil(size * slope));
    const fine = view.fine && (size + LINE_BLOCK_2) * 2 <= this.device.limits.maxTextureDimension2D ? 2 : 1;
    const scale = lineSumScale(layer.count, size * slope) / unit;
    result.scale = 1 / (scale * unit);
    const entries = lineTableSize(table.a);
    const rows = new Uint32Array(entries + lineTableSize(table.b));
    writeEntryRows(edges, size, rows);
    writeEntryRows(edges.subarray(size + 1), size, rows, entries);
    this.reserve(12 * 256 + edges.byteLength + rows.byteLength);
    const target = this.lineTarget(result, view.fine && channels === 4);
    const shares = target !== result.texture && channels === 4 ? this.shareTarget(result) : null;
    if (table.light) this.drawLightLines(shares === null ? [target] : [target, shares], result, table, edges, view, { crowd: lineCrowd(layer.count), fine, samples, scale, slope, width });

    const uniforms = new ArrayBuffer(16);
    new Float32Array(uniforms).set([scale, size, 0, result.width]);
    new Uint32Array(uniforms)[2] = entries;
    const pipeline = this.pipelines.render('heavyLines', channels, target.format);
    const pass = this.beginPass(target, !table.light, result);
    pass.setPipeline(pipeline);
    const resources = [
      { buffer: this.arena, offset: this.push(new Uint8Array(uniforms)), size: 16 }, { buffer: table.heavy },
      { buffer: this.arena, offset: this.push(rows), size: rows.byteLength },
    ];
    pass.setBindGroup(0, this.bind(pipeline, resources));
    pass.drawIndirect(table.heavy, 0);
    pass.end();
    if (shares !== null) {
      this.commands().copyBufferToBuffer(table.heavy, 4, this.stripArguments, 4, 4);
      this.drawShares(shares, 'heavyShares', !table.light, result, resources, (strips) => strips.drawIndirect(this.stripArguments, 0));
    }
    this.finish(target, result, shares);
    return result;
  }

  /** Adds the shares of lines to a picture, one strip per line. */
  private drawShares(
    target: GPUTexture, name: 'heavyShares' | 'shares', clear: boolean, image: GpuLineImage, resources: GPUBindingResource[],
    draw: (pass: GPURenderPassEncoder) => void,
  ): void {
    const pipeline = this.pipelines.render(name, 4, target.format);
    const pass = this.beginPass(target, clear, image);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.bind(pipeline, resources));
    draw(pass);
    pass.end();
  }

  /** Where the lines of a picture add up. In 16 bits each line is rounded, which shifts the mean of many colors. */
  private lineTarget({ channels, height, texture, width }: GpuLineImage, precise: boolean): GPUTexture {
    return precise && this.device.features.has('float32-blendable')
      ? this.target('lines', channels === 4 ? 'rgba32float' : 'r32float', width, height) : texture;
  }

  /** Where the shares of colored lines add up, which tell their mean colors. */
  private shareTarget({ height, width }: GpuLineImage): GPUTexture {
    return this.target('shares', 'rgba32float', width, height);
  }

  private finish(target: GPUTexture, { channels, texture }: GpuLineImage, shares: GPUTexture | null = null): void {
    if (target === texture) return;
    const pipeline = this.pipelines.render(shares === null ? 'copy' : 'means', channels, texture.format);
    const pass = this.beginPass(texture, true);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.bind(pipeline, shares === null ? [target.createView()] : [target.createView(), shares.createView()]));
    pass.draw(3);
    pass.end();
  }

  /** Draws the table into the picture that counts its lines, and into the one of their shares if there is one. */
  private drawLightLines(
    pictures: readonly GPUTexture[], { height, width: columns }: GpuLineImage, table: GpuLineTable, edges: Uint32Array, view: LineView,
    { crowd, fine, samples, scale, slope, width }: { crowd: number; fine: number; samples: number; scale: number; slope: number; width: number },
  ): void {
    const { channels } = table;
    const size = view.grid.count;
    const format = channels === 4 ? 'rgba16float' : 'r32float';
    const draw = (
      target: GPUTexture, width: number, height: number, name: 'cells' | 'first' | 'picture' | 'second',
      uniforms: ArrayBuffer, resources: GPUBindingResource[], scissor?: readonly [number, number],
    ) => {
      const pipeline = this.pipelines.render(name, channels, target.format);
      const pass = this.beginPass(target, scissor === undefined || scissor[0] === 0, { height, width });
      if (scissor !== undefined) pass.setScissorRect(scissor[0], 0, scissor[1] - scissor[0], height);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.bind(pipeline, [{ buffer: this.arena, offset: this.push(new Uint8Array(uniforms)), size: 48 }, ...resources]));
      pass.draw(3);
      pass.end();
    };

    const cells = this.target(`cells ${format}`, format, size, size);
    const cellUniforms = new ArrayBuffer(48);
    new Uint32Array(cellUniforms).set([lineTableSize(table.a), size]);
    new Float32Array(cellUniforms).set([slope, scale], 2);
    draw(cells, size, size, 'cells', cellUniforms, [
      { buffer: table.buffer }, { buffer: this.arena, offset: this.push(edges), size: edges.byteLength },
    ]);

    const sums = (block: number) => [Math.ceil(size / block) * (block + 1), (size + block) * fine] as const;
    const firstSize = sums(LINE_BLOCK_1);
    const secondSize = sums(LINE_BLOCK_2);
    const first = this.target(`first ${format}`, format, ...firstSize);
    const second = this.target(`second ${format}`, format, ...secondSize);
    const middle = Math.ceil(width / 2 - 0.5);
    for (const swap of [0, 1]) {
      const from = swap === 0 ? 0 : middle;
      const to = swap === 0 ? middle : columns;
      if (to <= from) continue;
      const uniforms = new ArrayBuffer(48);
      new Int32Array(uniforms).set([size, fine, swap, samples]);
      new Float32Array(uniforms).set([width], 4);
      new Float32Array(uniforms)[7 + channels] = 1 / (scale * table.unit * samples);
      draw(first, ...firstSize, 'first', uniforms, [cells.createView()]);
      draw(second, ...secondSize, 'second', uniforms, [first.createView()]);
      pictures.forEach((picture, shares) => {
        new Uint32Array(uniforms)[5] = shares;
        new Float32Array(uniforms)[6] = view.fine && shares === 0 ? crowd : 0;
        draw(picture, columns, height, 'picture', uniforms, [second.createView(), cells.createView()], [from, to]);
      });
    }
  }

  composite(target: GPUTexture, pictures: readonly LinePicture<GpuLineImage>[], look: LineComposite): number {
    const { background } = look;
    const { height } = target;
    // The canvas can be smaller than these pictures until the next draw. A rectangle outside of it would also
    // throw away the counts that are submitted together with this pass.
    const visible = pictures.filter(({ area, images }) =>
      area.right > area.left && area.left < target.width && images.some((image) => image !== null));
    this.reserve(visible.length * 256);
    const uniforms = visible.map(({ area, images }) => {
      const data = new ArrayBuffer(144);
      const floats = new Float32Array(data);
      floats.set(background);
      look.colors.forEach((color, layer) => floats.set(color, 4 + layer * 4));
      floats.set(look.first, 16);
      floats.set(look.strength, 20);
      floats.set(images.map((image) => image?.scale ?? 1), 24);
      const integers = new Int32Array(data);
      integers.set(images.map((image) => image?.coarse ?? 0), 28);
      integers.set([area.left, height, images[0]?.channels === 4 ? 1 : 0], 32);
      floats[35] = look.gray;
      return this.push(new Uint8Array(data));
    });
    const pass = this.commands().beginRenderPass({
      colorAttachments: [{
        clearValue: { a: background[3]!, b: background[2]!, g: background[1]!, r: background[0]! },
        loadOp: 'clear', storeOp: 'store', view: target.createView(),
      }],
    });
    if (visible.length > 0) {
      const pipeline = this.pipelines.render('composite', 1, this.format);
      pass.setPipeline(pipeline);
      visible.forEach(({ area, images }, index) => {
        pass.setScissorRect(area.left, 0, Math.min(area.right, target.width) - area.left, height);
        pass.setBindGroup(0, this.bind(pipeline, [
          { buffer: this.arena, offset: uniforms[index]!, size: 144 },
          ...Array.from({ length: LINE_LAYERS }, (_, layer) => images[layer]?.view ?? this.empty.createView()),
        ]));
        pass.draw(3);
      });
    }
    pass.end();
    this.flush();
    this.pipelines.prepare(visible.some(({ images }) => images[0]?.channels === 4), this.pages !== null);
    this.framesBehind++;
    void waitForGpuWork(this.device.queue).finally(() => { this.framesBehind--; });
    return visible.length;
  }

  releaseWorkspace(): void {
    this.flush();
    this.cpuCounts.rest();
    this.counter = undefined;
    this.gpuCounts.rest();
    this.keepMasks(LINE_LAYERS);
    if (this.spare !== null) {
      this.gpuBytes -= this.spare.size;
      this.spare.destroy();
      this.spare = null;
    }
    for (const texture of this.targets.values()) this.releaseTarget(texture);
    this.targets.clear();
  }

  dispose(): void {
    this.gpuCounts.clear();
    this.cpuCounts.clear();
    this.releaseWorkspace();
    this.disposed = true;
    for (const { buffer } of this.masks) buffer.destroy();
    this.arena.destroy();
    this.stripArguments.destroy();
    this.filledCells.destroy();
    this.empty.destroy();
  }

  /** Whether one buffer has room for a bit per row and four more words. */
  fitsRows(recordCount: number): boolean {
    return (rowMaskLength(recordCount) + 4) * 4 <= storageLimit(this.device);
  }

  /** Whether the stored values tell exactly which rows are inside of brushes. */
  findsRows({ axisOrder, recordCount }: ParallelBuffers, brushes: ParallelBrushIntervals): boolean {
    const ranges = normalizeParallelBrushIntervals(brushes, axisOrder);
    return this.pages!.ready && this.fitsRows(recordCount) && ranges.length <= LINE_BRUSH_LIMIT / 2 && ranges.every(({ parameter }) => this.pages!.column(parameter).exact);
  }

  private countsOnGpu({ a, axisA, axisB, b, layer, motion }: LineCountRequest): boolean {
    const { pages } = this;
    const { brushes, buffers, rows } = layer;
    if (brushes !== undefined && normalizeParallelBrushIntervals(brushes, buffers.axisOrder).length > LINE_BRUSH_LIMIT / 2) return false;
    // Waiting for rows that load takes less time than counting them on the CPU as well.
    if (pages === null || pages.clamped || rows !== undefined || buffers.recordCount < GPU_COUNT_ROWS || !this.fitsRows(buffers.recordCount)) return false;
    return [[a, axisA], [b, axisB]].every(([steps, axis]) => {
      // While rows load, their columns are not known yet.
      if (pages.column(axis as string)?.exact) return true;
      const { domain } = resolveLineRange(buffers, axis as string, {});
      return (steps as AxisSteps).scale * (domain.max - domain.min) <= (motion ? MOTION_STEPS : EXACT_STEPS);
    });
  }

  private countOnCpu(request: LineCountRequest): LineCountTask<GpuLineTable> {
    if (request.layer.buffers.recordCount >= MIN_KERNEL_ROWS) this.counter ??= createLineCounter();
    let counter: CpuLineCount | null = new CpuLineCount(request, this.counter, this.cpuCounts);
    return {
      get started() { return counter?.started ?? true; },
      cancel() { counter = null; },
      run: (deadline) => {
        if (counter === null || !counter.run(deadline)) return null;
        const { channels, heavy, table, unit } = counter;
        const buffer = this.createTable(table.byteLength, false);
        // Earlier work may still read the buffer, and writes overtake it.
        this.flush();
        this.device.queue.writeBuffer(buffer, 0, table as Int32Array<ArrayBuffer>);
        counter = null;
        return {
          a: request.a, b: request.b, buffer, channels, unit,
          heavy: this.createHeavyCells(heavy.cells.length, heavy.cells.length / (channels + 1), heavy.cells), light: heavy.threshold > 1,
          version: request.layer.version,
        };
      },
    };
  }

  /** Counts all rows, or only those of a sample. */
  private countOnGpu(request: LineCountRequest, sample: readonly PageRows[] | null): LineCountTask<GpuLineTable> {
    const { a, b, layer, motion } = request;
    const { buffers } = layer;
    const channels = layer.styled ? 4 : 1;
    const total = sample === null ? buffers.recordCount : sample.reduce((sum, { count }) => sum + count, 0);
    const share = total / buffers.recordCount;
    const colorShift = channels === 4 ? lineColorShift(total) : 0;
    const pages = this.pages!;
    const width = lineTableSize(a);
    const height = lineTableSize(b);
    const size = width * height * channels * 4;
    const isCrowded = hasCrowds(request);
    // Without a shift, a byte would run over with nearly every row.
    const isPacked = colorShift > 0 && !isCrowded && size / 4 * 5 <= storageLimit(this.device);
    let packed: GPUBuffer | null = null;
    let buffer: GPUBuffer | null = null;
    /** Counts of an earlier brush, or a copy of the new ones for the next brush. */
    let counts: GPUBuffer | null = null;
    /** The rows that the earlier counts have. */
    let before: CountedRows | null = null;
    let changes = false;
    /** Whether to look at the rows of a word of the masks together. */
    let byWords = false;
    let rowsLeft: PageRows[] = [];
    const plan = () => {
      if (sample !== null) {
        byWords = isCrowded;
        rowsLeft = byWords ? sample.map(({ count, page, start }) => pageWords(page, page.start + start, page.start + start + count)) : [...sample];
        return;
      }
      if (this.countsGeneration !== pages.generation) this.gpuCounts.clear();
      this.countsGeneration = pages.generation;
      const earlier = this.gpuCounts.take(request);
      counts = earlier?.counts ?? null;
      if (earlier !== null && 'before' in earlier) ({ before } = earlier);
      const from = earlier !== null && 'from' in earlier ? earlier.from : 0;
      changes = before !== null || layer.brushes !== undefined;
      byWords = changes || isCrowded && from === 0;
      rowsLeft = byWords ? allPageWords(pages.pages, buffers.recordCount) : pageRows(pages.pages, from, buffers.recordCount, this.rowsPerMs * PART_MS);
    };
    /** Counts as many of the rows that are left as fit into a part of a frame. Returns how many. */
    const encodePart = (table: GPUBuffer): number => {
      const pipeline = this.pipelines.compute(byWords ? 'change' : 'count', isPacked ? 5 : channels, byWords && isCrowded);
      const budget = Math.max(2 ** 20, this.rowsPerMs * GPU_COUNT_MS);
      this.reserve((Math.min(rowsLeft.length, PAGES_PER_PASS) + 2) * 256 + BRUSH_BYTES);
      const source = this.rowMask(layer);
      const beforeMask = before?.mask === undefined || before.showsAll ? null : this.maskBuffer(before.mask);
      const brushes = byWords ? this.pushBrushes(layer, before) : undefined;
      const pass = this.commands().beginComputePass({ label: 'parallel line counts' });
      pass.setPipeline(pipeline);
      let rows = 0;
      for (let count = 0; count < PAGES_PER_PASS && rowsLeft.length > 0 && rows < budget; count++) {
        const next = rowsLeft.shift()!;
        const { page } = next;
        pass.setBindGroup(0, this.bind(pipeline, [
          this.pushUniforms(layer, next, request, colorShift), { buffer: page.values }, { buffer: source ?? page.values }, { buffer: table },
          ...pages.colorResources(page), byWords ? { buffer: beforeMask ?? page.values } : undefined, brushes,
        ]));
        if (byWords) pass.dispatchWorkgroups(Math.ceil(next.count / WORKGROUP_WORDS));
        else pass.dispatchWorkgroups(Math.ceil(next.count / WORKGROUP_ROWS / LINE_COUNT_LINES), LINE_COUNT_LINES);
        // Most of the time goes into adding lines, and only a few rows change.
        rows += changes ? next.count * 32 / 4 : byWords ? next.count * 32 : next.count;
      }
      pass.end();
      return changes ? 0 : rows;
    };
    const { generation } = pages;
    let done = false;
    let running: Promise<void> | null = null;
    const task = {
      get failed() { return pages.generation !== generation || pages.clamped; },
      started: false,
      waiting: sample === null ? pages.loading : null,
      cancel: () => {
        done = true;
        if (packed !== null) this.releaseBuffer(packed);
        if (buffer !== null) this.releaseCounts(buffer);
        if (counts !== null) this.releaseCounts(counts);
      },
      run: (): GpuLineTable | null => {
        if (task.waiting !== null || task.failed || done || this.disposed) return null;
        if (!task.started) plan();
        task.started = true;
        buffer ??= this.createTable(size, counts === null);
        if (isPacked && packed === null) {
          packed = this.createBuffer(size / 4 * 5, GPUBufferUsage.STORAGE, 'parallel packed colors');
          this.gpuBytes += packed.size;
        }
        const target = counts ?? buffer;
        let rows = encodePart(packed ?? target);
        while (rowsLeft.length > 0) {
          this.flush();
          const earlier = running;
          running = this.waitForRows(rows);
          if (earlier !== null) {
            task.waiting = earlier.then(() => { task.waiting = null; });
            return null;
          }
          // The next part waits on the graphics card, so that it has no break between two of them.
          rows = encodePart(packed ?? target);
        }
        if (packed !== null) {
          this.encodeTableStep('unpack', 4, [width, height], [target, packed], Math.ceil(width / 256), height);
          this.releaseBuffer(packed);
          packed = null;
        }
        const unit = channels === 4 ? 255 / 2 ** colorShift : 1;
        const lines = layer.count * share;
        // Only the graphics card knows how many rows a brush has.
        const isBrushed = layer.brushes !== undefined;
        const threshold = isBrushed ? 0 : heavyThreshold(lines, motion, Math.ceil(unit));
        // A sample can have more lines than its share of them.
        const limit = Math.max(1, Math.min(isBrushed || sample !== null ? Infinity : Math.ceil(lines), heavyCellLimit(motion)));
        const heavy = this.createHeavyCells(limit * (channels + 1));
        if (counts !== null) this.commands().copyBufferToBuffer(counts, 0, buffer, 0, size);
        else if (sample === null && this.gpuCounts.follows(request)) {
          counts = this.createTable(size, false);
          this.commands().copyBufferToBuffer(buffer, 0, counts, 0, size);
        }
        if (counts !== null) this.gpuCounts.keep(request, counts, size);
        counts = null;
        this.encodeSums(buffer, heavy, { limit, threshold }, width, height, channels);
        this.flush();
        if (sample === null && rows >= MEASURED_ROWS) void this.waitForRows(rows);
        done = true;
        return { a, b, buffer, channels, heavy, light: threshold !== 1, unit: unit * share, version: layer.version };
      },
    };
    const ready = () => { task.waiting = null; };
    void task.waiting?.then(ready, ready);
    return task;
  }

  /** Resolves when the graphics card is done with the work so far. Enough rows show how fast it counts. */
  private async waitForRows(rows: number): Promise<void> {
    const submitted = performance.now();
    await waitForGpuWork(this.device.queue);
    const now = performance.now();
    // Other work of the GPU can come in between.
    if (rows >= MEASURED_ROWS) this.rowsPerMs = (this.rowsPerMs + Math.max(100_000, rows / Math.max(0.5, now - Math.max(submitted, this.lastDone)))) / 2;
    this.lastDone = now;
  }

  /** The number of visible rows inside of the brushes of a layer. */
  async countRows(layer: LineRows): Promise<number> {
    const { device, pages } = this;
    const parts = allPageWords(pages!.pages, layer.buffers.recordCount);
    const pipeline = this.pipelines.compute('rowsInside', 1);
    const sums = this.createBuffer(1024, GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE, 'parallel row counts');
    const read = this.createBuffer(1024, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, 'parallel row counts');
    const source = this.rowMask(layer);
    while (parts.length > 0) {
      const some = parts.splice(0, PAGES_PER_PASS);
      this.reserve((some.length + 1) * 256 + BRUSH_BYTES);
      const brushes = this.pushBrushes(layer, null);
      const pass = this.commands().beginComputePass({ label: 'parallel rows inside of brushes' });
      pass.setPipeline(pipeline);
      for (const next of some) {
        const { values } = next.page;
        pass.setBindGroup(0, this.bind(pipeline, [
          this.pushUniforms(layer, next), { buffer: values }, { buffer: source ?? values }, { buffer: sums }, undefined, undefined, undefined, brushes,
        ]));
        pass.dispatchWorkgroups(Math.ceil(next.count / WORKGROUP_WORDS));
      }
      pass.end();
    }
    this.commands().copyBufferToBuffer(sums, 0, read, 0, 1024);
    this.flush();
    try {
      await promptGpuSignal(device.queue, read.mapAsync(GPUMapMode.READ));
      return new Uint32Array(read.getMappedRange()).reduce((sum, count) => sum + count, 0);
    } finally {
      sums.destroy();
      read.destroy();
    }
  }

  /** Writes the brushes of the rows to count, and of the ones that were counted before. */
  private pushBrushes({ brushes = {}, buffers: { axisOrder } }: LineRows, before: CountedRows | null): GPUBufferBinding {
    const pages = this.pages!;
    const data = new Uint32Array(BRUSH_BYTES / 4);
    const [now, earlier] = [brushes, before?.brushes ?? {}].map((intervals) => normalizeParallelBrushIntervals(intervals, axisOrder)
      .flatMap((range, index, all) => {
        const column = pages.column(range.parameter);
        const [first, last] = pages.storedRange(range.parameter, range);
        return [column.before, column.bits, first | last << 16, Number(all[index + 1]?.parameter !== range.parameter)];
      })) as [number[], number[]];
    data.set([now.length / 4, earlier.length / 4, Number(before !== null), Number(before?.mask !== undefined && !before.showsAll), ...now, ...earlier]);
    return { buffer: this.arena, offset: this.push(data), size: BRUSH_BYTES };
  }

  /** Writes what to count, or without a request only which rows to look at. */
  private pushUniforms({ buffers }: LineRows, { count, page, start }: PageRows, request?: LineCountRequest, colorShift = 0): GPUBufferBinding {
    const pages = this.pages!;
    const data = new Uint32Array(UNIFORM_BYTES / 4);
    const floats = new Float32Array(data.buffer);
    const writeAxis = (steps: AxisSteps, axis: string, at: number): number => {
      const column = pages.column(axis);
      const { exact, first, step } = column;
      const entry = (value: number) => (value - steps.origin) * steps.scale + steps.offset + LINE_TABLE_EXTRA - 1;
      // Distances to a value in the view keep their precision in deep zooms.
      const base = step === 0 ? 0 : Math.max(0, Math.min(65_535, Math.round((steps.origin - first) / step)));
      const scale = steps.scale * step;
      // Half a stored step of slack keeps a value that equals the end of the range inside.
      const [low, high] = exact ? [entry(Math.ceil(steps.low)) - scale / 2, entry(Math.floor(steps.high)) + scale / 2]
        : [entry(steps.low) - scale * 0.51, entry(steps.high) + scale * 0.51];
      floats.set([scale, entry(first + base * step), low, high], at);
      data.set(pages.place(page, column), at + 4);
      return base;
    };
    if (request !== undefined) {
      const { a, axisA, axisB, b } = request;
      const bases = [writeAxis(a, axisA, 0), writeAxis(b, axisB, 8)];
      data.set([...pages.colorPlace(page), a.count, b.count, ...bases], 16);
    }
    data.set([
      count, start, Number(!showsAllRows(buffers)), colorShift, page.start, Math.min(page.count, buffers.recordCount - page.start), page.rowStep, page.columnStep,
    ], 24);
    return { buffer: this.arena, offset: this.push(data), size: UNIFORM_BYTES };
  }

  private encodeSums(
    buffer: GPUBuffer, heavy: GPUBuffer, { limit, threshold }: { limit: number; threshold: number }, width: number, height: number, channels: 1 | 4,
  ): void {
    const run = (name: 'columns' | 'filledCells' | 'heavyCells' | 'rows', others: readonly GPUBuffer[], ...groups: [number, number?]) =>
      this.encodeTableStep(name, channels, [width, height, Math.ceil(threshold), limit], [buffer, ...others], ...groups);
    this.commands().clearBuffer(this.filledCells);
    run('filledCells', [this.filledCells], Math.ceil(height / 64));
    run('heavyCells', [heavy, this.filledCells], Math.ceil(width / 256), height);
    run('rows', [], Math.ceil(height / 64));
    run('columns', [], Math.ceil(width / 64));
  }

  private encodeTableStep(
    name: 'columns' | 'filledCells' | 'heavyCells' | 'rows' | 'unpack', channels: 1 | 4, uniforms: readonly number[], buffers: readonly GPUBuffer[], ...groups: [number, number?]
  ): void {
    const pipeline = this.pipelines.compute(name, channels);
    this.reserve(256);
    const pushed = { buffer: this.arena, offset: this.push(new Uint32Array(uniforms)), size: 16 };
    const pass = this.commands().beginComputePass({ label: `parallel line table, ${name}` });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.bind(pipeline, [pushed, ...buffers.map((buffer) => ({ buffer }))]));
    pass.dispatchWorkgroups(...groups);
    pass.end();
  }

  /** One bit per visible row, or null if all rows are. */
  rowMask({ buffers, version }: LineRows): GPUBuffer | null {
    return showsAllRows(buffers) ? null : this.maskBuffer(buffers.activeMask!, boundParallelBuffers.has(buffers) ? undefined : version);
  }

  /** With a version, an app may have written other rows into the mask since. */
  private maskBuffer(bits: RowMask, version?: number): GPUBuffer {
    const known = this.masks.findIndex((mask) => mask.bits === bits && (version === undefined || mask.version === version));
    if (known >= 0) {
      const [mask] = this.masks.splice(known, 1);
      this.masks.push(mask!);
      return mask!.buffer;
    }
    const longer = version === undefined ? this.masks.findIndex((mask) => mask.version === undefined && continues(bits, mask.bits) && bits.byteLength <= mask.buffer.size) : -1;
    if (longer >= 0) {
      const [mask] = this.masks.splice(longer, 1);
      // Only the last word of the earlier rows can have new ones as well.
      this.writeMask(mask!.buffer, bits, Math.max(0, mask!.bits.length - 1));
      this.masks.push({ ...mask!, bits });
      return mask!.buffer;
    }
    const isLonger = version === undefined && this.masks.some((mask) => continues(bits, mask.bits));
    const size = isLonger ? Math.min(bits.byteLength * 2, storageLimit(this.device)) & ~3 : bits.byteLength;
    const buffer = this.createBuffer(size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'parallel visible rows');
    this.writeMask(buffer, bits);
    this.gpuBytes += buffer.size;
    this.masks.push({ bits, buffer, version });
    // The next brush needs the masks from before.
    this.keepMasks(LINE_LAYERS * 2);
    return buffer;
  }

  private writeMask(buffer: GPUBuffer, bits: RowMask, first = 0): void {
    for (let from = first; from < bits.length; from += MASK_UPLOAD_WORDS) {
      this.pages!.write(buffer, bits.subarray(from, from + MASK_UPLOAD_WORDS), from * 4);
    }
  }

  private keepMasks(count: number): void {
    while (this.masks.length > count) this.releaseBuffer(this.masks.shift()!.buffer);
  }

  /** Arguments of a draw call for lines, followed by the cells. */
  private createHeavyCells(words: number, lines = 0, cells: Uint32Array = new Uint32Array(0)): GPUBuffer {
    const { COPY_DST, COPY_SRC, INDIRECT, STORAGE } = GPUBufferUsage;
    const buffer = this.createBuffer((4 + words) * 4, COPY_DST | COPY_SRC | INDIRECT | STORAGE, 'parallel heavy cells');
    this.device.queue.writeBuffer(buffer, 0, Uint32Array.of(2, lines));
    this.device.queue.writeBuffer(buffer, 16, cells as Uint32Array<ArrayBuffer>);
    this.gpuBytes += buffer.size;
    return buffer;
  }

  private createTable(size: number, clear: boolean): GPUBuffer {
    const { spare } = this;
    if (spare !== null && spare.size === size) {
      this.spare = null;
      if (clear) this.commands().clearBuffer(spare);
      return spare;
    }
    this.gpuBytes += size;
    return this.createBuffer(size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'parallel line table');
  }

  private createBuffer(size: number, usage: number, label: string, mappedAtCreation = false): GPUBuffer {
    return this.device.createBuffer({ label, mappedAtCreation, size: Math.max(16, size), usage });
  }

  private reuseImage(image: GpuLineImage | null, channels: 1 | 4, { area, height }: LineView, coarse: number): GpuLineImage {
    const width = Math.ceil((area.right - area.left) / coarse);
    const rows = Math.ceil(height / coarse);
    if (image !== null && image.channels === channels && image.width === width && image.height === rows) return image;
    if (image !== null) this.releaseImage(image);
    const texture = this.device.createTexture({
      format: channels === 4 ? 'rgba16float' : 'r16float', label: 'parallel line picture', size: [width, rows],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.gpuBytes += width * rows * channels * 2;
    return { channels, coarse, height: rows, scale: 1, texture, view: texture.createView(), width };
  }

  /** A working texture of at least this size. */
  private target(name: string, format: GPUTextureFormat, width: number, height: number): GPUTexture {
    const current = this.targets.get(name);
    if (current !== undefined && current.width >= width && current.height >= height) return current;
    if (current !== undefined) this.discard(() => this.releaseTarget(current));
    const texture = this.device.createTexture({
      format, label: `parallel ${name}`, size: [width, height],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.gpuBytes += targetBytes(texture);
    this.targets.set(name, texture);
    return texture;
  }

  private releaseTarget(texture: GPUTexture): void {
    this.gpuBytes -= targetBytes(texture);
    texture.destroy();
  }

  /** Working textures can be larger than what is drawn into them. */
  private beginPass(target: GPUTexture, clear: boolean, { height, width }: { height: number; width: number } = target): GPURenderPassEncoder {
    const pass = this.commands().beginRenderPass({
      colorAttachments: [{ clearValue: [0, 0, 0, 0], loadOp: clear ? 'clear' : 'load', storeOp: 'store', view: target.createView() }],
    });
    pass.setViewport(0, 0, width, height, 0, 1);
    return pass;
  }

  private commands(): GPUCommandEncoder {
    return this.encoder ??= this.device.createCommandEncoder({ label: 'parallel lines' });
  }

  /** Copies arguments and returns their offset in the arena. */
  private push(data: Float32Array | Uint8Array | Uint32Array): number {
    const offset = this.arenaUsed;
    new Uint8Array(this.arenaData, offset, data.byteLength).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    this.arenaUsed += Math.ceil(data.byteLength / 256) * 256;
    return offset;
  }

  /** Submits earlier work if the arena has no room for `bytes`. */
  private reserve(bytes: number): void {
    if (this.arenaUsed + bytes > ARENA_BYTES) this.flush();
  }

  /** Destroys something that the work so far may still use. */
  private discard(release: () => void): void {
    if (this.encoder === null) release();
    else this.afterSubmit.push(release);
  }

  private flush(): void {
    if (this.encoder !== null) {
      if (this.arenaUsed > 0) this.device.queue.writeBuffer(this.arena, 0, this.arenaData, 0, this.arenaUsed);
      this.device.queue.submit([this.encoder.finish()]);
      this.encoder = null;
      this.arenaUsed = 0;
    }
    for (const release of this.afterSubmit.splice(0)) release();
  }

  /** Undefined resources are ones that this pipeline does not use. */
  private bind(pipeline: GPUComputePipeline | GPURenderPipeline, resources: (GPUBindingResource | undefined)[]): GPUBindGroup {
    return this.device.createBindGroup({
      entries: resources.flatMap((resource, binding) => resource === undefined ? [] : [{ binding, resource }]), layout: pipeline.getBindGroupLayout(0),
    });
  }
}

/**
 * Whether rows that follow each other often have the same line, as with a sorted axis next to one of few values. Many threads of a
 * graphics card would wait for the same cells of a table then.
 */
function hasCrowds({ a, axisA, axisB, b, layer: { buffers: { rawValuesByAxis, recordCount } } }: LineCountRequest): boolean {
  const [left, right] = [rawValuesByAxis[axisA], rawValuesByAxis[axisB]];
  if (!isNumericColumn(left) || !isNumericColumn(right)) return false;
  const entry = (value: number, { offset, origin, scale }: AxisSteps) => Math.floor((value - origin) * scale + offset);
  let cells = 0;
  for (let look = 0; look < CROWD_LOOKS; look++) {
    const from = Math.floor(look / CROWD_LOOKS * (recordCount - 32));
    const seen = new Set<number>();
    for (let row = from; row < from + 32; row++) seen.add(entry(left[row]!, a) * 2 ** 24 + entry(right[row]!, b));
    cells += seen.size;
  }
  return cells <= CROWD_LOOKS * CROWD_CELLS;
}

/** The rows from `from` to `to`, page by page and about `limit` at once. A stream can have added more in the meantime. */
function pageRows(pages: readonly ParallelGpuPage[], from: number, to: number, limit: number): PageRows[] {
  const step = 2 ** Math.max(20, Math.min(22, Math.floor(Math.log2(limit))));
  const rows: PageRows[] = [];
  for (const page of pages) {
    const end = Math.min(page.count, to - page.start);
    for (let start = Math.max(0, from - page.start); start < end; start += step) rows.push({ count: Math.min(step, end - start), page, start });
  }
  return rows;
}

/** The words of masks with the rows before `to`, page by page. */
function allPageWords(pages: readonly ParallelGpuPage[], to: number): PageRows[] {
  return pages.filter((page) => page.start < to).map((page) => pageWords(page, page.start, Math.min(to, page.start + page.count)));
}

/** The words with some rows of a page. The first and the last one can have others as well. */
function pageWords(page: ParallelGpuPage, from: number, to: number): PageRows {
  const start = Math.floor(from / 32);
  return { count: Math.ceil(to / 32) - start, page, start };
}

function targetBytes({ format, height, width }: GPUTexture): number {
  return width * height * (format === 'rgba32float' ? 16 : format === 'r32float' ? 4 : 8);
}
