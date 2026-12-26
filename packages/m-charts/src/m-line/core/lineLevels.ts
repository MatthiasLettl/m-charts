import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { countBits } from '../../client-data-view/core/rowMask.js';
import {
  countMaskBlocks, createPeakFinder, KERNEL_ROWS, MIN_KERNEL_ROWS, PEAK_ROWS, PEAK_WORDS, type PeakFinder,
} from '../../plot-engine/core/rowKernels.js';
import { createArrayLike } from '../../plot-engine/core/rowKernelThreads.js';

const GROUP_WORDS = PEAK_ROWS / 32;
const BLOCK_WORDS = KERNEL_ROWS / 32;
/** Groups of the smallest size in a block. */
const BLOCK_GROUPS = KERNEL_ROWS / PEAK_ROWS;
/** Where the groups of each size start: 256 with 128 rows, 64 with 512, 16 with 2048, four with 8192, and the whole block. */
const LEVELS = [0, 256, 320, 336, 340] as const;
/** Marks a group without a value. */
const NO_PEAK = 0xffff;
/** Marks a place without a value. */
export const NO_POSITION = 0xffff_ffff;

/**
 * Finds the smallest and largest value between two positions without reading
 * every row. Groups of 128 rows know their peaks, and four groups make one of
 * the next size up to 32,768 rows. They keep positions and not values, so a
 * line always goes through rows that exist. Blocks are read when they are
 * needed for the first time. All of it takes a sixteenth of a byte per row.
 */
export class LineLevels {
  /** Result of the last `find`. */
  max = NO_POSITION;
  min = NO_POSITION;
  private high = -Infinity;
  private low = Infinity;
  /** Rows with a value in each block, as long as there are gaps. */
  private counts: Uint32Array = new Uint32Array(0);
  private finder: PeakFinder | null | undefined;
  /** Two numbers for each group, counted from the start of its block. */
  private peaks: Uint16Array = new Uint16Array(0);
  /** One for blocks that nobody has asked for since their rows changed. */
  private unread: Uint8Array = new Uint8Array(0);

  constructor(
    /** Value at each position. */
    private values: ArrayLike<number>,
    private count: number,
    /** One bit per position with a finite value. Null when all of them have one. */
    private active: Uint32Array | null = null,
  ) {
    this.grow();
    this.countRows();
  }

  /** Whether there can be a position without a value. */
  get hasGaps(): boolean {
    return this.active !== null;
  }

  /** Rows were added, and the values before them stay the same. `active` belongs to them alone. */
  update(values: ArrayLike<number>, count: number, start: number, end: number, active: Uint32Array | null): void {
    this.values = values;
    this.count = Math.max(this.count, count);
    this.finder = undefined;
    this.grow();
    if (active !== null || this.active !== null) this.setActive(start, end, active);
    for (let position = start; position < end;) {
      const block = Math.floor(position / KERNEL_ROWS);
      const next = Math.min(end, (block + 1) * KERNEL_ROWS);
      // A few rows are read faster than their whole block.
      if (next - position > MIN_KERNEL_ROWS) this.unread[block] = 1;
      else if (this.unread[block] === 0) this.readGroups(block, position, next);
      position = next;
    }
  }

  /** Other positions have a value, and the values stay the same. */
  replaceActive(next: Uint32Array | null): void {
    const { active: previous, unread } = this;
    if (next === previous) return;
    this.active = next;
    this.finder = undefined;
    this.countRows();
    for (let block = 0, end = Math.ceil(this.count / KERNEL_ROWS); block < end; block += 1) {
      if (unread[block] === 0 && !hasSameWords(previous, next, block * BLOCK_WORDS, Math.min(rowWords(this.count), (block + 1) * BLOCK_WORDS))) unread[block] = 1;
    }
  }

  isActive(position: number): boolean {
    return this.active === null || (this.active[position >>> 5]! >>> (position & 31) & 1) === 1;
  }

  /** First position with a value, or `NO_POSITION`. */
  first(start: number, end: number): number {
    const { active, counts } = this;
    if (start >= end) return NO_POSITION;
    if (active === null) return start;
    const lastWord = end - 1 >>> 5;
    let word = start >>> 5;
    let bits = active[word]! & (-1 << (start & 31));
    while (bits === 0) {
      word += 1;
      while (word % BLOCK_WORDS === 0 && word <= lastWord && counts[word / BLOCK_WORDS] === 0) word += BLOCK_WORDS;
      if (word > lastWord) return NO_POSITION;
      bits = active[word]!;
    }
    const position = word * 32 + getLowestBit(bits);
    return position < end ? position : NO_POSITION;
  }

