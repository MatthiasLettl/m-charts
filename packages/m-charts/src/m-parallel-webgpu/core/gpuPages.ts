import { createBlockReader, measureColumn } from '../../client-data-view/core/columnScan.js';
import type { ParallelBuffers, ParallelRawValuesByAxis, ParallelWebgpuPackedPage } from '../../m-parallel/core/index.js';
import { readLineColors, readLineValues } from '../../m-parallel/core/lineTables.js';
import { sampleRuns } from '../../m-parallel/core/lineCounting.js';
import { isNumericColumn, partlyShownColumns, readColumnRange, type NumericColumn } from '../../m-parallel/core/columnRange.js';
import { PARALLEL_DENSITY_VALUE_STEPS } from '../../m-parallel/core/density.js';
import { boundParallelBuffers } from '../../m-parallel/core/keptLineCounts.js';
import { createPalette, getPaintedRows } from '../../m-parallel/core/paintedStyles.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { getOnlyColumn } from '../../plot-engine/core/paintedColumns.js';
import { createRowPacker, createRowRunner, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { createSharedArray, isShared } from '../../plot-engine/core/rowKernelThreads.js';
import { GpuPainting, planPainting, type PaintColumn, type PaintPlan } from './gpuPainting.js';

const MISSING = 65_535;
const MAX_PAGE_ROWS = 2 ** 22;
/** Browsers copy parts of this size several times faster than larger ones. */
const UPLOAD_BYTES = 2 ** 19;
/** Time for loading between two looks at what else is to do. */
const LOAD_MS = 8;
/** Rows that get their colors at once, enough for all cores to help. */
const COLOR_ROWS = 2 ** 20;
/** Room for a column of a whole page, as all cores pack it at once. */
const PACK_WORDS = MAX_PAGE_ROWS / 2;
const MAX_STREAM_PAGE_ROWS = 2 ** 18;
const MAX_STREAM_PAGE_BYTES = 2 ** 24;
/** Room of the first page that a stream adds. Later ones get as much as all rows before them. */
const MIN_STREAM_PAGE_ROWS = 2 ** 12;
/** How much wider than its domain the steps of a column may reach, so that a filter that moves the domain changes none of them. */
const MAX_REACH = 2;
/** Rows converted at once, so that both columns and page stay in the cache. */
const PACK_ROWS = 8_192;

/** How the values of an axis are stored. */
export interface StoredColumn {
  /** Bits of the columns before it in the same row, and of one value. */
  readonly before: number;
  readonly bits: 8 | 16;
  /** Whether these are the values of the data themselves, and not steps along the domain. */
  readonly exact: boolean;
  /** The value that is stored as 0, and the distance to the one that is stored as 1. */
  readonly first: number;
  readonly step: number;
}

/** Colors of more rows of the data would take too much graphics memory next to the ones that the chart shows. */
const MAX_BASE_ROWS = 2 ** 25;

/** Rows of the chart in graphics memory. A stream has them row by row, other data column by column. */
export interface ParallelGpuPage {
  /** Colors of the data, one word per row, that others are painted on. */
  base: GPUBuffer | null;
  /** Rows that fit. A stream fills the last page before it adds another one. */
  capacity: number;
  /** Packed colors, one word per row, or with a palette the values that it has colors for. */
  colors: GPUBuffer | null;
  /** The value of a row and a column starts at bit `row * rowStep * bits + before * columnStep`. */
  columnStep: number;
  count: number;
  /** Columns that only colors need, one after the other. */
  others: GPUBuffer | null;
  rowStep: number;
  start: number;
  values: GPUBuffer;
}

/** Rows of one page to go through from `start` on. */
export interface PageRows {
  count: number;
  page: ParallelGpuPage;
  start: number;
}

/** How a shader paints the rows, and the columns for it that no axis has. */
interface ColorPlan extends PaintPlan {
  readonly others: readonly PaintColumn[];
}

interface Range {
  readonly max: number;
  readonly min: number;
}

/** The column that a palette has colors for: one of an axis, or one that is stored instead of the colors. */
interface ColorColumn {
  axis: string | undefined;
  range: Range;
  stored: StoredColumn;
  values: ColumnValues;
}

/** The largest buffer that shaders can read as a whole. */
export const storageLimit = ({ limits }: GPUDevice): number => Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);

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
  /** The colors of the data that the pages have. */
  private base: Uint32Array | null = null;
  private colorColumn: ColorColumn | null = null;
  private columns = new Map<string, StoredColumn>();
  /** Columns that the pages have for colors. */
  private others: readonly PaintColumn[] = [];
  /** What the steps of each column cover. */
  private readonly ranges = new Map<string, Range>();
  private readonly wholeRanges = new WeakMap<object, Range>();
  private readonly gaps = new WeakMap<object, boolean>();
  /** A stream packs its rows, so that all of them are stored in steps. */
  private isStream = false;
  /** Whether the values are still to be loaded, or again. */
  private needsValues = true;
  private needsColors = true;
  /** When the page had time for other work. */
  private paused = 0;
  /** Time for other work since painting began. */
  private pausedMs = 0;
  /** Time that a shader took for each row the last time, with the rules that come from the CPU. */
  private paintedMs = 0;
  private isPainting = false;
  /** How to paint the current colors, once something has asked for it. */
  private plan: ColorPlan | null | undefined;
  /** Rows that have their new colors before all others, or null if they have to wait for them. */
  private sample: { readonly parts: readonly PageRows[] | null; readonly rows: number } | null = null;
  /** Memory for the next part, while something loads. */
  private words: Uint32Array | null = null;
  /** Axes with other values than the ones in graphics memory. */
  private readonly stale = new Set<string>();
  private rowBits = 0;
  /** The colors of all stored values. */
  private palette: GPUBuffer | null = null;
  private copiesShared = false;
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

  /** About how long it takes until counts can start. */
  get readyMs(): number {
    return this.ready ? 0 : this.isPainting && this.paintedMs > 0 ? this.rowCount * this.paintedMs : Infinity;
  }

  get rowCount(): number {
    const last = this.pages.at(-1);
    return last === undefined ? 0 : last.start + last.count;
  }

  get bytes(): number {
    return this.pages.reduce((sum, { base, colors, others, values }) =>
      sum + values.size + (base?.size ?? 0) + (colors?.size ?? 0) + (others?.size ?? 0), this.palette?.size ?? 0);
  }

  column(axis: string): StoredColumn {
    return this.columns.get(axis)!;
  }

  /** The first and the last stored value of a range. The first one is larger if there is none. */
  storedRange(axis: string, { max, min }: Range): readonly [first: number, last: number] {
    if (this.column(axis).exact) return min > MISSING || max < 0 ? [1, 0] : [Math.max(0, Math.ceil(min)), Math.min(MISSING, Math.floor(max))];
    const range = this.ranges.get(axis)!;
    if (min > range.max || max < range.min) return [1, 0];
    const { offset, origin, scale } = packedSteps(range);
    const step = (value: number) => Math.min(MISSING - 1, Math.max(0, Math.floor((value - origin) * scale + offset)));
    return scale === 0 ? [0, MISSING - 1] : [step(min), step(max)];
  }

  /** Where and how a page has the values of a column, for shaders. */
  place({ columnStep, rowStep }: ParallelGpuPage, { before, bits, exact }: StoredColumn): readonly [start: number, step: number, mask: number, missing: number] {
    return [before * columnStep, bits * rowStep, 2 ** bits - 1, exact ? MISSING + 1 : MISSING];
  }

  /** Where shaders find the colors of a page, and the palette. */
  colorResources({ colors, values }: ParallelGpuPage): GPUBufferBinding[] {
    return [{ buffer: colors ?? values }, { buffer: this.palette ?? values }];
  }

  /** The same for the values that the palette has colors for, or zeros without one. */
  colorPlace(page: ParallelGpuPage): readonly number[] {
    if (this.colorColumn === null) return [0, 0, 0, 0];
    const { axis, stored } = this.colorColumn;
    return this.place(axis === undefined ? { ...page, columnStep: 1, rowStep: 1 } : page, stored);
  }

  load(): Promise<void> {
    this.needsValues = true;
    return this.run();
  }

  /** About this many rows from all over the data that shaders can count at once, also while the others wait for their colors. Null if there are none yet. */
  openSample(rows: number, styled: boolean): readonly PageRows[] | null {
    const { buffers: { recordCount } } = this;
    if (this.clamped || this.needsValues || this.stale.size > 0 || this.rowCount !== recordCount) return null;
    const cut = () => cutPages(this.pages, sampleRuns(recordCount, rows / recordCount));
    if (!styled || !this.needsColors) return cut();
    if (this.sample === null || this.sample.rows < rows) this.sample = { parts: this.paintSample(cut()), rows };
    return this.sample.parts;
  }

  /** Returns the same parts once their rows have the new colors. */
  private paintSample(parts: readonly PageRows[]): readonly PageRows[] | null {
    const plan = this.openPlan();
    if (plan === null || !this.hasColumns(plan)) return null;
    const { device, pages } = this;
    const painting = new GpuPainting(device, plan, Math.max(...pages.map(({ count }) => count)), parts.length);
    if (painting.isReady) {
      const rules = plan.masks.map((kernel) => createRowRunner(kernel)!);
      const rows = new Uint32Array(rules.length === 0 ? 0 : Math.ceil(this.rowCount / 32));
      for (const page of pages) {
        const own = parts.filter((part) => part.page === page);
        if (own.length === 0) continue;
        for (const [index, rule] of rules.entries()) {
          for (const { count, start } of own) {
            const from = page.start + start;
            rule.run(from, from + count, rows);
            painting.setMask(index, rows.subarray(from / 32, Math.ceil((from + count) / 32)), start);
          }
        }
        painting.paint(page, this.colorBuffer(page, page.capacity), own);
      }
    }
    painting.dispose();
    return painting.isReady ? parts : null;
  }

  /** Loads what is missing or has changed. Something newer can come at every `await`, and then nothing here may go on. */
  private async loadRest(current: () => boolean): Promise<void> {
    if (!current()) return;
    if (this.needsValues) {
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
      await this.loadColumns(current);
      if (!current()) return;
      this.needsValues = false;
      this.findColors();
      this.needsColors = true;
    }
    for (const axis of this.stale) {
      for (const page of this.pages) {
        await this.loadColumn(page, axis, current);
        if (!current()) return;
      }
      this.stale.delete(axis);
    }
    if (this.needsColors) {
      await this.loadColors(current);
      if (!current()) return;
      this.needsColors = false;
    }
    // A stream has added rows in the meantime.
    this.fill([]);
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
    // Each part starts at a whole word.
    for (let from = 0; from < count; from += this.pageRowLimit) {
      const rows = Math.min(this.pageRowLimit, count - from);
      this.appendRows(rows, values.subarray(from * axisCount / 2, Math.ceil((from + rows) * axisCount / 2)));
    }
  }

  private appendRows(count: number, values: Uint32Array): void {
    const { axisCount } = this.buffers;
    const last = this.pages.at(-1);
    if (last !== undefined && last.count + count <= last.capacity && last.count * axisCount % 2 === 0) {
      this.write(last.values, values, last.count * axisCount * 2);
      this.addRows(last, count);
      return;
    }
    const page = this.createPage(this.rowCount, count, this.pages.length === 0 ? count : this.streamPageRows(count));
    this.write(page.values, values);
    this.finishPage(page);
  }

  /** Takes over other values, colors or visible rows of the same number of rows. */
  update(next: ParallelBuffers): void {
    const previous = this.buffers;
    this.buffers = next;
    // An app can write other values into the arrays of its own buffers.
    const isOwn = next.rawValuesByAxis !== previous.rawValuesByAxis && !boundParallelBuffers.has(next);
    const changed = next.axisOrder.filter((axis) => isOwn || next.rawValuesByAxis[axis] !== previous.rawValuesByAxis[axis] ||
      this.columns.get(axis)?.exact === false && !isSameRange(this.ranges.get(axis)!, this.findRange(axis)));
    if (this.needsValues || changed.length > 0 && (this.isStream || changed.some((axis) => this.storeColumn(axis).bits !== this.column(axis).bits))) {
      void this.load();
      return;
    }
    if (changed.length === 0 && next.styleBuffers === previous.styleBuffers) return;
    this.generation++;
    for (const axis of changed) {
      this.stale.add(axis);
      this.columns.set(axis, this.storeColumn(axis, this.column(axis).before));
    }
    // A palette has colors for the steps of its column.
    const needsPalette = changed.includes(this.colorColumn?.axis as string);
    if (needsPalette) this.colorColumn = null;
    const needsColors = (needsPalette || next.styleBuffers !== previous.styleBuffers) && !this.findColors();
    this.needsColors ||= needsColors;
    if (needsColors || changed.length > 0) void this.run();
  }

  /** The steps of a column cover its domain. If that depends on the visible rows, they cover all values, unless it would be only a small part of them. */
  private findRange(axis: string): Range {
    const { domainsByAxis: { [axis]: domain }, rawValuesByAxis: { [axis]: values } } = this.buffers;
    if (!isNumericColumn(values) || !partlyShownColumns.has(values)) return domain!;
    let whole = this.wholeRanges.get(values);
    if (whole === undefined) this.wholeRanges.set(values, whole = readColumnRange(values) ?? domain!);
    const reach = (domain!.max - domain!.min) * MAX_REACH;
    const joined = joinRanges(whole, domain!);
    const range = joined.max - joined.min <= reach ? joined : domain!;
    const known = this.ranges.get(axis);
    if (!this.isStream || known === undefined) return range;
    if (known.max - known.min <= reach && isSameRange(joinRanges(known, range), known)) return known;
    // The next rows can go on beyond this one.
    const room = (reach - range.max + range.min) / 4;
    return { max: range.max > known.max ? range.max + room : range.max, min: range.min < known.min ? range.min - room : range.min };
  }

  private storeColumn(axis: string, before = 0): StoredColumn {
    const range = this.findRange(axis);
    this.ranges.set(axis, range);
    return createStoredColumn(this.isStream ? undefined : this.buffers.rawValuesByAxis[axis], range, before);
  }

  /**
   * Writes a palette if the colors only depend on one column. Returns whether this column is stored
   * already, or on its way, so that other colors need no more than that.
   */
  private findColors(): boolean {
    const { colorColumn: previous } = this;
    const painting = getPaintedRows(this.buffers.styleBuffers)?.painting;
    const values = painting && getOnlyColumn(painting) as ColumnValues | null;
    const next = painting === undefined || values === null ? null : this.findColorColumn(values);
    const colors = next && createPalette(painting!, next.values as NumericColumn, next.stored);
    this.colorColumn = colors && next;
    if (colors === null) {
      this.palette?.destroy();
      this.palette = null;
      return false;
    }
    if (this.palette === null || this.palette.size < colors.byteLength) {
      this.palette?.destroy();
      this.palette = this.createStorage('parallel palette', colors.byteLength);
    }
    this.write(this.palette, colors);
    return next === previous;
  }

  private findColorColumn(values: ColumnValues): ColorColumn | null {
    const { colorColumn: known, buffers: { axisOrder, rawValuesByAxis } } = this;
    if (known !== null && (known.values === values || values === undefined)) return known;
    const axis = values === undefined ? axisOrder[0] : axisOrder.find((name) => rawValuesByAxis[name] === values);
    if (axis !== undefined) return { axis, range: this.ranges.get(axis)!, stored: this.column(axis), values: rawValuesByAxis[axis] };
    const range = !isNumericColumn(values) ? null : createStoredColumn(values, NO_RANGE).exact ? NO_RANGE : this.isStream ? null : readColumnRange(values);
    return range && { axis, range, stored: createStoredColumn(values, range), values };
  }

  /** Uses buffers that hold the same rows and more of them at the end. A decoder may have packed those already. */
  extend(next: ParallelBuffers, packedPages: readonly ParallelWebgpuPackedPage[]): void {
    const { buffers: previous, colorColumn, isStream } = this;
    this.buffers = next;
    this.isStream = true;
    for (const axis of next.axisOrder) this.measureAdded(next.rawValuesByAxis[axis], previous.rawValuesByAxis[axis]);
    if (!isStream && [...this.columns.values()].some(({ exact }) => exact) || this.columns.size > 0 && next.axisOrder.some((axis) =>
      !continues(next.rawValuesByAxis[axis] ?? null, previous.rawValuesByAxis[axis] ?? null) || !isSameRange(this.ranges.get(axis)!, this.findRange(axis)))) {
      void this.load();
      return;
    }
    if (!this.needsValues && next.styleBuffers !== previous.styleBuffers) {
      const isLonger = continues(next.styleBuffers ?? null, previous.styleBuffers ?? null);
      if (!isLonger) this.generation++;
      this.findColors();
      const { colorColumn: found } = this;
      if (!isLonger || found?.axis !== colorColumn?.axis || found?.stored.bits !== colorColumn?.stored.bits) {
        this.needsColors = true;
        void this.run();
      }
    }
    // While pages load, the new rows follow them.
    if (this.loading === null) this.fill(packedPages);
  }

  /** Finds out what a longer column covers from the new rows alone. */
  private measureAdded(values: ColumnValues, previous: ColumnValues): void {
    const known = isNumericColumn(previous) ? this.wholeRanges.get(previous) : undefined;
    if (known === undefined || !isNumericColumn(values) || !continues(values, previous!)) return;
    this.wholeRanges.set(values, joinRanges(known, readColumnRange(values.subarray(previous!.length)) ?? known));
  }

  /** Loads the rows after the ones of the last page. */
  private fill(packedPages: readonly ParallelWebgpuPackedPage[]): void {
    const { buffers: next } = this;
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
      this.pack(last.start + from, rows, packed);
      this.write(last.values, packed, from * next.axisCount * 2);
      this.addRows(last, count);
    }
  }

  dispose(): void {
    this.version++;
    this.clear();
  }

  private run(): Promise<void> {
    const version = ++this.version;
    this.plan = undefined;
    this.sample = null;
    this.isPainting = false;
    this.paused = performance.now();
    const loading = Promise.resolve().then(() => this.loadRest(() => this.version === version)).finally(() => {
      if (this.version !== version) return;
      this.loading = null;
      this.words = null;
    });
    this.loading = loading;
    return loading;
  }

  /** Loads the columns of all rows that are left, page by page. */
  private async loadColumns(current: () => boolean): Promise<void> {
    while (current() && this.rowCount < this.buffers.recordCount) {
      const { buffers, rowCount: start } = this;
      const page = this.createPage(start, Math.min(this.pageRowLimit, buffers.recordCount - start));
      Object.assign(page, { columnStep: (page.count + 3) & ~3, rowStep: 1 });
      for (const axis of buffers.axisOrder) {
        await this.loadColumn(page, axis, current);
        if (current()) continue;
        page.values.destroy();
        return;
      }
      this.pages.push(page);
    }
  }

  private loadColumn(page: ParallelGpuPage, axis: string, current: () => boolean): Promise<void> {
    return this.writeColumn(page.values, page, this.buffers.rawValuesByAxis[axis], this.ranges.get(axis)!, this.column(axis), current);
  }

  private async writeColumn(
    buffer: GPUBuffer, { columnStep, count, start }: ParallelGpuPage, source: ColumnValues, range: Range, column: StoredColumn, current: () => boolean,
  ): Promise<void> {
    this.words ??= this.createWords();
    // Other columns are packed in parts that stay in the cache.
    const scratch = this.words.subarray(0, Math.min(ArrayBuffer.isView(source) && isShared(source) ? PACK_WORDS : UPLOAD_BYTES / 4, columnStep / 2));
    const read = createColumnReader(source, range, column, scratch);
    const step = scratch.byteLength * 8 / column.bits;
    for (let from = 0; from < count; from += step) {
      const { bytes, clamped } = read(start + from, start + Math.min(count, from + step));
      // Only hidden rows lie outside of a domain that covers the visible ones.
      this.clamped ||= clamped && !partlyShownColumns.has(source as object);
      this.writeParts(buffer, bytes, (column.before * columnStep + from * column.bits) / 8);
      await this.rest();
      if (!current()) return;
    }
  }

  /** Gives the page time for other work now and then. */
  private async rest(): Promise<void> {
    const from = performance.now();
    if (from - this.paused < LOAD_MS) return;
    await this.pause();
    this.paused = performance.now();
    this.pausedMs += this.paused - from;
  }

  /** Rows of a page that shaders can read at once. They count bits with 32 bits. */
  private get pageRowLimit(): number {
    return Math.min(MAX_PAGE_ROWS, Math.floor(Math.min(storageLimit(this.device), 2 ** 28) / (this.buffers.axisCount * 2))) & ~31;
  }

  private get streamPageLimit(): number {
    return Math.max(32, Math.min(MAX_STREAM_PAGE_ROWS, MAX_STREAM_PAGE_BYTES / (this.buffers.axisCount * 2)) & ~31);
  }

  /** Room of a page, so that a stream of small parts does not end in thousands of pages. */
  private streamPageRows(count: number): number {
    return Math.min(this.pageRowLimit, Math.max(count, Math.min(this.streamPageLimit, Math.max(MIN_STREAM_PAGE_ROWS, this.rowCount)) & ~31));
  }

  /** Packs the next rows straight into a new page. */
  private addPage(count: number, capacity = count): void {
    const { rowCount: start } = this;
    const page = this.createPage(start, count, capacity);
    const packed = new Uint32Array(Math.ceil(count * this.buffers.axisCount / 2));
    this.pack(start, count, packed);
    this.write(page.values, packed);
    this.finishPage(page);
  }

  /** Writes rows one after the other in the steps of the pages. */
  private pack(start: number, count: number, target: Uint32Array): void {
    const { axisCount, axisOrder, rawValuesByAxis } = this.buffers;
    this.clamped = packValues({ axisCount, axisOrder, domainsByAxis: Object.fromEntries(this.ranges), rawValuesByAxis }, start, count, new Uint16Array(target.buffer)) || this.clamped;
  }

  private finishPage(page: ParallelGpuPage): void {
    this.pages.push(page);
    this.addColors(page, 0);
  }

  private addRows(page: ParallelGpuPage, count: number): void {
    const from = page.count;
    page.count += count;
    this.addColors(page, from);
  }

  /** Adds the colors of new rows, unless all colors are still to be loaded. */
  private addColors(page: ParallelGpuPage, from: number): void {
    const { buffers: { styleBuffers }, colorColumn, needsColors } = this;
    if (needsColors || styleBuffers === undefined || colorColumn?.axis !== undefined) return;
    if (colorColumn === null) this.writeColors(page, from);
    else this.writeColorValues(page, createColorReader(colorColumn, new Uint32Array(Math.ceil((page.count - from) / 2) + 2)), colorColumn, from & ~3, page.count);
  }

  private async loadColors(current: () => boolean): Promise<void> {
    const plan = this.openPlan();
    if (plan === null) {
      this.release('others');
      this.release('base');
      await this.writeAllColors(current);
      return;
    }
    const painting = new GpuPainting(this.device, plan, Math.max(0, ...this.pages.map(({ count }) => count)));
    try {
      // Kernels paint until a new shader is ready.
      if (!painting.isReady && await this.writeAllColors(() => current() && !painting.isReady)) return;
      if (current()) await this.paintColors(plan, painting, current);
    } finally {
      painting.dispose();
    }
  }

  /** Returns false if it stopped before the end. */
  private async writeAllColors(current: () => boolean): Promise<boolean> {
    const { buffers: { styleBuffers }, colorColumn } = this;
    this.words ??= this.createWords();
    const read = colorColumn && createColorReader(colorColumn, this.words);
    for (const page of [...this.pages]) {
      if (styleBuffers === undefined || colorColumn?.axis !== undefined) {
        page.colors?.destroy();
        page.colors = null;
        continue;
      }
      const { count } = page;
      for (let from = 0; from < count; from += COLOR_ROWS) {
        const to = Math.min(count, from + COLOR_ROWS);
        if (read === null) this.writeColors(page, from, to);
        else this.writeColorValues(page, read, colorColumn!, from, to);
        await this.rest();
        if (!current()) return false;
      }
    }
    return true;
  }

  private openPlan(): ColorPlan | null {
    if (this.plan === undefined) this.plan = this.colorColumn === null ? this.planColors() : null;
    return this.plan;
  }

  /** How a shader can paint the rows from the columns, or null if that would be less exact. */
  private planColors(): ColorPlan | null {
    const { buffers: { axisOrder, rawValuesByAxis }, wholeRanges } = this;
    const painting = getPaintedRows(this.buffers.styleBuffers)?.painting;
    if (painting === undefined || this.isStream || this.clamped) return null;
    const others = new Map<unknown, PaintColumn>();
    let before = 0;
    const plan = planPainting(painting, (values) => {
      if (!isNumericColumn(values)) return null;
      // A formula of an axis may only have the steps of its visible rows.
      const axis = partlyShownColumns.has(values) ? undefined : axisOrder.find((name) => rawValuesByAxis[name] === values);
      if (axis !== undefined) return { isAxis: true, range: this.ranges.get(axis)!, stored: this.column(axis), values };
      let column = others.get(values);
      if (column === undefined) {
        // Infinite values have no color, just like missing ones.
        const range = wholeRanges.get(values) ?? measureColumn(values.length, createBlockReader(values));
        if (range === undefined) return null;
        wholeRanges.set(values, range);
        others.set(values, column = { isAxis: false, range, stored: createStoredColumn(values, range, before), values });
        before += column.stored.bits;
      }
      return column;
    }, (values) => this.hasGaps(values));
    if (plan === null || plan.base !== null && this.rowCount > MAX_BASE_ROWS) return null;
    const pageRows = Math.max(0, ...this.pages.map(({ columnStep }) => columnStep));
    const largest = Math.max(plan.palettes.byteLength, Math.max(before, plan.masks.length) * pageRows / 8);
    return largest <= storageLimit(this.device) ? { ...plan, others: [...others.values()] } : null;
  }

  private hasGaps(values: unknown): boolean {
    if (!(values instanceof Float32Array || values instanceof Float64Array)) return !isNumericColumn(values);
    let known = this.gaps.get(values);
    if (known === undefined) this.gaps.set(values, known = (readColumnRange(values)?.missing ?? 1) > 0);
    return known;
  }

  /** Whether the pages have everything that a plan reads. */
  private hasColumns({ base, others }: ColorPlan): boolean {
    return this.hasBase(base) && this.hasOthers(others) && this.pages.every((page) => (page.others !== null || others.length === 0) && (page.base !== null || base === null));
  }

  private hasBase(base: Uint32Array | null): boolean {
    // A view of the same memory can be another one each time.
    return base?.buffer === this.base?.buffer && base?.byteOffset === this.base?.byteOffset;
  }

  private hasOthers(others: readonly PaintColumn[]): boolean {
    return others.length === this.others.length && others.every(({ values }, index) => values === this.others[index]!.values);
  }

  private async paintColors(plan: ColorPlan, painting: GpuPainting, current: () => boolean): Promise<void> {
    const { base, masks, numbers, others, palettes } = plan;
    const rules = masks.map((kernel) => createRowRunner(kernel)!);
    const rows = new Uint32Array(rules.length === 0 ? 0 : Math.ceil(this.rowCount / 32));
    this.uploadBytes += palettes.byteLength + numbers.byteLength;
    const isNew = !this.hasColumns(plan);
    if (!this.hasOthers(others)) this.release('others');
    this.others = others;
    if (!this.hasBase(base)) this.release('base');
    this.base = base;
    this.isPainting = !isNew;
    try {
      // A first picture from a sample goes before all rows.
      await this.pause();
      if (!current()) return;
      const started = performance.now();
      this.pausedMs = 0;
      for (const page of this.pages) {
        const { capacity, columnStep, count, start } = page;
        if (others.length > 0 && page.others === null) {
          const buffer = this.createStorage('parallel color columns', columnStep * others.reduce((sum, { stored }) => sum + stored.bits, 0) / 8);
          for (const { range, stored, values } of others) {
            await this.writeColumn(buffer, page, values as ColumnValues, range, stored, current);
            if (current()) continue;
            buffer.destroy();
            return;
          }
          page.others = buffer;
        }
        if (base !== null && page.base === null) {
          const buffer = this.createStorage('parallel base colors', capacity * 4);
          for (let from = 0; from < count; from += UPLOAD_BYTES / 4) {
            this.write(buffer, base.subarray(start + from, start + Math.min(count, from + UPLOAD_BYTES / 4)), from * 4);
            await this.rest();
            if (current()) continue;
            buffer.destroy();
            return;
          }
          page.base = buffer;
        }
        for (const [index, rule] of rules.entries()) {
          rule.run(start, start + count, rows);
          const part = rows.subarray(start / 32, Math.ceil((start + count) / 32));
          painting.setMask(index, part);
          this.uploadBytes += part.byteLength;
          await this.rest();
          if (!current()) return;
        }
        painting.paint(page, this.colorBuffer(page, capacity));
        await this.rest();
        if (!current()) return;
      }
      if (!isNew) this.paintedMs = (performance.now() - started - this.pausedMs) / this.rowCount;
    } finally {
      if (current()) this.isPainting = false;
    }
  }

  private createWords(): Uint32Array {
    return createSharedArray(Uint32Array, PACK_WORDS, this.buffers.recordCount);
  }

  private release(name: 'base' | 'others'): void {
    if (name === 'base') this.base = null;
    else this.others = [];
    for (const page of this.pages) {
      page[name]?.destroy();
      page[name] = null;
    }
  }

  /** Writes the rows `from` to `to` of the column that the palette has colors for. The first one starts a word. */
  private writeColorValues(page: ParallelGpuPage, read: ReturnType<typeof createColumnReader>, { stored: { bits } }: ColorColumn, from: number, to: number): void {
    this.writeParts(this.colorBuffer(page, Math.ceil(page.capacity * bits / 32)), read(page.start + from, page.start + to).bytes, from * bits / 8);
  }

  private writeColors(page: ParallelGpuPage, from = 0, to = page.count): void {
    const count = to - from;
    const start = page.start + from;
    const scratch = () => this.words !== null && count <= COLOR_ROWS ? this.words : new Uint32Array(count + 32);
    const { colors, shift } = readLineColors(this.buffers, start, start + count, scratch)!;
    this.writeParts(this.colorBuffer(page, page.capacity), colors.subarray(start - shift, start - shift + count), from * 4);
  }

  private colorBuffer(page: ParallelGpuPage, words: number): GPUBuffer {
    const size = Math.max(16, words * 4);
    if (page.colors?.size === size) return page.colors;
    page.colors?.destroy();
    return page.colors = this.createStorage('parallel row colors', size);
  }

  private createStorage(label: string, size: number): GPUBuffer {
    return this.device.createBuffer({ label, size: Math.max(16, size), usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
  }

  private writeParts(buffer: GPUBuffer, data: Uint8Array | Uint32Array, offset: number): void {
    const step = UPLOAD_BYTES / data.BYTES_PER_ELEMENT;
    for (let from = 0; from < data.length; from += step) this.write(buffer, data.subarray(from, from + step), offset + from * data.BYTES_PER_ELEMENT);
  }

  write(buffer: GPUBuffer, data: Uint8Array | Uint32Array, offset = 0): void {
    this.uploadBytes += data.byteLength;
    if (!this.copiesShared || !isShared(data)) {
      try {
        this.device.queue.writeBuffer(buffer, offset, data as Uint8Array<ArrayBuffer>);
        return;
      } catch (error) {
        if (!isShared(data)) throw error;
        // Not every browser reads shared memory here.
        this.copiesShared = true;
      }
    }
    this.device.queue.writeBuffer(buffer, offset, data.slice() as Uint8Array<ArrayBuffer>);
  }

  /** A page for values row by row. */
  private createPage(start: number, count: number, capacity = count): ParallelGpuPage {
    const { axisCount } = this.buffers;
    return {
      base: null, capacity, colors: null, columnStep: 1, count, others: null, rowStep: axisCount, start,
      // Each column starts at a whole word.
      values: this.createStorage('parallel row values', ((capacity + 3) & ~3) * this.rowBits / 8),
    };
  }

  private clear(): void {
    for (const page of this.pages) {
      page.values.destroy();
      page.base?.destroy();
      page.colors?.destroy();
      page.others?.destroy();
    }
    this.base = null;
    this.others = [];
    this.pages.length = 0;
    this.palette?.destroy();
    this.palette = null;
    this.colorColumn = null;
    this.generation++;
    this.isStream ||= this.buffers.webgpuPackedData !== undefined;
    this.columns.clear();
    this.stale.clear();
    this.rowBits = 0;
    for (const axis of this.buffers.axisOrder) {
      const column = this.storeColumn(axis, this.rowBits);
      this.columns.set(axis, column);
      this.rowBits += column.bits;
    }
    this.clamped = false;
  }
}

/** The parts of the pages with some runs of rows. */
function cutPages(pages: readonly ParallelGpuPage[], runs: readonly { from: number; total: number }[]): PageRows[] {
  return pages.flatMap((page) => runs.flatMap(({ from, total }) => {
    const start = Math.max(0, from - page.start);
    const count = Math.min(page.count, total - page.start) - start;
    return count > 0 ? [{ count, page, start }] : [];
  }));
}

/** Writes rows as shares of their domains in 1/65534 steps. Returns whether a value lies outside of its domain. */
export function packValues(
  buffers: Pick<ParallelBuffers, 'axisCount' | 'axisOrder' | 'rawValuesByAxis'> & { readonly domainsByAxis: Readonly<Record<string, Range>> }, start: number, count: number, target: Uint16Array,
): boolean {
  let clamped = false;
  let scratch: Float64Array | undefined;
  for (let from = 0; from < count; from += PACK_ROWS) {
    const rows = Math.min(PACK_ROWS, count - from);
    for (let axis = 0; axis < buffers.axisCount; axis++) {
      const name = buffers.axisOrder[axis]!;
      const values: ColumnValues = buffers.rawValuesByAxis[name];
      const column = readLineValues(values, start + from, start + from + rows, () => (scratch ??= new Float64Array(PACK_ROWS)));
      const isClamped = packColumn(column.values, start + from - column.shift, rows, packedSteps(buffers.domainsByAxis[name]), target, from * buffers.axisCount + axis, buffers.axisCount);
      // Only hidden rows lie outside of a domain that covers the visible ones.
      clamped ||= isClamped && !partlyShownColumns.has(values as object);
    }
  }
  return clamped;
}

type ColumnValues = ParallelRawValuesByAxis[string] | undefined;

const NO_RANGE: Range = { max: 0, min: 0 };

const createColorReader = ({ range, stored, values }: ColorColumn, scratch: Uint32Array) => createColumnReader(values, range, stored, scratch);

const joinRanges = (left: Range, right: Range): Range => ({ max: Math.max(left.max, right.max), min: Math.min(left.min, right.min) });

const isSameRange = (left: Range, right: Range) => left.max === right.max && left.min === right.min;

function packedSteps({ max, min }: Range = { max: 0, min: 0 }): { offset: number; origin: number; scale: number } {
  // The only value of a constant axis lies in the middle.
  return max > min ? { offset: 0.5, origin: min, scale: PARALLEL_DENSITY_VALUE_STEPS / (max - min) }
    : { offset: PARALLEL_DENSITY_VALUE_STEPS / 2, origin: min, scale: 0 };
}

/** Compact columns are stored as they are, others in steps along their range. */
export function createStoredColumn(values: unknown, { max, min }: Range, before = 0): StoredColumn {
  if (values instanceof Uint16Array) return { before, bits: 16, exact: true, first: 0, step: 1 };
  if (values instanceof Uint8Array || values instanceof Uint8ClampedArray) return { before, bits: 8, exact: true, first: 0, step: 1 };
  return { before, bits: 16, exact: false, first: min, step: max > min ? (max - min) / PARALLEL_DENSITY_VALUE_STEPS : 0 };
}

/** Reads the rows `from` to `to` as they are stored, in whole words and if possible without a copy. */
function createColumnReader(
  source: ColumnValues, range: Range, { bits, exact }: StoredColumn, scratch: Uint32Array,
): (from: number, to: number) => { bytes: Uint8Array; clamped: boolean } {
  const target = new Uint8Array(scratch.buffer);
  if (!exact) {
    const pack = createColumnPacker(source, range);
    return (from, to) => ({ clamped: pack(from, to, scratch), bytes: target.subarray(0, Math.ceil((to - from) / 2) * 4) });
  }
  const { buffer, byteLength, byteOffset } = source as Uint8Array | Uint16Array;
  const values = new Uint8Array(buffer, byteOffset, byteLength);
  return (from, to) => {
    const bytes = values.subarray(from * bits / 8, to * bits / 8);
    if (bytes.length % 4 === 0) return { bytes, clamped: false };
    target.set(bytes);
    return { bytes: target.subarray(0, (bytes.length + 3) & ~3), clamped: false };
  };
}

/** Writes the rows `from` to `to` of one column like `packValues`, one after the other. */
export function createColumnPacker(values: ColumnValues, range: Range): (from: number, to: number, words: Uint32Array) => boolean {
  const steps = packedSteps(range);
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
