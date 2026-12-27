import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { KERNEL_ROWS } from '../../plot-engine/core/rowKernelProgram.js';
import { BLOCK_ROWS } from './buffers.js';
import { EARTH_CIRCUMFERENCE_METERS, toAltitude, WORLD_UNITS, type MapPositions } from './mercator.js';
import { openPathBlock, type PathBlock } from './pathBlock.js';
import type { PointOrder } from './pointOrder.js';
import { createFullMask } from './positions.js';
import { hasPosition, type Blocks } from './spatialOrder.js';

/** Rows of one step, less than a millisecond. */
const STEP_ROWS = 131_072;
/** Fewer rows are done before a kernel has started. */
const MIN_KERNEL_ROWS = 4096;

/** Steps per meter of height by the upper 10 bits of Y. A map shows heights larger the closer they are to a pole. */
const HEIGHT_STEPS = Float64Array.from({ length: 1024 }, (_, index) =>
  Math.cosh((0.5 - (index + 0.5) / 1024) * 2 * Math.PI) * WORLD_UNITS / EARTH_CIRCUMFERENCE_METERS);

export interface PathColumns {
  readonly altitude: ArrayLike<number> | undefined;
  readonly points: PointOrder;
  readonly series: ArrayLike<number> | undefined;
  readonly seriesCount: number;
}

/**
 * The rows of a table with one path after the other, and the area of every
 * `BLOCK_ROWS` of them. A table with mixed paths is sorted for that, since
 * everything else can then work on neighbors. Prepares itself in small steps.
 */
export class PathTable {
  /** Bounds of every `BLOCK_ROWS` places with the way to the next one, whether a filter shows them or not. */
  readonly blocks: Blocks;
  readonly rowCount: number;
  /** Rows by place. Null when the table has this order already. */
  order: Uint32Array | null = null;
  /** The first place of every path, and the end of the last one. */
  starts: Uint32Array = new Uint32Array(0);
  /** By place. */
  places: MapPositions = { count: 0, valid: null, x: new Uint32Array(0), y: new Uint32Array(0) };
  private allDistances: Uint32Array | null = null;
  /** One bit for each place that starts a path. */
  private readonly first: Uint32Array;
  private steps: Generator<undefined, void> | null;

  constructor(readonly columns: PathColumns) {
    this.rowCount = columns.points.rowCount;
    this.blocks = new Uint32Array(Math.ceil(this.rowCount / BLOCK_ROWS) * 4);
    this.first = new Uint32Array(Math.ceil(this.rowCount / 32));
    this.steps = this.run();
  }

  get isReady(): boolean {
    return this.steps === null;
  }

  /** Does a small part of the work. True when nothing is left. */
  advance(): boolean {
    if (this.steps?.next().done === true) this.steps = null;
    return this.steps === null;
  }

  finish(): void {
    while (!this.advance());
  }

  /** Steps from the start of its path to every row. */
  get distances(): Uint32Array {
    if (this.allDistances !== null) return this.allDistances;
    this.finish();
    const { places: { valid, x, y }, rowCount } = this;
    const distances = new Uint32Array(rowCount);
    let last = -1;
    let distance = 0;
    for (let place = 0; place < rowCount; place += 1) {
      if (this.isStart(place)) {
        last = -1;
        distance = 0;
      }
      if (!hasPosition(valid, place)) continue;
      if (last >= 0) distance += Math.hypot((x[place]! - x[last]!) | 0, y[place]! - y[last]!);
      distances[this.getRow(place)] = distance;
      last = place;
    }
    return this.allDistances = distances;
  }

  getRow(place: number): number {
    return this.order === null ? place : this.order[place]!;
  }

  getPath(row: number): number {
    const { series } = this.columns;
    return series === undefined ? 0 : series[row]!;
  }

  isStart(place: number): boolean {
    return (this.first[place >>> 5]! >>> (place & 31) & 1) === 1;
  }

  /** Whether a place has a position and a filter shows it. */
  isActive(place: number, mask: RowMask | undefined): boolean {
    const row = this.getRow(place);
    return hasPosition(this.places.valid, place) && (mask === undefined || (mask[row >>> 5]! >>> (row & 31) & 1) === 1);
  }

  /** The same for 32 places, one bit each. */
  getActive(word: number, mask?: RowMask): number {
    const { order, places: { valid }, rowCount } = this;
    const count = rowCount - word * 32;
    if (count <= 0) return 0;
    const active = (valid === null ? -1 : valid[word]!) & (count < 32 ? (1 << count) - 1 : -1);
    if (mask === undefined || order === null) return active & (mask?.[word] ?? -1);
    let shown = 0;
    for (let bits = active; bits !== 0; bits &= bits - 1) {
      const bit = bits & -bits;
      const row = order[word * 32 + 31 - Math.clz32(bit)]!;
      if ((mask[row >>> 5]! >>> (row & 31) & 1) === 1) shown |= bit;
    }
    return shown;
  }

  /** One bit for each of `count` places from `from`, a multiple of 32, that has a way to the next place. A filter interrupts paths. */
  loadWays(ways: Uint32Array, from: number, count: number, mask?: RowMask): void {
    const word = from / 32;
    const words = Math.ceil(count / 32);
    for (let index = 0; index <= words; index += 1) ways[index] = this.getActive(word + index, mask);
    const getEnds = (index: number) => ways[index]! & ~this.first[word + index]!;
    for (let index = 0; index < words; index += 1) ways[index]! &= getEnds(index) >>> 1 | getEnds(index + 1) << 31;
  }