  /** Last position with a value, or `NO_POSITION`. */
  last(start: number, end: number): number {
    const { active, counts } = this;
    if (start >= end) return NO_POSITION;
    if (active === null) return end - 1;
    const firstWord = start >>> 5;
    let word = end - 1 >>> 5;
    let bits = active[word]! & (-1 >>> (31 - (end - 1 & 31)));
    while (bits === 0) {
      while (word % BLOCK_WORDS === 0 && word > firstWord && counts[word / BLOCK_WORDS - 1] === 0) word -= BLOCK_WORDS;
      word -= 1;
      if (word < firstWord) return NO_POSITION;
      bits = active[word]!;
    }
    const position = word * 32 + 31 - Math.clz32(bits);
    return position >= start ? position : NO_POSITION;
  }

  /** Whether every row has a value. */
  isComplete(start: number, end: number): boolean {
    return this.active === null || this.firstMissing(start, end) >= end;
  }

  /** First position without a value, or `end`. */
  firstMissing(start: number, end: number): number {
    const { active, counts } = this;
    if (active === null || start >= end) return end;
    const lastWord = end - 1 >>> 5;
    let word = start >>> 5;
    let bits = ~active[word]! & (-1 << (start & 31));
    while (bits === 0) {
      word += 1;
      while (word % BLOCK_WORDS === 0 && word <= lastWord && counts[word / BLOCK_WORDS] === KERNEL_ROWS) word += BLOCK_WORDS;
      if (word > lastWord) return end;
      bits = ~active[word]!;
    }
    return Math.min(end, word * 32 + getLowestBit(bits));
  }

  /** Reads all blocks between two positions at once, so that all cores can take part. */
  prepare(start: number, end: number): void {
    if (start >= end) return;
    const { unread } = this;
    const last = Math.floor((end - 1) / KERNEL_ROWS);
    for (let block = Math.floor(start / KERNEL_ROWS); block <= last; block += 1) {
      if (unread[block] === 0) continue;
      const first = block;
      while (block < last && unread[block + 1] === 1) block += 1;
      this.read(first, block + 1);
    }
  }

  /** Writes the positions of the smallest and the largest value to `min` and `max`. */
  find(start: number, end: number): void {
    const { unread } = this;
    this.min = NO_POSITION;
    this.max = NO_POSITION;
    this.low = Infinity;
    this.high = -Infinity;
    let position = start;
    while (position < end) {
      let size = PEAK_ROWS;
      if (position % size !== 0 || position + size > end) {
        const next = Math.min(end, position - position % size + size);
        this.scan(position, next);
        position = next;
        continue;
      }
      const block = Math.floor(position / KERNEL_ROWS);
      if (unread[block] === 1) this.read(block, block + 1);
      let group = position / size % BLOCK_GROUPS;
      let level = 0;
      while (level + 1 < LEVELS.length && group % 4 === 0 && position + size * 4 <= end) {
        group /= 4;
        size *= 4;
        level += 1;
      }
      this.take(block, LEVELS[level]! + group);
      position += size;
    }
  }

  /** Difference between the values of the last `find`. */
  getSpan(): number {
    return this.min === NO_POSITION ? 0 : this.high - this.low;
  }

  private scan(start: number, end: number): void {
    const { active, values } = this;
    let { high, low, max, min } = this;
    for (let position = start; position < end; position += 1) {
      if (active !== null && (active[position >>> 5]! >>> (position & 31) & 1) === 0) continue;
      const value = values[position]!;
      // Among equal values, the first position counts.
      if (value < low) {
        low = value;
        min = position;
      }
      if (value > high) {
        high = value;
        max = position;
      }
    }
    this.low = low;
    this.high = high;
    this.max = max;
    this.min = min;
  }

  private take(block: number, group: number): void {
    const { peaks, values } = this;
    const at = (block * PEAK_WORDS) + group * 2;
    if (peaks[at] === NO_PEAK) return;
    const lowest = block * KERNEL_ROWS + peaks[at]!;
    const highest = block * KERNEL_ROWS + peaks[at + 1]!;
    const low = values[lowest]!;
    const high = values[highest]!;
    if (low < this.low) {
      this.low = low;
      this.min = lowest;
    }
    if (high > this.high) {
      this.high = high;
      this.max = highest;
    }
  }

  private read(first: number, end: number): void {
    const { active, count, peaks, unread, values } = this;
    const from = first * KERNEL_ROWS;
    const to = Math.min(count, end * KERNEL_ROWS);
    unread.fill(0, first, end);
    if (to - from >= MIN_KERNEL_ROWS && isNumberArray(values)) {
      this.finder ??= createPeakFinder(values, active === null ? { op: 'all' } : { mask: active, op: 'mask' });
      if (this.finder !== null) return this.finder.find(from, to, peaks);
    }
    for (let block = first; block < end; block += 1) this.readGroups(block, block * KERNEL_ROWS, Math.min(to, (block + 1) * KERNEL_ROWS));
  }

