import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { addCounts, CellCounts, type FirstRowSearch } from './cellCounts.js';
import { ColorRanks, MarkedRanks } from './orderedRanks.js';
import {
  findBin, type BinCounts, type BinGrid, type ColumnExtent, type NumberColumn, type RowColors, type RowPasses,
} from './rowPasses.js';
import type { HistogramColorStackSegment, HistogramRange } from './types.js';
import { ValueOrder } from './valueOrder.js';

/** Up to this many rows are in order faster than anybody could wait for it. */
const MIN_BACKGROUND_ROWS = 1 << 16;
/** From then on, passes over all rows cost more than the first part of the order. */
const MAX_SCANS = 3;
/** Rows that are put in order at once when only some are needed. */
const READ_ROWS = 1024;
/** A mask that stays the same for so long is worth preparing for. A brush in a linked chart replaces it with every frame. */
export const SETTLED_MASK_MS = 200;

/** Colors by row number, for charts with more colors than fit into a byte. */
export type ReadColor = (row: number) => number;

export interface CountedBins {
  readonly counts: Uint32Array;
  /** Visible rows without a bin. */
  readonly dropped: number;
  /** Null without colors. */
  readonly stacks: readonly (readonly HistogramColorStackSegment[])[] | null;
}

/** The rows in the bins of one subplot, whichever rows are hidden or marked. */
export interface BinRows {
  count(mask: RowMask | null, colors: RowColors | ReadColor | null): CountedBins;
  countMarked(marks: RowMask): Uint32Array;
  /** Goes on from the counts of the same bins for the first rows of the column. */
  extend(earlier: BinRows): void;
  /** The bin of a row, or -1. */
  findBin(row: number): number;
  /** Rows of a bin that the mask shows. Sets do not need them in order, which is faster. */
  read(bin: number, mask: RowMask | null, options: ReadOptions): Uint32Array;
  /** Rows of all bins, one bin after the other. */
  readAll(mask: RowMask | null, counts: ArrayLike<number>): Uint32Array;
}

export interface ReadOptions {
  readonly isOrdered: boolean;
  readonly limit: number;
}

export function hasRow(mask: RowMask | null, row: number): boolean {
  return mask === null || (mask[row >>> 5]! & (1 << (row & 31))) !== 0;
}

type RankUse = 'selected' | 'visible';

/** The rows of a stream from `start` on that arrived one after the other. */
interface OrderedPart {
  readonly order: ValueOrder;
  readonly start: number;
}

function getEnd(parts: readonly OrderedPart[]): number {
  const last = parts.at(-1);
  return last === undefined ? 0 : last.start + last.order.rowCount;
}

/** A column of numbers. Its rows are put in order for the second view, not for the first one. */
export class NumberRows {
  private colorRanks: { readonly colors: RowColors; readonly mask: RowMask | null; readonly ranks: ColorRanks } | null = null;
  private extent: { readonly domain: HistogramRange; readonly result: ColumnExtent } | null = null;
  private readonly markedRanks = new Map<RankUse, { readonly mask: RowMask; readonly ranks: MarkedRanks }>();
  private last: { readonly colors: RowColors | null; readonly mask: RowMask | null; scanCount: number; readonly since: number } =
    { colors: null, mask: null, scanCount: 0, since: -Infinity };
  /** More rows are on their way, so that an order of all rows would not last. */
  private isGrowing = false;
  /** Whether a view had to count rows that an earlier one had counted already. */
  private needsParts = false;
  private nextPart: OrderedPart | null = null;
  private order: ValueOrder | null = null;
  /** The first rows of a stream in a few parts. The rows after them are in no order yet. */
  private parts: readonly OrderedPart[] = [];

  constructor(readonly values: NumberColumn, private readonly getPasses: () => RowPasses) {}

