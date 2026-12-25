import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { createMapBuffer, createRowValues, touchMapBuffer, type MapBuffer, type MapRowValues } from './buffers.js';
import { ColumnHash } from './columnHash.js';
import { encodePositions, type MapPositions } from './mercator.js';
import {
  BLOCK_ROWS, createBlocks, createBlockTest, createSampledOrder, fillBlocks, hasPosition, MAX_STEPS, pickInGroup, type Blocks, type SampledOrder,
} from './spatialOrder.js';
import type { UnitArea } from './viewport.js';

/** More runs of rows than this cost more than drawing some rows outside of the view. */
const MAX_RUNS = 48;
/** New rows of a stream stay unsorted up to this share of the table. */
const MAX_TAIL_SHARE = 0.25;
const MIN_TAIL = 65_536;
/** Up to this size later rows are always drawn above earlier ones. Every frame has room for all of them. */
const MAX_TABLE_ORDER = 100_000;
/** The order of more rows takes too long for one frame. */
const MAX_DIRECT_ROWS = 2 ** 18;
/** Rows that show until the order is ready. */
const DRAFT_ROWS = 1_000_000;
/** Rows of one step, about half a millisecond. */
const STEP_ROWS = 65_536;

export interface VisibleRuns {
  /** Drawn rows stand for this many rows. */
  readonly weight: number;
  /** First position and number of rows, one after the other. */
  readonly runs: readonly number[];
}

/** Rows to draw. */
export interface DrawnRows extends VisibleRuns {
  /** One bit per position for visible rows. Null when all of them are visible. */
  readonly flags: MapBuffer | null;
  /** An even sample that shows until the order is ready. */
  readonly isDraft: boolean;
  /** Rows by position. */
  readonly rows: Uint32Array;
  /** X and Y by position. */
  readonly values: MapRowValues;
}

export interface PositionColumns {
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

type RowVisitor = (row: number) => void;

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
  /** Changes when rows get another position in the order, also when it takes the place of a sample. */
  version = 0;
  /** Visible rows of each block. Null when all of them are visible. */
  private active: Uint8Array | null = null;
  private blocks: Blocks = new Uint32Array(0);
  private count = 0;
  private draft: DrawnRows | null = null;
  private endBlocks = new WeakMap<MapPositions, { readonly blocks: Blocks; readonly length: number; readonly version: number }>();
  private ends: readonly MapPositions[] = [];
  private hash: ColumnHash | null;
  private hasFlags = false;
  private isSorted = false;
  /** Positions of all rows, or of the first ones while there are more in `columns`. */
  private known: MapPositions;
  private mask: RowMask | undefined;
  private rowFlags: MapBuffer | null = null;
  private rows: Uint32Array = new Uint32Array(0);
  /** Where each finer sample starts. */
  private starts: readonly number[] = [];
  private steps: Generator<undefined, void> | null = null;
  private readonly values: MapRowValues;

  /** With `columns` the order reads the positions on its own. `isHashed` when `matches` has to tell whether they changed. */
  constructor(positions: MapPositions | null, private columns: PositionColumns | null = null, isHashed = false) {
    this.known = positions ?? encodePositions(columns!.x, columns!.y, { capacity: columns!.x.length, end: 0 });
    this.hash = isHashed ? new ColumnHash() : null;
    this.values = createRowValues(2, 0, (start, count, out) => {
      const { known: { x, y }, rows } = this;
      for (let index = 0; index < count; index += 1) {
        const row = rows[start + index]!;
        out[index * 2] = x[row]!;
        out[index * 2 + 1] = y[row]!;
      }
    });
  }

  get rowCount(): number {
    return this.columns?.x.length ?? this.known.count;
  }