  /** The same for some positions of a block, one row after the other. */
  private readGroups(block: number, start: number, end: number): void {
    const { active, count, max, min, high, low, peaks } = this;
    const first = block * KERNEL_ROWS;
    const at = block * PEAK_WORDS;
    let from = Math.floor((start - first) / PEAK_ROWS);
    let to = Math.ceil((end - first) / PEAK_ROWS);
    for (let level = 0; level < LEVELS.length; level += 1) {
      for (let group = from; group < to; group += 1) {
        this.min = NO_POSITION;
        this.max = NO_POSITION;
        this.low = Infinity;
        this.high = -Infinity;
        if (level === 0) {
          const row = first + group * PEAK_ROWS;
          const isEmpty = active !== null && isZero(active, row >>> 5, (row >>> 5) + GROUP_WORDS);
          if (!isEmpty) this.scan(row, Math.min(count, row + PEAK_ROWS));
        } else for (let below = group * 4; below < group * 4 + 4; below += 1) this.take(block, LEVELS[level - 1]! + below);
        const own = at + (LEVELS[level]! + group) * 2;
        peaks[own] = this.min === NO_POSITION ? NO_PEAK : this.min - first;
        peaks[own + 1] = this.max === NO_POSITION ? NO_PEAK : this.max - first;
      }
      from = Math.floor(from / 4);
      to = Math.ceil(to / 4);
    }
    this.high = high;
    this.low = low;
    this.max = max;
    this.min = min;
  }

  /** Makes room for all positions. It doubles, since streams add rows often. */
  private grow(): void {
    const { peaks, unread } = this;
    const size = Math.ceil(this.count / KERNEL_ROWS);
    if (unread.length >= size) return;
    const length = unread.length === 0 ? size : Math.max(size, unread.length * 2);
    this.unread = new Uint8Array(length).fill(1);
    this.unread.set(unread);
    this.peaks = createArrayLike(Uint16Array, length * PEAK_WORDS, this.values);
    this.peaks.set(peaks);
    if (this.active !== null) this.counts = growWords(this.counts, length, 0);
  }

  private setActive(start: number, end: number, own: Uint32Array | null): void {
    const length = rowWords(this.count);
    const isNew = this.active === null;
    // Every row so far had a value.
    if (this.active === null || this.active.length < length) {
      this.active = growWords(this.active ?? undefined, Math.max(length, (this.active?.length ?? 0) * 2), 0xffff_ffff);
    }
    const { active } = this;
    if (own === null) for (let position = start; position < end; position += 1) active[position >>> 5]! |= 1 << (position & 31);
    else {
      for (let position = start; position < end; position += 1) {
        const bit = 1 << (position & 31);
        const isOn = (own[position - start >>> 5]! >>> (position - start & 31) & 1) === 1;
        active[position >>> 5] = isOn ? active[position >>> 5]! | bit : active[position >>> 5]! & ~bit;
      }
    }
    if (isNew || this.counts.length < this.unread.length) this.countRows();
    else this.countBlocks(Math.floor(start / KERNEL_ROWS), Math.ceil(end / KERNEL_ROWS));
  }

  private countRows(): void {
    const { active, unread: { length } } = this;
    if (active === null) return;
    this.counts = new Uint32Array(length);
    const counts = active.length * 32 >= MIN_KERNEL_ROWS ? countMaskBlocks(active) : null;
    if (counts === null) this.countBlocks(0, length);
    else this.counts.set(counts.subarray(0, length));
  }

  private countBlocks(first: number, end: number): void {
    const { active, counts } = this;
    for (let block = first; block < end; block += 1) {
      let count = 0;
      for (let word = block * BLOCK_WORDS, last = Math.min(active!.length, word + BLOCK_WORDS); word < last; word += 1) count += countBits(active![word]!);
      counts[block] = count;
    }
  }
}

const rowWords = (count: number) => Math.ceil(count / 32);

/** Null stands for a one everywhere. */
function hasSameWords(left: Uint32Array | null, right: Uint32Array | null, from: number, to: number): boolean {
  for (let word = from; word < to; word += 1) {
    if ((left === null ? 0xffff_ffff : left[word]) !== (right === null ? 0xffff_ffff : right[word])) return false;
  }
  return true;
}

function isZero(words: Uint32Array, from: number, to: number): boolean {
  for (let word = from; word < to; word += 1) if ((words[word] ?? 0) !== 0) return false;
  return true;
}

function getLowestBit(bits: number): number {
  return 31 - Math.clz32(bits & -bits);
}

function growWords(current: Uint32Array | undefined, length: number, fill: number): Uint32Array {
  const next = new Uint32Array(length).fill(fill);
  if (current !== undefined) next.set(current);
  return next;
}
