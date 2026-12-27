import { COLOR_WORD, COUNT_WORD, END_WORD, GROUP_WORDS, ROW_WORD, type GroupList } from '../../plot-engine/core/rowGroups.js';
import { once } from './lazyFields.js';
import type { HistogramBin, HistogramColorStackSegment } from './types.js';

/** Rows of a bar with the same color. */
export interface ColorCount {
  count: number;
  /** The first row with the smallest value. */
  row: number;
  value: number;
}

/** Colors of a bar that an estimate of another bar takes over. */
const MAX_SAMPLED_COLORS = 256;

/** The colors of a bar from the bottom up. There can be thousands of them, so only who asks for `segments` gets an object for each. */
export class BinStack {
  readonly length: number;
  private readonly getSegments = once(() => Array.from({ length: this.length }, (_, index): HistogramColorStackSegment => {
    const endCount = this.getEnd(index);
    const count = this.getCount(index);
    return { color: this.getColor(index), count, endCount, startCount: endCount - count };
  }));

  constructor(readonly groups: GroupList) {
    this.length = groups.length / GROUP_WORDS;
  }

  private readonly getSample = once((): readonly Pick<HistogramColorStackSegment, 'color' | 'count'>[] => {
    if (this.length <= MAX_SAMPLED_COLORS) return this.segments;
    const count = this.getEnd(this.length - 1) / MAX_SAMPLED_COLORS;
    let index = 0;
    return Array.from({ length: MAX_SAMPLED_COLORS }, (_, step) => {
      index = this.find((step + 0.5) * count, index);
      return { color: this.getColor(index), count };
    });
  });

  /** Colors stack in the order of their first value. */
  static fromCounts(colors: ReadonlyMap<number, ColorCount>): BinStack {
    const sorted = [...colors].sort(([, left], [, right]) => left.value - right.value || left.row - right.row);
    const groups = new Uint32Array(sorted.length * GROUP_WORDS);
    const values = new Float64Array(groups.buffer);
    let end = 0;
    sorted.forEach(([color, { count, row, value }], index) => {
      const at = index * GROUP_WORDS;
      const start = Math.round(end);
      // Those of an estimate are no whole numbers.
      end += count;
      values[at / 2] = value;
      groups[at + COLOR_WORD] = color;
      groups[at + END_WORD] = Math.round(end);
      groups[at + COUNT_WORD] = Math.round(end) - start;
      groups[at + ROW_WORD] = row;
    });
    return new BinStack(groups);
  }

  /** The first row with the smallest value of a color. */
  getRow(index: number): number {
    return this.groups[index * GROUP_WORDS + ROW_WORD]!;
  }

  get segments(): readonly HistogramColorStackSegment[] {
    return this.getSegments();
  }

  /** The colors at regular steps of the height, if there are too many of them. */
  get sample(): readonly Pick<HistogramColorStackSegment, 'color' | 'count'>[] {
    return this.getSample();
  }

  getColor(index: number): number {
    return this.groups[index * GROUP_WORDS + COLOR_WORD]!;
  }

  getCount(index: number): number {
    return this.groups[index * GROUP_WORDS + COUNT_WORD]!;
  }

  /** Rows of this color and of those below it. */
  getEnd(index: number): number {
    return this.groups[index * GROUP_WORDS + END_WORD]!;
  }

  /** The first color from `first` on that goes past this number of rows, or `length`. */
  find(position: number, first = 0): number {
    let [low, high] = [first, this.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.getEnd(middle) > position) high = middle;
      else low = middle + 1;
    }
    return low;
  }
}

const stacks = new WeakMap<HistogramBin, BinStack>();

/** A bin whose colors are only listed when somebody reads them. Without a stack, the bar has the color of the theme. */
export function createStackedBin(fields: Omit<HistogramBin, 'stack'>, stack: BinStack | undefined): HistogramBin {
  if (stack === undefined) return { ...fields, stack: [] };
  const bin = { ...fields, get stack() { return stack.segments; } };
  stacks.set(bin, stack);
  return bin;
}

/** Undefined for bins that an application has made. */
export function getBinStack(bin: HistogramBin): BinStack | undefined {
  return stacks.get(bin);
}
