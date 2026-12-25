const BLOCK_SHIFT = 5;
const BLOCK_SIZE = 1 << BLOCK_SHIFT;
const BLOCK_MASK = BLOCK_SIZE - 1;
const LEVEL_SHIFT = 2;
/** Marks a block without a value. */
export const NO_POSITION = 0xffff_ffff;
/** Marks a block that nobody has asked for since its rows changed. */
const UNREAD = 0xffff_fffe;

interface Level {
  readonly max: Uint32Array;
  readonly min: Uint32Array;
}

/**
 * Finds the smallest and largest value between two positions without reading
 * every row. The first level summarizes 32 rows, every further one four blocks
 * of the level below. It keeps positions and not values, so a line always goes
 * through rows that exist. Blocks are read when they are needed for the first
 * time. All of it takes less than half a byte per row.
 */
export class LineLevels {
  /** Result of the last `find`. */
  max = NO_POSITION;
  min = NO_POSITION;
  private high = -Infinity;
  private low = Infinity;
  private levels: Level[] = [];
  /** One bit per word of `active` that has every or any of its bits. */
  private full: Uint32Array = new Uint32Array(0);
  private some: Uint32Array = new Uint32Array(0);

  constructor(
    /** Value at each position. */
    private values: ArrayLike<number>,
    private count: number,
    /** One bit per position with a value. Null when all of them have one. */
    private active: Uint32Array | null = null,
  ) {
    this.grow();
    this.updateWords(0, count);
  }

  /** Whether there can be a position without a value. */
  get hasGaps(): boolean {
    return this.active !== null;
  }

  /** Rows were added, and the values before them stay the same. `active` belongs to them alone. */
  update(values: ArrayLike<number>, count: number, start: number, end: number, active: Uint32Array | null): void {
    this.values = values;
    this.count = Math.max(this.count, count);
    this.grow();
    if (active !== null || this.active !== null) this.setActive(start, end, active);
    if (start >= end) return;
    let first = start >>> BLOCK_SHIFT;
    let last = end - 1 >>> BLOCK_SHIFT;
    for (const { min } of this.levels) {
      // Whatever summarizes an unread block is unread as well.
      if (first === last && min[first] === UNREAD) return;
      for (let block = first; block <= last; block += 1) min[block] = UNREAD;
      first >>>= LEVEL_SHIFT;
      last >>>= LEVEL_SHIFT;
    }
  }

  /** Other positions have a value, and the values stay the same. Only blocks that lose their smallest or largest value are read again. */
  replaceActive(next: Uint32Array | null): void {
    const { active: previous, levels, values } = this;
    this.active = next;
    this.updateWords(0, this.count);
    const [{ max, min }, ...others] = levels as [Level, ...Level[]];
    // A block has as many rows as a word has bits.
    for (let block = 0, end = rowWords(this.count); block < end; block += 1) {
      const before = previous === null ? 0xffff_ffff : previous[block]!;
      const after = next === null ? 0xffff_ffff : next[block]!;
      if (before === after) continue;
      const lowest = min[block]!;
      if (lowest === UNREAD) continue;
      const highest = max[block]!;
      let isChanged = lowest === NO_POSITION || ((after >>> (lowest & 31)) & (after >>> (highest & 31)) & 1) === 0;
      if (!isChanged) {
        const low = values[lowest]!;
        const high = values[highest]!;
        for (let bits = after & ~before; bits !== 0 && !isChanged; bits &= bits - 1) {
          const value = values[block * BLOCK_SIZE + getLowestBit(bits)]!;
          // Among equal values, the first position counts.
          isChanged = value <= low || value >= high;
        }
      }
      if (!isChanged) continue;
      min[block] = UNREAD;
      let above = block;
      for (const level of others) {
        above >>>= LEVEL_SHIFT;
        // Whatever summarizes an unread block is unread as well.
        if (level.min[above] === UNREAD) break;
        level.min[above] = UNREAD;
      }
    }
  }

  isActive(position: number): boolean {
    return this.active === null || (this.active[position >>> 5]! >>> (position & 31) & 1) === 1;
  }

  /** First position with a value, or `NO_POSITION`. */
  first(start: number, end: number): number {
    const { active, some } = this;
    if (start >= end) return NO_POSITION;
    if (active === null) return start;
    const lastWord = end - 1 >>> 5;
    let word = start >>> 5;
    let bits = active[word]! & (-1 << (start & 31));
    while (bits === 0) {
      word += 1;
      while ((word & 31) === 0 && word <= lastWord && some[word >>> 5] === 0) word += 32;
      if (word > lastWord) return NO_POSITION;
      bits = active[word]!;
    }
    const position = word * 32 + getLowestBit(bits);
    return position < end ? position : NO_POSITION;
  }

