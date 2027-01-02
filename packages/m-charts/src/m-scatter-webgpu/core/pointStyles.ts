import type { FastScatterClientViewEvaluation, FastScatterPointColumns } from '../../m-scatter/core/index.js';
import type { RowStyle } from '../../client-data-view/core/rowStyles.js';
import { getPaintedRows, getStylePaints } from '../../client-data-view/core/styles.js';
import {
  COLOR_COLUMNS, createColorPacker, createFormPacker, DEFAULT_FORM, FORM_COLUMNS, DEFAULT_POINT_SIZE, getColorKeys, getColorStyle, getCommonColor, getCommonForm, getFormKeys,
  getFormSize, getFormStyle, getLargestSize, hasColumn, hasOwnColors, hasOwnForms, hasPainting, isPackedColor, isSameColor, packForm,
} from '../../m-scatter/core/pointStyles.js';
import {
  copyBytes, describeColumn, findPaintColumn, getValueBytes, MAX_KEPT_BYTES, type ColumnLayer, type PaintColumn,
} from '../../m-scatter/core/paintJob.js';
import { sampleMarks, sampleRows, type MarkSample } from '../../m-scatter/core/markSample.js';
import { RampValues, writeInBlocks } from '../../m-scatter/core/rampValues.js';
import { findLargestSize, planColors, planForms, type StylePlan } from '../../m-scatter/core/stylePlan.js';
import { createPauses } from '../../plot-engine/core/pauses.js';
import { createRowPainter } from '../../plot-engine/core/rowKernels.js';
import { runInSlices } from '../../plot-engine/core/rowWork.js';
import { iterateWithAbort } from '../../plot-engine/core/streamSource.js';
import { waitForGpuWork } from '../../plot-engine-webgpu/core/gpuWork.js';
import { createLargeBuffer, GpuMemoryError, paceUploads } from '../../plot-engine-webgpu/core/upload.js';
import { FAST_SCATTER_WEBGPU_STYLE_COMPOSE_SHADER } from './shaders.js';
import { PART_ROWS, paintStyles, type PassingColumn } from './stylePainter.js';
import type { FastScatterWebgpuPackedStyles } from './types.js';

/** 1 MB. Chromium takes three times as long for all rows with larger parts. */
const CHUNK_ROWS = 262_144;
const WORKGROUP_ROWS = 256;
/** Largest size of the looks that follow from the number of a row. */
const MAX_INDEXED_SIZE = 5;
/** The average of `IS_INDEXED` in the shader. */
const INDEXED_SAMPLE: MarkSample = { opacity: 0.57, size: 3.5, squaredSize: 13.25 };

/** How shaders read a style, see `RenderUniforms.style`. */
const HAS_COLORS = 1;
const HAS_FORMS = 2;
const IS_COMPACT = 4;
const IS_INDEXED = 8;
/** The words of a row follow from a code or a number of the row. */
const HAS_COLOR_CODES = 16;
const HAS_COLOR_RAMP = 32;
const HAS_FORM_CODES = 64;
const HAS_FORM_RAMP = 128;

type Words = Uint32Array<ArrayBuffer>;
type Fill = (target: Words, start: number, count: number) => void;
type StyleLookup = Extract<RowStyle, { op: 'codes' | 'ramp' }>;

/** Where the colors or the forms of the rows come from. */
interface Source {
  keys: readonly unknown[];
  /** Belongs to the buffer when the shader looks the styles up. */
  readonly lookup?: { readonly numbers?: RampValues; readonly style: StyleLookup };
}

export interface AppendedPointStyles {
  readonly capacity: number;
  readonly columns: FastScatterPointColumns;
  /** Largest size in `packed`. */
  readonly maxPointSize?: number;
  /** Styles of the new rows in 4 bytes each. */
  readonly packed?: Uint32Array;
  readonly start: number;
}

const readCompact = (word: number) => ({ opacity: ((word >>> 16) & 0xf) / 15, size: (word >>> 29) + 1 });

/**
 * Colors, sizes, shapes and rotations of the points on the GPU. A row takes 4
 * bytes with own colors and 4 bytes with own forms. Rows that all look the same
 * take none. Packed styles of 4 bytes stay as they are.
 */
