import type { ParallelBuffers, ParallelRawValuesByAxis, ParallelWebgpuPackedPage } from '../../m-parallel/core/index.js';
import { readLineColors, readLineValues } from '../../m-parallel/core/lineTables.js';
import { PARALLEL_DENSITY_VALUE_STEPS } from '../../m-parallel/core/density.js';

const MISSING = 65_535;
const MAX_PAGE_ROWS = 2 ** 18;
const MAX_PAGE_BYTES = 2 ** 24;
/** Room of the first page that a stream adds. Later ones get as much as all rows before them. */
const MIN_STREAM_PAGE_ROWS = 2 ** 12;
/** Rows converted at once, so that both columns and page stay in the cache. */
const PACK_ROWS = 8_192;

/** Rows of the chart in graphics memory: 16 bits per value, row by row, then one bit per visible row. */
export interface ParallelGpuPage {
  /** Rows that fit. A stream fills the last page before it adds another one. */
  capacity: number;
  /** Packed colors, one word per row. */
  colors: GPUBuffer | null;
  count: number;
  start: number;
  values: GPUBuffer;
}

/** Loads the rows in small steps and keeps them up to date. */
export class ParallelGpuPages {
  readonly pages: ParallelGpuPage[] = [];
  /** Resolves when all rows are in graphics memory. */
  loading: Promise<void> | null = null;
  /** Whether values outside of their domain had to be moved to its ends. */
  clamped = false;
  /** Changes when their values or colors are loaded again. */
  generation = 0;
  uploadBytes = 0;
  private columns = new Map<string, number>();
  private version = 0;

  constructor(
    private readonly device: GPUDevice,
    private buffers: ParallelBuffers,
    /** Resolves when the page has time for the next step. */
    private readonly pause: () => Promise<void>,
  ) {}

  get ready(): boolean {
    return this.loading === null && this.rowCount === this.buffers.recordCount;
  }

  get rowCount(): number {
    const last = this.pages.at(-1);
    return last === undefined ? 0 : last.start + last.count;
  }

  get bytes(): number {
    return this.pages.reduce((sum, { colors, values }) => sum + values.size + (colors?.size ?? 0), 0);
  }

  /** Position of an axis within a stored row. */
  column(axis: string): number {
    return this.columns.get(axis)!;
  }

  load(): Promise<void> {
    return this.run(async (current) => {
      this.clear();
      // A stream can add rows in the meantime.
      while (this.rowCount < this.buffers.recordCount && this.buffers.webgpuPackedData !== undefined) {
        const loaded = this.rowCount;
        for await (const page of this.buffers.webgpuPackedData.createPages()) {
          if (!current()) return;
          if (page.start < loaded) continue;
          this.append(page);
          await this.pause();
          if (!current()) return;
        }
        if (this.rowCount === loaded) break;
      }
      while (this.rowCount < this.buffers.recordCount) {
        this.addPage(Math.min(this.pageRows, this.buffers.recordCount - this.rowCount));
        await this.pause();
        if (!current()) return;
      }
      await this.loadColors(current);
    });
  }

  /** Adds rows that a decoder has packed already. */
  private append({ count, densityStyles, start, values }: ParallelWebgpuPackedPage): void {
    const { axisCount, recordCount } = this.buffers;
    if (start !== this.rowCount || count <= 0 || start + count > recordCount) {
      throw new Error(`Parallel packed page starts at ${start}; expected ${this.rowCount}.`);
    }
    if (values.length !== Math.max(1, Math.ceil(count * axisCount / 2)) || densityStyles.length !== Math.max(1, Math.ceil(count / 2))) {
      throw new Error(`Parallel packed page ${start} has invalid coordinate or style lengths.`);
    }
    const last = this.pages.at(-1);
    if (last !== undefined && last.count + count <= last.capacity && last.count * axisCount % 2 === 0) {
      this.write(last.values, values, last.count * axisCount * 2);
      this.addRows(last, count);
      return;
    }
    const page = this.createPage(start, count, this.pages.length === 0 ? count : this.streamPageRows(count));
    new Uint32Array(page.values.getMappedRange(0, values.byteLength)).set(values);
    this.finishPage(page);
  }