  /** The same column with new rows at its end. */
  extend(values: NumberColumn, getPasses: () => RowPasses): NumberRows {
    const next = new NumberRows(values, getPasses);
    next.isGrowing = true;
    next.needsParts = this.needsParts;
    next.nextPart = this.nextPart;
    next.parts = this.order?.isReady ? [{ order: this.order, start: 0 }] : this.parts;
    if (this.extent === null) return next;
    const { domain, result } = this.extent;
    const added = getPasses().measure(values.subarray(this.values.length), domain.min, domain.max);
    next.extent = { domain, result: {
      invalidCount: result.invalidCount + added.invalidCount,
      isAscending: result.isAscending && added.isAscending && !(added.min < result.max),
      max: Math.max(result.max, added.max),
      min: Math.min(result.min, added.min),
      outsideCount: result.outsideCount + added.outsideCount,
    } };
    return next;
  }

  /** Covers the values from `min` to `max`. */
  measure(domain: HistogramRange): ColumnExtent {
    const last = this.extent;
    if (last !== null && (last.result.outsideCount === 0
      ? domain.min <= last.result.min && domain.max >= last.result.max
      : domain.min === last.domain.min && domain.max === last.domain.max)) return last.result;
    const result = this.getPasses().measure(this.values, domain.min, domain.max);
    this.extent = { domain, result };
    return result;
  }

  getOrder(): ValueOrder {
    return this.order ??= this.createOrder(0);
  }

  private createOrder(start: number): ValueOrder {
    const known = this.extent?.result;
    if (start === 0 && known?.outsideCount === 0) return new ValueOrder(this.values, known);
    const values = this.values.subarray(start);
    return new ValueOrder(values, this.getPasses().measure(values, -Number.MAX_VALUE, Number.MAX_VALUE));
  }

  /** What is in order while a stream adds rows. */
  getParts(mask: RowMask | null, colors: RowColors | null): readonly OrderedPart[] {
    this.needsParts ||= this.isGrowing;
    return mask === null && !colors?.codes ? this.parts : [];
  }

  /**
   * Puts the rows in order that a stream has added, as soon as they are an eighth of the others.
   * They take along the parts before them that are not longer, so that there are never many.
   */
  *prepareParts(): RowWork<void> {
    if (!this.needsParts) return;
    if (this.nextPart === null) {
      const { length } = this.values;
      let start = getEnd(this.parts);
      if (length - start < Math.max(MIN_BACKGROUND_ROWS, start / 8)) return;
      for (let index = this.parts.length - 1; index >= 0 && this.parts[index]!.order.rowCount <= length - start; index -= 1) {
        start = this.parts[index]!.start;
      }
      this.nextPart = { order: this.createOrder(start), start };
    }
    const { nextPart } = this;
    yield* nextPart.order.partition();
    if (this.nextPart !== nextPart) return;
    this.parts = [...this.parts.filter(({ start }) => start < nextPart.start), nextPart];
    this.nextPart = null;
  }

  /** Whether there is nothing left to prepare. */
  isInOrder(): boolean {
    return this.values.length <= MIN_BACKGROUND_ROWS || (this.order?.isSorted === true && this.hasRanks());
  }

  /** The same, or whether it is too early for the rest. */
  isDone(): boolean {
    return this.isInOrder() || (this.order?.isSorted === true && !this.isSettled());
  }

  private isSettled(): boolean {
    return performance.now() - this.last.since >= SETTLED_MASK_MS;
  }

  countOrderedRows(): number {
    return this.order?.isReady ? this.order.length : 0;
  }

  /** Whether positions are known, or are found in no time. */
  hasOrder(): boolean {
    return this.values.length <= MIN_BACKGROUND_ROWS || this.order?.isReady === true;
  }

  /** What the next view needs, except for the few buckets at the edges of its bins. */
  *prepare(): RowWork<void> {
    if (this.isInOrder()) return;
    this.isGrowing = false;
    yield* this.getOrder().partition();
    this.parts = [];
    if (!this.isSettled()) return;
    const { colors, mask } = this.last;
    if (mask !== null) yield* this.createMarkedRanks(mask, 'visible').work();
    if (colors?.codes) yield* this.createColorRanks(colors.codes, colors, mask).work();
  }