export class ScatterPointStyles {
  /** The color of all rows without `colors`. */
  private color: readonly number[] = [1, 1, 1, 1];
  colors: GPUBuffer | null = null;
  /** The form of all rows without `forms`. */
  form = DEFAULT_FORM;
  forms: GPUBuffer | null = null;
  maxPointSize = DEFAULT_POINT_SIZE;
  /** Bytes that went to the GPU for these styles, without what they took over. */
  uploadBytes = 0;
  /** The styles before these, whose buffers these use as well. */
  private base: ScatterPointStyles | null = null;
  /** The columns that the words follow from. */
  private columns: PaintColumn<GPUBuffer>[] = [];
  private flags = 0;
  private floats?: ReadonlyMap<unknown, GPUBuffer>;
  hasOwnColor = false;
  /** What the marks look like on average, unless columns tell. */
  private sample: MarkSample | null = null;
  private isGrowing = false;
  private maxKeptBytes = MAX_KEPT_BYTES;
  private rowCount = 0;
  private sources: { colors?: Source; forms?: Source } = {};

  private constructor(private readonly device: GPUDevice, private capacity: number) {}

  /** Whether all rows have the same color, so that their order does not change the image. */
  get hasOneColor(): boolean {
    return this.colors === null && (this.flags & IS_INDEXED) === 0;
  }

  /** Names the same values in other arrays. */
  renameValues(find: <V>(values: V) => V): void {
    for (const source of Object.values(this.sources)) source.keys = source.keys.map(find);
  }

  /** What the marks of these columns look like on average. */
  getSample(columns: FastScatterPointColumns): MarkSample {
    return this.sample ?? sampleMarks(columns, this.maxPointSize);
  }

  /** Size of a point without an own size. */
  get usualPointSize(): number {
    return this.forms === null ? this.maxPointSize : DEFAULT_POINT_SIZE;
  }

  /**
   * `isIndexed` gives rows without own styles a look that follows from their
   * number. What is on the GPU for `base` is used again. Call `takeOver` then.
   * `floats` has the columns that are on the GPU as they are. With `isGrowing` each row gets its words, as tables of
   * colors and numbers cannot take more rows. With less `maxKeptBytes` for the columns of rules,
   * the next change of a rule takes longer.
   */
  static async fromColumns(
    device: GPUDevice, columns: FastScatterPointColumns, capacity: number,
    { base = null, floats, isGrowing = false, isIndexed = false, maxKeptBytes = MAX_KEPT_BYTES }: {
      base?: ScatterPointStyles | null; floats?: ReadonlyMap<unknown, GPUBuffer>; isGrowing?: boolean; isIndexed?: boolean; maxKeptBytes?: number;
    } = {},
  ): Promise<ScatterPointStyles> {
    const styles = new ScatterPointStyles(device, capacity);
    styles.base = base;
    styles.floats = floats;
    styles.rowCount = columns.x.length;
    styles.isGrowing = isGrowing;
    styles.maxKeptBytes = maxKeptBytes;
    const hasForms = hasOwnForms(columns);
    if (isIndexed && !hasForms && !hasOwnColors(columns)) {
      styles.flags = IS_INDEXED;
      styles.maxPointSize = MAX_INDEXED_SIZE;
      styles.sample = INDEXED_SAMPLE;
      return styles;
    }
    try {
      await styles.setColors(columns);
      if (hasForms) await styles.setForms(columns);
      if (floats === undefined) {
        // The styles of the source stay as they are.
        styles.dropColumns();
      }
      return styles;
    } catch (error) {
      styles.destroy();
      if (maxKeptBytes === 0 || !(error instanceof GpuMemoryError)) throw error;
      base?.dropColumns();
      await waitForGpuWork(device.queue);
      return ScatterPointStyles.fromColumns(device, columns, capacity, { base, floats, isGrowing, isIndexed, maxKeptBytes: 0 });
    }
  }

  private async setColors(columns: FastScatterPointColumns): Promise<void> {
    const keys = getColorKeys(columns);
    this.hasOwnColor = hasColumn(columns, 'color');
    const style = getColorStyle(columns);
    const common = findCommonColor(columns, style);
    if (common !== null) {
      this.color = common;
      return;
    }
    if (style === null || style.op === 'constant' || this.isGrowing) {
      this.flags |= HAS_COLORS;
      const count = columns.x.length;
      const plan = isPackedColor(columns) ? null : planColors(columns);
      this.colors = this.getSharedBuffer('colors', keys, plan) ?? await this.paint('colors', plan, count) ??
        await this.createWords('colors', count, createColorPacker(columns));
      this.sources.colors = { keys };
    } else {
      this.flags |= style.op === 'codes' ? HAS_COLOR_CODES : HAS_COLOR_RAMP;
      this.colors = await this.createLookup('colors', style, keys);
    }
  }