  /** Positions of all rows. */
  get positions(): MapPositions {
    while (this.columns !== null) this.encode();
    return this.known;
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
  get flags(): MapBuffer | null {
    this.prepare();
    this.updateFlags();
    return this.rowFlags;
  }

  /** Whether `advance` has nothing to do. */
  get isSettled(): boolean {
    return this.steps === null;
  }

  /** Whether reading the order takes no time. */
  get isReady(): boolean {
    return this.isSorted;
  }

  /** Does a small part of the work. True when nothing is left. */
  advance(): boolean {
    if (this.steps?.next().done === true) this.steps = null;
    return this.steps === null;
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
    const valid = known.valid && new Uint32Array(Math.ceil(count / 32));
    for (let index = 0; index < count; index += 1) {
      const row = rows[index]!;
      x[index] = known.x[row]!;
      y[index] = known.y[row]!;
      if (valid !== null && hasPosition(known.valid, row)) valid[index >>> 5]! |= 1 << (index & 31);
    }
    return { count, valid, x, y };
  }

  /** Whether the positions still belong to these columns, which an application may have filled again. */
  matches({ x, y }: PositionColumns): boolean {
    if (this.hash === null || this.columns !== null || x.length !== this.known.count) return false;
    const hash = new ColumnHash();
    for (let row = 0; row < x.length; row += STEP_ROWS) addToHash(hash, x, y, row);
    return hash.equals(this.hash);
  }

  /** `isRefilled` when the same mask can have other bits. */
  setMask(mask: RowMask | undefined, isRefilled = false): void {
    if (mask === this.mask && !isRefilled) return;
    this.mask = mask;
    this.hasFlags = false;
    this.draft = null;
  }

  /** The ends of strokes that use this order. Their blocks belong to its work. */
  setEnds(ends: readonly MapPositions[]): void {
    this.ends = ends;
  }

  /** New rows at the end of the table. The rows before them stay as they are. */
  append(columns: PositionColumns, mask: RowMask | undefined): void {
    if (this.columns === null) {
      this.extend(encodePositions(columns.x, columns.y, { previous: this.known, start: this.known.count }), mask);
    } else {
      this.columns = columns;
      this.setMask(mask);
    }
    this.hash = null;
  }

  /** Like `append`, with the positions of all rows. */
  extend(positions: MapPositions, mask: RowMask | undefined): void {
    const { count } = this.known;
    this.known = positions;
    this.setMask(mask, true);
    if (!this.isSorted) return;
    this.addRows(count);
    if (this.steps !== null || !this.hasLongTail()) return;
    this.steps = this.run();
    // The order before stays in use while the new one is under way.
    if (positions.count <= MAX_DIRECT_ROWS) while (!this.advance());
  }

  /**
   * Rows inside of an area around an origin. Samples them evenly when there are
   * more than `budget`. With `ends` every row is a line to its end.
   */
  getDrawn(area: UnitArea | null, originX: number, originY: number, budget: number, ends?: MapPositions): DrawnRows {
    if (!this.isSorted && this.rowCount > MAX_DIRECT_ROWS) {
      this.start();
      return this.draft ??= this.createDraft();
    }
    this.draft = null;
    const runs = this.getVisible(area, originX, originY, budget, ends);
    return { ...runs, flags: this.flags, isDraft: false, rows: this.rows, values: this.values };
  }

  /** The same as positions in the order, which has to be ready. */
  getVisible(area: UnitArea | null, originX: number, originY: number, budget: number, ends?: MapPositions): VisibleRuns {
    this.prepare();
    this.updateFlags();
    const { active, count: length, starts } = this;
    const isVisible = createBlockTest(this.getBlocks(ends), area, originX, originY);
    const blockCount = Math.ceil(length / BLOCK_ROWS);
    const visible: number[] = [];
    let count = 0;
    for (let block = 0; block < blockCount; block += 1) {
      if ((active !== null && active[block] === 0) || !isVisible(block)) continue;
      count += active === null ? BLOCK_ROWS : active[block]!;
      const last = visible.length - 1;
      if (last >= 0 && visible[last] === block) visible[last] = block + 1;
      else visible.push(block, block + 1);
    }
    const steps = getSteps(count, budget);
    const sampleEnd = starts[MAX_STEPS - steps]!;
    const sorted = starts.at(-1)!;
    for (let gap = 1; ; gap *= 4) {
      const runs: number[] = [];
      const add = (from: number, to: number) => {
        if (from >= to) return;
        const last = runs.length - 2;
        if (last >= 0 && from - (runs[last]! + runs[last + 1]!) <= gap * BLOCK_ROWS) {
          runs[last + 1] = to - runs[last]!;
        } else {
          runs.push(from, to - from);
        }
      };
      for (let index = 0; index < visible.length; index += 2) {
        const from = visible[index]! * BLOCK_ROWS;
        const to = Math.min(length, visible[index + 1]! * BLOCK_ROWS);
        add(from, Math.min(to, sampleEnd));
        // Rows of a stream are not part of a sample yet.
        add(Math.max(from, steps === 0 ? sampleEnd : sorted), to);
      }
      if (runs.length <= MAX_RUNS * 2) return { runs, weight: 2 ** steps };
    }
  }

  /** Bounds of every `BLOCK_ROWS` positions of the order. */
  getBlocks(ends?: MapPositions): Blocks {
    this.prepare();
    if (ends === undefined) return this.blocks;
    const known = this.findEndBlocks(ends);
    if (known?.length === this.count) return known.blocks;
    // New rows only change the last block and the ones after it.
    const previous = known?.blocks.subarray(0, Math.floor(known.length / BLOCK_ROWS) * 4);
    const blocks = createBlocks(this.positions, this.rows, this.count, { ends, previous });
    this.endBlocks.set(ends, { blocks, length: this.count, version: this.version });
    return blocks;
  }

  /** Visits all rows that can be inside of an area, and some around it. */
  visitRows(area: UnitArea, originX: number, originY: number, visit: RowVisitor, ends?: MapPositions): void {
    if (this.isSorted || this.rowCount <= MAX_DIRECT_ROWS) {
      const { length, order } = this;
      const isVisible = createBlockTest(this.getBlocks(ends), area, originX, originY);
      for (let block = 0; block * BLOCK_ROWS < length; block += 1) {
        if (!isVisible(block)) continue;
        const end = Math.min(length, (block + 1) * BLOCK_ROWS);
        for (let position = block * BLOCK_ROWS; position < end; position += 1) visit(order[position]!);
      }
      return;
    }
    const { count, valid, x, y } = this.positions;
    if (ends !== undefined) {
      for (let row = 0; row < count; row += 1) if (hasPosition(valid, row)) visit(row);
      return;
    }
    // One comparison for each axis, since a difference below 0 turns into a large number.
    const minX = Math.floor(originX + area.minX);
    const width = Math.ceil(area.maxX - area.minX) + 1;
    const minY = Math.floor(originY + area.minY);
    const maxY = Math.ceil(originY + area.maxY);
    for (let row = 0; row < count; row += 1) {
      const py = y[row]!;
      if (py >= minY && py <= maxY && (x[row]! - minX) >>> 0 <= width && hasPosition(valid, row)) visit(row);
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

  private encode(): void {
    const { x, y } = this.columns!;
    const start = this.known.count;
    const end = Math.min(x.length, start + STEP_ROWS);
    if (this.hash !== null) addToHash(this.hash, x, y, start);
    this.known = encodePositions(x, y, { end, previous: this.known, start });
    if (end === x.length) this.columns = null;
  }

  private* run(): Generator<undefined, void> {
    while (this.columns !== null) {
      this.encode();
      yield;
    }
    do {
      // Rows that follow meanwhile are not part of it.
      const { known } = this;
      const sorted = known.count <= MAX_TABLE_ORDER ? createTableOrder(known) : yield* createSampledOrder(known);
      const endBlocks = new Map<MapPositions, Blocks>();
      for (const ends of known.count > MAX_DIRECT_ROWS ? this.ends : []) {
        const blocks = new Uint32Array(sorted.blocks.length);
        for (let from = 0; from < sorted.length; from += STEP_ROWS) {
          fillBlocks(blocks, known, sorted.order, from, Math.min(sorted.length, from + STEP_ROWS), ends);
          yield;
        }
        endBlocks.set(ends, blocks);
      }
      this.version += 1;
      for (const [ends, blocks] of endBlocks) this.endBlocks.set(ends, { blocks, length: sorted.length, version: this.version });
      this.isSorted = true;
      this.draft = null;
      this.hasFlags = false;
      this.blocks = sorted.blocks;
      this.count = this.values.length = sorted.length;
      this.rows = sorted.order;
      this.starts = sorted.starts;
      touchMapBuffer(this.values);
      this.addRows(known.count);
      yield;
    } while (this.hasLongTail());
  }

  private hasLongTail(): boolean {
    const sorted = this.starts.at(-1)!;
    return this.count - sorted > Math.max(MIN_TAIL, sorted * MAX_TAIL_SHARE);
  }

  /** Puts the rows from `start` on behind the other ones. */
  private addRows(start: number): void {
    const { count, valid, x } = this.known;
    if (start === count) return;
    const last = this.count;
    if (this.rows.length < last + count - start) {
      const rows = new Uint32Array(Math.max(x.length, last + count - start));
      rows.set(this.rows);
      this.rows = rows;
    }
    for (let row = start; row < count; row += 1) if (hasPosition(valid, row)) this.rows[this.count++] = row;
    this.values.length = this.count;
    this.blocks = createBlocks(this.known, this.rows, this.count, { previous: this.blocks.subarray(0, Math.floor(last / BLOCK_ROWS) * 4) });
  }

  private findEndBlocks(ends: MapPositions) {
    const known = this.endBlocks.get(ends);
    return known?.version === this.version ? known : undefined;
  }

  /** One of every so many visible rows. */
  private createDraft(): DrawnRows {
    const { columns, known, mask, rowCount } = this;
    const valid = columns === null ? known.valid : null;
    const getWord = mask === undefined && valid === null ? null
      : (index: number) => (mask?.[index] ?? 0xffff_ffff) & (valid?.[index] ?? 0xffff_ffff) &
        (index === rowCount >>> 5 ? (1 << (rowCount & 31)) - 1 : 0xffff_ffff);
    const words = Math.ceil(rowCount / 32);
    let count = rowCount;
    if (getWord !== null) {
      count = 0;
      for (let index = 0; index < words; index += 1) count += countBits(getWord(index));
    }
    const weight = 2 ** getSteps(count, DRAFT_ROWS);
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
      flags: null, isDraft: true, rows: picked, runs: length === 0 ? [] : [0, length], weight,
      values: createRowValues(2, length, (start, size, out) => out.set(words32.subarray(start * 2, (start + size) * 2))),
    };
  }

  private updateFlags(): void {
    if (this.hasFlags) return;
    this.hasFlags = true;
    const { count, mask, rows } = this;
    if (mask === undefined) {
      this.active = null;
      this.rowFlags = null;
      return;
    }
    const active = new Uint8Array(Math.ceil(count / BLOCK_ROWS));
    const words = new Uint32Array(Math.max(1, active.length * 2));
    for (let start = 0; start < count; start += 32) {
      const end = Math.min(count, start + 32);
      let bits = 0;
      for (let position = start; position < end; position += 1) {
        const row = rows[position]!;
        bits |= (mask[row >>> 5]! >>> (row & 31) & 1) << (position & 31);
      }
      words[start >>> 5] = bits;
      active[start >>> 6]! += countBits(bits);
    }
    this.active = active;
    this.rowFlags = createMapBuffer(words);
  }
}

/** How often a sample leaves out every second row to stay below a budget. */
const getSteps = (count: number, budget: number): number => Math.min(MAX_STEPS, Math.max(0, Math.ceil(Math.log2(count / budget))));

function countBits(word: number): number {
  let bits = word - (word >>> 1 & 0x5555_5555);
  bits = (bits & 0x3333_3333) + (bits >>> 2 & 0x3333_3333);
  return Math.imul(bits + (bits >>> 4) & 0x0f0f_0f0f, 0x0101_0101) >>> 24;
}

function addToHash(hash: ColumnHash, x: ArrayLike<number>, y: ArrayLike<number>, start: number): void {
  const end = Math.min(x.length, start + STEP_ROWS);
  hash.add(x, start, end);
  hash.add(y, start, end);
}

/** The rows with a position as they follow in the table. */
function createTableOrder(positions: MapPositions): SampledOrder {
  const order = new Uint32Array(positions.x.length);
  let length = 0;
  for (let row = 0; row < positions.count; row += 1) if (hasPosition(positions.valid, row)) order[length++] = row;
  return { blocks: createBlocks(positions, order, length), length, order, starts: new Array<number>(MAX_STEPS + 1).fill(length) };
}