  sortSome(): void {
    if (this.values.length > MIN_BACKGROUND_ROWS) this.order?.sortSome();
  }

  /** The order when there is no reason to wait for it or for the colors, else null. */
  getOrderForCounts(mask: RowMask | null, colors: RowColors | null): ValueOrder | null {
    this.follow(mask, colors);
    const isReady = this.hasOrder() && (this.values.length <= MIN_BACKGROUND_ROWS || !colors?.codes || this.hasRanks());
    if (isReady || (this.last.scanCount === MAX_SCANS && !this.isGrowing)) return this.getOrder();
    if (!this.isGrowing) this.last.scanCount += 1;
    return null;
  }

  /** The rows that the next view will ask for as well. */
  follow(mask: RowMask | null, colors: RowColors | null): void {
    if (this.last.colors !== colors || this.last.mask !== mask) this.last = { colors, mask, scanCount: 0, since: performance.now() };
  }

  getMarkedRanks(mask: RowMask, use: RankUse): MarkedRanks {
    const ranks = this.createMarkedRanks(mask, use);
    runNow(ranks.work());
    return ranks;
  }

  getColorRanks(codes: Uint8Array, colors: RowColors, mask: RowMask | null): ColorRanks {
    const ranks = this.createColorRanks(codes, colors, mask);
    runNow(ranks.work());
    return ranks;
  }

  /** All rows with a value in the range, by value. */
  readInOrder({ max, min }: HistogramRange): Uint32Array {
    const order = this.getOrder();
    const start = order.find(min);
    const end = order.find(max, true);
    order.sort(start, end);
    return order.getRows()?.slice(start, end) ?? Uint32Array.from({ length: end - start }, (_, index) => start + index);
  }

  scan(grid: BinGrid, mask: RowMask | null, colors: RowColors | null, from = 0): BinCounts {
    return this.getPasses().count(this.values, grid, mask, colors, from);
  }

  /** Whether the ranks of the last view are filled. Older ones do not matter. */
  private hasRanks(): boolean {
    const { colors, mask } = this.last;
    const marked = this.markedRanks.get('visible');
    const colored = this.colorRanks;
    return (mask === null || (marked?.mask === mask && marked.ranks.isReady)) &&
      (!colors?.codes || (colored?.colors === colors && colored.mask === mask && colored.ranks.isReady));
  }

  /** Each set of rows replaces the one that had the same use. */
  private createMarkedRanks(mask: RowMask, use: RankUse): MarkedRanks {
    const known = this.markedRanks.get(use);
    if (known?.mask === mask) return known.ranks;
    known?.ranks.dispose();
    const ranks = new MarkedRanks(this.getOrder(), mask);
    this.markedRanks.set(use, { mask, ranks });
    return ranks;
  }

  private createColorRanks(codes: Uint8Array, colors: RowColors, mask: RowMask | null): ColorRanks {
    if (this.colorRanks?.colors === colors && this.colorRanks.mask === mask) return this.colorRanks.ranks;
    this.colorRanks?.ranks.dispose();
    const ranks = new ColorRanks(this.getOrder(), codes, colors, mask);
    this.colorRanks = { colors, mask, ranks };
    return ranks;
  }
}

export class NumberBinRows implements BinRows {
  private runs: readonly (readonly number[])[] | null = null;
  private readonly selected: CellCounts;
  private readonly visible: CellCounts;

  constructor(private readonly rows: NumberRows, private readonly grid: BinGrid) {
    const findFirstRow = (search: FirstRowSearch) => this.findFirstRow(search);
    this.selected = new CellCounts(rows.values, grid, findFirstRow);
    this.visible = new CellCounts(rows.values, grid, findFirstRow);
  }

