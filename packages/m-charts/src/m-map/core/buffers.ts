import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';

/**
 * Data for the GPU. A renderer uploads all of it when `version` changes, and
 * only the new end when `length` grows.
 */
export interface MapBuffer {
  data: Float32Array | Uint32Array | Uint8Array;
  /** Used values of `data`. */
  length: number;
  version: number;
}

/**
 * Values per row that a renderer asks for in chunks of `CHUNK_ROWS`, once it
 * draws them for the first time. So they need no copy outside of the GPU.
 */
export interface MapRowValues {
  /** Rows with values. More of them can follow at the end. */
  length: number;
  /** 32-bit values per row. */
  readonly size: number;
  version: number;
  /** Floats are written as their bits. */
  write: (start: number, count: number, out: Uint32Array) => void;
}

/** Rows per block. Looking at a block costs about as much as looking at one row. */
export const BLOCK_ROWS = 64;
/** Rows that share a buffer on the GPU. */
export const PART_ROWS = 131_072;
/** With one bit per row. */
export const PART_FLAG_WORDS = PART_ROWS / 32;
/** Rows whose values are written and uploaded together. */
export const CHUNK_ROWS = 2048;
let partWords: Uint32Array | undefined;
/** Values of one part on their way to the GPU. */
export const getPartWords = (): Uint32Array => partWords ??= new Uint32Array(PART_ROWS * 2);

/** Which rows of a buffer are on the GPU already. */
export class UploadedRows {
  /** From the first one of each chunk on. */
  private readonly counts: Uint16Array;

  constructor(rows: number) {
    this.counts = new Uint16Array(Math.ceil(rows / CHUNK_ROWS));
  }

  /** Forgets everything, such as for a new buffer. */
  clear(): void {
    this.counts.fill(0);
  }

  /** Calls `upload` for everything that is missing in the chunks with these rows. The buffer has `length` rows. */
  complete(first: number, count: number, length: number, upload: (first: number, count: number) => void): void {
    const { counts } = this;
    let from = 0;
    let to = 0;
    for (let chunk = Math.floor(first / CHUNK_ROWS); chunk * CHUNK_ROWS < first + count; chunk += 1) {
      const start = chunk * CHUNK_ROWS;
      const end = Math.min(length, start + CHUNK_ROWS);
      const known = start + counts[chunk]!;
      if (known === end) continue;
      if (known !== to) {
        if (to > from) upload(from, to - from);
        from = known;
      }
      to = end;
      counts[chunk] = end - start;
    }
    if (to > from) upload(from, to - from);
  }
}

/** Splits runs of rows, one after the other as first row and count, where a new part begins. */
export function visitParts(runs: readonly number[], visit: (part: number, first: number, count: number) => void): void {
  for (let index = 0; index < runs.length; index += 2) {
    const end = runs[index]! + runs[index + 1]!;
    for (let start = runs[index]!; start < end;) {
      const part = Math.floor(start / PART_ROWS);
      const next = Math.min(end, (part + 1) * PART_ROWS);
      visit(part, start - part * PART_ROWS, next - start);
      start = next;
    }
  }
}

let nextVersion = 1;

/** A version that no other buffer has. */
export const nextBufferVersion = (): number => nextVersion++;

export const createMapBuffer = (data: MapBuffer['data'], length = data.length): MapBuffer =>
  ({ data, length, version: nextVersion++ });

export const createRowValues = (size: number, length: number, write: MapRowValues['write']): MapRowValues =>
  ({ length, size, version: nextVersion++, write });

/** Values that are all there already. */
export function copyRowValues(size: number, data: Float32Array | Uint32Array): MapRowValues {
  const words = new Uint32Array(data.buffer, data.byteOffset, data.length);
  return createRowValues(size, data.length / size, (start, count, out) => out.set(words.subarray(start * size, (start + count) * size)));
}

/** A buffer that a renderer has never seen. */
export function touchMapBuffer(buffer: { version: number }): void {
  buffer.version = nextVersion++;
}

/** X, Y, color, style, distance along the pattern, and height as a float. */
export const STROKE_WORDS = 6;
/** Style of a stroke: 13 bits width in 1/32 pixel, 2 bits dash, 16 bits place among the paths of the layer. */
export const WIDTH_STEPS_PER_PX = 32;
const MAX_WIDTH = 8191;

export const packStrokeStyle = (widthCssPx: number, dash: number, rank: number): number =>
  (Math.min(MAX_WIDTH, Math.max(1, Math.round(widthCssPx * WIDTH_STEPS_PER_PX))) | dash << 13 | (rank & 0xffff) << 16) >>> 0;

export const RADIUS_STEPS_PER_PX = 16;
/** Style of a point: 12 bits radius in 1/16 pixel, 3 bits shape, 1 bit turns with the map, 16 bits angle. */
export const packPointStyle = (radiusCssPx: number, shape: number, radians: number, turnsWithMap: boolean): number => {
  const turns = radians / (2 * Math.PI);
  const angle = Number.isFinite(turns) ? Math.floor((turns - Math.floor(turns)) * 65_536) & 0xffff : 0;
  return (Math.min(4095, Math.max(0, Math.round(radiusCssPx * RADIUS_STEPS_PER_PX))) | (shape & 7) << 12 | Number(turnsWithMap) << 15 | angle << 16) >>> 0;
};

/** Rows for the kernels, so that all cores can read them where the page allows it. */
export const createRowBuffer = (length: number): Uint32Array => createSharedArray(Uint32Array, length, Infinity);

/** Points of strokes that grow as needed, with the row that each of them belongs to. A width of 0 ends a stroke at this point. */
export class StrokePoints {
  count = 0;
  /** Steps to the east or west of the longest stroke. */
  maxWay = 0;
  rows = createRowBuffer(1024);
  /** How many strokes one stands for, or null when none stands for others. */
  weights: Uint8Array | null = null;
  words = new Uint32Array(1024 * STROKE_WORDS);
  private floats = new Float32Array(this.words.buffer);

  clear(): void {
    this.count = 0;
    this.maxWay = 0;
    this.weights = null;
  }

  /** `RowLooks.paintStrokes` adds the color and the style. */
  add(x: number, y: number, row: number, isVisible: boolean, distance: number, altitude: number, weight = 1): void {
    const { count } = this;
    if (count === this.rows.length) this.grow();
    const { words } = this;
    const at = count * STROKE_WORDS;
    if (count > 0 && words[at - STROKE_WORDS + 3] !== 0) {
      const way = Math.abs((x - words[at - STROKE_WORDS]!) | 0);
      if (way > this.maxWay) this.maxWay = way;
    }
    words[at] = x;
    words[at + 1] = y;
    words[at + 3] = isVisible ? 1 : 0;
    words[at + 4] = distance;
    this.floats[at + 5] = altitude;
    this.rows[count] = row;
    if (weight > 1) this.weights ??= new Uint8Array(this.rows.length);
    if (this.weights !== null) this.weights[count] = weight;
    this.count = count + 1;
  }

  private grow(): void {
    const words = new Uint32Array(this.words.length * 2);
    const rows = createRowBuffer(this.rows.length * 2);
    words.set(this.words);
    rows.set(this.rows);
    if (this.weights !== null) {
      const weights = new Uint8Array(rows.length);
      weights.set(this.weights);
      this.weights = weights;
    }
    this.words = words;
    this.rows = rows;
    this.floats = new Float32Array(words.buffer);
  }
}
