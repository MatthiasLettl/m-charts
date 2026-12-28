import type { RowMask } from '../../client-data-view/core/rowMask.js';
import {
  collectCells, createCounts, fillMask, type BinCounts, type CountedRows, type NumberColumn,
} from '../../m-histogram/core/binCounts.js';
import { createBinCells, isCompact, type BinCells, type BinGrid } from '../../m-histogram/core/binGrid.js';
import { MIN_ROWS_TO_WAIT, type CountElsewhere } from '../../m-histogram/core/binRows.js';
import type { RowClasses } from '../../m-histogram/core/colorClasses.js';
import type { LeasedWebgpuContext } from '../../plot-engine-webgpu/core/context.js';
import { GpuCalculation, promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';
import { writeData } from '../../plot-engine-webgpu/core/upload.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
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

/** A number for each row, from a column or a painting. */
interface GpuRows {
  readonly BYTES_PER_ELEMENT: number;
  /** Other charts can use the same rows. */
  readonly column?: NumberColumn;
  readonly length: number;
  subarray(from: number, to: number): NumberColumn;
}

interface GpuColumn {
  /** When the column got its last new rows. */
  grownAt: number;
  readonly parts: GpuPart[];
  /** Rows that are on the graphics card. */
  rowCount: number;
  /** Null for a column that no chart shows any more. */
  rows: GpuRows | null;
  upload: Promise<void> | null;
}

/**
 * Counts the bars of a histogram on the graphics card, with the same result as
 * on the processor. The columns stay there, so that a count only takes a few
 * milliseconds. Whatever fails here is counted on the processor.
 */
export class GpuCounter implements CountElsewhere {
  private classes: { readonly column: GpuColumn; readonly source: RowClasses } | null = null;
  private readonly columns = new Map<NumberColumn, GpuColumn>();
  private isDisposed = false;
  /** One that hides rows and one that marks them, each once a count has needed it. */
  private readonly masks: ({ buffer: GPUBuffer; rows: RowMask } | undefined)[] = [];
  private readonly pipelines = new Map<string, Promise<GPUComputePipeline>>();
  /** The same for all columns, as they share the classes of their rows. */
  private readonly rowsPerPart: number;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly context: Pick<LeasedWebgpuContext, 'device' | 'shareColumn'>, maxPartBytes = MAX_PART_BYTES) {
    this.rowsPerPart = maxPartBytes / Float64Array.BYTES_PER_ELEMENT;
  }

  prepare(columns: readonly NumberColumn[]): void {
    if (this.isDisposed) return;
    for (const [values, column] of [...this.columns]) {
      if (columns.includes(values)) continue;
      this.columns.delete(values);
      const longer = columns.find((other) => continues(other, values));
      if (longer === undefined) release(column);
      else {
        this.columns.set(longer, Object.assign(column, { grownAt: performance.now(), rows: toGpuRows(longer) }));
        clearTimeout(this.settleTimer);
        this.settleTimer = setTimeout(() => { for (const grown of this.columns.values()) void this.upload(grown); }, SETTLED_MS);
      }
    }
    for (const values of columns) {
      if (values.length < MIN_ROWS_TO_WAIT || this.columns.has(values)) continue;
      // Each number of such a column is counted once. Other threads do that as fast, and without a copy.
      if (isCompact(values) && mayHaveThreads(values)) continue;
      const column = createGpuColumn(toGpuRows(values));
      this.columns.set(values, column);
      void this.upload(column);
    }
  }

  forget(): void {
    for (const column of this.columns.values()) release(column);
    this.columns.clear();
    if (this.classes !== null) release(this.classes.column);
    this.classes = null;
    for (const mask of this.masks) if (mask !== undefined) mask.rows = new Uint32Array(0);
  }

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.settleTimer);
    this.forget();
    for (const mask of this.masks.splice(0)) mask?.buffer.destroy();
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
      if (column.rows === null || column.rowCount < values.length) return null;
    }
    const { rowsPerPart } = this;
    const classes = colors?.classes ?? null;
    const classCount = classes === null ? 0 : colors!.palette.length;
    const cells = createBinCells(grid, values);
    if (cells === null) return createCounts(grid, classCount, marks !== null);
    const found = planFound(cells.starts.length, classCount || 1);
    if (found.marked > MAX_PLACES) return null;
    const codes = classes === null ? null : await this.uploadClasses(classes, values.length, classCount);
    /** Data can be replaced while this waits. */
    const isOld = () => this.isDisposed || column.rows === null || codes?.rows === null;
    if (isOld()) return null;

    const { device } = this.context;
    const format = getNumberFormat(values);
    const used = found.marked + (marks === null ? 0 : cells.starts.length);
    const variant: CountVariant = {
      ...format, classBits: codes === null ? 0 : codes.rows!.BYTES_PER_ELEMENT * 8 as 8 | 16, hasMarks: marks !== null, hasMask: mask !== null,
      localSize: LOCAL_SIZES.find((size) => used <= size) ?? 0, step: 'count',
    };
    const steps = codes === null ? ['count'] as const : format.bits === 64 ? ['count', 'low', 'row'] as const : ['count', 'row'] as const;
    const pipelines = await Promise.all(steps.map((step) => this.getPipeline({ ...variant, step })));
    if (isOld()) return null;

    const shown = mask && await this.uploadMask(0, mask, values.length);
    const marked = marks && await this.uploadMask(1, marks, values.length);
    if (isOld()) return null;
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
      const calculation = new GpuCalculation(device);
      calculation.submit(encoder);
      const numbers = new Uint32Array(await calculation.read(read)).slice();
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

  /** Uploads the rows that are missing, also those that arrive in the meantime. */
  private upload(column: GpuColumn): Promise<void> {
    if (column.rows === null || column.rowCount === column.rows.length) return Promise.resolve();
    return column.upload ??= this.uploadRows(column).catch(() => {
      // The processor counts these rows.
      release(column);
    }).finally(() => {
      column.upload = null;
      if (column.rows === null) release(column);
    });
  }

  private async uploadRows(column: GpuColumn): Promise<void> {
    const { context: { device }, rowsPerPart } = this;
    const { parts } = column;
    const isNew = column.rowCount === 0;
    for (;;) {
      const { grownAt, rowCount, rows } = column;
      if (rows === null || rowCount === rows.length || performance.now() - grownAt < SETTLED_MS) break;
      const index = Math.floor(rowCount / rowsPerPart);
      const firstRow = index * rowsPerPart;
      const count = Math.min(rowsPerPart, rows.length - firstRow);
      const known = parts[index];
      if (known === undefined) parts.push(await this.uploadPart(rows, firstRow, count));
      else {
        const byteLength = count * rows.BYTES_PER_ELEMENT;
        const part = known.buffer.size >= byteLength ? known : await this.createLongerPart(known, byteLength, rowsPerPart * rows.BYTES_PER_ELEMENT);
        parts[index] = part;
        const start = rowCount - firstRow;
        await runInSlices(this.write(part.buffer, rows, firstRow, count, start - start % 32), () => true, true);
      }
      // Browsers block the page when much more is on its way than the graphics card has taken.
      if (firstRow + count - rowCount >= MIN_ROWS_TO_WAIT) await promptGpuSignal(device.queue, device.queue.onSubmittedWorkDone());
      column.rowCount = firstRow + count;
    }
    // The first gesture does not have to wait for it.
    if (isNew && column.rows?.column !== undefined) {
      await this.getPipeline({
        ...getNumberFormat(column.rows.column), classBits: 0, hasMarks: false, hasMask: false, localSize: LOCAL_SIZES[0]!, step: 'count',
      });
    }
  }

  private async uploadPart(rows: GpuRows, firstRow: number, count: number): Promise<GpuPart> {
    const create = async () => {
      const buffer = await this.createBuffer(count * rows.BYTES_PER_ELEMENT);
      // Other charts may wait for a shared column, so it is written to its end.
      await runInSlices(this.write(buffer, rows, firstRow, count), () => true, true);
      return { buffer };
    };
    const { shareColumn } = this.context;
    if (shareColumn !== undefined && rows.column !== undefined) {
      const { column: { buffer }, release } = await shareColumn(rows.column, `count ${firstRow} ${count}`, create);
      return { buffer, release };
    }
    const { buffer } = await create();
    return { buffer, release: () => { buffer.destroy(); } };
  }

  private async createLongerPart({ buffer, release }: GpuPart, byteLength: number, maxByteLength: number): Promise<GpuPart> {
    const { device } = this.context;
    const longer = await this.createBuffer(Math.min(maxByteLength, byteLength * 2));
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer, 0, longer, 0, buffer.size);
    device.queue.submit([encoder.finish()]);
    release();
    return { buffer: longer, release: () => { longer.destroy(); } };
  }

  /** Classes stay for the next counts, as finding them takes much longer than counting. */
  private async uploadClasses(source: RowClasses, rowCount: number, classCount: number): Promise<GpuColumn> {
    const rows = source.codes?.length === rowCount ? toGpuRows(source.codes) : paintGpuRows(source, rowCount, classCount);
    const known = this.classes;
    const isLonger = known !== null && continues(source, known.source) && known.column.rows?.BYTES_PER_ELEMENT === rows.BYTES_PER_ELEMENT;
    if (known !== null && !isLonger) release(known.column);
    const column = isLonger ? known.column : createGpuColumn(rows);
    column.rows = rows;
    this.classes = { column, source };
    await this.upload(column);
    if (column.rowCount !== rowCount) throw new Error('The graphics card does not have these classes.');
    return column;
  }

  /** Writes `count` rows from `firstRow` on, which go to the start of the buffer. Those before `start` are there already. */
  private *write(buffer: GPUBuffer, rows: Omit<GpuRows, 'column'>, firstRow: number, count: number, start = 0): RowWork<void> {
    for (let from = start; from < count; from += ROWS_PER_UPLOAD) {
      const values = rows.subarray(firstRow + from, firstRow + Math.min(count, from + ROWS_PER_UPLOAD));
      const isWhole = values.byteLength % 4 === 0;
      const bytes = isWhole ? values : new Uint8Array(Math.ceil(values.byteLength / 4) * 4);
      if (!isWhole) bytes.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
      writeData(this.context.device.queue, buffer, from * rows.BYTES_PER_ELEMENT, bytes);
      yield;
    }
  }

  /** One mask hides rows and one marks them. Each of them has its own place. */
  private async uploadMask(slot: number, rows: RowMask, rowCount: number): Promise<GPUBuffer> {
    const wordCount = Math.ceil(rowCount / 32);
    let known = this.masks[slot];
    if (known?.buffer.size !== wordCount * 4) {
      this.masks[slot] = undefined;
      known?.buffer.destroy();
      known = { buffer: await this.createBuffer(wordCount * 4), rows: new Uint32Array(0) };
      if (this.isDisposed) {
        known.buffer.destroy();
        return known.buffer;
      }
      this.masks[slot] = known;
    }
    if (known.rows !== rows) {
      known.rows = new Uint32Array(0);
      await runInSlices(this.write(known.buffer, fillMask(rows, rowCount), 0, wordCount), () => !this.isDisposed);
      known.rows = rows;
    }
    return known.buffer;
  }

  private async createBuffer(byteLength: number): Promise<GPUBuffer> {
    const { device } = this.context;
    const size = Math.ceil(byteLength / 4) * 4;
    if (this.isDisposed || size > MAX_BUFFER_BYTES) throw new Error('The graphics card does not count these rows.');
    device.pushErrorScope('out-of-memory');
    const buffer = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    const error = await device.popErrorScope();
    if (error !== null) {
      buffer.destroy();
      throw new Error(error.message);
    }
    return buffer;
  }
}

const createGpuColumn = (rows: GpuRows): GpuColumn => ({ grownAt: -Infinity, parts: [], rowCount: 0, rows, upload: null });

const toGpuRows = (column: NumberColumn): GpuRows => ({
  BYTES_PER_ELEMENT: column.BYTES_PER_ELEMENT, column, length: column.length, subarray: (from, to) => column.subarray(from, to),
});

/** Works out the classes when they are on their way to the graphics card. */
function paintGpuRows(source: RowClasses, length: number, classCount: number): GpuRows {
  const block = new Uint32Array(ROWS_PER_UPLOAD);
  const codes = new (classCount > 256 ? Uint16Array : Uint8Array)(ROWS_PER_UPLOAD);
  return {
    BYTES_PER_ELEMENT: codes.BYTES_PER_ELEMENT, length,
    subarray(from, to) {
      source.read(from, block.subarray(0, to - from));
      codes.set(block);
      return codes.subarray(0, to - from);
    },
  };
}

function release(column: GpuColumn): void {
  column.rows = null;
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