  extend(earlier: BinRows): void {
    if (!(earlier instanceof NumberBinRows)) return;
    this.selected.extend(earlier.selected);
    this.visible.extend(earlier.visible);
  }

  count(mask: RowMask | null, colors: RowColors | ReadColor | null): CountedBins {
    if (typeof colors === 'function') return this.countManyColors(mask, colors);
    const cells = this.visible.get(mask, colors, (from) =>
      (from === 0 ? this.countCells(mask, colors) : this.rows.scan(this.grid, mask, colors, from)));
    this.rows.follow(mask, colors);
    return stackCells(cells, colors);
  }

  countMarked(marks: RowMask): Uint32Array {
    return this.selected.get(marks, null, (from) => {
      if (from > 0 || !this.rows.hasOrder()) return this.rows.scan(this.grid, marks, null, from);
      const ranks = this.rows.getMarkedRanks(marks, 'selected');
      return { ...NO_FIRST_ROWS, counts: Uint32Array.from(this.getRuns(), (run) => countRun(run, ranks)), dropped: 0 };
    }).counts.slice();
  }

  private countCells(mask: RowMask | null, colors: RowColors | null): BinCounts {
    const order = this.rows.getOrderForCounts(mask, colors);
    if (order === null) {
      const parts = this.rows.getParts(mask, colors);
      return parts.reduce((counted, part) => addCounts(this.countRuns(part.order, this.createRuns(part.order), null), counted, null, colors),
        this.rows.scan(this.grid, mask, colors, getEnd(parts)));
    }
    const ranks = mask === null ? null : this.rows.getMarkedRanks(mask, 'visible');
    const counted = this.countRuns(order, this.getRuns(), ranks);
    return colors === null || colors.codes === null ? counted
      : { ...counted, ...this.countColors(this.rows.getColorRanks(colors.codes, colors, mask)) };
  }

  private countRuns(order: ValueOrder, runs: readonly (readonly number[])[], ranks: MarkedRanks | null): BinCounts {
    const { max, min } = this.grid;
    const counts = Uint32Array.from(runs, (run) => countRun(run, ranks));
    const visible = [order.find(min), order.find(max, true)];
    const total = visible[1]! > visible[0]! ? countRun(visible, ranks) : 0;
    return { ...NO_FIRST_ROWS, counts, dropped: total - counts.reduce((sum, count) => sum + count, 0) };
  }

  findBin(row: number): number {
    const value = this.rows.values[row]!;
    return value >= this.grid.min && value <= this.grid.max ? findBin(this.grid, value) : -1;
  }

  read(bin: number, mask: RowMask | null, { isOrdered, limit }: ReadOptions): Uint32Array {
    const run = this.getRuns()[bin] ?? [];
    const order = this.rows.getOrder();
    const result = new Uint32Array(Math.min(limit, countRun(run, mask === null ? null : this.rows.getMarkedRanks(mask, 'visible'))));
    let count = 0;
    for (let index = 0; index < run.length; index += 2) {
      const end = run[index + 1]!;
      for (let start = run[index]!; start < end && count < result.length; start += READ_ROWS) {
        const readEnd = Math.min(end, start + READ_ROWS);
        if (isOrdered) order.sort(start, readEnd);
        const rows = order.getRows();
        if (mask === null && rows !== null) {
          const part = rows.subarray(start, Math.min(readEnd, start + result.length - count));
          result.set(part, count);
          count += part.length;
          continue;
        }
        for (let position = start; position < readEnd && count < result.length; position += 1) {
          const row = rows === null ? position : rows[position]!;
          if (hasRow(mask, row)) result[count++] = row;
        }
      }
    }
    return result;
  }

  readAll(mask: RowMask | null, counts: ArrayLike<number>): Uint32Array {
    const starts = getStarts(counts);
    const result = new Uint32Array(starts[counts.length]!);
    this.getRuns().forEach((_, bin) =>
      result.set(this.read(bin, mask, { isOrdered: true, limit: counts[bin]! }), starts[bin]!));
    return result;
  }