  /** Takes over other values, colors or visible rows of the same number of rows. */
  update(next: ParallelBuffers): void {
    const previous = this.buffers;
    this.buffers = next;
    if (next.rawValuesByAxis !== previous.rawValuesByAxis || next.domainsByAxis !== previous.domainsByAxis || this.loading !== null) {
      void this.load();
      return;
    }
    if (next.activeMask !== previous.activeMask) {
      for (const page of this.pages) {
        const words = new Uint32Array(Math.ceil(page.count / 32));
        this.writeMask(page, words);
        this.write(page.values, words, maskOffset(page.count, next.axisCount));
      }
    }
    if (next.styleBuffers !== previous.styleBuffers) {
      this.generation++;
      void this.run((current) => this.loadColors(current));
    }
  }

  /** Uses buffers that hold the same rows and more of them at the end. A decoder may have packed those already. */
  extend(next: ParallelBuffers, packedPages: readonly ParallelWebgpuPackedPage[]): void {
    this.buffers = next;
    // While pages load, the new rows follow them.
    if (this.loading !== null) return;
    for (const page of packedPages) this.append(page);
    while (this.rowCount < next.recordCount) {
      const last = this.pages.at(-1);
      const left = next.recordCount - this.rowCount;
      if (last === undefined || last.count === last.capacity) {
        const capacity = this.streamPageRows(left);
        this.addPage(Math.min(left, capacity), capacity);
        continue;
      }
      const count = Math.min(left, last.capacity - last.count);
      // Buffers are written in whole words, and a row can end within one.
      const from = last.count & ~1;
      const rows = last.count + count - from;
      const packed = new Uint32Array(Math.ceil(rows * next.axisCount / 2));
      this.clamped = packValues(next, last.start + from, rows, new Uint16Array(packed.buffer)) || this.clamped;
      this.write(last.values, packed, from * next.axisCount * 2);
      this.addRows(last, count);
    }
  }

  dispose(): void {
    this.version++;
    this.clear();
  }

  private run(load: (current: () => boolean) => Promise<void>): Promise<void> {
    const version = ++this.version;
    const loading = Promise.resolve().then(() => load(() => this.version === version)).finally(() => {
      if (this.version === version) this.loading = null;
    });
    this.loading = loading;
    return loading;
  }

  private get pageRows(): number {
    return Math.max(32, Math.min(MAX_PAGE_ROWS, MAX_PAGE_BYTES / (this.buffers.axisCount * 2)) & ~31);
  }

  /** Room of a page, so that a stream of small parts does not end in thousands of pages. */
  private streamPageRows(count: number): number {
    return Math.max(count, Math.min(this.pageRows, Math.max(MIN_STREAM_PAGE_ROWS, this.rowCount)) & ~31);
  }

  /** Packs the next rows straight into a new page. */
  private addPage(count: number, capacity = count): void {
    const { buffers, rowCount: start } = this;
    const page = this.createPage(start, count, capacity);
    const values = new Uint16Array(page.values.getMappedRange(0, maskOffset(count, buffers.axisCount)));
    this.clamped = packValues(buffers, start, count, values) || this.clamped;
    this.finishPage(page);
  }

  private finishPage(page: ParallelGpuPage): void {
    const { axisCount, styleBuffers } = this.buffers;
    this.writeMask(page, new Uint32Array(page.values.getMappedRange(maskOffset(page.count, axisCount), Math.ceil(page.count / 32) * 4)));
    page.values.unmap();
    this.pages.push(page);
    if (styleBuffers !== undefined && this.loading === null) this.writeColors(page);
  }

  /** The visibility bits move behind the new rows. */
  private addRows(page: ParallelGpuPage, count: number): void {
    const from = page.count;
    page.count += count;
    const mask = new Uint32Array(Math.ceil(page.count / 32));
    this.writeMask(page, mask);
    this.write(page.values, mask, maskOffset(page.count, this.buffers.axisCount));
    if (this.buffers.styleBuffers !== undefined) this.writeColors(page, from);
  }

  private async loadColors(current: () => boolean): Promise<void> {
    for (const page of [...this.pages]) {
      if (this.buffers.styleBuffers === undefined) {
        page.colors?.destroy();
        page.colors = null;
        continue;
      }
      this.writeColors(page);
      await this.pause();
      if (!current()) return;
    }
  }

