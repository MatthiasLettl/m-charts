import type { RowMask } from '../../client-data-view/core/rowMask.js';
import {
  collectCells, createCounts, fillMask, type BinCounts, type CountedRows, type NumberColumn,
} from '../../m-histogram/core/binCounts.js';
import { createBinCells, isCompact, type BinCells, type BinGrid } from '../../m-histogram/core/binGrid.js';
import { MIN_ROWS_TO_WAIT, type CountElsewhere } from '../../m-histogram/core/binRows.js';
import type { RowClasses } from '../../m-histogram/core/colorClasses.js';
import type { LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';
import { mayHaveThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { runInSlices, type RowWork } from '../../plot-engine/core/rowWork.js';
import {
  createCountShader, getNumberFormat, PARAMS_BYTES, planFound, ROWS_PER_GROUP, type CountVariant, type NumberFormat,
} from './countShader.js';

/** What every device can bind at once. More rows are counted in several parts. */
const MAX_PART_BYTES = 1 << 27;
const MAX_BUFFER_BYTES = 1 << 28;
/** Rows that go to the graphics card in one step, about a millisecond of work. */
const ROWS_PER_UPLOAD = 1 << 20;
/** A stream replaces its columns again and again. Only those that stay for so long go to the graphics card. */
const REST_MS = 250;
/** The memory of a workgroup has room for so many counts. */
const LOCAL_SIZES = [1024, 4096];
/** With more counts than this, reading them takes longer than counting here. */
const MAX_PLACES = 1 << 20;

interface GpuPart {
  readonly buffer: GPUBuffer;
  release(): void;
}

/** The class of each row. */
interface GpuClasses {
  readonly bits: 8 | 16;
  readonly parts: readonly GpuPart[];
  readonly source: RowClasses;
}

/**
 * Counts the bars of a histogram on the graphics card, with the same result as
 * on the processor. The columns stay there, so that a count only takes a few
 * milliseconds. Whatever fails here is counted on the processor.
 */
export class GpuCounter implements CountElsewhere {
  private classes: GpuClasses | null = null;
  /** Null while a column is on its way, and undefined before that. */
  private readonly columns = new Map<NumberColumn, readonly GpuPart[] | null | undefined>();
  private isDisposed = false;
  private readonly masks: { buffer: GPUBuffer; rows: RowMask }[] = [];
  private readonly pipelines = new Map<string, Promise<GPUComputePipeline>>();

  constructor(private readonly context: Pick<LeasedWebgpuContext, 'device' | 'shareColumn'>, private readonly maxPartBytes = MAX_PART_BYTES) {}

  prepare(columns: readonly NumberColumn[]): void {
    if (this.isDisposed) return;
    let isReplaced = false;
    for (const [values, parts] of this.columns) {
      if (columns.includes(values)) continue;
      this.columns.delete(values);
      release(parts);
      isReplaced = true;
    }
    for (const values of columns) {
      if (values.length < MIN_ROWS_TO_WAIT || this.columns.has(values)) continue;
      // Each number of such a column is counted once. Other threads do that as fast, and without a copy.
      if (isCompact(values) && mayHaveThreads(values)) continue;
      this.columns.set(values, undefined);
      if (isReplaced) setTimeout(() => { void this.upload(values); }, REST_MS);
      else void this.upload(values);
    }
  }

  dispose(): void {
    this.isDisposed = true;
    for (const parts of this.columns.values()) release(parts);
    this.columns.clear();
    for (const { buffer } of this.masks.splice(0)) buffer.destroy();
    release(this.classes?.parts);
    this.classes = null;
  }

  async count(
    values: NumberColumn, grid: BinGrid, { colors, marks, mask }: CountedRows,
  ): Promise<BinCounts | null> {
    const column = this.columns.get(values);
    if (!column) return null;
    const rowsPerPart = this.getRowsPerPart(values);
    const classes = colors?.classes ?? null;
    const classCount = classes === null ? 0 : colors!.palette.length;
    const cells = createBinCells(grid, values);
    if (cells === null) return createCounts(grid, classCount, marks !== null);
    const found = planFound(cells.starts.length, classCount || 1);
    if (found.marked > MAX_PLACES) return null;
    const codes = classes === null ? null : await this.uploadClasses(classes, values.length, classCount, rowsPerPart);

    const { device } = this.context;
    const format = getNumberFormat(values);
    const used = found.marked + (marks === null ? 0 : cells.starts.length);
    const variant: CountVariant = {
      ...format, classBits: codes?.bits ?? 0, hasMarks: marks !== null, hasMask: mask !== null,
      localSize: LOCAL_SIZES.find((size) => used <= size) ?? 0, step: 'count',
    };
    const steps = codes === null ? ['count'] as const : format.bits === 64 ? ['count', 'low', 'row'] as const : ['count', 'row'] as const;
    const pipelines = await Promise.all(steps.map((step) => this.getPipeline({ ...variant, step })));
    if (this.isDisposed) return null;

    const [shown, marked] = [mask, marks].map((bits, slot) => bits && this.uploadMask(slot, bits, values.length));
    const temporary: GPUBuffer[] = [];
    const create = (size: number, usage: number, data?: BufferSource) => {
      const buffer = device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
      if (data !== undefined) device.queue.writeBuffer(buffer, 0, data);
      temporary.push(buffer);
      return buffer;
    };
    try {
      const starts = create(cells.starts.length * 8, GPUBufferUsage.STORAGE, createStartKeys(cells, format));
      const result = create(found.size * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
      const readable = codes === null ? found.rows : found.high;
      const read = create(readable * 4, GPUBufferUsage.MAP_READ);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      const parts = column.map(({ buffer }, index) => {
        const firstRow = index * rowsPerPart;
        const rowCount = Math.min(rowsPerPart, values.length - firstRow);
        const bind = (rows: GPUBuffer | null | undefined) =>
          rows ? { buffer: rows, offset: firstRow / 8, size: Math.ceil(rowCount / 32) * 4 } : null;
        const bindings: (GPUBindingResource | null)[] = [
          { buffer: create(PARAMS_BYTES, GPUBufferUsage.UNIFORM, createParams(cells, grid, format, { classCount: classCount || 1, firstRow, rowCount })) },
          { buffer }, { buffer: starts }, { buffer: result }, bind(shown), bind(marked),
          codes && { buffer: codes.parts[index]!.buffer },
        ];
        return { entries: bindings.flatMap((resource, binding) => resource ? [{ binding, resource }] : []), groupCount: Math.ceil(rowCount / ROWS_PER_GROUP) };
      });
      for (const pipeline of pipelines) {
        pass.setPipeline(pipeline);
        for (const { entries, groupCount } of parts) {
          pass.setBindGroup(0, device.createBindGroup({ entries, layout: pipeline.getBindGroupLayout(0) }));
          pass.dispatchWorkgroups(groupCount);
        }
      }
      pass.end();
      encoder.copyBufferToBuffer(result, 0, read, 0, readable * 4);
      device.queue.submit([encoder.finish()]);
      await promptGpuSignal(device.queue, read.mapAsync(GPUMapMode.READ));
      const numbers = new Uint32Array(read.getMappedRange()).slice();
      const counts = numbers.subarray(0, found.marked);
      const firstRows = numbers.subarray(found.rows).map((row) => ~row);
      return collectCells({
        counts, firstRows, firstValues: Float64Array.from(firstRows, (row, place) => counts[place]! > 0 ? values[row]! : Infinity),
        marked: numbers.subarray(found.marked, marks === null ? found.marked : found.rows),
      }, cells, grid, classCount);
    } finally {
      for (const buffer of temporary) buffer.destroy();
    }
  }

  private getPipeline(variant: CountVariant): Promise<GPUComputePipeline> {
    const { device } = this.context;
    const key = Object.values(variant).join();
    let pipeline = this.pipelines.get(key);
    if (pipeline === undefined) {
      const module = device.createShaderModule({ code: createCountShader(variant), label: 'histogram count' });
      pipeline = device.createComputePipelineAsync({ compute: { module }, layout: 'auto' });
      this.pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  /** Small numbers do not fill a part, as a class needs up to two bytes for each row. */
  private getRowsPerPart({ BYTES_PER_ELEMENT }: NumberColumn): number {
    return this.maxPartBytes / Math.max(4, BYTES_PER_ELEMENT);
  }

  private async upload(values: NumberColumn): Promise<void> {
    if (!this.columns.has(values) || this.columns.get(values) !== undefined) return;
    this.columns.set(values, null);
    let parts: readonly GpuPart[] | undefined;
    try {
      parts = await this.uploadParts(values, this.getRowsPerPart(values), () => this.columns.get(values) === null);
      this.columns.set(values, parts);
      // The first gesture does not have to wait for it.
      await this.getPipeline({
        ...getNumberFormat(values), classBits: 0, hasMarks: false, hasMask: false, localSize: LOCAL_SIZES[0]!, step: 'count',
      });
    } catch {
      // The processor counts these rows.
      if (this.columns.get(values) !== parts) release(parts);
    }
  }

  private async uploadParts(values: NumberColumn, rowsPerPart: number, isCurrent: () => boolean): Promise<readonly GpuPart[]> {
    const parts: GpuPart[] = [];
    try {
      for (let firstRow = 0; firstRow < values.length; firstRow += rowsPerPart) {
        parts.push(await this.uploadPart(values, firstRow, values.subarray(firstRow, firstRow + rowsPerPart)));
        if (!isCurrent()) throw new Error('The chart shows another column.');
      }
      return parts;
    } catch (error) {
      release(parts);
      throw error;
    }
  }

  private async uploadPart(column: NumberColumn, firstRow: number, values: NumberColumn): Promise<GpuPart> {
    const create = async () => {
      const buffer = await this.createBuffer(values.byteLength);
      // Other charts may wait for a shared column, so it is written to its end.
      await runInSlices(this.write(buffer, values), () => true, true);
      return { buffer };
    };
    const { shareColumn } = this.context;
    if (shareColumn !== undefined) {
      const { column: { buffer }, release } = await shareColumn(column, `count ${firstRow} ${values.length}`, create);
      return { buffer, release };
    }
    const { buffer } = await create();
    return { buffer, release: () => { buffer.destroy(); } };
  }

  /** Classes stay for the next counts, as finding them takes much longer than counting. */
  private async uploadClasses(source: RowClasses, rowCount: number, classCount: number, rowsPerPart: number): Promise<GpuClasses> {
    if (this.classes?.source === source) return this.classes;
    release(this.classes?.parts);
    this.classes = null;
    const { codes } = source;
    if (codes?.length === rowCount) {
      const parts = await this.uploadParts(codes, rowsPerPart, () => !this.isDisposed);
      return this.classes = { bits: codes.BYTES_PER_ELEMENT * 8 as 8 | 16, parts, source };
    }
    const bits = classCount > 256 ? 16 : 8;
    const parts: GpuPart[] = [];
    for (let firstRow = 0; firstRow < rowCount; firstRow += rowsPerPart) {
      const count = Math.min(rowsPerPart, rowCount - firstRow);
      const buffer = await this.createBuffer(count * bits / 8);
      parts.push({ buffer, release: () => { buffer.destroy(); } });
      await runInSlices(this.writeClasses(buffer, source, firstRow, count, bits), () => !this.isDisposed);
    }
    return this.classes = { bits, parts, source };
  }

  private *writeClasses(buffer: GPUBuffer, source: RowClasses, firstRow: number, rowCount: number, bits: 8 | 16): RowWork<void> {
    const block = new Uint32Array(ROWS_PER_UPLOAD);
    const codes = new (bits === 8 ? Uint8Array : Uint16Array)(ROWS_PER_UPLOAD);
    for (let start = 0; start < rowCount; start += ROWS_PER_UPLOAD) {
      const count = Math.min(ROWS_PER_UPLOAD, rowCount - start);
      source.read(firstRow + start, block.subarray(0, count));
      codes.set(block);
      this.context.device.queue.writeBuffer(buffer, start * bits / 8, codes, 0, Math.ceil(count * bits / 32) * 32 / bits);
      yield;
    }
  }

  private *write(buffer: GPUBuffer, values: NumberColumn): RowWork<void> {
    for (let start = 0; start < values.length; start += ROWS_PER_UPLOAD) {
      const rows = values.subarray(start, start + ROWS_PER_UPLOAD);
      const isWhole = rows.byteLength % 4 === 0;
      const bytes = isWhole ? rows : new Uint8Array(Math.ceil(rows.byteLength / 4) * 4);
      if (!isWhole) (bytes as Uint8Array).set(new Uint8Array(rows.buffer, rows.byteOffset, rows.byteLength));
      this.context.device.queue.writeBuffer(buffer, start * values.BYTES_PER_ELEMENT, bytes);
      yield;
    }
  }

  /** One mask hides rows and one marks them. Each of them has its own place. */
  private uploadMask(slot: number, rows: RowMask, rowCount: number): GPUBuffer {
    const { device } = this.context;
    const size = Math.ceil(rowCount / 32) * 4;
    let known = this.masks[slot];
    if (known?.buffer.size !== size) {
      known?.buffer.destroy();
      known = { buffer: device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }), rows: new Uint32Array(0) };
    }
    if (known.rows !== rows) device.queue.writeBuffer(known.buffer, 0, fillMask(rows, rowCount), 0, size / 4);
    this.masks[slot] = { buffer: known.buffer, rows };
    return known.buffer;
  }

  private async createBuffer(byteLength: number): Promise<GPUBuffer> {
    const { device } = this.context;
    const size = Math.ceil(byteLength / 4) * 4;
    if (this.isDisposed || size > MAX_BUFFER_BYTES) throw new Error('The graphics card does not count these rows.');
    device.pushErrorScope('out-of-memory');
    const buffer = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const error = await device.popErrorScope();
    if (error !== null) throw new Error(error.message);
    return buffer;
  }
}

function release(parts: readonly GpuPart[] | null | undefined): void {
  for (const part of parts ?? []) part.release();
}

function createParams(
  { starts }: BinCells, { size }: BinGrid, format: NumberFormat,
  { classCount, firstRow, rowCount }: { readonly classCount: number; readonly firstRow: number; readonly rowCount: number },
): Uint32Array<ArrayBuffer> {
  const params = new Uint32Array(PARAMS_BYTES / 4);
  params.set([rowCount, firstRow, starts.length, classCount]);
  // The first cell can be cut off by the edge of the view.
  const low = starts.length > 2 ? starts[1]! - size : starts[0]!;
  // What is left is more than the precision of the first part.
  const high = Math.fround(low);
  const first = Math.max(Math.ceil(starts[0]!), getLowest(format));
  new Float32Array(params.buffer, 16).set([high, low - high, 1 / size, (first - low) / size]);
  return params;
}

const getLowest = ({ bits, kind }: NumberFormat) => kind === 'signed' ? -(2 ** (bits - 1)) : 0;

/** The keys of the shader for the starts of the cells. */
function createStartKeys({ starts }: BinCells, format: NumberFormat): Uint32Array<ArrayBuffer> {
  const keys = new Uint32Array(starts.length * 2);
  const isWide = format.bits === 64;
  const float = isWide ? new Float64Array(1) : new Float32Array(1);
  const words = new Uint32Array(float.buffer);
  starts.forEach((start, index) => {
    if (format.kind === 'float') {
      // Adding zero turns -0 into 0.
      float[0] = start + 0;
      const [low, high] = isWide ? [words[0]!, words[1]!] : [0, words[0]!];
      keys.set(start < 0 ? [~high, isWide ? ~low : 0] : [high | 0x8000_0000, low], index * 2);
    } else {
      const key = Math.max(0, Math.ceil(start) - getLowest(format));
      // No integer reaches the last key.
      keys.set(key > 0xffff_ffff ? [0xffff_ffff, 1] : [key, 0], index * 2);
    }
  });
  return keys;
}
