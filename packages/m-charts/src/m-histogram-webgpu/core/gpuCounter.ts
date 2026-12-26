import type { RowMask } from '../../client-data-view/core/rowMask.js';
import {
  collectCells, createCounts, fillMask, type BinCounts, type CountedRows, type NumberColumn,
} from '../../m-histogram/core/binCounts.js';
import { createBinCells, type BinCells, type BinGrid } from '../../m-histogram/core/binGrid.js';
import { MIN_ROWS_TO_WAIT, type CountElsewhere } from '../../m-histogram/core/binRows.js';
import type { RowClasses } from '../../m-histogram/core/colorClasses.js';
import type { LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { runInSlices, type RowWork } from '../../plot-engine/core/rowWork.js';
import {
  createCountShader, getNumberFormat, PARAMS_BYTES, planFound, ROWS_PER_GROUP, type CountVariant, type NumberFormat,
} from './countShader.js';

/** What every device can bind at once. More rows are counted in several parts. */
const MAX_PART_BYTES = 1 << 27;
const MAX_BUFFER_BYTES = 1 << 28;
/** Rows that go to the graphics card in one step, about a millisecond of work. */
const ROWS_PER_UPLOAD = 1 << 20;
/** The memory of a workgroup has room for so many counts. */
const LOCAL_SIZES = [1024, 4096];
/** With more counts than this, reading them takes longer than counting here. */
const MAX_PLACES = 1 << 20;

/** Nobody waits for the new rows of a stream here, as the processor counts them. After this time, the next gesture can need them. */
const SETTLED_MS = 500;

interface GpuPart {
  readonly buffer: GPUBuffer;
  release(): void;
}

interface GpuColumn {
  /** When the column got its last new rows. */
  grownAt: number;
  parts: GpuPart[];
  /** Rows that are on the graphics card. */
  rowCount: number;
  /** Null for a column that no chart shows any more. */
  values: NumberColumn | null;
  upload: Promise<void> | null;
}

/** The class of each row. */
interface GpuClasses {
  readonly bits: 8 | 16;
  readonly buffer: GPUBuffer;
  readonly rowCount: number;
  readonly source: RowClasses;
}

/**
 * Counts the bars of a histogram on the graphics card, with the same result as
 * on the processor. The columns stay there, so that a count only takes a few
 * milliseconds. Whatever fails here is counted on the processor.
 */
export class GpuCounter implements CountElsewhere {
  private classes: GpuClasses | null = null;
  private readonly columns = new Map<NumberColumn, GpuColumn>();
  private isDisposed = false;
  private readonly masks: { buffer: GPUBuffer; rows: RowMask }[] = [];
  private readonly pipelines = new Map<string, Promise<GPUComputePipeline>>();
  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly context: Pick<LeasedWebgpuContext, 'device' | 'shareColumn'>, private readonly maxPartBytes = MAX_PART_BYTES) {}

  prepare(columns: readonly NumberColumn[]): void {
    if (this.isDisposed) return;
    for (const [values, column] of [...this.columns]) {
      if (columns.includes(values)) continue;
      this.columns.delete(values);
      const longer = columns.find((other) => continues(other, values));
      if (longer === undefined) release(column);
      else {
        this.columns.set(longer, Object.assign(column, { grownAt: performance.now(), values: longer }));
        clearTimeout(this.settleTimer);
        this.settleTimer = setTimeout(() => { for (const grown of this.columns.values()) void this.upload(grown); }, SETTLED_MS);
      }
    }
    for (const values of columns) {
      if (values.length < MIN_ROWS_TO_WAIT || this.columns.has(values)) continue;
      const column: GpuColumn = { grownAt: -Infinity, parts: [], rowCount: 0, upload: null, values };
      this.columns.set(values, column);
      void this.upload(column);
    }
  }

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.settleTimer);
    for (const column of this.columns.values()) release(column);
    this.columns.clear();
    for (const { buffer } of this.masks.splice(0)) buffer.destroy();
    this.classes?.buffer.destroy();
    this.classes = null;
  }

  async count(
    values: NumberColumn, grid: BinGrid, { colors, marks, mask }: CountedRows,
  ): Promise<BinCounts | null> {
    const column = this.columns.get(values);
    if (column === undefined) return null;
    if (column.rowCount < values.length) {
      const isClose = column.rowCount > 0 && values.length - column.rowCount < MIN_ROWS_TO_WAIT;
      column.grownAt = -Infinity;
      const upload = this.upload(column);
      if (isClose) await upload;
      if (column.values === null || column.rowCount < values.length) return null;
    }
    const rowsPerPart = this.getRowsPerPart(values);
    const classes = colors?.classes ?? null;
    const classCount = classes === null ? 0 : colors!.palette.length;
    const cells = createBinCells(grid, values);
    if (cells === null) return createCounts(grid, classCount, marks !== null);
    const found = planFound(cells.starts.length, classCount || 1);
    if (found.marked > MAX_PLACES) return null;
    const codes = classes === null ? null : await this.uploadClasses(classes, values.length, classCount);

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
      const parts = column.parts.slice(0, Math.ceil(values.length / rowsPerPart)).map(({ buffer }, index) => {
        const firstRow = index * rowsPerPart;
        const rowCount = Math.min(rowsPerPart, values.length - firstRow);
        const bind = (rows: GPUBuffer | null | undefined, bits: number) =>
          rows ? { buffer: rows, offset: firstRow * bits / 8, size: Math.ceil(rowCount * bits / 32) * 4 } : null;
        const bindings: (GPUBindingResource | null)[] = [
          { buffer: create(PARAMS_BYTES, GPUBufferUsage.UNIFORM, createParams(cells, grid, format, { classCount: classCount || 1, firstRow, rowCount })) },
          { buffer }, { buffer: starts }, { buffer: result }, bind(shown, 1), bind(marked, 1), bind(codes?.buffer, codes?.bits ?? 0),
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

  /** Uploads the rows that are missing, also those that arrive in the meantime. */
  private upload(column: GpuColumn): Promise<void> {
    if (column.values === null || column.rowCount === column.values.length) return Promise.resolve();
    return column.upload ??= this.uploadRows(column).catch(() => {
      // The processor counts these rows.
      release(column);
    }).finally(() => {
      column.upload = null;
      if (column.values === null) release(column);
    });
  }

  private async uploadRows(column: GpuColumn): Promise<void> {
    const isNew = column.rowCount === 0;
    for (;;) {
      const { grownAt, parts, rowCount, values } = column;
      if (values === null || rowCount === values.length || performance.now() - grownAt < SETTLED_MS) break;
      const rowsPerPart = this.getRowsPerPart(values);
      const index = Math.floor(rowCount / rowsPerPart);
      const firstRow = index * rowsPerPart;
      const rows = values.subarray(firstRow, firstRow + rowsPerPart);
      const known = parts[index];
      if (known === undefined) parts.push(await this.uploadPart(values, firstRow, rows));
      else {
        const part = known.buffer.size >= rows.byteLength ? known : await this.createLongerPart(known, rows.byteLength, rowsPerPart * values.BYTES_PER_ELEMENT);
        parts[index] = part;
        const start = rowCount - firstRow;
        await runInSlices(this.write(part.buffer, rows, start - start % 32), () => true, true);
      }
      column.rowCount = firstRow + rows.length;
    }
    // The first gesture does not have to wait for it.
    if (isNew && column.values !== null) {
      await this.getPipeline({
        ...getNumberFormat(column.values), classBits: 0, hasMarks: false, hasMask: false, localSize: LOCAL_SIZES[0]!, step: 'count',
      });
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
      const { column: { buffer }, release } = await shareColumn(column, `count ${firstRow}`, create);
      return { buffer, release };
    }
    const { buffer } = await create();
    return { buffer, release: () => { buffer.destroy(); } };
  }

  private async createLongerPart({ buffer, release }: GpuPart, byteLength: number, maxByteLength: number): Promise<GpuPart> {
    const longer = await this.createLongerBuffer(buffer, Math.min(maxByteLength, byteLength * 2));
    release();
    return { buffer: longer, release: () => { longer.destroy(); } };
  }

  private async createLongerBuffer(buffer: GPUBuffer, byteLength: number): Promise<GPUBuffer> {
    const { device } = this.context;
    const longer = await this.createBuffer(byteLength);
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer, 0, longer, 0, buffer.size);
    device.queue.submit([encoder.finish()]);
    return longer;
  }

  /** Classes stay for the next counts, as finding them takes much longer than counting. */
  private async uploadClasses(source: RowClasses, rowCount: number, classCount: number): Promise<GpuClasses> {
    const known = this.classes;
    if (known?.source === source) return known;
    this.classes = null;
    const bits = classCount > 256 ? 16 : 8;
    const byteLength = rowCount * bits / 8;
    const isLonger = known !== null && known.bits === bits && continues(source, known.source);
    const buffer = !isLonger ? await this.createBuffer(byteLength)
      : known.buffer.size >= byteLength ? known.buffer : await this.createLongerBuffer(known.buffer, byteLength * 2);
    if (known !== null && known.buffer !== buffer) known.buffer.destroy();
    const firstRow = isLonger ? known.rowCount - known.rowCount % 32 : 0;
    await runInSlices(this.writeClasses(buffer, source, firstRow, rowCount, bits), () => !this.isDisposed);
    return this.classes = { bits, buffer, rowCount, source };
  }

  private *writeClasses(buffer: GPUBuffer, source: RowClasses, firstRow: number, rowCount: number, bits: 8 | 16): RowWork<void> {
    const block = new Uint32Array(ROWS_PER_UPLOAD);
    const codes = new (bits === 8 ? Uint8Array : Uint16Array)(ROWS_PER_UPLOAD);
    for (let start = firstRow; start < rowCount; start += ROWS_PER_UPLOAD) {
      const count = Math.min(ROWS_PER_UPLOAD, rowCount - start);
      source.read(start, block.subarray(0, count));
      codes.set(block);
      this.context.device.queue.writeBuffer(buffer, start * bits / 8, codes, 0, Math.ceil(count * bits / 32) * 32 / bits);
      yield;
    }
  }

  private *write(buffer: GPUBuffer, values: NumberColumn, firstRow = 0): RowWork<void> {
    for (let start = firstRow; start < values.length; start += ROWS_PER_UPLOAD) {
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
    const buffer = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    const error = await device.popErrorScope();
    if (error !== null) throw new Error(error.message);
    return buffer;
  }
}

function release(column: GpuColumn): void {
  column.values = null;
  // An upload releases its parts at its end.
  if (column.upload === null) for (const part of column.parts.splice(0)) part.release();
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