  /** Height of a row in steps. */
  getHeight(row: number, y: number): number {
    const { altitude } = this.columns;
    return altitude === undefined ? 0 : Math.floor(toAltitude(altitude, row) * HEIGHT_STEPS[y >>> 22]!) >>> 0;
  }

  /** The row at the other end of the stroke that starts at a row, or -1. A row that a filter hides belongs to the path without this filter. */
  findNext(row: number, mask: RowMask | undefined, connectsGaps: boolean): number {
    const { order, rowCount, starts } = this;
    let place = row;
    if (order !== null) {
      const path = this.getPath(row);
      let [low, high] = [starts[path]!, starts[path + 1]!];
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (order[middle]! < row) low = middle + 1;
        else high = middle;
      }
      place = low;
    }
    const own = this.isActive(place, mask) ? mask : undefined;
    for (let next = place + 1; next < rowCount && !this.isStart(next); next += 1) {
      if (this.isActive(next, own)) return this.getRow(next);
      if (!connectsGaps) return -1;
    }
    return -1;
  }

  /** The place of the row of the same path before a place that a filter shows, or -1 where a stroke starts. */
  findPrevious(place: number, mask: RowMask | undefined, connectsGaps: boolean): number {
    for (let next = place; next > 0 && next < this.rowCount && !this.isStart(next); next -= 1) {
      if (this.isActive(next - 1, mask)) return next - 1;
      if (!connectsGaps) return -1;
    }
    return -1;
  }

  openBlock(rowCount = this.rowCount): PathBlock {
    return openPathBlock(rowCount >= MIN_KERNEL_ROWS);
  }

  /** Puts up to `KERNEL_ROWS` places from `from`, a multiple of 32, into a block. */
  load({ active, starts, x, y, z }: PathBlock, from: number, count: number, mask?: RowMask): void {
    const { columns: { altitude }, first, places } = this;
    x.set(places.x.subarray(from, from + count));
    y.set(places.y.subarray(from, from + count));
    const word = from / 32;
    const words = Math.ceil(count / 32);
    starts.set(first.subarray(word, word + words));
    for (let index = 0; index < words; index += 1) active[index] = this.getActive(word + index, mask);
    if (altitude === undefined) z.fill(0, 0, count);
    else for (let index = 0; index < count; index += 1) z[index] = this.getHeight(this.getRow(from + index), y[index]!);
  }

  private* run(): Generator<undefined, void> {
    const { blocks, columns: { points }, rowCount } = this;
    const isGrouped = yield* this.findPaths();
    if (!isGrouped) yield* this.sort();
    for (let from = 0; from < rowCount; from += KERNEL_ROWS) {
      const end = Math.min(rowCount, from + KERNEL_ROWS);
      const total = Math.min(rowCount, end + 1);
      if (isGrouped) this.places = points.encode(Math.min(rowCount, Math.ceil(total / STEP_ROWS) * STEP_ROWS));
      const block = this.openBlock();
      this.load(block, from, total - from);
      block.bound(end - from, total - from);
      blocks.set(block.bounds.subarray(0, Math.ceil((end - from) / BLOCK_ROWS) * 4), from / BLOCK_ROWS * 4);
      if (end % STEP_ROWS === 0) yield;
    }
  }

  /** Counts the rows of every path. False when paths are mixed. */
  private* findPaths(): Generator<undefined, boolean> {
    const { columns: { series, seriesCount }, first, rowCount } = this;
    const starts = this.starts = new Uint32Array(seriesCount + 1);
    if (rowCount === 0) return true;
    if (series === undefined) {
      starts.fill(rowCount, 1);
      first[0] = 1;
      return true;
    }
    let isGrouped = true;
    let last = series[0]!;
    let from = 0;
    for (let start = 0; start < rowCount; start += STEP_ROWS) {
      const end = Math.min(rowCount, start + STEP_ROWS);
      for (let row = start; row < end; row += 1) {
        const path = series[row]!;
        if (path === last) continue;
        if (path < last) isGrouped = false;
        starts[last + 1]! += row - from;
        from = row;
        last = path;
      }
      if (end < rowCount) yield;
    }
    starts[last + 1]! += rowCount - from;
    for (let path = 0; path < seriesCount; path += 1) starts[path + 1]! += starts[path]!;
    for (const place of starts) if (place < rowCount) first[place >>> 5]! |= 1 << (place & 31);
    return isGrouped;
  }

  /** Moves the rows of every path together, in the order of the table. */
  private* sort(): Generator<undefined, void> {
    const { columns: { points, series }, rowCount } = this;
    const next = this.starts.slice();
    const [order, x, y] = [new Uint32Array(rowCount), new Uint32Array(rowCount), new Uint32Array(rowCount)];
    let valid: Uint32Array | null = null;
    for (let from = 0; from < rowCount; from += STEP_ROWS / 2) {
      const end = Math.min(rowCount, from + STEP_ROWS / 2);
      const part = points.readRange(from, end);
      for (let row = from; row < end; row += 1) {
        const place = next[series![row]!]!++;
        order[place] = row;
        x[place] = part.x[row - from]!;
        y[place] = part.y[row - from]!;
      }
      if (part.valid !== null) {
        valid ??= createFullMask(rowCount, rowCount);
        // The same steps backwards.
        for (let row = end - 1; row >= from; row -= 1) {
          const place = next[series![row]!]! - 1;
          next[series![row]!] = place;
          if (!hasPosition(part.valid, row - from)) valid[place >>> 5]! &= ~(1 << (place & 31));
        }
        for (let row = from; row < end; row += 1) next[series![row]!]! += 1;
      }
      yield;
    }
    this.order = order;
    this.places = { count: rowCount, valid, x, y };
  }
}
