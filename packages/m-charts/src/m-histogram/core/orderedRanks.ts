import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { MAX_COLORS, type RowColors } from './rowPasses.js';
import type { ValueOrder } from './valueOrder.js';

/** Rows between two stored counts of the colors. */
const COLOR_BLOCK_ROWS = 1024;
/** Usually enough rows to see each color of a bar once. */
const FIRST_LOOK_ROWS = 256;

/** Positions that are filled at once, a multiple of `COLOR_BLOCK_ROWS`. */
const STEP_ROWS = 1 << 15;

/** Follows an order whose rows still change places inside of their buckets. */
abstract class Ranks {
  private filled = 0;

  constructor(protected readonly order: ValueOrder) {
    order.finish();
    order.onSort(this.refresh);
  }

  get isReady(): boolean {
    return this.filled >= this.order.length;
  }

  /** Has to be done before anything is counted. */
  *work(): RowWork<void> {
    while (!this.isReady) {
      const end = Math.min(this.order.length, this.filled + STEP_ROWS);
      this.fill(this.filled, end);
      this.filled = end;
      yield;
    }
  }

  dispose(): void {
    this.order.offSort(this.refresh);
  }

  protected abstract fill(start: number, end: number): void;

  private readonly refresh = (start: number, end: number): void => {
    if (end <= this.filled) this.fill(start, end);
    else if (start < this.filled) this.filled = start - start % COLOR_BLOCK_ROWS;
  };
}

/** Counts the marked rows in front of any position of a value order, whatever the number of rows is. */
export class MarkedRanks extends Ranks {
  private readonly bits: Uint32Array;
  /** Marked rows in front of each word. */
  private readonly before: Uint32Array;

  constructor(order: ValueOrder, private readonly mask: RowMask) {
    super(order);
    const wordCount = Math.ceil(order.length / 32);
    this.bits = order.getRows() === null ? mask : new Uint32Array(wordCount);
    this.before = new Uint32Array(wordCount + 1);
  }

  count(position: number): number {
    const word = position >>> 5;
    const rest = position & 31;
    return this.before[word]! + (rest === 0 ? 0 : countBits(this.bits[word]! & ((1 << rest) - 1)));
  }

  protected fill(start: number, end: number): void {
    const { before, bits, mask } = this;
    const rows = this.order.getRows();
    const lastWord = (end + 31) >>> 5;
    for (let word = start >>> 5; word < lastWord; word += 1) {
      if (rows !== null) {
        const from = Math.max(start, word * 32);
        const to = Math.min(end, word * 32 + 32);
        let marks = 0;
        for (let position = to - 1; position >= from; position -= 1) {
          const row = rows[position]!;
          marks = (marks << 1) | ((mask[row >>> 5]! >>> (row & 31)) & 1);
        }
        const places = (0xffff_ffff >>> (32 - (to - from))) << (from & 31);
        bits[word] = (bits[word]! & ~places) | (marks << (from & 31));
      }
      before[word + 1] = before[word]! + countBits(bits[word] ?? 0);
    }
  }
}

/** Counts the visible rows of each color in front of any position of a value order. */
export class ColorRanks extends Ranks {
  private readonly codes: Uint8Array;
  /** Counts of all colors in front of each block. */
  private readonly before: Uint32Array;
  readonly colorCount: number;

  constructor(
    order: ValueOrder, private readonly rowCodes: Uint8Array, { palette }: RowColors, private readonly mask: RowMask | null,
  ) {
    super(order);
    this.colorCount = palette.length;
    this.codes = new Uint8Array(order.length);
    this.before = new Uint32Array((Math.ceil(order.length / COLOR_BLOCK_ROWS) + 1) * this.colorCount);
  }

  /** Adds the counts of the rows from `start` to `end`. */
  addCounts(start: number, end: number, counts: Uint32Array, offset: number): void {
    this.addBefore(end, 1, counts, offset);
    this.addBefore(start, -1, counts, offset);
  }