  /** Last position with a value, or `NO_POSITION`. */
  last(start: number, end: number): number {
    const { active, some } = this;
    if (start >= end) return NO_POSITION;
    if (active === null) return end - 1;
    const firstWord = start >>> 5;
    let word = end - 1 >>> 5;
    let bits = active[word]! & (-1 >>> (31 - (end - 1 & 31)));
    while (bits === 0) {
      word -= 1;
      while ((word & 31) === 31 && word >= firstWord && some[word >>> 5] === 0) word -= 32;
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
    const { active, full } = this;
    if (active === null || start >= end) return end;
    const lastWord = end - 1 >>> 5;
    let word = start >>> 5;
    let bits = ~active[word]! & (-1 << (start & 31));
    while (bits === 0) {
      word += 1;
      while ((word & 31) === 0 && word <= lastWord && full[word >>> 5] === 0xffff_ffff) word += 32;
      if (word > lastWord) return end;
      bits = ~active[word]!;
    }
    return Math.min(end, word * 32 + getLowestBit(bits));
  }

  /** Writes the positions of the smallest and the largest value to `min` and `max`. */
  find(start: number, end: number): void {
    this.reset();
    let position = start;
    const firstBlock = Math.min(end, (start + BLOCK_MASK) & ~BLOCK_MASK);
    const lastBlock = Math.max(firstBlock, end & ~BLOCK_MASK);
    this.scan(position, firstBlock);
    position = firstBlock;
    while (position < lastBlock) {
      let block = position >>> BLOCK_SHIFT;
      let size = BLOCK_SIZE;
      let level = 0;
      while (level + 1 < this.levels.length && (block & 3) === 0 && position + (size << LEVEL_SHIFT) <= lastBlock) {
        block >>>= LEVEL_SHIFT;
        size <<= LEVEL_SHIFT;
        level += 1;
      }
      this.take(level, block);
      position += size;
    }
    this.scan(position, end);
  }

  /** Difference between the values of the last `find`. */
  getSpan(): number {
    return this.min === NO_POSITION ? 0 : this.high - this.low;
  }

  private reset(): void {
    this.min = NO_POSITION;
    this.max = NO_POSITION;
    this.low = Infinity;
    this.high = -Infinity;
  }

  private scan(start: number, end: number): void {
    const { active, values } = this;
    if (active === null) return this.scanAll(start, end);
    let { high, low } = this;
    for (let position = start; position < end; position += 1) {
      if ((active[position >>> 5]! >>> (position & 31) & 1) === 0) continue;
      const value = values[position]!;
      if (value < low) {
        low = value;
        this.min = position;
      }
      if (value > high) {
        high = value;
        this.max = position;
      }
    }
    this.low = low;
    this.high = high;
  }

  private scanAll(start: number, end: number): void {
    const { values } = this;
    let { high, low, max, min } = this;
    for (let position = start; position < end; position += 1) {
      const value = values[position]!;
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

  /** The same for a whole block. */
  private scanBlock(block: number): void {
    const { active, values } = this;
    const bits = active === null ? -1 : active[block]! | 0;
    const start = block * BLOCK_SIZE;
    if (bits === -1) return this.scanAll(start, start + BLOCK_SIZE);
    let high = -Infinity;
    let highest = NO_POSITION;
    let low = Infinity;
    let lowest = NO_POSITION;
    for (let rest = bits; rest !== 0; rest &= rest - 1) {
      const position = start + getLowestBit(rest);
      const value = values[position]!;
      if (value < low) {
        low = value;
        lowest = position;
      }
      if (value > high) {
        high = value;
        highest = position;
      }
    }
    this.low = low;
    this.high = high;
    this.min = lowest;
    this.max = highest;
  }

  private take(level: number, block: number): void {
    const { max, min } = this.levels[level]!;
    if (min[block] === UNREAD) this.read(level, block);
    const lowest = min[block]!;
    if (lowest === NO_POSITION) return;
    const highest = max[block]!;
    const low = this.values[lowest]!;
    const high = this.values[highest]!;
    if (low < this.low) {
      this.low = low;
      this.min = lowest;
    }
    if (high > this.high) {
      this.high = high;
      this.max = highest;
    }
  }

  /** Summarizes a block, without a change of the current result. */
  private read(level: number, block: number): void {
    const { high, low, max, min } = this;
    const own = this.levels[level]!;
    this.reset();
    if (level === 0) this.scanBlock(block);
    else for (let below = block * 4; below < block * 4 + 4; below += 1) this.take(level - 1, below);
    own.min[block] = this.min;
    own.max[block] = this.max;
    this.high = high;
    this.low = low;
    this.max = max;
    this.min = min;
  }

  /** Makes room for all positions. A level that is too small doubles, since streams add rows often. */
  private grow(): void {
    const { levels } = this;
    let level = 0;
    for (let size = Math.ceil(this.count / BLOCK_SIZE); level === 0 || size > 1; size = Math.ceil(size / 4), level += 1) {
      const current = levels[level];
      if (current !== undefined && current.min.length >= size) continue;
      const length = current === undefined ? size : Math.max(size, current.min.length * 2);
      levels[level] = { max: growWords(current?.max, length, UNREAD), min: growWords(current?.min, length, UNREAD) };
    }
  }

  private setActive(start: number, end: number, own: Uint32Array | null): void {
    const length = rowWords(this.count);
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
    this.updateWords(start, end);
  }

  private updateWords(start: number, end: number): void {
    const { active } = this;
    if (active === null) return;
    const length = rowWords(active.length);
    if (this.full.length < length) {
      this.full = growWords(undefined, length, 0);
      this.some = growWords(undefined, length, 0);
      start = 0;
      end = active.length * 32;
    }
    for (let word = start >>> 5, last = Math.min(active.length, rowWords(end)); word < last; word += 1) {
      const bit = 1 << (word & 31);
      const bits = active[word]!;
      if (bits === 0xffff_ffff) this.full[word >>> 5]! |= bit;
      else this.full[word >>> 5]! &= ~bit;
      if (bits !== 0) this.some[word >>> 5]! |= bit;
      else this.some[word >>> 5]! &= ~bit;
    }
  }
}

const rowWords = (count: number) => Math.ceil(count / 32);

function getLowestBit(bits: number): number {
  return 31 - Math.clz32(bits & -bits);
}

function growWords(current: Uint32Array | undefined, length: number, fill: number): Uint32Array {
  const next = new Uint32Array(length).fill(fill);
  if (current !== undefined) next.set(current);
  return next;
}
