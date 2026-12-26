import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { EARTH_CIRCUMFERENCE_METERS, isPolar, POLAR_STRETCH, toAltitude, WORLD_UNITS, type MapPositions } from './mercator.js';
import { BLOCK_ROWS, createBlockTest, type Area, type Blocks } from './spatialOrder.js';

/** Marks the first row of a stroke in a list of rows. */
export const STROKE_START = 0x8000_0000;

/** The rows of every path one after the other, in the order of the table. */
export interface PathRows {
  /** Null when the table already has this order. */
  readonly order: Uint32Array | null;
  /** Where each path starts, and the end of the last one. */
  readonly starts: Uint32Array;
}

export function createPathRows(series: ArrayLike<number> | undefined, seriesCount: number, rowCount: number): PathRows {
  const starts = new Uint32Array(seriesCount + 1);
  if (series === undefined) {
    starts.fill(rowCount, 1);
    return { order: null, starts };
  }
  let isGrouped = true;
  for (let row = 0; row < rowCount; row += 1) {
    starts[series[row]! + 1]! += 1;
    if (row > 0 && series[row]! < series[row - 1]!) isGrouped = false;
  }
  for (let index = 0; index < seriesCount; index += 1) starts[index + 1]! += starts[index]!;
  if (isGrouped) return { order: null, starts };
  const next = starts.slice();
  const order = new Uint32Array(rowCount);
  for (let row = 0; row < rowCount; row += 1) order[next[series[row]!]!++] = row;
  return { order, starts };
}

/**
 * Whether a row is in the same square of 2^shift steps as another one, and as
 * high. Steps near a pole are longer, so their squares have fewer of them.
 * All squares are part of the ones with a larger shift.
 */
const isSameSquare = (
  x: number, y: number, height: number, otherX: number, otherY: number, otherHeight: number, shift: number,
): boolean =>
  x >>> shift === otherX >>> shift && y >>> shift === otherY >>> shift &&
  (height === otherHeight || Math.floor(height / 2 ** shift) === Math.floor(otherHeight / 2 ** shift)) &&
  (!isPolar(y) || Math.floor(y * POLAR_STRETCH / 2 ** shift) === Math.floor(otherY * POLAR_STRETCH / 2 ** shift));

/** Steps per meter of height by the upper 10 bits of Y. A map shows heights larger the closer they are to a pole. */
const HEIGHT_STEPS = Float64Array.from({ length: 1024 }, (_, index) =>
  Math.cosh((0.5 - (index + 0.5) / 1024) * 2 * Math.PI) * WORLD_UNITS / EARTH_CIRCUMFERENCE_METERS);

/** Whether a coarser level makes dots of many strokes. Then it hides short paths instead of corners. */
export const hidesPaths = (lines: number, coarserLines: number, rows: number): boolean => lines - coarserLines > rows / 20;

/** The rows that a path needs at one scale. */
export interface PathLevel {
  /** Bounds of every `BLOCK_ROWS` rows with the way to the next one. */
  readonly blocks: Blocks;
  readonly count: number;
  /** Strokes with more than one row. */
  lines: number;
  /** Rows, with `STROKE_START` where a stroke starts. */
  readonly rows: Uint32Array;
  readonly shift: number;
}

export interface PathSource {
  readonly altitude: ArrayLike<number> | undefined;
  readonly connectGaps: boolean;
  readonly mask: RowMask | undefined;
  readonly paths: PathRows;
  readonly positions: MapPositions;
  readonly series: ArrayLike<number> | undefined;
}

const HAS_ROW = 1;
/** The next row starts a stroke. */
const IS_START = 2;
/** The last row is all that its stroke has so far. */
const IS_DOT = 4;

/**
 * Leaves out rows that are in the same square of 2^shift steps as the row of
 * the path before them. The way through a square smaller than a pixel is not
 * visible. A shift of 0 keeps every row.
 *
 * It reads the table from its start to its end, however the paths are mixed.
 * To follow one path after the other would jump through the memory, which
 * takes ten times as long. Many millions of rows still take a while, so the
 * work can be split.
 */
export class PathLevelBuilder {
  readonly shift: number;
  private readonly source: PathSource;
  /** Rows that stay, and those of them that start a stroke. */
  private readonly kept: Uint32Array;
  private readonly started: Uint32Array;
  /** What is known about the last row of every path. */
  private readonly flags: Uint8Array;
  private readonly lastX: Uint32Array;
  private readonly lastY: Uint32Array;
  private readonly lastHeight: Float64Array;
  /** How many rows of a path stay, and then where the next one belongs. */
  private readonly next: Uint32Array;
  private level: PathLevel | null = null;
  private step: 'choose' | 'measure' | 'sort' = 'choose';
  private position = 0;
  /** Places in the order of the paths. */
  private x: Uint32Array | null = null;
  private y: Uint32Array | null = null;

