import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { createMapBuffer, touchMapBuffer, type MapBuffer } from './buffers.js';
import { encodePositions, type MapPositions } from './mercator.js';
import { BLOCK_ROWS, createBlocks, createBlockTest, createSpatialOrder, pickInGroup, type Blocks } from './spatialOrder.js';
import type { UnitArea } from './viewport.js';

/** The coarsest sample has every 64th row. */
const MAX_STEPS = 6;
/** More runs of rows than this cost more than drawing some rows outside of the view. */
const MAX_RUNS = 48;
/** New rows of a stream stay unsorted up to this share of the table. */
const MAX_TAIL_SHARE = 0.25;
const MIN_TAIL = 65_536;
/** Up to this size later rows are always drawn above earlier ones. Every frame has room for all of them. */
const MAX_TABLE_ORDER = 100_000;

export interface VisibleRuns {
  /** Drawn rows stand for this many rows. */
  readonly weight: number;
  /** First position and number of rows, one after the other. */
  readonly runs: readonly number[];
}

/**
 * The rows with a position in the order in which the GPU draws them. Every
 * beginning of this order is an even sample of the rows, and close rows are next
 * to each other inside of each sample. So both a coarse image and a small
 * area only need a few runs of rows. Small tables keep the order of their rows.
 * Paths have an order of their own, so this one waits until something needs it.
 */
export class PointOrder {
  positions: MapPositions;
  /** X and Y by position in this order. */
  readonly buffer = createMapBuffer(new Uint32Array(0));
  private isSorted = false;
  private rowOrder: Uint32Array = new Uint32Array(0);
  private count = 0;
  private rowFlags: MapBuffer | null = null;
  private blocks: Blocks = new Uint32Array(0);
  private endBlocks = new WeakMap<MapPositions, { readonly blocks: Blocks; readonly length: number; readonly version: number }>();
  /** Visible rows of each block. Null when all of them are visible. */
  private active: Uint8Array | null = null;
  private mask: RowMask | undefined;
  /** Where each finer sample starts. */
  private starts: number[] = [];
  /** Changes when rows get another position in the order. */
  version = 0;

  constructor(positions: MapPositions) {
    this.positions = positions;
  }

  /** Rows by position in this order. */
  get order(): Uint32Array {
    this.prepare();
    return this.rowOrder;
  }

  get length(): number {
    this.prepare();
    return this.count;
  }

  /** One bit per position for visible rows. Null when all of them are visible. */
  get flags(): MapBuffer | null {
    this.prepare();
    return this.rowFlags;
  }

  private prepare(): void {
    if (this.isSorted) return;
    this.isSorted = true;
    this.sort();
  }

  /** `isRefilled` when the same mask can have other bits. */
  setMask(mask: RowMask | undefined, isRefilled = false): void {
    if (mask === this.mask && !isRefilled) return;
    this.mask = mask;
    if (this.isSorted) this.updateFlags();
  }

  /** New rows at the end of the table. The rows before them stay as they are. */
  append(x: ArrayLike<number>, y: ArrayLike<number>, mask: RowMask | undefined): void {
    this.extend(encodePositions(x, y, { previous: this.positions, start: this.positions.count }), mask);
  }