  private async setForms(columns: FastScatterPointColumns): Promise<void> {
    const keys = getFormKeys(columns);
    const style = getFormStyle(columns);
    if (style === null || style.op === 'constant' || this.isGrowing) {
      const common = findCommonForm(columns, style);
      if (common !== null) {
        this.form = common.form;
        this.maxPointSize = common.size;
        return;
      }
      this.flags |= HAS_FORMS;
      const count = columns.x.length;
      const plan = planForms(columns);
      const shared = this.getSharedBuffer('forms', keys, plan);
      if (shared !== null) this.maxPointSize = this.base!.maxPointSize;
      else {
        this.forms = await this.paint('forms', plan, count);
        if (this.forms !== null) this.maxPointSize = (await runInSlices(findLargestSize(plan!, count), () => true))!;
        else {
          this.maxPointSize = 0;
          const pack = createFormPacker(columns);
          this.forms = await this.createWords('forms', count, (words, start, rows) => {
            this.maxPointSize = Math.max(this.maxPointSize, pack(words, start, rows));
          });
        }
      }
      this.forms ??= shared;
      this.sources.forms = { keys };
    } else {
      this.flags |= style.op === 'codes' ? HAS_FORM_CODES : HAS_FORM_RAMP;
      this.maxPointSize = getLargestSize(style);
      this.forms = await this.createLookup('forms', style, keys);
    }
  }

  /** Null when only the page can work the words out. */
  private async paint(name: 'colors' | 'forms', plan: StylePlan | null, count: number): Promise<GPUBuffer | null> {
    const painted = plan && await paintStyles(this.device, plan, count, () => this.createCheckedBuffer(name), (layer) => this.getColumn(layer));
    this.uploadBytes += painted?.uploadBytes ?? 0;
    return painted?.buffer ?? null;
  }

  /** A column of a rule, which is on the GPU already unless its values are new. */
  private async getColumn(layer: ColumnLayer): Promise<PaintColumn<GPUBuffer>> {
    const known = findPaintColumn([...this.columns, ...this.base?.columns ?? []], layer);
    if (known !== undefined) {
      if (!this.columns.includes(known)) this.columns.push(known);
      return known;
    }
    const shared = this.floats?.get(layer.values);
    if (shared !== undefined) return { buffer: shared, values: layer.values };
    const { numbers, values, wordCount, write } = describeColumn(layer, this.rowCount);
    const keptBytes = this.columns.reduce((bytes, { buffer }) => bytes + buffer.size, 0);
    // It would not stay anyway, see `takeOver`.
    if (keptBytes + wordCount * 4 > this.maxKeptBytes) {
      const perWord = 4 / getValueBytes({ numbers, values });
      const buffer = this.createBuffer('passing-style-column', false, Math.min(PART_ROWS / perWord, wordCount) * 4);
      const passing: PassingColumn = {
        buffer, numbers, values, write: (start, count) => this.fillBuffer(buffer, write, { count: Math.ceil(count / perWord), start: start / perWord }),
      };
      return passing;
    }
    const column = { buffer: await this.createWords('style-column', wordCount, write, { size: wordCount * 4 }), numbers, values };
    this.columns.push(column);
    return column;
  }

  /** The buffer of `base` with the same words. */
  private getSharedBuffer(name: 'colors' | 'forms', keys: readonly unknown[], plan: StylePlan | null): GPUBuffer | null {
    const { base } = this;
    const source = base?.sources[name];
    if (source === undefined || source.lookup !== undefined || !source.keys.every((key, index) => key === keys[index])) return null;
    for (const layer of plan?.layers ?? []) {
      const column = layer.op === 'constant' ? undefined : findPaintColumn(base!.columns, layer);
      if (column !== undefined && !this.columns.includes(column)) this.columns.push(column);
    }
    return base![name];
  }

  /** A buffer with the values of all rows. With another palette or scale it stays. */
  private async createLookup(name: 'colors' | 'forms', style: StyleLookup, keys: readonly unknown[]): Promise<GPUBuffer> {
    const known = this.base?.sources[name]?.lookup;
    if (known?.style.values === style.values && known.style.op === style.op &&
      (style.op === 'codes' ? (known.style as typeof style).palette.length === style.palette.length : known.numbers!.isPreciseFor(style.ramp))) {
      this.sources[name] = { keys, lookup: { numbers: known.numbers, style } };
      return this.base![name]!;
    }
    const numbers = style.op === 'ramp' ? new RampValues(style.values, style.ramp) : undefined;
    this.sources[name] = { keys, lookup: { numbers, style } };
    const count = style.values.length;
    if (style.op === 'ramp') {
      const column = this.floats?.get(style.values);
      if (column === undefined) {
        return this.createWords(name, count, writeInBlocks(count, (words, start, rows) => { numbers!.write(words, start, rows); }));
      }
      const buffer = await this.createCheckedBuffer(name);
      const encoder = this.device.createCommandEncoder({ label: 'm-scatter-webgpu/copy-column' });
      encoder.copyBufferToBuffer(column, 0, buffer, 0, count * 4);
      this.device.queue.submit([encoder.finish()]);
      return buffer;
    }
    const codes = style.values;
    const perWord = 4 / codes.BYTES_PER_ELEMENT;
    return this.createWords(name, Math.ceil(count / perWord), (words, start, length) => {
      copyBytes(codes.subarray(start * perWord, (start + length) * perWord), words);
    }, { header: createPaletteHeader(style) });
  }