  /** Bins are slices of the order: positions from and to, usually once per bin. */
  private getRuns(): readonly (readonly number[])[] {
    return this.runs ??= this.createRuns(this.rows.getOrder());
  }

  private createRuns(order: ValueOrder): readonly (readonly number[])[] {
    const { grid } = this;
    const start = order.find(grid.min);
    const end = Math.max(start, order.find(grid.max, true));
    const clamp = (position: number) => Math.min(end, Math.max(start, position));
    // Rows with the largest value of the view belong to the last bin, whatever rounding makes of them.
    const lastStart = clamp(order.find(grid.last));
    const lastEnd = Math.max(lastStart, clamp(order.find(grid.last, true)));
    const runs: number[][] = [];
    let binStart = clamp(order.find(findBinStart(grid, 0)));
    for (let bin = 0; bin < grid.binCount; bin += 1) {
      const binEnd = clamp(order.find(findBinStart(grid, bin + 1)));
      const run: number[] = [];
      addRun(run, binStart, Math.min(binEnd, lastStart));
      if (bin === grid.binCount - 1) addRun(run, lastStart, lastEnd);
      addRun(run, Math.max(binStart, lastEnd), binEnd);
      runs.push(run);
      binStart = binEnd;
    }
    return runs;
  }

  private countColors(ranks: ColorRanks): Omit<BinCounts, 'dropped'> {
    const { colorCount } = ranks;
    const { values } = this.rows;
    const runs = this.getRuns();
    const counts = new Uint32Array(runs.length * colorCount);
    const firstRows = new Uint32Array(counts.length);
    const firstValues = new Float64Array(counts.length);
    const runCounts = new Uint32Array(colorCount);
    const runFirsts = new Uint32Array(colorCount);
    runs.forEach((run, bin) => {
      for (let index = 0; index < run.length; index += 2) {
        runCounts.fill(0);
        ranks.addCounts(run[index]!, run[index + 1]!, runCounts, 0);
        ranks.findFirst(run[index]!, run[index + 1]!, runCounts, 0, runFirsts);
        const rows = this.rows.getOrder().getRows();
        for (let color = 0; color < colorCount; color += 1) {
          if (runCounts[color] === 0) continue;
          const cell = bin * colorCount + color;
          if (counts[cell] === 0) {
            const row = rows === null ? runFirsts[color]! : rows[runFirsts[color]!]!;
            firstRows[cell] = row;
            firstValues[cell] = values[row]!;
          }
          counts[cell]! += runCounts[color]!;
        }
      }
    });
    return { counts, firstRows, firstValues };
  }

  /** The first visible row of a color by value, which comes after the one that the bin had before. */
  private findFirstRow({ bin, codes, color, from, left, mask }: FirstRowSearch): number | null {
    if (!this.rows.hasOrder()) return null;
    const run = this.getRuns()[bin]!;
    const order = this.rows.getOrder();
    const first = order.find(this.rows.values[from]!);
    for (let index = 0; index < run.length; index += 2) {
      const end = run[index + 1]!;
      for (let start = Math.max(run[index]!, first); start < end; start += READ_ROWS) {
        if (left.rows <= 0) return null;
        left.rows -= READ_ROWS;
        const readEnd = Math.min(end, start + READ_ROWS);
        order.sort(start, readEnd);
        const rows = order.getRows();
        for (let position = start; position < readEnd; position += 1) {
          const row = rows === null ? position : rows[position]!;
          if (codes[row] === color && hasRow(mask, row)) return row;
        }
      }
    }
    return null;
  }

  private countManyColors(mask: RowMask | null, readColor: ReadColor): CountedBins {
    const counted = this.count(mask, null);
    const stacks = Array.from(counted.counts, (count, bin) => {
      const colors = new Map<number, number>();
      for (const row of this.read(bin, mask, { isOrdered: true, limit: count })) addColor(colors, readColor(row));
      return stackCounts(colors);
    });
    return { ...counted, stacks };
  }
}

