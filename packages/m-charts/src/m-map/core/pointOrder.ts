import { countBits, countMaskedRows, listMaskedRows, resizeRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { keepArrays } from '../../plot-engine/core/sortThreads.js';
import { createRowValues, touchMapBuffer, type MapRowValues } from './buffers.js';
import { ColumnHash } from './columnHash.js';
import { createKernelOrder } from './kernelOrder.js';
import { canUseKernels, type PositionSource } from './mapKernels.js';
import type { MapPositions } from './mercator.js';
import type { PointSource } from './pointCulling.js';
import { encodePositions, readRows } from './positions.js';
import { RowFlags, type RowArea } from './rowFlags.js';
import { createRowScan, createTableGround, measureLongitudes, visitScan, type PointTable } from './rowScan.js';
import {
  BLOCK_ROWS, createPlaceBlocks, createSampledOrder, fillEndBlocks, fillPlaceBlocks, findBlocks, getSampleSteps, hasPosition, pickInGroup,
  type Blocks, type SampledOrder,
} from './spatialOrder.js';
import type { UnitArea } from './viewport.js';

/** More runs of rows than this cost more than drawing some rows outside of the view. */
const MAX_RUNS = 48;
/** New rows of a stream stay unsorted up to this share of the table. */
const MAX_TAIL_SHARE = 0.25;
const MIN_TAIL = 65_536;
/** So many new rows at once start with an even sample of them. */
const MIN_SAMPLED_TAIL = 65_536;
/** Up to this size later rows are always drawn above earlier ones. Every frame has room for all of them. */
const MAX_TABLE_ORDER = 100_000;
/** A new order needs the memory of the old one again. */
const MAX_JOINED_ROWS = 25_000_000;
/** The order of more rows takes too long for one frame. */
const MAX_DIRECT_ROWS = 2 ** 18;
/** Rows that show until the order is ready. */
const DRAFT_ROWS = 1_000_000;
/** A mask with a smaller share of the rows gets an order of its own, so that the GPU does not have to skip the other ones. */
const SPARSE_SHARE = 1 / 16;
/** Skipping this many hidden rows costs about as much as drawing one. */
const HIDDEN_ROWS = 8;
/** Up to this size every row is looked at to count the visible ones. An even sample tells about how many there are of more. */
const COUNTED_ROWS = 2 ** 20;
/** Masks of a frame, such as the visible and the selected rows. */
const MAX_PENDING_MASKS = 2;
/** Rows of one step, about half a millisecond. */
const STEP_ROWS = 65_536;
const HASH_ROWS = STEP_ROWS * 8;
/** Numbers of one step of a copy. */
const COPIED_WORDS = 2 ** 20;

/** First position and number of rows, one after the other, from back to front. */
type Runs = readonly number[];

/** Blocks that can have rows in an area. */
interface VisibleBlocks {
  /** The first block and the one after the last, one after the other. */
  readonly blocks: readonly number[];
  /** Visible rows in these blocks, which is an estimate for many of them. */
  readonly count: number;
  /** All rows in these blocks. */
  readonly size: number;
}

/** Positions of new rows, which have no place between the sorted ones yet. */
interface TailPart {
  readonly end: number;
  /** Whether every beginning of the part is an even sample of it. */
  readonly isSampled: boolean;
  readonly start: number;
}

/** Rows to draw in some areas. */
export interface DrawnRows {
  /** By area the runs of all visible rows of a view at rest, when there are too many for one frame. */
  readonly allRuns: readonly Runs[] | null;
  /** One bit per position for visible rows. Null when all of them are visible. */
  readonly flags: RowFlags | null;
  /** Whether rows of a stream are in front of the others, until they get their places between them. */
  readonly hasTail: boolean;
  /** An even sample that shows until the order is ready. */
  readonly isDraft: boolean;
  /** Values of all rows when `values` only has the ones of a sparse mask. A later mask needs them again. */
  readonly kept: MapRowValues | null;
  /** Rows by position. */
  readonly rows: Uint32Array;
  /** By area. */
  readonly runs: readonly Runs[];
  /** Null for a sample with all rows, and when its rows have no columns. */
  readonly source: PointSource | null;
  /** X and Y by position. */
  readonly values: MapRowValues;
  /** Drawn rows stand for this many rows. */
  readonly weight: number;
}

export interface DrawOptions {
  /** Rows that show until the order is ready. */
  readonly draftRows?: number;
  readonly ends?: MapPositions;
  /** Only rows from this position on. */
  readonly first?: number;
  /** Whether a frame can prepare the rows of some runs with these values. Otherwise it gets a coarser sample. */
  readonly hasRoom?: (values: MapRowValues, runs: readonly Runs[]) => boolean;
  /** Up to `limit` rows need no sample then, and more of them come as `allRuns`. */
  readonly isAtRest?: boolean;
  readonly limit?: number;
  /** Other rows than the visible ones, such as selected rows. The bits of this object never change. */
  readonly mask?: RowMask | undefined;
}

export interface PositionColumns {
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

export type RowVisitor = (row: number, x: number, y: number) => void;

/**
 * The rows with a position in the order in which the GPU draws them. Every
 * beginning of this order is an even sample of the rows, and close rows are next
 * to each other inside of each sample. So both a coarse image and a small
 * area only need a few runs of rows. Small tables keep the order of their rows.
 * Paths have an order of their own, so this one waits until something needs it.
 *
 * Large tables get their order in small steps, see `advance`. Until then an even
 * sample of the table stands for it, and lookups go through all rows. Everything
 * that needs more than that finishes the order at once.
 */
export class PointOrder {
  /** Of the rows that something has looked at. */
  private longitudes: PointTable['longitudes'] = { max: -Infinity, min: Infinity, rowCount: 0 };
  /** Another object as soon as other rows show. It stays the same when they only get another position. */
  contents: object = {};
  /** Changes when rows get another position in the order, also when it takes the place of a sample. */
  version = 0;
  private blocks: Blocks = new Uint32Array(0);
  private count = 0;
  private draft: DrawnRows | null = null;
  private endBlocks = new WeakMap<MapPositions, { readonly blocks: Blocks; readonly length: number; readonly version: number }>();
  private ends: readonly MapPositions[] = [];
  /** By mask, for the visible rows and for selected ones. */
  private flagsByMask = new WeakMap<RowMask, RowFlags>();
  /** The last masks. The rows that a stream adds to one keep what is known of the others. */
  private lastMasks: readonly RowMask[] = [];
  private hash: ColumnHash | null;
  /** When this order only has some rows of another one, as far as that had `rowCount` rows. */
  private origin: { readonly order: PointOrder; readonly rowCount: number; readonly rows: Uint32Array } | null = null;
  private isSorted = false;
  /** Of the last selection. */
  private area: RowArea | null = null;
  /** Positions in the order of the table, as far as something needed them. With `columns` there can be fewer than rows. */
  private known: MapPositions | null;
  private mask: RowMask | undefined;
  /** X and Y by position in the order, once that is ready. */
  places: Uint32Array = new Uint32Array(0);
  private rows: Uint32Array = new Uint32Array(0);
  /** Where each finer sample starts. */
  private starts: readonly number[] = [];
  private steps: Generator<undefined, void> | null = null;
  /** The rows behind the sorted ones. */
  private tail: readonly TailPart[] = [];
  /** Orders of the few rows that a mask lets through, or null when there are too many of them. */
  private sparseOrders = new WeakMap<RowMask, PointOrder | null>();
  /** The ones that are not ready. */
  private pending: readonly PointOrder[] = [];
  private readonly isBrief: boolean;
  private readonly values: MapRowValues;

  /**
   * With `columns` the order reads the positions on its own. `isHashed` when `matches` has to tell whether they changed.
   * An order that `isBrief` does not keep shared memory, since browsers would give that back later than the next orders need theirs.
   */
  constructor(
    positions: MapPositions | null, private columns: PositionColumns | null = null, { isBrief = false, isHashed = false }: { readonly isBrief?: boolean; readonly isHashed?: boolean } = {},
  ) {
    this.isBrief = isBrief;
    this.known = positions;
    this.hash = isHashed ? new ColumnHash() : null;
    this.values = createRowValues(2, 0, (start, count, out) => out.set(this.places.subarray(start * 2, (start + count) * 2)));
  }

  get rowCount(): number {
    return this.columns?.x.length ?? this.known!.count;
  }

  /** Positions of all rows in the order of the table, which only strokes need. */
  get positions(): MapPositions {
    return this.encode(this.rowCount);
  }

  /** For scans of all rows, which need no order. Null for small tables and without columns. */
  get table(): PointTable | null {
    const { columns, longitudes, mask, rowCount } = this;
    return columns === null || rowCount <= MAX_DIRECT_ROWS ? null : { ...columns, longitudes, mask };
  }

  /** Rows by position in this order. */
  get order(): Uint32Array {
    this.prepare();
    return this.rows;
  }

  get length(): number {
    this.prepare();
    return this.count;
  }

  /** One bit per position for visible rows. Null when all of them are visible. */
  get flags(): RowFlags | null {
    return this.getFlags(this.mask);
  }

  /** Whether `advance` has nothing to do. */
  get isSettled(): boolean {
    return this.steps === null && this.pending.length === 0;
  }

  /** Whether reading the order takes no time. */
  get isReady(): boolean {
    return this.isSorted;
  }

  /** Does a small part of the work. True when nothing is left. */
  advance(): boolean {
    if (this.steps === null) {
      const [first, ...others] = this.pending;
      if (first?.advance() === true) this.pending = others;
    } else if (this.steps.next().done === true) {
      this.steps = null;
    }
    return this.isSettled;
  }

  /** Nobody needs this order any more. */
  cancel(): void {
    this.steps?.return();
    this.steps = null;
  }

  /** Does all of the work. */
  finish(): void {
    this.prepare();
    while (!this.advance());
  }

  /** Positions of a few rows, without waiting for the other ones. */
  readPositions(rows: ArrayLike<number>): MapPositions {
    const { columns, known } = this;
    const count = rows.length;
    if (columns !== null) {
      const x = new Float64Array(count);
      const y = new Float64Array(count);
      for (let index = 0; index < count; index += 1) {
        x[index] = columns.x[rows[index]!]!;
        y[index] = columns.y[rows[index]!]!;
      }
      return encodePositions(x, y);
    }
    const x = new Uint32Array(count);
    const y = new Uint32Array(count);
    const valid = known!.valid && new Uint32Array(Math.ceil(count / 32));
    for (let index = 0; index < count; index += 1) {
      const row = rows[index]!;
      x[index] = known!.x[row]!;
      y[index] = known!.y[row]!;
      if (valid !== null && hasPosition(known!.valid, row)) valid[index >>> 5]! |= 1 << (index & 31);
    }
    return { count, valid, x, y };
  }

  /** Whether the positions still belong to these columns, which an application may have filled again. */
  matches({ x, y }: PositionColumns): boolean {
    if (this.hash === null || !this.isSorted || x.length !== this.rowCount) return false;
    const hash = new ColumnHash();
    for (let row = 0; row < x.length; row += STEP_ROWS) addToHash(hash, x, y, row);
    if (!hash.equals(this.hash)) return false;
    this.columns = { x, y };
    return true;
  }

  /** `isRefilled` when the same mask can have other bits. */
  setMask(mask: RowMask | undefined, isRefilled = false): void {
    if (mask === this.mask && !isRefilled) return;
    if (mask !== undefined && isRefilled) {
      this.flagsByMask.delete(mask);
      this.sparseOrders.delete(mask);
    }
    this.mask = mask;
    this.draft = null;
    this.pending = [];
    this.contents = {};
  }

  /** The ends of strokes that use this order. Their blocks belong to its work. */
  setEnds(ends: readonly MapPositions[]): void {
    this.ends = ends;
  }

  /** New rows at the end of the table. The rows before them stay as they are. */
  append(columns: PositionColumns, mask: RowMask | undefined): void {
    const count = this.rowCount;
    this.columns = columns;
    this.hash = null;
    this.follow(count, mask);
  }

  /** Like `append`, with the positions of all rows. */
  extend(positions: MapPositions, mask: RowMask | undefined): void {
    const { count } = this.known!;
    this.known = positions;
    this.follow(count, mask);
  }

  private follow(count: number, mask: RowMask | undefined): void {
    this.setMask(mask, true);
    if (!this.isSorted) return;
    this.addRows(count);
    if (this.steps !== null || !this.hasLongTail()) return;
    this.steps = this.run();
    // The order before stays in use while the new one is under way.
    if (this.rowCount <= MAX_DIRECT_ROWS) while (!this.advance());
  }

  /** Gives the rows of a stream their places between the others, in steps. False when there is nothing to do. */
  join(): boolean {
    if (!this.isSorted || this.tail.length === 0 || this.rowCount <= MAX_TABLE_ORDER || this.rowCount > MAX_JOINED_ROWS) return false;
    this.steps ??= this.run();
    return true;
  }

  /**
   * Rows inside of areas around an origin. Samples them evenly when an area has
   * more than `budget`. With `ends` every row is a line to its end.
   */
  getDrawn(
    areas: readonly (UnitArea | null)[], originX: number, originY: number, budget: number,
    { draftRows = DRAFT_ROWS, ends, first = 0, hasRoom = () => true, isAtRest = false, limit = Infinity, mask = this.mask }: DrawOptions = {},
  ): DrawnRows {
    if (!this.isSorted && this.rowCount > MAX_DIRECT_ROWS) {
      this.start();
      const { draft } = this;
      const { runs, ...drawn } = this.draft = draft ?? this.createDraft(draftRows);
      return { ...drawn, runs: areas.map(() => runs[0]!) };
    }
    this.draft = null;
    const sparse = mask === undefined || ends !== undefined ? null : this.getSparseOrder(mask);
    if (sparse?.isReady === true) return { ...sparse.getDrawn(areas, originX, originY, budget, { hasRoom, isAtRest, limit }), kept: this.values };
    const visible = areas.map((area) => this.findVisible(area, originX, originY, mask, first, ends));
    const count = Math.max(...visible.map((blocks) => blocks.count));
    const size = limit === Infinity ? 0 : Math.max(...visible.map((blocks) => blocks.size));
    const isComplete = isAtRest && count <= limit && size <= limit * HIDDEN_ROWS;
    let steps = isComplete ? 0 : Math.max(this.getSteps(count, budget), this.getSteps(size, budget * HIDDEN_ROWS));
    const getRuns = () => visible.map(({ blocks }) => this.getRuns(blocks, steps, first));
    let runs = getRuns();
    for (const last = this.getMostSteps(); steps < last && !hasRoom(this.values, runs); runs = getRuns()) steps += 1;
    return {
      allRuns: isAtRest && !(isComplete && steps === 0) ? visible.map(({ blocks }) => this.getRuns(blocks, 0, first)) : null,
      flags: this.getFlags(mask),
      hasTail: this.tail.length > 0,
      isDraft: false,
      kept: null,
      rows: this.rows,
      runs,
      source: { blocks: this.blocks, places: this.places, table: null },
      values: this.values,
      weight: 2 ** steps,
    };
  }

  private findVisible(area: UnitArea | null, originX: number, originY: number, mask: RowMask | undefined, first: number, ends?: MapPositions): VisibleBlocks {
    this.prepare();
    const flags = this.getFlags(mask);
    const from = Math.floor(first / BLOCK_ROWS);
    const all = this.getBlocks(ends);
    // The same object has its groups of blocks already.
    const blocks = from === 0 ? findBlocks(all, area, originX, originY) : findBlocks(all.subarray(from * 4), area, originX, originY).map((block) => block + from);
    let size = 0;
    for (let index = 0; index < blocks.length; index += 2) size += (blocks[index + 1]! - blocks[index]!) * BLOCK_ROWS;
    if (flags === null) return { blocks, count: size, size };
    if (size <= COUNTED_ROWS) return countVisible(flags, blocks);
    // The coarser samples together are an even sample as well.
    const end = Math.max(0, ...this.starts.filter((start) => start <= COUNTED_ROWS));
    const sample = countVisible(flags, blocks, Math.floor(end / BLOCK_ROWS));
    return { blocks, count: sample.rows === 0 ? size : size * sample.count / sample.rows, size };
  }

  /** How often a sample leaves out every second row to stay below a budget. */
  private getSteps(count: number, budget: number): number {
    return Math.min(this.getMostSteps(), getSteps(count, budget));
  }

  private getMostSteps(): number {
    return this.tail.some(({ isSampled }) => isSampled) ? getSampleSteps(this.count) : this.starts.length - 1;
  }

  /**
   * The rows of a sample that leaves out every second row for some `steps`. Coarser
   * samples are in front of finer ones: more rows follow behind the ones that show,
   * and neighbors along the curve do not cover each other like scales.
   */
  private getRuns(blocks: readonly number[], steps: number, first: number): Runs {
    const { count: length, starts } = this;
    const last = starts.length - 1;
    const sorted = starts[last]!;
    const ranges: (readonly [number, number])[] = steps === 0 ? [[sorted, length]]
      : this.tail.map(({ end, isSampled, start }) => [start, isSampled ? start + Math.ceil((end - start) / 2 ** steps) : end]);
    for (let level = 0; level <= Math.max(0, last - steps); level += 1) ranges.unshift([starts[level - 1] ?? 0, starts[level]!]);
    for (let gap = 1; ; gap *= 4) {
      const runs: number[] = [];
      for (const [begin, end] of ranges) {
        const start = Math.max(begin, first);
        const own = runs.length;
        for (let index = findBlock(blocks, Math.floor(start / BLOCK_ROWS)); index < blocks.length; index += 2) {
          const from = Math.max(start, blocks[index]! * BLOCK_ROWS);
          const to = Math.min(end, blocks[index + 1]! * BLOCK_ROWS);
          if (from >= end) break;
          const before = runs.length - 2;
          if (before >= own && from - (runs[before]! + runs[before + 1]!) <= gap * BLOCK_ROWS) runs[before + 1] = to - runs[before]!;
          else runs.push(from, to - from);
        }
      }
      if (runs.length <= Math.max(MAX_RUNS, ranges.length) * 2) return runs;
    }
  }

  /** Bounds of every `BLOCK_ROWS` positions of the order. */
  getBlocks(ends?: MapPositions): Blocks {
    this.prepare();
    if (ends === undefined) return this.blocks;
    const known = this.findEndBlocks(ends);
    if (known?.length === this.count) return known.blocks;
    // New rows only change the last block and the ones after it.
    const from = known === undefined ? 0 : known.length - known.length % BLOCK_ROWS;
    const blocks = new Uint32Array(Math.ceil(this.count / BLOCK_ROWS) * 4);
    if (known !== undefined) blocks.set(known.blocks.subarray(0, from / BLOCK_ROWS * 4));
    fillEndBlocks(blocks, { blocks: this.blocks, order: this.rows, places: this.places }, ends, from, this.count);
    this.endBlocks.set(ends, { blocks, length: this.count, version: this.version });
    return blocks;
  }

  /** Visits all rows that can be inside of an area, and some around it, with their positions. */
  visitRows(area: UnitArea, originX: number, originY: number, visit: RowVisitor, ends?: MapPositions): void {
    if (this.isSorted || this.rowCount <= MAX_DIRECT_ROWS) {
      const { length, order, places } = this;
      const blocks = findBlocks(this.getBlocks(ends), area, originX, originY);
      for (let index = 0; index < blocks.length; index += 2) {
        const end = Math.min(length, blocks[index + 1]! * BLOCK_ROWS);
        for (let position = blocks[index]! * BLOCK_ROWS; position < end; position += 1) visit(order[position]!, places[position * 2]!, places[position * 2 + 1]!);
      }
      return;
    }
    const { table } = this;
    if (table !== null && ends === undefined) {
      for (const work = measureLongitudes(table); work.next().done !== true;);
      const { grid, turns } = createTableGround(area, originX, originY, table);
      grid.cells.fill(1);
      if (turns.length > 0) for (const work = visitScan(table, createRowScan(table, undefined, grid, turns), visit); work.next().done !== true;);
      return;
    }
    const { count, valid, x, y } = this.positions;
    if (ends !== undefined) {
      for (let row = 0; row < count; row += 1) if (hasPosition(valid, row)) visit(row, x[row]!, y[row]!);
      return;
    }
    // One comparison for each axis, since a difference below 0 turns into a large number.
    const minX = Math.floor(originX + area.minX);
    const width = Math.ceil(area.maxX - area.minX) + 1;
    const minY = Math.floor(originY + area.minY);
    const maxY = Math.ceil(originY + area.maxY);
    for (let row = 0; row < count; row += 1) {
      const py = y[row]!;
      if (py >= minY && py <= maxY && (x[row]! - minX) >>> 0 <= width && hasPosition(valid, row)) visit(row, x[row]!, py);
    }
  }

  private prepare(): void {
    if (this.isSorted) return;
    this.start();
    while (!this.isSorted) this.advance();
  }

  start(): void {
    if (!this.isSorted) this.steps ??= this.run();
  }

  /** Positions of at least the first `count` rows in the order of the table. */
  encode(count: number): MapPositions {
    const { columns, known } = this;
    if (columns === null || (known !== null && known.count >= count)) return known!;
    return this.known = encodePositions(columns.x, columns.y, { capacity: columns.x.length, end: count, previous: known ?? undefined, start: known?.count ?? 0 });
  }

  /** Positions of some rows, without keeping them. `from` is a multiple of 32. */
  readRange(from: number, end: number): MapPositions {
    const { columns, known } = this;
    if (known !== null && known.count >= end) {
      const { valid, x, y } = known;
      return { count: end - from, valid: valid && valid.subarray(from / 32, Math.ceil(end / 32)), x: x.subarray(from, end), y: y.subarray(from, end) };
    }
    return encodePositions(readRows(columns!.x, from, end), readRows(columns!.y, from, end));
  }

  private* run(): Generator<undefined, void> {
    if (this.origin !== null && !this.isSorted) yield* this.copyPositions(this.origin);
    // Rows that a stream adds meanwhile end this.
    for (let row = 0; this.hash !== null && row < this.rowCount; row += STEP_ROWS) {
      addToHash(this.hash, this.columns!.x, this.columns!.y, row);
      if (row % HASH_ROWS === 0) yield;
    }
    do {
      // Rows that follow meanwhile are not part of it.
      const count = this.rowCount;
      let sorted = yield* this.sort(count);
      if (this.origin !== null) {
        const { rows } = this.origin;
        for (let index = 0; index < sorted.length; index += 1) sorted.order[index] = rows[sorted.order[index]!]!;
      }
      if (this.isBrief && !this.isSorted) sorted = yield* copyOrder(sorted);
      const endBlocks = new Map<MapPositions, Blocks>();
      for (const ends of count > MAX_DIRECT_ROWS ? this.ends : []) {
        const blocks = new Uint32Array(sorted.blocks.length);
        for (let from = 0; from < sorted.length; from += STEP_ROWS) {
          fillEndBlocks(blocks, sorted, ends, from, Math.min(sorted.length, from + STEP_ROWS));
          yield;
        }
        endBlocks.set(ends, blocks);
      }
      this.version += 1;
      for (const [ends, blocks] of endBlocks) this.endBlocks.set(ends, { blocks, length: sorted.length, version: this.version });
      this.draft = null;
      this.forgetMasks();
      this.starts = sorted.starts;
      if (this.isSorted) this.replaceRows(sorted);
      else {
        this.isSorted = true;
        this.blocks = sorted.blocks;
        this.count = this.values.length = sorted.length;
        this.places = sorted.places;
        this.rows = sorted.order;
        this.addRows(count);
      }
      touchMapBuffer(this.values);
      yield;
    } while (this.hasLongTail());
  }

  /** The rows behind the sorted ones keep their positions, since a new order has as many rows as the old one had until then. */
  private replaceRows({ blocks, length, memory, order, places }: SampledOrder): void {
    // Nothing of these columns is kept.
    [this.blocks, this.places, this.rows] = [this.blocks, this.places, this.rows].map((values) => extendColumn(values, values.length, 0)) as [Blocks, Uint32Array, Uint32Array];
    this.rows.set(order.subarray(0, length));
    this.places.set(places.subarray(0, length * 2));
    this.blocks.set(blocks);
    if (memory !== undefined) keepArrays([memory]);
    this.tail = this.tail.flatMap((part) => (part.end <= length ? [] : [{ ...part, start: Math.max(part.start, length) }]));
    // This block can also have rows from behind.
    const start = length - length % BLOCK_ROWS;
    if (start < length) fillPlaceBlocks(this.blocks, this.places, start, Math.min(this.count, start + BLOCK_ROWS));
  }

  /** Leaves out the rows without a position. */
  private* copyPositions({ order, rowCount, rows }: NonNullable<PointOrder['origin']>): Generator<undefined, void> {
    const { x, y } = this.known!;
    let count = 0;
    for (let start = 0; start < rows.length; start += STEP_ROWS) {
      count = addPositions(order.readPositions(rows.subarray(start, start + STEP_ROWS)), rows.subarray(start, start + STEP_ROWS), { count, rows, x, y });
      yield;
    }
    this.known = { count, valid: null, x: x.subarray(0, count), y: y.subarray(0, count) };
    this.origin = { order, rowCount, rows: rows.subarray(0, count) };
  }

  /** Goes on with the rows that the other order has meanwhile. False when the work for this one has started without them. */
  private followOrigin(mask: RowMask): boolean {
    const { order, rowCount: first, rows: known } = this.origin!;
    if (first === order.rowCount) return true;
    if (!this.isSorted) return false;
    const word = first >>> 5;
    const added = listMaskedRows(mask.subarray(word), word).filter((row) => row >= first);
    const { count } = this.known!;
    const [rows, x, y] = [known, this.known!.x, this.known!.y].map((values) => extendColumn(values as Uint32Array, count + added.length)) as [Uint32Array, Uint32Array, Uint32Array];
    const next = addPositions(order.readPositions(added), added, { count, rows, x, y });
    this.known = { count: next, valid: null, x: x.subarray(0, next), y: y.subarray(0, next) };
    this.origin = { order, rowCount: order.rowCount, rows: rows.subarray(0, next) };
    this.follow(count, undefined);
    return true;
  }

  /** Orders the first `count` rows. */
  private* sort(count: number): Generator<undefined, SampledOrder> {
    const { columns, known } = this;
    if (count <= MAX_TABLE_ORDER) {
      this.encode(count);
      return createTableOrder({ ...this.known!, count });
    }
    const source: PositionSource = known !== null && known.count >= count
      ? { count, isEncoded: true, mask: known.valid, x: known.x, y: known.y } : { count, isEncoded: false, ...columns! };
    if (canUseKernels(source)) return yield* createKernelOrder(source);
    for (let end = known?.count ?? 0; end < count;) {
      this.encode(end = Math.min(count, end + STEP_ROWS));
      yield;
    }
    return yield* createSampledOrder({ ...this.known!, count });
  }

  /** Where the rows of a selection are, so that their highlights only have to look there. */
  setArea(area: RowArea): void {
    this.area = area;
  }

  /** After rows got another position. */
  private forgetMasks(): void {
    this.area = null;
    this.pending = [];
    this.lastMasks = [];
    this.flagsByMask = new WeakMap();
    this.sparseOrders = new WeakMap();
  }

  /** The rows of a mask on their own, when there are only a few of them. Takes some steps for many of them. */
  private getSparseOrder(mask: RowMask): PointOrder | null {
    this.prepare();
    this.adoptMask(mask);
    let sparse = this.sparseOrders.get(mask);
    if (sparse === null) return null;
    if (sparse?.followOrigin(mask) === true) {
      if (!sparse.isSettled && !this.pending.includes(sparse)) this.pending = [sparse, ...this.pending].slice(0, MAX_PENDING_MASKS);
      return sparse;
    }
    sparse = null;
    const size = this.count > MAX_DIRECT_ROWS ? countMaskedRows(mask, this.rowCount) : Infinity;
    if (size <= this.count * SPARSE_SHARE) {
      sparse = new PointOrder({ count: size, valid: null, x: new Uint32Array(size), y: new Uint32Array(size) });
      sparse.origin = { order: this, rowCount: this.rowCount, rows: rowMaskToIndices(resizeRowMask(mask, this.rowCount)) };
      if (size <= MAX_DIRECT_ROWS) sparse.finish();
      else this.pending = [sparse, ...this.pending].slice(0, MAX_PENDING_MASKS);
      sparse.start();
    }
    this.sparseOrders.set(mask, sparse);
    return sparse;
  }

  /** Goes on with what is known of the mask with the first rows of this one. */
  private adoptMask(mask: RowMask): void {
    const { flagsByMask, lastMasks, sparseOrders } = this;
    if (lastMasks.includes(mask)) return;
    const last = lastMasks.find((other) => continues(mask, other));
    this.lastMasks = [mask, ...lastMasks.filter((other) => other !== last)].slice(0, MAX_PENDING_MASKS);
    if (last === undefined) return;
    const [flags, sparse] = [flagsByMask.get(last), sparseOrders.get(last)];
    if (flags !== undefined) flagsByMask.set(mask, flags);
    if (sparse !== undefined) sparseOrders.set(mask, sparse);
    flagsByMask.delete(last);
    sparseOrders.delete(last);
  }

  private hasLongTail(): boolean {
    const sorted = this.starts.at(-1)!;
    return this.count - sorted > Math.max(MIN_TAIL, sorted * MAX_TAIL_SHARE);
  }

  /** Puts the rows from `start` on behind the other ones. */
  private addRows(start: number): void {
    const { columns, known, origin, rowCount: end } = this;
    if (start === end) return;
    this.area = null;
    const isKnown = known !== null && known.count >= end;
    const { valid, x, y } = isKnown ? known : encodePositions(getTail(columns!.x, start), getTail(columns!.y, start));
    const first = isKnown ? 0 : start;
    const last = this.count;
    const room = last + end - start;
    const places = this.places = extendColumn(this.places, room * 2, last * 2);
    const rows = this.rows = extendColumn(this.rows, room, last);
    const add = (from: number, to: number) => {
      let { count } = this;
      for (let row = from; row < to; row += 1) {
        if (!hasPosition(valid, row - first)) continue;
        places[count * 2] = x[row - first]!;
        places[count * 2 + 1] = y[row - first]!;
        rows[count++] = origin === null ? row : origin.rows[row]!;
      }
      this.count = count;
    };
    const isSampled = end - start >= MIN_SAMPLED_TAIL && end > MAX_TABLE_ORDER;
    if (isSampled) {
      // Rows that follow each other are often close to each other as well, so whole blocks of them change places.
      const blocks = Math.ceil((end - start) / BLOCK_ROWS);
      const step = getSpreadStep(blocks);
      for (let index = 0, block = 0; index < blocks; index += 1, block = (block + step) % blocks) {
        add(start + block * BLOCK_ROWS, Math.min(end, start + (block + 1) * BLOCK_ROWS));
      }
    } else add(start, end);
    const before = this.tail.at(-1);
    this.tail = !isSampled && before?.isSampled === false ? [...this.tail.slice(0, -1), { ...before, end: this.count }]
      : [...this.tail, { end: this.count, isSampled, start: last }];
    this.values.length = this.count;
    this.addBlocks(last);
  }

  /** Measures the blocks from a position on. */
  private addBlocks(position: number): void {
    this.blocks = extendColumn(this.blocks, Math.ceil(this.count / BLOCK_ROWS) * 4, Math.floor(position / BLOCK_ROWS) * 4);
    fillPlaceBlocks(this.blocks, this.places, position - position % BLOCK_ROWS, this.count);
  }

  private findEndBlocks(ends: MapPositions) {
    const known = this.endBlocks.get(ends);
    return known?.version === this.version ? known : undefined;
  }

  /** One of every so many visible rows, up to `maxRows`. */
  private createDraft(maxRows: number): DrawnRows {
    const { columns, known, mask, rowCount } = this;
    const valid = columns === null ? known!.valid : null;
    const getWord = mask === undefined && valid === null ? null
      : (index: number) => (mask === undefined ? -1 : mask[index]!) & (valid === null ? -1 : valid[index]!) &
        (index === rowCount >>> 5 ? (1 << (rowCount & 31)) - 1 : 0xffff_ffff);
    const words = Math.ceil(rowCount / 32);
    let count = rowCount;
    if (getWord !== null) {
      count = 0;
      for (let index = 0; index < words; index += 1) count += countBits(getWord(index));
    }
    const weight = 2 ** getSteps(count, Math.min(DRAFT_ROWS, maxRows));
    const picked = new Uint32Array(Math.ceil(count / weight));
    let total = 0;
    const getPlace = () => Math.min(count - 1, total * weight + pickInGroup(total, weight));
    if (getWord === null) {
      for (; total < picked.length; total += 1) picked[total] = getPlace();
    } else {
      let seen = 0;
      for (let index = 0, next = getPlace(); index < words && total < picked.length; index += 1) {
        let bits = getWord(index);
        const size = countBits(bits);
        for (let place = seen; next < seen + size && total < picked.length; next = getPlace()) {
          for (; place < next; place += 1) bits &= bits - 1;
          picked[total] = index * 32 + 31 - Math.clz32(bits & -bits);
          total += 1;
        }
        seen += size;
      }
    }
    const read = this.readPositions(picked);
    const words32 = new Uint32Array(total * 2);
    let length = 0;
    for (let index = 0; index < total; index += 1) {
      if (!hasPosition(read.valid, index)) continue;
      picked[length] = picked[index]!;
      words32[length * 2] = read.x[index]!;
      words32[length * 2 + 1] = read.y[index]!;
      length += 1;
    }
    this.version += 1;
    return {
      allRuns: null, flags: null, hasTail: false, isDraft: true, kept: null, rows: picked, runs: [length === 0 ? [] : [0, length]], weight,
      source: columns === null || weight === 1 ? null : { blocks: this.blocks, places: this.places, table: this.table },
      values: createRowValues(2, length, (start, size, out) => out.set(words32.subarray(start * 2, (start + size) * 2))),
    };
  }

  private getFlags(mask: RowMask | undefined): RowFlags | null {
    if (mask === undefined) return null;
    this.prepare();
    this.adoptMask(mask);
    let flags = this.flagsByMask.get(mask);
    if (flags === undefined) this.flagsByMask.set(mask, flags = new RowFlags(mask, this.rows, this.count, this.area));
    return flags.length < this.count ? flags.extend(mask, this.rows, this.count) : flags;
  }
}

/** Counts the visible rows of some blocks before the block `end`, and leaves out the ones without any. */
function countVisible(flags: RowFlags, blocks: readonly number[], end = Infinity): VisibleBlocks & { readonly rows: number } {
  const visible: number[] = [];
  let [count, rows, size] = [0, 0, 0];
  for (let index = 0; index < blocks.length && blocks[index]! < end; index += 2) {
    const last = Math.min(end, blocks[index + 1]!);
    rows += (last - blocks[index]!) * BLOCK_ROWS;
    for (let block = blocks[index]!; block < last; block += 1) {
      const own = flags.countBlock(block);
      if (own === 0) continue;
      count += own;
      size += BLOCK_ROWS;
      if (visible.at(-1) === block) visible[visible.length - 1] = block + 1;
      else visible.push(block, block + 1);
    }
  }
  return { blocks: visible, count, rows, size };
}

/** Adds the rows with a position behind the first `count` ones. Returns how many there are then. */
function addPositions(
  { valid, x, y }: MapPositions, added: Uint32Array, target: { readonly count: number; readonly rows: Uint32Array; readonly x: Uint32Array; readonly y: Uint32Array },
): number {
  let { count } = target;
  for (let index = 0; index < added.length; index += 1) {
    if (!hasPosition(valid, index)) continue;
    target.x[count] = x[index]!;
    target.y[count] = y[index]!;
    target.rows[count++] = added[index]!;
  }
  return count;
}

/** The values from a row on. */
const getTail = (values: ArrayLike<number>, start: number): ArrayLike<number> =>
  ArrayBuffer.isView(values) ? (values as Float64Array).subarray(start) : Array.prototype.slice.call(values, start) as number[];

/** Steps of this size from place to place visit all of them, and spread evenly from the start. */
function getSpreadStep(places: number): number {
  const getDivisor = (left: number, right: number): number => (right === 0 ? left : getDivisor(right, left % right));
  let step = Math.max(1, Math.round(places * 0.618));
  while (getDivisor(places, step) !== 1) step += 1;
  return step;
}

const getSteps = (count: number, budget: number): number => Math.max(0, Math.ceil(Math.log2(count / budget)));

/** Index of the first pair that ends behind a block. */
function findBlock(blocks: readonly number[], block: number): number {
  let [low, high] = [0, blocks.length / 2];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (blocks[middle * 2 + 1]! > block) high = middle;
    else low = middle + 1;
  }
  return low * 2;
}

function addToHash(hash: ColumnHash, x: ArrayLike<number>, y: ArrayLike<number>, start: number): void {
  const end = Math.min(x.length, start + STEP_ROWS);
  hash.add(x, start, end);
  hash.add(y, start, end);
}

/** Puts an order into arrays of its own, so that the next one can have its shared memory. */
function* copyOrder(sorted: SampledOrder): Generator<undefined, SampledOrder> {
  const { memory } = sorted;
  if (memory === undefined) return sorted;
  try {
    const copies: Uint32Array[] = [];
    for (const values of [sorted.order, sorted.places]) {
      const copy = new Uint32Array(values.length);
      for (let from = 0; from < values.length; from += COPIED_WORDS) {
        copy.set(values.subarray(from, from + COPIED_WORDS), from);
        yield;
      }
      copies.push(copy);
    }
    return { blocks: sorted.blocks, length: sorted.length, order: copies[0]!, places: copies[1]!, starts: sorted.starts };
  } finally {
    keepArrays([memory]);
  }
}

/** The rows with a position as they follow in the table. */
function createTableOrder({ count, valid, x, y }: MapPositions): SampledOrder {
  const order = new Uint32Array(count);
  const places = new Uint32Array(count * 2);
  let length = 0;
  for (let row = 0; row < count; row += 1) {
    if (!hasPosition(valid, row)) continue;
    places[length * 2] = x[row]!;
    places[length * 2 + 1] = y[row]!;
    order[length++] = row;
  }
  return { blocks: createPlaceBlocks(places, length), length, order, places, starts: new Array<number>(getSampleSteps(0) + 1).fill(length) };
}
