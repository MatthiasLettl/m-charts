import type { FastScatterClientViewEvaluation, FastScatterPointColumns } from '../../m-scatter/core/index.js';
import {
  createColorPacker, DEFAULT_FORM, DEFAULT_POINT_SIZE, getCommonColor, getCommonForm, hasOwnColors, hasOwnForms, isPackedColor, isSameColor,
  packForm, packForms,
} from '../../m-scatter/core/pointStyles.js';
import { createPauses } from '../../plot-engine/core/pauses.js';
import { iterateWithAbort } from '../../plot-engine/core/streamSource.js';
import { FAST_SCATTER_WEBGPU_STYLE_COMPOSE_SHADER } from './shaders.js';
import type { FastScatterWebgpuPackedStyles } from './types.js';

const CHUNK_ROWS = 262_144;
const WORKGROUP_ROWS = 256;
/** Largest size of the looks that follow from the number of a row. */
const MAX_INDEXED_SIZE = 5;

/** How shaders read a style, see `RenderUniforms.style`. */
const HAS_COLORS = 1;
const HAS_FORMS = 2;
const IS_COMPACT = 4;
const IS_INDEXED = 8;

type Words = Uint32Array<ArrayBuffer>;
type Fill = (target: Words, start: number, count: number) => void;

export interface AppendedPointStyles {
  readonly capacity: number;
  readonly columns: FastScatterPointColumns;
  /** Largest size in `packed`. */
  readonly maxPointSize?: number;
  /** Styles of the new rows in 4 bytes each. */
  readonly packed?: Uint32Array;
  readonly start: number;
}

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
  private flags = 0;
  private hasOwnColor = false;

  private constructor(private readonly device: GPUDevice, private capacity: number) {}

  /** Whether all rows have the same color, so that their order does not change the image. */
  get hasOneColor(): boolean {
    return (this.flags & (HAS_COLORS | IS_INDEXED)) === 0;
  }

  /** Size of a point without an own size. */
  get usualPointSize(): number {
    return this.forms === null ? this.maxPointSize : DEFAULT_POINT_SIZE;
  }

  /** `isIndexed` gives rows without own styles a look that follows from their number. */
  static async fromColumns(
    device: GPUDevice, columns: FastScatterPointColumns, capacity: number, isIndexed = false,
  ): Promise<ScatterPointStyles> {
    const styles = new ScatterPointStyles(device, capacity);
    const count = columns.x.length;
    const hasForms = hasOwnForms(columns);
    if (isIndexed && !hasForms && !hasOwnColors(columns)) {
      styles.flags = IS_INDEXED;
      styles.maxPointSize = MAX_INDEXED_SIZE;
      return styles;
    }
    styles.hasOwnColor = columns.color !== undefined;
    const commonColor = getCommonColor(columns);
    if (commonColor !== null) {
      styles.color = commonColor;
    } else {
      styles.flags |= HAS_COLORS;
      styles.colors = await styles.createWords('colors', count, getColorFill(columns));
    }
    if (!hasForms) return styles;
    const common = getCommonForm(columns);
    if (common !== null) {
      styles.form = common.form;
      styles.maxPointSize = common.size;
      return styles;
    }
    styles.maxPointSize = 0;
    styles.forms = await styles.createWords('forms', count, (words, start, rows) => {
      styles.maxPointSize = Math.max(styles.maxPointSize, packForms(words, columns, start, rows));
    });
    styles.flags |= HAS_FORMS;
    return styles;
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
    styles.colors.unmap();
    styles.forms?.unmap();
    return styles;
  }

  /** The styles that a client view computes over a source whose styles are only on the GPU. */
  static async compose(source: ScatterPointStyles, { metrics, renderColumns, styles: computed }: FastScatterClientViewEvaluation): Promise<{
    styles: ScatterPointStyles; uploadBytes: number;
  }> {
    const { capacity, device } = source;
    const count = metrics.rowCount;
    const styles = new ScatterPointStyles(device, capacity);
    styles.flags = HAS_COLORS | HAS_FORMS;
    styles.hasOwnColor = true;
    let maxPointSize = 0;
    const masks = await styles.createWords('style-masks', count, (words, start, rows) => {
      for (let index = 0; index < rows; index += 1) words[index] = createStyleMask(computed, start + index);
    });
    styles.colors = await styles.createWords('colors', count, getColorFill(renderColumns));
    styles.forms = await styles.createWords('forms', count, (words, start, rows) => {
      maxPointSize = Math.max(maxPointSize, packForms(words, renderColumns, start, rows));
    });
    styles.maxPointSize = computed.size === undefined ? source.maxPointSize : Math.max(source.maxPointSize, maxPointSize);
    source.encodeComposition(styles, masks, count);
    masks.destroy();
    return { styles, uploadBytes: styles.byteLength + masks.size };
  }

  get byteLength(): number {
    return (this.colors?.size ?? 0) + (this.forms?.size ?? 0);
  }

  get mode(): 'columns' | 'constant' | 'indexed' {
    return this.flags & IS_INDEXED ? 'indexed' : this.colors === null && this.forms === null ? 'constant' : 'columns';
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
    let bytes = 0;
    let isRebound = false;
    if (hasOwnColors(columns)) {
      const isNew = this.colors === null;
      const hasOwnColor = columns.color !== undefined;
      const common = isNew ? getCommonColor(columns, hasOwnColor === this.hasOwnColor ? start : 0) : null;
      if (common === null || !isSameColor(common, this.color) || hasOwnColor !== this.hasOwnColor) {
        this.colors ??= this.createBuffer('colors');
        this.color = [1, 1, 1, 1];
        this.flags |= HAS_COLORS;
        this.hasOwnColor = hasOwnColor;
        isRebound ||= isNew;
        bytes += this.writeWords(this.colors, isNew ? 0 : start, end, getColorFill(columns));
      }
    }
    if (hasOwnForms(columns)) {
      const isCommon = this.forms === null && getCommonForm(columns, start)?.form === this.form;
      if (!isCommon) {
        const isNew = this.forms === null;
        this.forms ??= this.createBuffer('forms');
        this.flags |= HAS_FORMS;
        isRebound ||= isNew;
        bytes += this.writeWords(this.forms, isNew ? 0 : start, end, (words, row, rows) => {
          this.maxPointSize = Math.max(this.maxPointSize, packForms(words, columns, row, rows));
        });
      }
    }
    return { bytes, isRebound };
  }

  destroy(): void {
    this.colors?.destroy();
    this.forms?.destroy();
  }

  private appendPacked(packed: Uint32Array, start: number, maxPointSize?: number): { bytes: number; isRebound: boolean } {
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

  /** Every row has four bytes. */
  private createBuffer(label: string, mappedAtCreation = false): GPUBuffer {
    const size = Math.max(4, this.capacity * 4);
    const { maxBufferSize, maxStorageBufferBindingSize } = this.device.limits;
    if (size > Math.min(maxBufferSize, maxStorageBufferBindingSize)) {
      throw new Error(`Styles of ${this.capacity} points require ${size} bytes, exceeding the limits of this device.`);
    }
    return this.device.createBuffer({
      label: `m-scatter-webgpu/${label}`, mappedAtCreation, size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE,
    });
  }

  /** Fills a new buffer in parts, so that the page can work in between. */
  private async createWords(label: string, count: number, fill: Fill): Promise<GPUBuffer> {
    const buffer = this.createBuffer(label, true);
    const words: Words = new Uint32Array(buffer.getMappedRange());
    const pause = createPauses();
    for (let row = 0; row < count; row += CHUNK_ROWS) {
      const rows = Math.min(CHUNK_ROWS, count - row);
      fill(words.subarray(row, row + rows), row, rows);
      await pause();
    }
    buffer.unmap();
    return buffer;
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

function getColorFill(columns: FastScatterPointColumns): Fill {
  if (isPackedColor(columns)) {
    const colors = columns.color as Uint8Array;
    return (words, start, count) => {
      new Uint8Array(words.buffer, words.byteOffset, count * 4).set(colors.subarray(start * 4, (start + count) * 4));
    };
  }
  return createColorPacker(columns);
}

/** One bit per style that a client view sets: color, opacity, shape, rotation and size. */
export function createStyleMask({ color, opacity, rotation, shape, size }: FastScatterClientViewEvaluation['styles'], row: number): number {
  let mask = 0;
  if (color !== undefined && color.assigned[row] !== 0) mask |= 1;
  if (opacity !== undefined && opacity.assigned[row] !== 0) mask |= 2;
  if (shape !== undefined && shape.assigned[row] !== 0) mask |= 4;
  if (rotation !== undefined && rotation.assigned[row] !== 0) mask |= 8;
  if (size !== undefined && size.assigned[row] !== 0) mask |= 16;
  return mask;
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