  /** Takes the shared buffers from the styles before these, whose other buffers can be destroyed then. */
  takeOver(): void {
    const { base } = this;
    this.base = null;
    let keptBytes = 0;
    const kept = this.columns.filter(({ buffer }) => (keptBytes += buffer.size) <= this.maxKeptBytes);
    for (const column of this.columns) if (!kept.includes(column) && !base?.columns.includes(column)) column.buffer.destroy();
    this.columns = kept;
    if (base === null) return;
    base.columns = base.columns.filter((column) => !kept.includes(column));
    for (const name of ['colors', 'forms'] as const) {
      const buffer = this[name];
      if (buffer === null || base[name] !== buffer) continue;
      base[name] = null;
      const style = this.sources[name]?.lookup?.style;
      if (style?.op !== 'codes') continue;
      const header = createPaletteHeader(style);
      this.device.queue.writeBuffer(buffer, 0, header);
      this.uploadBytes += header.byteLength;
    }
  }

  static async fromPacked(
    device: GPUDevice, packed: FastScatterWebgpuPackedStyles, pointCount: number, capacity: number, signal?: AbortSignal,
  ): Promise<ScatterPointStyles> {
    const styles = new ScatterPointStyles(device, capacity);
    styles.maxPointSize = Math.max(0, packed.maxPointSize);
    const stride = packed.styleStrideBytes ?? ('data' in packed
      ? packed.data.length === pointCount * 3 ? 12 : packed.data.length === pointCount * 2 ? 8 : 4
      : 4);
    const wordsPerPoint = stride / 4;
    if ('data' in packed && packed.data.length !== pointCount * wordsPerPoint) {
      throw new Error(`Packed WebGPU styles contain ${packed.data.length} words; expected ${pointCount * wordsPerPoint}.`);
    }
    if ('pointCount' in packed && packed.pointCount !== pointCount) {
      throw new Error(`Streamed WebGPU styles contain ${packed.pointCount} points; expected ${pointCount}.`);
    }
    const isCompact = stride === 4;
    styles.flags = HAS_COLORS | (isCompact ? IS_COMPACT : HAS_FORMS);
    styles.hasOwnColor = true;
    styles.colors = styles.createBuffer('colors', true);
    const colors: Words = new Uint32Array(styles.colors.getMappedRange());
    let forms: Words | null = null;
    if (!isCompact) {
      styles.forms = styles.createBuffer('forms', true);
      forms = new Uint32Array(styles.forms.getMappedRange());
    }
    const pause = createPauses();
    const write = async (data: Uint32Array, start: number) => {
      const count = data.length / wordsPerPoint;
      if (forms === null) {
        colors.set(data, start);
        return;
      }
      for (let row = 0; row < count; row += CHUNK_ROWS) {
        const rows = Math.min(CHUNK_ROWS, count - row);
        unpackWords(
          data.subarray(row * wordsPerPoint, (row + rows) * wordsPerPoint), wordsPerPoint,
          colors.subarray(start + row, start + row + rows), forms.subarray(start + row, start + row + rows),
        );
        await pause();
      }
    };
    try {
      if ('data' in packed) {
        await write(packed.data, 0);
      } else {
        let nextPoint = 0;
        for await (const page of iterateWithAbort(packed.createPages(), signal)) {
          if (page.startPoint !== nextPoint || page.data.length % wordsPerPoint !== 0) {
            throw new Error(`Streamed WebGPU style page starts at ${page.startPoint}; expected ${nextPoint}.`);
          }
          nextPoint += page.data.length / wordsPerPoint;
          if (nextPoint > pointCount) throw new Error('Streamed WebGPU style pages exceed the plot point count.');
          await write(page.data, page.startPoint);
          await pause();
        }
        if (nextPoint !== pointCount) {
          throw new Error(`Streamed WebGPU styles ended after ${nextPoint} points; expected ${pointCount}.`);
        }
      }
    } catch (error) {
      styles.destroy();
      throw error;
    }
    styles.sample = sampleRows(pointCount, (row) => forms === null ? readCompact(colors[row]!) : { opacity: (colors[row]! >>> 24) / 255, size: getFormSize(forms[row]!) });
    styles.colors.unmap();
    styles.forms?.unmap();
    return styles;
  }

