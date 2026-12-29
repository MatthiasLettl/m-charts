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
const SORTED_ROWS = STEP_ROWS / 2;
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

/** Some rows of a table that follow each other. */
export interface PathRows {
  readonly end: number;
  /** By path the row before them that its first way comes from, or -1. Null for rows from the start of the table. */
  readonly leads: Int32Array | null;
  readonly start: number;
}

/**
 * The rows of a table with one path after the other, and the area of every
 * `BLOCK_ROWS` of them. A table with mixed paths is sorted for that, since
 * everything else can then work on neighbors. Prepares itself in small steps.
 * With only some of the rows, their paths start with the row that leads to them.
 */
export class PathTable {
  /** Bounds of every `BLOCK_ROWS` places with the way to the next one, whether a filter shows them or not. */
  blocks: Blocks;
  /** How many places there are, including the rows that lead to the others. */
  rowCount: number;
  /** Rows by place. Null when the table has this order already. */
  order: Uint32Array | null = null;
  /** The first place of every path, and the end of the last one. */
  starts: Uint32Array = new Uint32Array(0);
  /** By place. */
  places: MapPositions = { count: 0, valid: null, x: new Uint32Array(0), y: new Uint32Array(0) };
  /** One bit for each place that starts a path. */
  private first: Uint32Array;
  private steps: Generator<undefined, void> | null;

  constructor(readonly columns: PathColumns, readonly rows: PathRows = { end: columns.points.rowCount, leads: null, start: 0 }) {
    this.rowCount = rows.end - rows.start;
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
    if (mask === undefined) return active;
    // Rows behind the end of a mask are hidden.
    if (order === null) return active & mask[word]!;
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

  /** The place of a row, or -1. */
  findPlace(row: number): number {
    const { order, rowCount, starts } = this;
    if (order === null) return row < rowCount ? row : -1;
    const path = this.getPath(row);
    if (path + 1 >= starts.length) return -1;
    let [low, high] = [starts[path]!, starts[path + 1]!];
    const end = high;
    while (low < high) {
      const middle = low + ((high - low) >>> 1);
      if (order[middle]! < row) low = middle + 1;
      else high = middle;
    }
    return low < end && order[low] === row ? low : -1;
  }

  /**
   * The row at the other end of the stroke that starts at a row, or -1. A row that a filter hides belongs to the path
   * without this filter. With `hasRowsBefore` that also goes for the ones before this part that do not lead to it.
   */
  findNext(row: number, mask: RowMask | undefined, connectsGaps: boolean, hasRowsBefore = false): number {
    const { rows, starts } = this;
    const path = this.getPath(row);
    const found = this.findPlace(row);
    // The last visible row of a path leads to this part.
    const isBefore = hasRowsBefore && found < 0 && connectsGaps && row < rows.start && path + 1 < starts.length;
    if (found < 0 && !isBefore) return -1;
    const own = found >= 0 && this.isActive(found, mask) ? mask : undefined;
    for (let next = isBefore ? starts[path]! : found + 1; next < starts[path + 1]!; next += 1) {
      if (this.isActive(next, own) && this.getRow(next) > row) return this.getRow(next);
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
    const { columns: { points }, rows: { leads } } = this;
    const isGrouped = leads === null ? yield* this.findPaths() : yield* this.countRows(leads);
    if (!isGrouped) yield* this.sort();
    const { blocks, rowCount } = this;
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
    this.markStarts();
    return isGrouped;
  }

  /** The same with the rows that lead to others, which need an order in any case. */
  private* countRows(leads: Int32Array): Generator<undefined, false> {
    const { columns: { series, seriesCount }, rows: { end, start } } = this;
    const starts = this.starts = new Uint32Array(seriesCount + 1);
    for (let from = start; from < end; from += STEP_ROWS) {
      for (let row = from; row < Math.min(end, from + STEP_ROWS); row += 1) starts[(series === undefined ? 0 : series[row]!) + 1]! += 1;
      if (from + STEP_ROWS < end) yield;
    }
    for (let path = 0; path < seriesCount; path += 1) if (starts[path + 1]! > 0 && leads[path]! >= 0) starts[path + 1]! += 1;
    this.rowCount = starts.reduce((sum, count) => sum + count, 0);
    this.blocks = new Uint32Array(Math.ceil(this.rowCount / BLOCK_ROWS) * 4);
    this.first = new Uint32Array(Math.ceil(this.rowCount / 32));
    this.markStarts();
    return false;
  }

  /** Turns the number of rows of every path into its first place. */
  private markStarts(): void {
    const { first, rowCount, starts } = this;
    for (let path = 0; path + 1 < starts.length; path += 1) starts[path + 1]! += starts[path]!;
    for (const place of starts) if (place < rowCount) first[place >>> 5]! |= 1 << (place & 31);
  }

  /** Moves the rows of every path together, in the order of the table. */
  private* sort(): Generator<undefined, void> {
    const { columns: { points, series }, rowCount, rows: { end: last, leads: known, start: first }, starts } = this;
    const next = starts.slice();
    const [order, x, y] = [new Uint32Array(rowCount), new Uint32Array(rowCount), new Uint32Array(rowCount)];
    let valid: Uint32Array | null = null;
    const hide = (place: number) => {
      valid ??= createFullMask(rowCount, rowCount);
      valid[place >>> 5]! &= ~(1 << (place & 31));
    };
    if (known !== null) {
      const paths = [...known.keys()].filter((path) => known[path]! >= 0 && starts[path]! < starts[path + 1]!);
      const leads = points.readPositions(paths.map((path) => known[path]!));
      paths.forEach((path, index) => {
        const place = next[path]!++;
        [order[place], x[place], y[place]] = [known[path]!, leads.x[index]!, leads.y[index]!];
        if (!hasPosition(leads.valid, index)) hide(place);
      });
    }
    // The bits of the positions come in whole words.
    for (let from = first - first % 32; from < last; from += SORTED_ROWS) {
      const end = Math.min(last, from + SORTED_ROWS);
      const part = points.readRange(from, end);
      for (let row = Math.max(first, from); row < end; row += 1) {
        const place = next[series === undefined ? 0 : series[row]!]!++;
        order[place] = row;
        x[place] = part.x[row - from]!;
        y[place] = part.y[row - from]!;
        if (part.valid !== null && !hasPosition(part.valid, row - from)) hide(place);
      }
      yield;
    }
    this.order = order;
    this.places = { count: rowCount, valid, x, y };
  }
}