  /** Position of the first row of each color that has a count. The rows are in order up to there. */
  findFirst(start: number, end: number, counts: Uint32Array, offset: number, firsts: Uint32Array): void {
    let missing = 0;
    for (let color = 0; color < this.colorCount; color += 1) {
      firsts[color] = 0xffff_ffff;
      if (counts[offset + color]! > 0) missing += 1;
    }
    const lookEnd = Math.min(end, start + FIRST_LOOK_ROWS);
    this.order.sort(start, lookEnd);
    for (let position = start; position < lookEnd && missing > 0; position += 1) {
      const color = this.codes[position]!;
      if (color >= this.colorCount || firsts[color] !== 0xffff_ffff) continue;
      firsts[color] = position;
      missing -= 1;
    }
    for (let color = 0; color < this.colorCount && missing > 0; color += 1) {
      if (firsts[color] !== 0xffff_ffff || counts[offset + color]! === 0) continue;
      firsts[color] = this.findColor(color, lookEnd);
      missing -= 1;
    }
  }

  private findColor(color: number, start: number): number {
    const firstBlock = Math.floor(start / COLOR_BLOCK_ROWS);
    let seen = this.before[firstBlock * this.colorCount + color]!;
    for (let position = firstBlock * COLOR_BLOCK_ROWS; position < start; position += 1) {
      if (this.codes[position] === color) seen += 1;
    }
    for (;;) {
      let low = firstBlock;
      let high = this.before.length / this.colorCount - 1;
      while (high - low > 1) {
        const middle = (low + high) >>> 1;
        if (this.before[middle * this.colorCount + color]! > seen) high = middle;
        else low = middle;
      }
      const from = Math.max(start, low * COLOR_BLOCK_ROWS);
      const to = Math.min(this.order.length, (low + 1) * COLOR_BLOCK_ROWS);
      // Sorting can move the first row of the color to another block.
      if (this.order.sort(from, to)) continue;
      for (let position = from; position < to; position += 1) if (this.codes[position] === color) return position;
      return to;
    }
  }

  private addBefore(position: number, sign: number, counts: Uint32Array, offset: number): void {
    const block = Math.floor(position / COLOR_BLOCK_ROWS);
    for (let color = 0; color < this.colorCount; color += 1) {
      counts[offset + color]! += sign * this.before[block * this.colorCount + color]!;
    }
    for (let index = block * COLOR_BLOCK_ROWS; index < position; index += 1) {
      const color = this.codes[index]!;
      if (color !== MAX_COLORS) counts[offset + color]! += sign;
    }
  }

  protected fill(start: number, end: number): void {
    const { before, codes, colorCount, mask } = this;
    const rows = this.order.getRows();
    for (let position = start; position < end; position += 1) {
      const row = rows === null ? position : rows[position]!;
      codes[position] = mask === null || (mask[row >>> 5]! & (1 << (row & 31))) !== 0 ? this.rowCodes[row]! : MAX_COLORS;
    }
    const lastBlock = Math.ceil(end / COLOR_BLOCK_ROWS);
    const counts = new Uint32Array(MAX_COLORS + 1);
    for (let block = Math.floor(start / COLOR_BLOCK_ROWS); block < lastBlock; block += 1) {
      const from = block * COLOR_BLOCK_ROWS;
      const to = Math.min(this.order.length, from + COLOR_BLOCK_ROWS);
      counts.fill(0);
      for (let position = from; position < to; position += 1) counts[codes[position]!]! += 1;
      for (let color = 0; color < colorCount; color += 1) {
        before[(block + 1) * colorCount + color] = before[block * colorCount + color]! + counts[color]!;
      }
    }
  }
}

function countBits(value: number): number {
  let word = value - ((value >>> 1) & 0x5555_5555);
  word = (word & 0x3333_3333) + ((word >>> 2) & 0x3333_3333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f_0f0f, 0x0101_0101) >>> 24;
}