  /** The styles that a client view computes over a source whose styles are only on the GPU. */
  static async compose(
    source: ScatterPointStyles, { metrics, renderColumns, styles: computed }: FastScatterClientViewEvaluation,
  ): Promise<ScatterPointStyles> {
    const { capacity, device } = source;
    const count = metrics.rowCount;
    const styles = new ScatterPointStyles(device, capacity);
    styles.flags = HAS_COLORS | HAS_FORMS;
    styles.hasOwnColor = true;
    let maxPointSize = 0;
    const masks = await styles.createWords('style-masks', count, createMaskWriter(computed, count));
    styles.colors = await styles.createWords('colors', count, createColorPacker(renderColumns));
    const packForms = createFormPacker(renderColumns);
    styles.forms = await styles.createWords('forms', count, (words, start, rows) => {
      maxPointSize = Math.max(maxPointSize, packForms(words, start, rows));
    });
    const [before, after] = [source.getSample(renderColumns), sampleMarks(renderColumns, maxPointSize)];
    styles.sample = { ...(computed.size === undefined ? before : after), opacity: (computed.opacity === undefined ? before : after).opacity };
    styles.maxPointSize = computed.size === undefined ? source.maxPointSize : Math.max(source.maxPointSize, maxPointSize);
    source.encodeComposition(styles, masks, count);
    masks.destroy();
    return styles;
  }

  get byteLength(): number {
    return this.columns.reduce((bytes, { buffer }) => bytes + buffer.size, (this.colors?.size ?? 0) + (this.forms?.size ?? 0));
  }

  get mode(): 'columns' | 'constant' | 'indexed' {
    return this.flags & IS_INDEXED ? 'indexed' : this.colors === null && this.forms === null ? 'constant' : 'columns';
  }

  /** For `colorRamp` and `sizeRamp` in `RenderUniforms`. */
  writeRamps(floats: Float32Array, words: Uint32Array, at: number): void {
    for (const [index, name] of (['colors', 'forms'] as const).entries()) {
      const lookup = this.sources[name]?.lookup;
      if (lookup?.style.op !== 'ramp') continue;
      const { base, ramp, ramp: { to } } = lookup.style;
      const first = at + index * 12;
      floats.set(lookup.numbers!.getPlace(ramp), first);
      if ('colors' in to) words.set(to.colors, first + 4);
      else floats.set([...to.numbers, to.min, Math.min(to.max, 3e38)], first + 4);
      words[first + 8] = base;
    }
  }

  /** For `RenderUniforms.style`. */
  get uniform(): readonly [flags: number, form: number] {
    return [this.flags, this.form];
  }

  /** What the colors of the points are multiplied with, from 0 to 1. */
  getTint(defaultColor: readonly number[]): readonly number[] {
    return this.color.map((value, index) => this.hasOwnColor ? value : value * defaultColor[index]! / 255);
  }

  /** Copies the first rows to larger buffers. Returns the old ones, to destroy them after the copy was submitted. */
  grow(encoder: GPUCommandEncoder, capacity: number, count: number): GPUBuffer[] {
    this.capacity = capacity;
    const replace = (buffer: GPUBuffer | null, label: 'colors' | 'forms') => {
      if (buffer === null) return null;
      const next = this.createBuffer(label);
      encoder.copyBufferToBuffer(buffer, 0, next, 0, count * 4);
      return next;
    };
    const old = [this.colors, this.forms].filter((buffer) => buffer !== null);
    this.colors = replace(this.colors, 'colors');
    this.forms = replace(this.forms, 'forms');
    return old;
  }