/** A column with the numbers of categories. Numbers from `binCount` on belong to none. */
export class CategoryBinRows implements BinRows {
  readonly grid: BinGrid;
  private readonly missing: CellCounts;
  private readonly missingGrid: BinGrid;
  private readonly selected: CellCounts;
  private readonly visible: CellCounts;

  constructor(
    readonly values: NumberColumn, private readonly binCount: number, private readonly getPasses: () => RowPasses,
  ) {
    this.grid = { binCount: Math.max(1, binCount), firstBin: 0, last: Number.NaN, max: binCount - 0.5, min: -0.5, origin: 0, size: 1 };
    const missing = binCount + 1;
    this.missingGrid = { ...this.grid, binCount: 1, last: missing, max: missing, min: missing };
    const findFirstRow = (search: FirstRowSearch) => this.findFirstRow(search);
    this.missing = new CellCounts(values, this.missingGrid, findFirstRow);
    this.selected = new CellCounts(values, this.grid, findFirstRow);
    this.visible = new CellCounts(values, this.grid, findFirstRow);
  }

  extend(earlier: BinRows): void {
    if (!(earlier instanceof CategoryBinRows)) return;
    this.missing.extend(earlier.missing);
    this.selected.extend(earlier.selected);
    this.visible.extend(earlier.visible);
  }

  count(mask: RowMask | null, colors: RowColors | ReadColor | null): CountedBins {
    if (this.binCount === 0) return { counts: new Uint32Array(0), dropped: 0, stacks: null };
    if (typeof colors !== 'function') {
      return stackCells(this.visible.get(mask, colors, (from) => this.getPasses().count(this.values, this.grid, mask, colors, from)), colors);
    }
    const counts = Array.from({ length: this.binCount }, () => new Map<number, number>());
    for (let row = 0; row < this.values.length; row += 1) {
      const bin = this.values[row]!;
      if (bin < this.binCount && hasRow(mask, row)) addColor(counts[bin]!, colors(row));
    }
    const stacks = counts.map(stackCounts);
    return { counts: Uint32Array.from(stacks, (stack) => stack.at(-1)?.endCount ?? 0), dropped: 0, stacks };
  }

  countMarked(marks: RowMask): Uint32Array {
    if (this.binCount === 0) return new Uint32Array(0);
    return this.selected.get(marks, null, (from) => this.getPasses().count(this.values, this.grid, marks, null, from)).counts.slice();
  }

  findBin(row: number): number {
    const bin = this.values[row]!;
    return bin < this.binCount ? bin : -1;
  }

  read(bin: number, mask: RowMask | null, { limit }: ReadOptions): Uint32Array {
    const { values } = this;
    let result = new Uint32Array(Math.min(limit, READ_ROWS));
    let count = 0;
    for (let row = 0; row < values.length && count < limit; row += 1) {
      if (values[row] !== bin || !hasRow(mask, row)) continue;
      if (count === result.length) {
        const grown = new Uint32Array(Math.min(limit, count * 2));
        grown.set(result);
        result = grown;
      }
      result[count++] = row;
    }
    return result.subarray(0, count);
  }

  readAll(mask: RowMask | null, counts: ArrayLike<number>): Uint32Array {
    const next = getStarts(counts);
    const result = new Uint32Array(next[counts.length]!);
    for (let row = 0; row < this.values.length; row += 1) {
      const bin = this.values[row]!;
      if (bin < this.binCount && hasRow(mask, row)) result[next[bin]!++] = row;
    }
    return result;
  }

  private findFirstRow({ bin, codes, color, from, left, mask }: FirstRowSearch): number | null {
    const { values } = this;
    const end = Math.min(values.length, from + left.rows);
    left.rows -= end - from;
    for (let row = from; row < end; row += 1) {
      if (codes[row] === color && values[row] === bin && hasRow(mask, row)) {
        left.rows += end - row;
        return row;
      }
    }
    return null;
  }