  constructor(source: PathSource, shift: number) {
    const { paths: { starts }, positions: { count } } = source;
    this.source = source;
    this.shift = shift;
    this.kept = new Uint32Array(Math.ceil(count / 32));
    this.started = new Uint32Array(this.kept.length);
    this.flags = new Uint8Array(starts.length - 1).fill(IS_START);
    this.lastX = new Uint32Array(starts.length - 1);
    this.lastY = new Uint32Array(starts.length - 1);
    this.lastHeight = new Float64Array(source.altitude === undefined ? 0 : starts.length - 1);
    this.next = new Uint32Array(starts.length - 1);
  }

  /** Reads up to `maxRows` more rows. Null while there is more to do. */
  run(maxRows = Infinity): PathLevel | null {
    if (this.step === 'choose') {
      if (!this.choose(maxRows) || maxRows !== Infinity) return null;
    }
    if (this.step === 'sort') {
      if (!this.sort(maxRows) || maxRows !== Infinity) return null;
    }
    return this.measure(maxRows) ? this.level : null;
  }

  private choose(maxRows: number): boolean {
    const { flags, kept, lastHeight, lastX, lastY, next, shift, source: { altitude, connectGaps, mask, positions: { count, valid, x, y }, series }, started } = this;
    const end = Math.min(count, this.position + maxRows);
    const isSingle = series === undefined && altitude === undefined && shift > 0;
    for (let row = this.position; row < end; row += 1) {
      if (isSingle && (flags[0]! & (HAS_ROW | IS_START)) === HAS_ROW) {
        row = this.skipSquare(row, end);
        if (row === end) break;
      }
      const path = series === undefined ? 0 : series[row]!;
      const word = row >>> 5;
      const bit = 1 << (row & 31);
      const known = flags[path]!;
      if ((valid !== null && (valid[word]! & bit) === 0) || (mask !== undefined && (mask[word]! & bit) === 0)) {
        if (!connectGaps) flags[path] = known | IS_START;
        continue;
      }
      const px = x[row]!;
      const py = y[row]!;
      const height = altitude === undefined ? 0 : toAltitude(altitude, row) * HEIGHT_STEPS[py >>> 22]!;
      // More dots in the same square would not be visible either.
      if (shift > 0 && (known & HAS_ROW) !== 0 && isSameSquare(px, py, height, lastX[path]!, lastY[path]!, altitude === undefined ? 0 : lastHeight[path]!, shift) &&
        ((known & IS_START) === 0 || (known & IS_DOT) !== 0)) {
        // The dot becomes the start of a stroke that leaves the square.
        flags[path] = known & ~IS_START;
        continue;
      }
      kept[word]! |= bit;
      if ((known & IS_START) === 0) flags[path] = HAS_ROW;
      else {
        started[word]! |= bit;
        flags[path] = HAS_ROW | IS_DOT;
      }
      lastX[path] = px;
      lastY[path] = py;
      if (altitude !== undefined) lastHeight[path] = height;
      next[path]! += 1;
    }
    this.position = end;
    if (end < count) return false;
    let total = 0;
    for (let path = 0; path < next.length; path += 1) {
      const size = next[path]!;
      next[path] = total;
      total += size;
    }
    this.level = { blocks: new Uint32Array(Math.ceil(total / BLOCK_ROWS) * 4), count: total, lines: 0, rows: new Uint32Array(total), shift };
    this.x = new Uint32Array(total);
    this.y = new Uint32Array(total);
    this.position = 0;
    this.step = 'sort';
    return true;
  }

  /** The next row of a single path that leaves the square of its last row or needs a closer look. */
  private skipSquare(from: number, end: number): number {
    const { lastX, lastY, shift, source: { mask, positions: { valid, x, y } } } = this;
    const squareX = lastX[0]! >>> shift;
    const squareY = lastY[0]! >>> shift;
    const top = squareY * 2 ** shift;
    if (isPolar(top) || isPolar(top + 2 ** shift - 1)) return from;
    let row = from;
    while (row < end && x[row]! >>> shift === squareX && y[row]! >>> shift === squareY &&
      (valid === null || (valid[row >>> 5]! >>> (row & 31) & 1) === 1) && (mask === undefined || (mask[row >>> 5]! >>> (row & 31) & 1) === 1)) row += 1;
    return row;
  }

