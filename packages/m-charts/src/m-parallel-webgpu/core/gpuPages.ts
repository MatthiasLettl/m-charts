import type { ParallelBuffers, ParallelRawValuesByAxis, ParallelWebgpuPackedPage } from '../../m-parallel/core/index.js';
import { readLineColors, readLineValues } from '../../m-parallel/core/lineTables.js';
import { isNumericColumn, readColumnRange, type NumericColumn } from '../../m-parallel/core/columnRange.js';
import { PARALLEL_DENSITY_VALUE_STEPS } from '../../m-parallel/core/density.js';
import { createPalette, getOnlyColumn, getPaintedRows } from '../../m-parallel/core/paintedStyles.js';
import { createRowPacker, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';

const MISSING = 65_535;
const MAX_PAGE_ROWS = 2 ** 22;
/** Browsers copy parts of this size several times faster than larger ones. */
const UPLOAD_BYTES = 2 ** 20;
/** Time for loading between two looks at what else is to do. */
const LOAD_MS = 8;
/** Rows that get their colors at once, enough for all cores to help. */
const COLOR_ROWS = 2 ** 20;
const MAX_STREAM_PAGE_ROWS = 2 ** 18;
const MAX_STREAM_PAGE_BYTES = 2 ** 24;
/** Room of the first page that a stream adds. Later ones get as much as all rows before them. */
const MIN_STREAM_PAGE_ROWS = 2 ** 12;
/** Rows converted at once, so that both columns and page stay in the cache. */
const PACK_ROWS = 8_192;

/** Rows of the chart in graphics memory with 16 bits per value. A stream has them row by row, other data column by column. */
export interface ParallelGpuPage {
  /** Rows that fit. A stream fills the last page before it adds another one. */
  capacity: number;
  /** Packed colors, one word per row, or with a palette 16 bits per row. */
  colors: GPUBuffer | null;
  /** The value of a row and a column is at `row * rowStep + column * columnStep`. */
  columnStep: number;
  count: number;
  rowStep: number;
  start: number;
  values: GPUBuffer;
}

/** The column that a palette has colors for: one of an axis, or one that is stored instead of the colors. */
interface ColorColumn {
  axis: string | undefined;
  range: { max: number; min: number };
  values: unknown;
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
  private colorColumn: ColorColumn | null = null;
  private columns = new Map<string, number>();
  /** Whether the values are still to be loaded, or again. */
  private needsValues = true;
  /** The colors of all stored values. */
  private palette: GPUBuffer | null = null;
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
    return this.pages.reduce((sum, { colors, values }) => sum + values.size + (colors?.size ?? 0), this.palette?.size ?? 0);
  }

  /** Position of an axis within a stored row. */
  column(axis: string): number {
    return this.columns.get(axis)!;
  }

  /** The first and the last stored value of a range. The first one is larger if there is none. */
  storedRange(axis: string, { max, min }: { max: number; min: number }): readonly [first: number, last: number] {
    const domain = this.buffers.domainsByAxis[axis]!;
    if (min > domain.max || max < domain.min) return [1, 0];
    const { offset, origin, scale } = packedSteps(this.buffers, axis);
    const step = (value: number) => Math.min(MISSING - 1, Math.max(0, Math.floor((value - origin) * scale + offset)));
    return scale === 0 ? [0, MISSING - 1] : [step(min), step(max)];
  }

  /** Where shaders find the colors of a page, and the palette. */
  colorResources({ colors, values }: ParallelGpuPage): GPUBufferBinding[] {
    return [{ buffer: colors ?? values }, { buffer: this.palette ?? values }];
  }

  /** Column and step of the values that the palette has colors for, or zeros without one. */
  colorPlace({ columnStep, rowStep }: ParallelGpuPage): readonly [column: number, step: number] {
    if (this.colorColumn === null) return [0, 0];
    const { axis } = this.colorColumn;
    return axis === undefined ? [0, 1] : [this.column(axis) * columnStep, rowStep];
  }

  load(): Promise<void> {
    this.needsValues = true;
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
      if (!await this.loadColumns(current)) return;
      this.needsValues = false;
      this.findColors();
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
    this.write(page.values, values);
    this.finishPage(page);
  }

  /** Takes over other values, colors or visible rows of the same number of rows. */
  update(next: ParallelBuffers): void {
    const previous = this.buffers;
    this.buffers = next;
    if (next.rawValuesByAxis !== previous.rawValuesByAxis || next.domainsByAxis !== previous.domainsByAxis || this.needsValues) {
      void this.load();
      return;
    }
    if (next.styleBuffers !== previous.styleBuffers) {
      this.generation++;
      if (!this.findColors()) void this.run((current) => this.loadColors(current));
    }
  }

  /**
   * Writes a palette if the colors only depend on one column. Returns whether this column is stored
   * already, or on its way, so that other colors need no more than that.
   */
  private findColors(): boolean {
    const { colorColumn: previous, device } = this;
    const painting = getPaintedRows(this.buffers.styleBuffers)?.painting;
    const values = painting && getOnlyColumn(painting);
    const next = painting === undefined || values === null ? null : this.findColorColumn(values);
    const colors = next && createPalette(painting!, next.values as NumericColumn, next.range);
    this.colorColumn = colors && next;
    if (colors === null) {
      this.palette?.destroy();
      this.palette = null;
      return false;
    }
    this.palette ??= device.createBuffer({ label: 'parallel palette', size: colors.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
    this.write(this.palette, colors);
    return next === previous;
  }

  private findColorColumn(values: unknown): ColorColumn | null {
    const { colorColumn: known, buffers: { axisOrder, domainsByAxis, rawValuesByAxis } } = this;
    if (known !== null && (known.values === values || values === undefined)) return known;
    const axis = values === undefined ? axisOrder[0] : axisOrder.find((name) => rawValuesByAxis[name] === values);
    if (axis !== undefined) return { axis, range: domainsByAxis[axis]!, values: rawValuesByAxis[axis] };
    const range = isNumericColumn(values) ? readColumnRange(values) : null;
    return range && { axis, range, values };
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

  /** Loads the columns of all rows that are left, page by page. Returns false if other rows are to load by now. */
  private async loadColumns(current: () => boolean): Promise<boolean> {
    const { limits } = this.device;
    let paused = performance.now();
    while (this.rowCount < this.buffers.recordCount) {
      const { buffers, rowCount: start } = this;
      const pageBytes = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);
      const pageRows = Math.min(MAX_PAGE_ROWS, Math.floor(pageBytes / (buffers.axisCount * 2))) & ~31;
      const page = this.createPage(start, Math.min(pageRows, buffers.recordCount - start));
      const { capacity, count, values } = Object.assign(page, { columnStep: (page.count + 1) & ~1, rowStep: 1 });
      const words = new Uint32Array(Math.min(UPLOAD_BYTES / 4, Math.ceil(capacity / 2)));
      for (let axis = 0; axis < buffers.axisCount; axis++) {
        const pack = createColumnPacker(buffers, buffers.axisOrder[axis]!);
        for (let from = 0; from < count; from += words.length * 2) {
          const rows = Math.min(words.length * 2, count - from);
          this.clamped = pack(start + from, start + from + rows, words) || this.clamped;
          this.write(values, words.subarray(0, Math.ceil(rows / 2)), (axis * page.columnStep + from) * 2);
          if (performance.now() - paused < LOAD_MS) continue;
          await this.pause();
          if (!current()) {
            values.destroy();
            return false;
          }
          paused = performance.now();
        }
      }
      this.pages.push(page);
    }
    return true;
  }

  private get streamPageLimit(): number {
    return Math.max(32, Math.min(MAX_STREAM_PAGE_ROWS, MAX_STREAM_PAGE_BYTES / (this.buffers.axisCount * 2)) & ~31);
  }

  /** Room of a page, so that a stream of small parts does not end in thousands of pages. */
  private streamPageRows(count: number): number {
    return Math.max(count, Math.min(this.streamPageLimit, Math.max(MIN_STREAM_PAGE_ROWS, this.rowCount)) & ~31);
  }

  /** Packs the next rows straight into a new page. */
  private addPage(count: number, capacity = count): void {
    const { buffers, rowCount: start } = this;
    const page = this.createPage(start, count, capacity);
    const packed = new Uint32Array(Math.ceil(count * buffers.axisCount / 2));
    this.clamped = packValues(buffers, start, count, new Uint16Array(packed.buffer)) || this.clamped;
    this.write(page.values, packed);
    this.finishPage(page);
  }

  private finishPage(page: ParallelGpuPage): void {
    this.pages.push(page);
    if (this.buffers.styleBuffers !== undefined && this.loading === null) this.writeColors(page);
  }

  private addRows(page: ParallelGpuPage, count: number): void {
    const from = page.count;
    page.count += count;
    if (this.buffers.styleBuffers !== undefined) this.writeColors(page, from);
  }

  private async loadColors(current: () => boolean): Promise<void> {
    let paused = performance.now();
    let words: Uint32Array | undefined;
    const scratch = () => (words ??= new Uint32Array(COLOR_ROWS + 32));
    const { colorColumn } = this;
    const pack = colorColumn && createColumnPacker(
      { domainsByAxis: { color: { ...colorColumn.range, span: 0 } }, rawValuesByAxis: { color: colorColumn.values as Float64Array } }, 'color');
    for (const page of [...this.pages]) {
      page.colors?.destroy();
      page.colors = null;
      if (this.buffers.styleBuffers === undefined || colorColumn?.axis !== undefined) continue;
      const { count, start } = page;
      for (let from = 0; from < count; from += COLOR_ROWS) {
        const to = Math.min(count, from + COLOR_ROWS);
        if (pack === null) this.writeColors(page, from, to, scratch);
        else {
          pack(start + from, start + to, scratch());
          this.writeParts(page.colors ??= this.createColors(Math.ceil(page.capacity / 2)), scratch().subarray(0, Math.ceil((to - from) / 2)), from * 2);
        }
        if (performance.now() - paused < LOAD_MS) continue;
        await this.pause();
        if (!current()) return;
        paused = performance.now();
      }
    }
  }

  private writeColors(page: ParallelGpuPage, from = 0, to = page.count, scratch: () => Uint32Array = () => new Uint32Array(to - from + 32)): void {
    const count = to - from;
    const start = page.start + from;
    page.colors ??= this.createColors(page.capacity);
    const { colors, shift } = readLineColors(this.buffers, start, start + count, scratch)!;
    this.writeParts(page.colors, colors.subarray(start - shift, start - shift + count), from * 4);
  }

  private createColors(words: number): GPUBuffer {
    return this.device.createBuffer({
      label: 'parallel row colors', size: Math.max(16, words * 4), usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
    });
  }

  private writeParts(buffer: GPUBuffer, words: Uint32Array, offset: number): void {
    for (let from = 0; from < words.length; from += UPLOAD_BYTES / 4) this.write(buffer, words.subarray(from, from + UPLOAD_BYTES / 4), offset + from * 4);
  }

  private write(buffer: GPUBuffer, data: Uint32Array, offset = 0): void {
    this.device.queue.writeBuffer(buffer, offset, data as Uint32Array<ArrayBuffer>);
    this.uploadBytes += data.byteLength;
  }

  /** A page for values row by row. */
  private createPage(start: number, count: number, capacity = count): ParallelGpuPage {
    const { axisCount } = this.buffers;
    return {
      capacity, colors: null, columnStep: 1, count, rowStep: axisCount, start,
      values: this.device.createBuffer({
        // Each column starts at a whole word.
        label: 'parallel row values', size: Math.max(16, ((capacity + 1) & ~1) * axisCount * 2), usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      }),
    };
  }

  private clear(): void {
    for (const page of this.pages) {
      page.values.destroy();
      page.colors?.destroy();
    }
    this.pages.length = 0;
    this.palette?.destroy();
    this.palette = null;
    this.colorColumn = null;
    this.generation++;
    this.columns = new Map(this.buffers.axisOrder.map((axis, column) => [axis, column]));
    this.clamped = false;
  }
}

/** Writes rows as shares of their domains in 1/65534 steps. Returns whether a value lies outside of its domain. */
export function packValues(
  buffers: PackedBuffers & Pick<ParallelBuffers, 'axisCount' | 'axisOrder'>, start: number, count: number, target: Uint16Array,
): boolean {
  let clamped = false;
  let scratch: Float64Array | undefined;
  for (let from = 0; from < count; from += PACK_ROWS) {
    const rows = Math.min(PACK_ROWS, count - from);
    for (let axis = 0; axis < buffers.axisCount; axis++) {
      const name = buffers.axisOrder[axis]!;
      const values: ParallelRawValuesByAxis[string] | undefined = buffers.rawValuesByAxis[name];
      const column = readLineValues(values, start + from, start + from + rows, () => (scratch ??= new Float64Array(PACK_ROWS)));
      clamped = packColumn(column.values, start + from - column.shift, rows, packedSteps(buffers, name), target, from * buffers.axisCount + axis, buffers.axisCount) || clamped;
    }
  }
  return clamped;
}

type PackedBuffers = Pick<ParallelBuffers, 'domainsByAxis' | 'rawValuesByAxis'>;

function packedSteps({ domainsByAxis }: PackedBuffers, axis: string): { offset: number; origin: number; scale: number } {
  const { max, min } = domainsByAxis[axis] ?? { max: 0, min: 0 };
  // The only value of a constant axis lies in the middle.
  return max > min ? { offset: 0.5, origin: min, scale: PARALLEL_DENSITY_VALUE_STEPS / (max - min) }
    : { offset: PARALLEL_DENSITY_VALUE_STEPS / 2, origin: min, scale: 0 };
}

/** Writes the rows `from` to `to` of one axis like `packValues`, one after the other. */
export function createColumnPacker(buffers: PackedBuffers, axis: string): (from: number, to: number, words: Uint32Array) => boolean {
  const values: ParallelRawValuesByAxis[string] | undefined = buffers.rawValuesByAxis[axis];
  const steps = packedSteps(buffers, axis);
  const packer = isNumericColumn(values) && values.length >= MIN_KERNEL_ROWS ? createRowPacker({ ...steps, values }) : null;
  if (packer !== null) return (from, to, words) => packer.pack(from, to, words);
  const scratch = new Float64Array(PACK_ROWS);
  return (from, to, words) => {
    const target = new Uint16Array(words.buffer, words.byteOffset);
    let clamped = false;
    for (let start = from; start < to; start += PACK_ROWS) {
      const count = Math.min(PACK_ROWS, to - start);
      const column = readLineValues(values, start, start + count, () => scratch);
      clamped = packColumn(column.values, start - column.shift, count, steps, target, start - from, 1) || clamped;
    }
    return clamped;
  };
}

function packColumn(
  values: ArrayLike<number>, from: number, count: number, { offset, origin, scale }: ReturnType<typeof packedSteps>, target: Uint16Array, at: number, stride: number,
): boolean {
  let outside = 0;
  for (let row = 0, to = at; row < count; row++, to += stride) {
    const step = (values[from + row]! - origin) * scale + offset;
    if (step >= 0 && step < MISSING) target[to] = step;
    else if (Number.isFinite(step)) {
      target[to] = step < 0 ? 0 : MISSING - 1;
      outside = 1;
    } else target[to] = MISSING;
  }
  return outside !== 0;
}