  /** Like `append`, with the positions of all rows. */
  extend(positions: MapPositions, mask: RowMask | undefined): void {
    const { count } = this.positions;
    this.positions = positions;
    this.mask = mask;
    if (!this.isSorted) return;
    const sorted = this.starts.at(-1)!;
    if (this.positions.count - count + this.length - sorted > Math.max(MIN_TAIL, sorted * MAX_TAIL_SHARE)) {
      this.sort();
      this.version += 1;
      return;
    }
    const { valid, x: unitsX, y: unitsY } = this.positions;
    this.reserve(this.length + this.positions.count - count);
    const words = this.buffer.data;
    const full = Math.floor(this.length / BLOCK_ROWS) * 4;
    for (let row = count; row < this.positions.count; row += 1) {
      if (valid !== null && (valid[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
      this.rowOrder[this.count] = row;
      words[this.length * 2] = unitsX[row]!;
      words[this.length * 2 + 1] = unitsY[row]!;
      this.count += 1;
    }
    this.buffer.length = this.length * 2;
    this.blocks = createBlocks(this.positions, this.order, this.length, { previous: this.blocks.subarray(0, full) });
    this.updateFlags();
  }

  /**
   * Runs of rows inside of an area around an origin. Samples rows evenly when
   * there are more than `budget`. With `ends` every row is a line to its end.
   */
  getVisible(area: UnitArea | null, originX: number, originY: number, budget: number, ends?: MapPositions): VisibleRuns {
    this.prepare();
    const { active, length, starts } = this;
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
    const steps = Math.min(MAX_STEPS, Math.max(0, Math.ceil(Math.log2(count / budget))));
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
    const { length, version } = this;
    const known = this.endBlocks.get(ends);
    if (known?.length === length && known.version === version) return known.blocks;
    // New rows only change the last block and the ones after it.
    const previous = known?.version === version ? known.blocks.subarray(0, Math.floor(known.length / BLOCK_ROWS) * 4) : undefined;
    const blocks = createBlocks(this.positions, this.order, length, { ends, previous });
    this.endBlocks.set(ends, { blocks, length, version });
    return blocks;
  }

  private sort(): void {
    const { positions } = this;
    this.rowOrder = new Uint32Array(positions.x.length);
    this.starts = [];
    let at = 0;
    const isSmall = positions.count <= MAX_TABLE_ORDER;
    if (isSmall) {
      const { count, valid } = positions;
      for (let row = 0; row < count; row += 1) {
        if (valid === null || (valid[row >>> 5]! >>> (row & 31) & 1) === 1) this.rowOrder[at++] = row;
      }
      this.starts = new Array<number>(MAX_STEPS + 1).fill(at);
    }
    const sorted = isSmall ? [] : createSpatialOrder(positions);
    if (!isSmall) {
      // The coarsest sample first, then only the rows that the next one adds. Of every two rows one is part of the next coarser sample.
      const sizes = Array.from({ length: MAX_STEPS + 2 }, (_, steps) => (steps > MAX_STEPS ? 0 : Math.ceil(sorted.length / 2 ** steps)));
      const next = sizes.slice(1);
      for (let index = 0; index < sorted.length; index += 1) {
        let steps = 0;
        for (let place = index; steps < MAX_STEPS; steps += 1) {
          const isAlone = (place ^ 1) >= sizes[steps]!;
          if (!isAlone && (place & 1) !== pickInGroup(place >>> 1, 2)) break;
          place >>>= 1;
        }
        this.rowOrder[next[steps]!++] = sorted[index]!;
      }
      at = sorted.length;
      this.starts = sizes.slice(0, -1).reverse();
    }
    this.count = at;
    const words = new Uint32Array(positions.x.length * 2);
    for (let index = 0; index < at; index += 1) {
      const row = this.order[index]!;
      words[index * 2] = positions.x[row]!;
      words[index * 2 + 1] = positions.y[row]!;
    }
    this.buffer.data = words;
    this.buffer.length = at * 2;
    touchMapBuffer(this.buffer);
    this.blocks = createBlocks(positions, this.order, at);
    this.updateFlags();
  }

  private reserve(length: number): void {
    if (this.rowOrder.length >= length) return;
    const order = new Uint32Array(Math.max(length, this.rowOrder.length * 2));
    order.set(this.rowOrder);
    this.rowOrder = order;
    const words = new Uint32Array(order.length * 2);
    words.set(this.buffer.data);
    this.buffer.data = words;
  }

  private updateFlags(): void {
    const { length, mask, order } = this;
    if (mask === undefined) {
      this.active = null;
      this.rowFlags = null;
      return;
    }
    const active = new Uint8Array(Math.ceil(length / BLOCK_ROWS));
    const words = new Uint32Array(Math.max(1, active.length * 2));
    for (let position = 0; position < length; position += 1) {
      const row = order[position]!;
      const bit = mask[row >>> 5]! >>> (row & 31) & 1;
      words[position >>> 5]! |= bit << (position & 31);
      active[position >>> 6]! += bit;
    }
    this.active = active;
    this.rowFlags = createMapBuffer(words);
  }
}