  private sort(maxRows: number): boolean {
    const { kept, next, source: { positions, series }, started } = this;
    const { rows } = this.level!;
    const x = this.x!;
    const y = this.y!;
    const end = Math.min(kept.length, this.position + maxRows / 32);
    for (let word = this.position; word < end; word += 1) {
      const starts = started[word]!;
      for (let bits = kept[word]!; bits !== 0; bits &= bits - 1) {
        const bit = 31 - Math.clz32(bits & -bits);
        const row = word * 32 + bit;
        const at = next[series === undefined ? 0 : series[row]!]!++;
        rows[at] = (starts >>> bit & 1) === 1 ? row + STROKE_START : row;
        x[at] = positions.x[row]!;
        y[at] = positions.y[row]!;
      }
    }
    this.position = end;
    if (end < kept.length) return false;
    this.position = 0;
    this.step = 'measure';
    return true;
  }

  /** Bounds of the blocks, with the way from each row to the next one. */
  private measure(maxRows: number): boolean {
    const { level } = this;
    const { blocks, count, rows } = level!;
    const x = this.x!;
    const y = this.y!;
    const total = blocks.length / 4;
    const lastBlock = Math.min(total, this.position + maxRows / BLOCK_ROWS);
    for (let block = this.position; block < lastBlock; block += 1) {
      const start = block * BLOCK_ROWS;
      let end = Math.min(count, start + BLOCK_ROWS);
      for (let index = start; index < end; index += 1) {
        if (rows[index]! >= STROKE_START && index + 1 < count && rows[index + 1]! < STROKE_START) level!.lines += 1;
      }
      // A stroke that starts in the next block is not part of this one.
      if (end < count && rows[end]! < STROKE_START) end += 1;
      let minX = 0xffff_ffff;
      let maxX = 0;
      let minY = 0xffff_ffff;
      let maxY = 0;
      let isAround = false;
      for (let index = start; index < end; index += 1) {
        const px = x[index]!;
        const py = y[index]!;
        if (index > start && rows[index]! < STROKE_START && Math.abs(x[index - 1]! - px) > 0x8000_0000) isAround = true;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      blocks[block * 4] = isAround ? 0 : minX;
      blocks[block * 4 + 1] = isAround ? 0xffff_ffff : maxX;
      blocks[block * 4 + 2] = minY;
      blocks[block * 4 + 3] = maxY;
    }
    this.position = lastBlock;
    return lastBlock === total;
  }
}

const SAMPLE_CHUNKS = 1024;
const CHUNK_ROWS = 200;
const SAMPLE_SHIFTS = 16;

/**
 * Tells roughly how many rows a level has in an area before it exists. It
 * looks at short pieces of the paths, spread over all of them.
 */
export class PathSample {
  /** Bounds of single rows. */
  private readonly places: Uint32Array;
  /** One bit for every second shift at which a row stays. */
  private readonly stays: Uint16Array;
  /** The same for first rows of strokes with more than one row. */
  private readonly lines: Uint16Array;
  private readonly count: number;
  private readonly weight: number;

