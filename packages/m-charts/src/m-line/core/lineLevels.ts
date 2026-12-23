const BLOCK_SHIFT = 5;
const BLOCK_SIZE = 1 << BLOCK_SHIFT;
const BLOCK_MASK = BLOCK_SIZE - 1;
const LEVEL_SHIFT = 2;
/** Marks a block without a value. */
export const NO_POSITION = 0xffff_ffff;

interface Level {
  readonly max: Uint32Array;
  readonly min: Uint32Array;
}

/**
 * Finds the smallest and largest value between two positions without reading
 * every row. The first level summarizes 32 rows, every further one four blocks
 * of the level below. It keeps positions and not values, so a line always goes
 * through rows that exist. It takes less than half a byte per row.
 */
export class LineLevels {
  /** Result of the last `find`. */
  max = NO_POSITION;
  min = NO_POSITION;
  private levels: Level[] = [];
  /** Rows without a value before each block of the first level. */
  private missing = new Uint32Array(1);

  constructor(
    /** Value at each position. */
    private values: ArrayLike<number>,
    /** Row at each position, which the mask needs. */
    private order: Uint32Array | null,
    private mask: Uint32Array | undefined,
    private count: number,
  ) {
    this.build(0);
  }

  /** Rows were added at the end. */
  append(values: ArrayLike<number>, order: Uint32Array | null, mask: Uint32Array | undefined, count: number): void {
    const first = this.count;
    this.values = values;
    this.order = order;
    this.mask = mask;
    this.count = count;
    this.build(first);
  }

  isActive(position: number): boolean {
    if (!Number.isFinite(this.values[position])) return false;
    if (this.mask === undefined) return true;
    const row = this.order === null ? position : this.order[position]!;
    return (this.mask[row >>> 5]! >>> (row & 31) & 1) === 1;
  }

  /** First position with a value, or `NO_POSITION`. */
  first(start: number, end: number): number {
    for (let position = start; position < end;) {
      if ((position & BLOCK_MASK) === 0) {
        const size = this.emptySize(position, end);
        if (size > 0) {
          position += size;
          continue;
        }
      }
      if (this.isActive(position)) return position;
      position += 1;
    }
    return NO_POSITION;
  }

  /** Last position with a value, or `NO_POSITION`. */
  last(start: number, end: number): number {
    for (let position = end - 1; position >= start;) {
      if ((position & BLOCK_MASK) === BLOCK_MASK && position - BLOCK_SIZE + 1 >= start &&
        this.levels[0]!.min[position >>> BLOCK_SHIFT] === NO_POSITION) {
        position -= BLOCK_SIZE;
        continue;
      }
      if (this.isActive(position)) return position;
      position -= 1;
    }
    return NO_POSITION;
  }

  /** Whether every row surely has a value. */
  isComplete(start: number, end: number): boolean {
    return start >= end || this.missing[(end - 1 >>> BLOCK_SHIFT) + 1] === this.missing[start >>> BLOCK_SHIFT];
  }

  /** First position without a value, or `end`. */
  firstMissing(start: number, end: number): number {
    let position = start;
    while (position < end) {
      if ((position & BLOCK_MASK) === 0 && position + BLOCK_SIZE <= end && this.isComplete(position, position + BLOCK_SIZE)) {
        position += BLOCK_SIZE;
      } else if (this.isActive(position)) position += 1;
      else return position;
    }
    return end;
  }

