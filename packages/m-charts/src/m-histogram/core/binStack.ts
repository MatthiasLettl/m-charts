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

  /** Colors stack in the order of their first value. */
  static fromCounts(colors: ReadonlyMap<number, ColorCount>): BinStack {
    const sorted = [...colors].sort(([, left], [, right]) => left.value - right.value || left.row - right.row);
    const groups = new Uint32Array(sorted.length * GROUP_WORDS);
    const values = new Float64Array(groups.buffer);
    let end = 0;
    sorted.forEach(([color, { count, row, value }], index) => {
      values[index * GROUP_WORDS / 2] = value;
      groups[index * GROUP_WORDS + ROW_WORD] = row;
      setCount(groups, index, color, end, count);
      end += count;
    });
    return new BinStack(groups);
  }

  /** What the bar probably looks like with another number of rows. */
  resize(rowCount: number): BinStack {
    if (rowCount === this.rowCount || this.length === 0) return this;
    const share = rowCount / this.rowCount;
    const groups = new Uint32Array(Math.min(MAX_SAMPLED_COLORS, this.length) * GROUP_WORDS);
    let [end, index] = [0, 0];
    this.visitSample((color, count) => {
      setCount(groups, index, color, end, count * share);
      end += count * share;
      index += 1;
    });
    return new BinStack(groups);
  }

  /** All colors, or those at regular steps of the height if there are too many of them. */
  visitSample(visit: (color: number, count: number) => void): void {
    if (this.length <= MAX_SAMPLED_COLORS) {
      for (let index = 0; index < this.length; index += 1) visit(this.getColor(index), this.getCount(index));
      return;
    }
    const count = this.rowCount / MAX_SAMPLED_COLORS;
    let index = 0;
    for (let step = 0; step < MAX_SAMPLED_COLORS; step += 1) {
      index = this.find((step + 0.5) * count, index);
      visit(this.getColor(index), count);
    }
  }

  /** Rows of all colors. */
  get rowCount(): number {
    return this.length === 0 ? 0 : this.getEnd(this.length - 1);
  }

  /** The first row with the smallest value of a color. */
  getRow(index: number): number {
    return this.groups[index * GROUP_WORDS + ROW_WORD]!;
  }

  get segments(): readonly HistogramColorStackSegment[] {
    return this.getSegments();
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
    let low = first;
    // It is often one of the next ones.
    let step = 1;
    for (; low + step <= this.length && this.getEnd(low + step - 1) <= position; step *= 2) low += step;
    let high = Math.min(this.length, low + step - 1);
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.getEnd(middle) > position) high = middle;
      else low = middle + 1;
    }
    return low;
  }
}

/** Counts of an estimate are no whole numbers. */
function setCount(groups: Uint32Array, index: number, color: number, start: number, count: number): void {
  const at = index * GROUP_WORDS;
  const end = Math.round(start + count);
  groups[at + COLOR_WORD] = color;
  groups[at + END_WORD] = end;
  groups[at + COUNT_WORD] = end - Math.round(start);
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