  /** Writes the rows from `start` on. Returns the uploaded bytes, and whether there are new buffers. */
  append({ capacity, columns, maxPointSize, packed, start }: AppendedPointStyles): { bytes: number; isRebound: boolean } {
    const end = columns.x.length;
    const count = end - start;
    this.capacity = Math.max(this.capacity, capacity);
    if (this.flags & IS_INDEXED) return { bytes: 0, isRebound: false };
    if (packed !== undefined) {
      if (packed.length !== count) {
        throw new Error(`Streamed scatter append supplied ${packed.length} packed styles for ${count} points.`);
      }
      return this.appendPacked(packed, start, maxPointSize);
    }
    if (this.flags & IS_COMPACT) return this.appendPacked(packCompact(columns, start, count), start);
    // They lack the new rows.
    this.dropColumns();
    let bytes = 0;
    let isRebound = false;
    if (hasOwnColors(columns)) {
      const isNew = this.colors === null;
      const hasOwnColor = hasColumn(columns, 'color');
      const common = isNew ? findCommonColor(columns, getColorStyle(columns), hasOwnColor === this.hasOwnColor ? start : 0) : null;
      if (common === null || !isSameColor(common, this.color) || hasOwnColor !== this.hasOwnColor) {
        this.colors ??= this.createBuffer('colors');
        this.color = [1, 1, 1, 1];
        this.flags |= HAS_COLORS;
        this.hasOwnColor = hasOwnColor;
        isRebound ||= isNew;
        bytes += this.writeWords(this.colors, isNew ? 0 : start, end, createColorPacker(columns));
      }
    }
    if (hasOwnForms(columns)) {
      const isCommon = this.forms === null && findCommonForm(columns, getFormStyle(columns), start)?.form === this.form;
      if (!isCommon) {
        const isNew = this.forms === null;
        this.forms ??= this.createBuffer('forms');
        this.flags |= HAS_FORMS;
        isRebound ||= isNew;
        const pack = createFormPacker(columns);
        bytes += this.writeWords(this.forms, isNew ? 0 : start, end, (words, row, rows) => {
          this.maxPointSize = Math.max(this.maxPointSize, pack(words, row, rows));
        });
      }
    }
    return { bytes, isRebound };
  }

  private dropColumns(): void {
    for (const { buffer } of this.columns) buffer.destroy();
    this.columns = [];
  }

  destroy(): void {
    if (this.colors !== this.base?.colors) this.colors?.destroy();
    if (this.forms !== this.base?.forms) this.forms?.destroy();
    for (const column of this.columns) if (!this.base?.columns.includes(column)) column.buffer.destroy();
  }

  private appendPacked(packed: Uint32Array, start: number, maxPointSize?: number): { bytes: number; isRebound: boolean } {
    this.sample = sampleRows(packed.length, (row) => readCompact(packed[row]!));
    if (maxPointSize === undefined) {
      for (const word of packed) this.maxPointSize = Math.max(this.maxPointSize, (word >>> 29) + 1);
    } else {
      this.maxPointSize = Math.max(this.maxPointSize, maxPointSize);
    }
    if (this.flags & IS_COMPACT) {
      return { bytes: this.writeWords(this.colors!, start, start + packed.length, (words, row, rows) => {
        words.set(packed.subarray(row - start, row - start + rows));
      }), isRebound: false };
    }
    const isRebound = this.colors === null || this.forms === null;
    let bytes = 0;
    if (this.colors === null) {
      this.colors = this.createBuffer('colors');
      bytes += this.writeWords(this.colors, 0, start, (words) => { words.fill(0xff00_0000); });
    }
    if (this.forms === null) {
      this.forms = this.createBuffer('forms');
      bytes += this.writeWords(this.forms, 0, start, (words) => { words.fill(this.form); });
    }
    this.flags = HAS_COLORS | HAS_FORMS;
    this.hasOwnColor = true;
    bytes += this.writeWords(this.colors, start, start + packed.length, (words, row, rows) => {
      for (let index = 0; index < rows; index += 1) words[index] = unpackCompactColor(packed[row - start + index]!);
    });
    bytes += this.writeWords(this.forms, start, start + packed.length, (words, row, rows) => {
      for (let index = 0; index < rows; index += 1) words[index] = unpackCompactForm(packed[row - start + index]!);
    });
    return { bytes, isRebound };
  }

  private createBuffer(label: string, mappedAtCreation = false, size?: number): GPUBuffer {
    return this.device.createBuffer({ ...this.describeBuffer(label, size), mappedAtCreation });
  }

  private createCheckedBuffer(label: string, size?: number): Promise<GPUBuffer> {
    return createLargeBuffer(this.device, this.describeBuffer(label, size));
  }

  /** Every row has four bytes, unless there is another size. */
  private describeBuffer(label: string, size = Math.max(4, this.capacity * 4)): GPUBufferDescriptor {
    const { maxBufferSize, maxStorageBufferBindingSize } = this.device.limits;
    if (size > Math.min(maxBufferSize, maxStorageBufferBindingSize)) {
      throw new Error(`Styles of ${this.capacity} points require ${size} bytes, exceeding the limits of this device.`);
    }
    return { label: `m-scatter-webgpu/${label}`, size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE };
  }