  /** Rows without a value. */
  countMissing(mask: RowMask | null): number {
    return this.missing.get(mask, null, (from) => this.getPasses().count(this.values, this.missingGrid, mask, null, from)).counts[0]!;
  }
}

function getStarts(counts: ArrayLike<number>): Uint32Array {
  const starts = new Uint32Array(counts.length + 1);
  for (let bin = 0; bin < counts.length; bin += 1) starts[bin + 1] = starts[bin]! + counts[bin]!;
  return starts;
}

/** The smallest number that belongs to this bin or to a later one. Rounding decides that, so it is searched for. */
function findBinStart({ firstBin, origin, size }: BinGrid, bin: number): number {
  const isBefore = (value: number) => Math.floor((value - origin) / size) - firstBin < bin;
  const guess = origin + (firstBin + bin) * size;
  const precision = Math.max(Math.abs(guess), Math.abs(origin), size) * 2 ** -50;
  let low = guess;
  let high = guess;
  for (let step = precision; !isBefore(low); step *= 2) low -= step;
  for (let step = precision; isBefore(high); step *= 2) high += step;
  for (;;) {
    const middle = low + (high - low) / 2;
    if (middle <= low || middle >= high) return high;
    if (isBefore(middle)) low = middle;
    else high = middle;
  }
}

function addRun(run: number[], start: number, end: number): void {
  if (end <= start) return;
  if (run.at(-1) === start) run[run.length - 1] = end;
  else run.push(start, end);
}

function countRun(run: readonly number[], ranks: MarkedRanks | null): number {
  let count = 0;
  for (let index = 0; index < run.length; index += 2) {
    const start = run[index]!;
    const end = run[index + 1]!;
    count += ranks === null ? end - start : ranks.count(end) - ranks.count(start);
  }
  return count;
}

const NO_FIRST_ROWS = { firstRows: new Uint32Array(0), firstValues: new Float64Array(0) };

/** The counts of the cells can change later. */
function stackCells({ counts, dropped, firstRows, firstValues }: BinCounts, colors: RowColors | null): CountedBins {
  if (colors === null) return { counts: counts.slice(), dropped, stacks: null };
  const { palette } = colors;
  if (colors.codes === null) return { counts: counts.slice(), dropped, stacks: stackOneColor(counts, palette[0]!) };
  const stacks: HistogramColorStackSegment[][] = [];
  for (let cell = 0; cell < counts.length; cell += palette.length) {
    stacks.push(createStack(palette, counts, cell, (left, right) =>
      firstValues[cell + left]! - firstValues[cell + right]! || firstRows[cell + left]! - firstRows[cell + right]!));
  }
  return { counts: Uint32Array.from(stacks, (stack) => stack.at(-1)?.endCount ?? 0), dropped, stacks };
}

function createStack(
  palette: Uint32Array, counts: Uint32Array, offset: number, compare: (left: number, right: number) => number,
): HistogramColorStackSegment[] {
  const colors: number[] = [];
  for (let color = 0; color < palette.length; color += 1) if (counts[offset + color]! > 0) colors.push(color);
  return stackCounts(colors.sort(compare).map((color) => [palette[color]!, counts[offset + color]!]));
}

const stackOneColor = (counts: ArrayLike<number>, color: number) =>
  Array.from(counts, (count) => stackCounts(count === 0 ? [] : [[color, count]]));

function stackCounts(counts: Iterable<readonly [number, number]>): HistogramColorStackSegment[] {
  const stack: HistogramColorStackSegment[] = [];
  let startCount = 0;
  for (const [color, count] of counts) {
    stack.push({ color, count, endCount: startCount + count, startCount });
    startCount += count;
  }
  return stack;
}

function addColor(counts: Map<number, number>, color: number): void {
  counts.set(color, (counts.get(color) ?? 0) + 1);
}