  private writeColors(page: ParallelGpuPage, from = 0): void {
    const count = page.count - from;
    const start = page.start + from;
    page.colors ??= this.device.createBuffer({
      label: 'parallel row colors', size: Math.max(16, page.capacity * 4), usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
    });
    const colors = readLineColors(this.buffers, start, start + count, () => new Uint32Array(count))!;
    this.write(page.colors, colors.colors.subarray(start - colors.shift, start - colors.shift + count), from * 4);
  }

  private write(buffer: GPUBuffer, data: Uint32Array, offset = 0): void {
    this.device.queue.writeBuffer(buffer, offset, data as Uint32Array<ArrayBuffer>);
    this.uploadBytes += data.byteLength;
  }

  private writeMask({ count, start }: ParallelGpuPage, target: Uint32Array): void {
    const { activeMask } = this.buffers;
    if (activeMask === undefined) target.fill(0xffff_ffff);
    else copyMaskBits(activeMask, start, count, target);
  }

  private createPage(start: number, count: number, capacity = count): ParallelGpuPage {
    const sizeOf = (rows: number) => maskOffset(rows, this.buffers.axisCount) + Math.ceil(rows / 32) * 4;
    const size = sizeOf(capacity);
    this.uploadBytes += sizeOf(count);
    return {
      capacity, colors: null, count, start,
      values: this.device.createBuffer({
        label: 'parallel row values', mappedAtCreation: true, size: Math.max(16, size),
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      }),
    };
  }

  private clear(): void {
    for (const page of this.pages) {
      page.values.destroy();
      page.colors?.destroy();
    }
    this.pages.length = 0;
    this.generation++;
    this.columns = new Map(this.buffers.axisOrder.map((axis, column) => [axis, column]));
    this.clamped = false;
  }
}

/** Byte position of the visibility bits, a multiple of eight as mapped ranges need it. */
export function maskOffset(count: number, axisCount: number): number {
  return Math.max(1, Math.ceil(count * axisCount / 4)) * 8;
}

/** Copies `count` bits from any position to the start of `target`. */
export function copyMaskBits(mask: Uint32Array, start: number, count: number, target: Uint32Array): void {
  const first = start >>> 5;
  const shift = start & 31;
  const words = Math.ceil(count / 32);
  if (shift === 0) {
    target.set(mask.subarray(first, first + words));
    return;
  }
  for (let word = 0; word < words; word++) {
    target[word] = (mask[first + word]! >>> shift) | ((mask[first + word + 1] ?? 0) << (32 - shift));
  }
}

/** Writes rows as shares of their domains in 1/65534 steps. Returns whether a value lies outside of its domain. */
export function packValues(
  buffers: Pick<ParallelBuffers, 'axisCount' | 'axisOrder' | 'domainsByAxis' | 'rawValuesByAxis'>,
  start: number, count: number, target: Uint16Array,
): boolean {
  let clamped = false;
  let scratch: Float64Array | undefined;
  for (let from = 0; from < count; from += PACK_ROWS) {
    const rows = Math.min(PACK_ROWS, count - from);
    for (let axis = 0; axis < buffers.axisCount; axis++) {
      const name = buffers.axisOrder[axis]!;
      const values: ParallelRawValuesByAxis[string] | undefined = buffers.rawValuesByAxis[name];
      const { max, min } = buffers.domainsByAxis[name] ?? { max: 0, min: 0 };
      const column = readLineValues(values, start + from, start + from + rows, () => (scratch ??= new Float64Array(PACK_ROWS)));
      // The only value of a constant axis lies in the middle.
      const scale = max > min ? PARALLEL_DENSITY_VALUE_STEPS / (max - min) : 0;
      const offset = max > min ? 0.5 : PARALLEL_DENSITY_VALUE_STEPS / 2;
      clamped = packColumn(column.values, start + from - column.shift, rows, min, scale, offset, target, from * buffers.axisCount + axis, buffers.axisCount) || clamped;
    }
  }
  return clamped;
}

function packColumn(
  values: ArrayLike<number>, from: number, count: number, min: number, scale: number, offset: number, target: Uint16Array, at: number, stride: number,
): boolean {
  let outside = 0;
  for (let row = 0, to = at; row < count; row++, to += stride) {
    const step = (values[from + row]! - min) * scale + offset;
    if (step >= 0 && step < MISSING) target[to] = step;
    else if (Number.isFinite(step)) {
      target[to] = step < 0 ? 0 : MISSING - 1;
      outside = 1;
    } else target[to] = MISSING;
  }
  return outside !== 0;
}