  /** Fills a new buffer in parts, so that the page can work in between. */
  private async createWords(
    label: string, count: number, fill: Fill, { header, size }: { readonly header?: Words; readonly size?: number } = {},
  ): Promise<GPUBuffer> {
    const first = header?.length ?? 0;
    const buffer = await this.createCheckedBuffer(label, header ? (first + count) * 4 : size);
    try {
      if (header !== undefined) this.device.queue.writeBuffer(buffer, 0, header);
      await this.fillBuffer(buffer, fill, { count, first });
    } catch (error) {
      buffer.destroy();
      throw error;
    }
    this.uploadBytes += buffer.size;
    return buffer;
  }

  /** Writes `count` words from `start` on. The first one goes to the place `first` of the buffer. */
  private async fillBuffer(
    buffer: GPUBuffer, fill: Fill, { count, first = 0, start = 0 }: { readonly count: number; readonly first?: number; readonly start?: number },
  ): Promise<void> {
    const { queue } = this.device;
    const words: Words = new Uint32Array(Math.min(CHUNK_ROWS, count));
    const pause = createPauses();
    for (let at = 0; at < count; at += CHUNK_ROWS) {
      const part = words.subarray(0, count - at);
      fill(part, start + at, part.length);
      queue.writeBuffer(buffer, (first + at) * 4, part);
      await paceUploads(queue, part.byteLength);
      await pause();
    }
  }

  private writeWords(buffer: GPUBuffer, start: number, end: number, fill: Fill): number {
    const words: Words = new Uint32Array(Math.min(CHUNK_ROWS, Math.max(0, end - start)));
    for (let row = start; row < end; row += words.length) {
      const rows = Math.min(words.length, end - row);
      const part = rows === words.length ? words : words.subarray(0, rows);
      fill(part, row, rows);
      this.device.queue.writeBuffer(buffer, row * 4, part);
    }
    return Math.max(0, end - start) * 4;
  }

  private encodeComposition(target: ScatterPointStyles, masks: GPUBuffer, count: number): void {
    const { device } = this;
    const pipeline = device.createComputePipeline({
      compute: {
        entryPoint: 'composeStyle',
        module: device.createShaderModule({ code: FAST_SCATTER_WEBGPU_STYLE_COMPOSE_SHADER, label: 'm-scatter-webgpu/style-compose' }),
      },
      label: 'm-scatter-webgpu/style-compose', layout: 'auto',
    });
    const uniforms = device.createBuffer({ mappedAtCreation: true, size: 16, usage: GPUBufferUsage.UNIFORM });
    new Uint32Array(uniforms.getMappedRange()).set(this.uniform);
    uniforms.unmap();
    // Missing columns are not read, but every binding needs a buffer.
    const empty = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE });
    const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/style-compose' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    const maxRows = device.limits.maxComputeWorkgroupsPerDimension * WORKGROUP_ROWS;
    for (let start = 0; start < count; start += maxRows) {
      const rows = Math.min(maxRows, count - start);
      const part = (buffer: GPUBuffer | null) => buffer === null ? { buffer: empty } : { buffer, offset: start * 4, size: rows * 4 };
      pass.setBindGroup(0, device.createBindGroup({
        entries: [{ buffer: uniforms }, part(this.colors), part(this.forms), part(masks), part(target.colors), part(target.forms)]
          .map((resource, binding) => ({ binding, resource })),
        layout: pipeline.getBindGroupLayout(0),
      }));
      pass.dispatchWorkgroups(Math.ceil(rows / WORKGROUP_ROWS));
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    uniforms.destroy();
    empty.destroy();
  }
}

/** Where the codes start, whether they have 16 bits, and the word for each of them. */
function createPaletteHeader({ palette, values }: Extract<RowStyle, { op: 'codes' }>): Words {
  const header = new Uint32Array(palette.length + 2);
  header.set([header.length, Number(values instanceof Uint16Array)]);
  header.set(palette, 2);
  return header;
}

/** The color of all rows from `start` on, or null. Reads no column that a client view has not written yet. */
function findCommonColor(columns: FastScatterPointColumns, style: RowStyle | null, start = 0): readonly number[] | null {
  return style?.op === 'constant' ? unpackColor(style.value) : style !== null || hasPainting(columns, COLOR_COLUMNS) ? null : getCommonColor(columns, start);
}

function findCommonForm(columns: FastScatterPointColumns, style: RowStyle | null, start = 0): { readonly form: number; readonly size: number } | null {
  return style?.op === 'constant' ? { form: style.value, size: getLargestSize(style) }
    : style !== null || hasPainting(columns, FORM_COLUMNS) ? null : getCommonForm(columns, start);
}