  constructor({ altitude, connectGaps, mask, paths: { order, starts }, positions: { count: rowCount, valid, x, y } }: PathSource) {
    const chunks = Math.min(SAMPLE_CHUNKS, Math.ceil(rowCount / CHUNK_ROWS));
    this.places = new Uint32Array(chunks * CHUNK_ROWS * 4);
    this.stays = new Uint16Array(chunks * CHUNK_ROWS);
    this.lines = new Uint16Array(chunks * CHUNK_ROWS);
    const firstRows = new Uint32Array(SAMPLE_SHIFTS);
    const lastX = new Uint32Array(SAMPLE_SHIFTS);
    const lastY = new Uint32Array(SAMPLE_SHIFTS);
    const lastHeight = new Float64Array(SAMPLE_SHIFTS);
    let count = 0;
    let seen = 0;
    for (let chunk = 0; chunk < chunks; chunk += 1) {
      const start = Math.floor(chunk * rowCount / chunks);
      const end = Math.min(rowCount, start + CHUNK_ROWS);
      let path = findSeries(starts, start);
      let hasLast = false;
      // One bit for every shift, see `PathLevelBuilder`.
      let nextStarts = 0;
      let dots = 0;
      for (let position = start; position < end; position += 1) {
        while (position >= starts[path + 1]!) {
          path += 1;
          nextStarts = 0xffff;
          dots = 0;
        }
        const row = order === null ? position : order[position]!;
        const bit = 1 << (row & 31);
        seen += 1;
        if ((valid !== null && (valid[row >>> 5]! & bit) === 0) || (mask !== undefined && (mask[row >>> 5]! & bit) === 0)) {
          if (!connectGaps) nextStarts = 0xffff;
          continue;
        }
        const px = x[row]!;
        const py = y[row]!;
        const height = toAltitude(altitude, row) * HEIGHT_STEPS[py >>> 22]!;
        let stays = 0;
        for (let index = 0; index < SAMPLE_SHIFTS; index += 1) {
          const shift = index * 2;
          const flag = 1 << index;
          const isStart = (nextStarts & flag) !== 0;
          if (hasLast && shift > 0 && isSameSquare(px, py, height, lastX[index]!, lastY[index]!, lastHeight[index]!, shift) &&
            (!isStart || (dots & flag) !== 0)) {
            nextStarts &= ~flag;
            continue;
          }
          // Whether the first row of a piece stays depends on the row before it.
          if (hasLast || isStart || shift === 0) stays |= flag;
          if (isStart) firstRows[index] = count;
          else if ((dots & flag) !== 0) this.lines[firstRows[index]!]! |= flag;
          dots = isStart ? dots | flag : dots & ~flag;
          nextStarts &= ~flag;
          lastX[index] = px;
          lastY[index] = py;
          lastHeight[index] = height;
        }
        hasLast = true;
        this.places.set([px, px, py, py], count * 4);
        this.stays[count++] = stays;
      }
    }
    this.count = count;
    this.weight = seen === 0 ? 1 : rowCount / seen;
  }

  /** The finest shift from `shift` to `maxShift` with up to `maxRows` rows in an area, but none that hides short paths. */
  findShift(area: Area | null, originX: number, originY: number, shift: number, maxShift: number, maxRows: number): number {
    const counts = this.countRows(area, originX, originY);
    const lines = this.countRows(area, originX, originY, this.lines);
    let found = shift;
    while (found < maxShift && counts[found >>> 1]! > maxRows &&
      !hidesPaths(lines[shift >>> 1]!, lines[(found >>> 1) + 1]!, counts[found >>> 1]!)) found += 2;
    return found;
  }

  /** Rows of the levels with a shift of 0, 2, 4 and so on. */
  countRows(area: Area | null, originX: number, originY: number, bits = this.stays): readonly number[] {
    const isVisible = createBlockTest(this.places, area, originX, originY);
    const counts = new Array<number>(SAMPLE_SHIFTS).fill(0);
    for (let row = 0; row < this.count; row += 1) {
      if (!isVisible(row)) continue;
      const stays = bits[row]!;
      for (let index = 0; index < SAMPLE_SHIFTS; index += 1) counts[index]! += stays >>> index & 1;
    }
    return counts.map((count) => count * this.weight);
  }
}

/**
 * Finds the end of the stroke that starts at a row, and -1 without one. A row
 * that a filter hides belongs to the path without this filter.
 */
export function createNextRow({ connectGaps, mask, paths: { order, starts }, positions: { valid } }: PathSource, rowCount: number) {
  const positionOf = order === null ? null : getPositions(order, rowCount);
  const has = (bits: Uint32Array | null | undefined, row: number) => bits == null || (bits[row >>> 5]! >>> (row & 31) & 1) === 1;
  return (row: number): number => {
    const position = positionOf === null ? row : positionOf[row]!;
    const end = starts[findSeries(starts, position) + 1]!;
    const isActive = has(mask, row);
    for (let next = position + 1; next < end; next += 1) {
      const nextRow = order === null ? next : order[next]!;
      if (has(valid, nextRow) && (!isActive || has(mask, nextRow))) return nextRow;
      if (!connectGaps) return -1;
    }
    return -1;
  };
}

const positionsByOrder = new WeakMap<Uint32Array, Uint32Array>();

function getPositions(order: Uint32Array, rowCount: number): Uint32Array {
  let positionOf = positionsByOrder.get(order);
  if (positionOf === undefined) {
    positionOf = new Uint32Array(rowCount);
    for (let position = 0; position < rowCount; position += 1) positionOf[order[position]!] = position;
    positionsByOrder.set(order, positionOf);
  }
  return positionOf;
}

/** The last path that starts at or before a position. */
function findSeries(starts: Uint32Array, position: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >>> 1;
    if (starts[middle]! <= position) low = middle;
    else high = middle;
  }
  return low;
}