  /** Writes the positions of the smallest and the largest value to `min` and `max`. */
  find(start: number, end: number): void {
    this.min = NO_POSITION;
    this.max = NO_POSITION;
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
      const { max, min } = this.levels[level]!;
      this.take(min[block]!, max[block]!);
      position += size;
    }
    this.scan(position, end);
  }

  /** Difference between the values of the last `find`. */
  getSpan(): number {
    return this.min === NO_POSITION ? 0 : this.read(this.max) - this.read(this.min);
  }

  private scan(start: number, end: number): void {
    const { mask, order, values } = this;
    let min = this.min === NO_POSITION ? Infinity : this.read(this.min);
    let max = this.max === NO_POSITION ? -Infinity : this.read(this.max);
    for (let position = start; position < end; position += 1) {
      if (mask !== undefined) {
        const row = order === null ? position : order[position]!;
        if ((mask[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
      }
      const value = values[position]!;
      if (value < min && value !== -Infinity) {
        min = value;
        this.min = position;
      }
      if (value > max && value !== Infinity) {
        max = value;
        this.max = position;
      }
    }
  }

  private take(min: number, max: number): void {
    if (min === NO_POSITION) return;
    if (this.min === NO_POSITION || this.read(min) < this.read(this.min)) this.min = min;
    if (this.max === NO_POSITION || this.read(max) > this.read(this.max)) this.max = max;
  }

  private read(position: number): number {
    return this.values[position]!;
  }

  /** Size of the largest block without a value that starts at `position`, or 0. */
  private emptySize(position: number, end: number): number {
    let size = 0;
    let block = position >>> BLOCK_SHIFT;
    for (let level = 0; level < this.levels.length; level += 1) {
      const next = BLOCK_SIZE << (level * LEVEL_SHIFT);
      if (position + next > end || this.levels[level]!.min[block] !== NO_POSITION) break;
      size = next;
      if ((block & 3) !== 0) break;
      block >>>= LEVEL_SHIFT;
    }
    return size;
  }

  private build(from: number): void {
    const levels = this.levels;
    let blockCount = Math.ceil(this.count / BLOCK_SIZE);
    let firstBlock = from >>> BLOCK_SHIFT;
    const rows = this.grow(0, blockCount);
    if (this.missing.length <= blockCount) {
      const missing = new Uint32Array(from === 0 ? blockCount + 1 : Math.max(blockCount + 1, this.missing.length * 2));
      missing.set(this.missing);
      this.missing = missing;
    }
    for (let block = firstBlock; block < blockCount; block += 1) {
      this.min = NO_POSITION;
      this.max = NO_POSITION;
      const start = block << BLOCK_SHIFT;
      const end = Math.min(this.count, start + BLOCK_SIZE);
      let missing = end - start;
      // A selection of a few rows leaves most blocks empty.
      if (this.order !== null || this.mask === undefined || this.mask[block] !== 0) {
        this.scan(start, end);
        for (let position = start; position < end; position += 1) if (this.isActive(position)) missing -= 1;
      }
      this.missing[block + 1] = this.missing[block]! + missing;
      rows.min[block] = this.min;
      rows.max[block] = this.max;
    }
    let level = 1;
    for (; blockCount > 4; level += 1) {
      const { max: maxBelow, min: minBelow } = levels[level - 1]!;
      const countBelow = blockCount;
      blockCount = Math.ceil(blockCount / 4);
      firstBlock >>>= LEVEL_SHIFT;
      // A new level summarizes the rows before as well.
      if (levels[level] === undefined) firstBlock = 0;
      const { max, min } = this.grow(level, blockCount);
      for (let block = firstBlock; block < blockCount; block += 1) {
        this.min = NO_POSITION;
        this.max = NO_POSITION;
        const end = Math.min(countBelow, (block + 1) << LEVEL_SHIFT);
        for (let below = block << LEVEL_SHIFT; below < end; below += 1) this.take(minBelow[below]!, maxBelow[below]!);
        min[block] = this.min;
        max[block] = this.max;
      }
    }
    levels.length = level;
  }

  /** Streams add rows often, so a level grows by more than it needs. */
  private grow(level: number, blockCount: number): Level {
    const current = this.levels[level];
    if (current !== undefined && current.min.length >= blockCount) return current;
    const size = current === undefined ? blockCount : Math.max(blockCount, current.min.length * 2);
    const next = { max: new Uint32Array(size), min: new Uint32Array(size) };
    if (current !== undefined) {
      next.max.set(current.max);
      next.min.set(current.min);
    }
    this.levels[level] = next;
    return next;
  }
}