function unpackColor(word: number): readonly number[] {
  return [0, 8, 16, 24].map((shift) => (word >>> shift & 255) / 255);
}

/** One bit per style that a client view sets. Rules set the ones of hidden rows too, as the styles stay when only a filter changes. */
function createMaskWriter(styles: FastScatterClientViewEvaluation['styles'], rowCount: number): Fill {
  const part = new Uint32Array(CHUNK_ROWS);
  const writers = (['color', 'opacity', 'shape', 'rotation', 'size'] as const).flatMap((name, index): Fill[] => {
    const style = styles[name];
    if (style === undefined) return [];
    const value = 1 << index;
    const paints = getStylePaints(style)?.map((paint) => ({ op: 'constant', rows: getPaintedRows(paint), value }) as const);
    const painter = paints && createRowPainter({ base: 0, paints });
    return [painter ? writeInBlocks(rowCount, (block, from, rows) => { painter.paint(from, from + rows, block, 0); }) : (words, start, count) => {
      for (let row = 0; row < count; row += 1) words[row] = style.assigned[start + row] === 0 ? 0 : value;
    }];
  });
  return (words, start, count) => {
    words.fill(0);
    for (const write of writers) {
      write(part, start, count);
      for (let row = 0; row < count; row += 1) words[row]! |= part[row]!;
    }
  };
}

/** Styles of 8 and 12 bytes: the color, then opacity, shape and rotation, then the size. */
function unpackWords(source: Uint32Array, wordsPerPoint: number, colors: Words, forms: Words): void {
  const floats = wordsPerPoint === 3 ? new Float32Array(source.buffer, source.byteOffset, source.length) : null;
  const bytes = new Uint8Array(colors.buffer, colors.byteOffset, colors.length * 4);
  for (let index = 0; index < colors.length; index += 1) {
    const offset = index * wordsPerPoint;
    const meta = source[offset + 1]!;
    colors[index] = source[offset]!;
    bytes[index * 4 + 3] = Math.round(bytes[index * 4 + 3]! * (meta & 0xff) / 255);
    const shape = (meta >>> 8) & 7;
    forms[index] = floats === null
      ? packForm(shape, readTurn((meta >>> 11) & 0x3ff, 1_023), (meta >>> 21) / 4)
      : packForm(shape, readTurn(meta >>> 16, 65_535), floats[offset + 2]!);
  }
}

/** Codes run from -π to π. The one next to the middle stands for upright marks. */
function readTurn(code: number, maxCode: number): number {
  return code === (maxCode + 1) / 2 ? 0 : (code / maxCode) * Math.PI * 2 - Math.PI;
}

/** The 4 byte style of `packedStyles`: RGB565, 4 bits of opacity, 3 of shape, 6 of rotation and 3 of size. */
function packCompact(columns: FastScatterPointColumns, start: number, count: number): Uint32Array {
  const words = new Uint32Array(count);
  const packColors = createColorPacker(columns);
  const colors = new Uint8Array(count * 4);
  packColors(new Uint32Array(colors.buffer), start, count);
  const rotation = columns.rotation ?? columns.rotationRadians;
  for (let index = 0; index < count; index += 1) {
    const [red, green, blue, alpha] = colors.subarray(index * 4, index * 4 + 4) as unknown as [number, number, number, number];
    const turn = (rotation?.[start + index] ?? 0) / (Math.PI * 2) + 0.5;
    const size = Math.min(8, Math.max(1, Math.round(columns.size?.[start + index] ?? DEFAULT_POINT_SIZE)));
    words[index] = (Math.round(red / 255 * 31) | (Math.round(green / 255 * 63) << 5) | (Math.round(blue / 255 * 31) << 11) |
      (Math.round(alpha / 255 * 15) << 16) | (((columns.shape?.[start + index] ?? 0) & 7) << 20) |
      (Math.round((turn - Math.floor(turn)) * 63) << 23) | ((size - 1) << 29)) >>> 0;
  }
  return words;
}

function unpackCompactColor(word: number): number {
  return (Math.round((word & 31) / 31 * 255) | (Math.round(((word >>> 5) & 63) / 63 * 255) << 8) |
    (Math.round(((word >>> 11) & 31) / 31 * 255) << 16) | (Math.round(((word >>> 16) & 15) / 15 * 255) << 24)) >>> 0;
}

function unpackCompactForm(word: number): number {
  return packForm((word >>> 20) & 7, readTurn((word >>> 23) & 63, 63), (word >>> 29) + 1);
}
