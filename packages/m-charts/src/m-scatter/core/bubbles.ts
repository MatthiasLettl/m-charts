import { ROWS_PER_STEP, type RowWork } from '../../plot-engine/core/rowWork.js';
import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { findStart, roundUp } from '../../plot-engine/core/numberSteps.js';
import { createRowRunner, type KernelNumbers, type RowKernel, type RowRunner } from '../../plot-engine/core/rowKernels.js';
import { sortRows, sortRowsInSteps } from '../../plot-engine/core/sortRows.js';
import type { BubblePlaces } from './bubblePlaces.js';
import { BLOCK_ROWS, createRowBlock, isAscending, type RowBlock } from './rowBlocks.js';
import { getVisibleRows } from './visibleRows.js';
import { isScatterXSorted } from './xOrder.js';
import type {
  FastScatterAggregationSubplotRequest, FastScatterBubbleSubplotAggregation, FastScatterPointColumns, FastScatterRange,
} from './types.js';

/** @internal More bubbles than this are drawn only if they are not at the same pixel. */
export const MAX_BUBBLE_AGGREGATES_PER_SUBPLOT = 1_000_000;
/** @internal Up to this many bubbles are drawn again in every frame of a gesture. */
export const MAX_LIVE_BUBBLES = 200_000;
/** Four bubbles on top of each other hide what is below them. */
const MAX_PER_CELL = 4;
const SCAN_WORDS = BLOCK_ROWS / 32;
/** Rows that a kernel looks through at once. */
const STEP_ROWS = 2 ** 20;
const FILTER_STEPS = 4;
/** A loop is done with fewer rows before a kernel is ready. */
const MIN_KERNEL_ROWS = 2 ** 14;

export type BubbleColumns = Pick<
  FastScatterPointColumns, 'activeMask' | 'color' | 'colorFormat' | 'sourceIndex' | 'x' | 'xOrder' | 'y'
>;

/** Selected rows by row, and how many of them every place has. */
export interface BubbleSelection {
  readonly bits: Uint32Array;
  readonly counts: Uint32Array;
}

export interface BubbleView extends FastScatterAggregationSubplotRequest {
  readonly hoverRows: readonly number[];
  readonly limit: number;
  readonly xRange: FastScatterRange;
}

export type BubbleCounts = Pick<
  FastScatterBubbleSubplotAggregation,
  'aggregateCount' | 'centerX' | 'centerY' | 'counts' | 'hovered' | 'selectedCounts' | 'singletonCount' | 'totalAggregateCount'
> & {
  /** The place of an aggregate with several rows, or the row of any other. */
  readonly keys: Uint32Array;
};

export function* countSelectedPlaces(
  columns: BubbleColumns, yValues: ArrayLike<number>, places: BubblePlaces, bits: Uint32Array,
): RowWork<BubbleSelection> {
  const counts = new Uint32Array(places.count);
  for (let start = 0; start < bits.length; start += SCAN_WORDS) {
    visitMarkedRows(places.isShared, bits, start, columns.activeMask, (row) => {
      const place = places.find(columns.x[row]!, yValues[row]!);
      if (place >= 0) counts[place]! += 1;
    });
    yield;
  }
  return { bits, counts };
}

/** Rows that are marked in both masks and not hidden. */
function visitMarkedRows(
  left: Uint32Array, right: Uint32Array, start: number, activeMask: Uint32Array | undefined, visit: (row: number) => void,
): void {
  const end = Math.min(left.length, right.length, start + SCAN_WORDS);
  for (let index = start; index < end; index += 1) {
    let word = left[index]! & right[index]! & (activeMask?.[index] ?? -1);
    for (; word !== 0; word &= word - 1) visit(index * 32 + 31 - Math.clz32(word & -word));
  }
}

/**
 * The bubbles of a view in the order of X, then Y. All of them up to a limit.
 * More than that are at the same pixels anyway: then up to four stay per pixel,
 * the ones with the most rows and then the last rows first.
 */
export function* collectBubbles(
  columns: BubbleColumns, yValues: ArrayLike<number>, places: BubblePlaces, selection: BubbleSelection | null, view: BubbleView,
): RowWork<BubbleCounts> {
  const { xRange: { max: xMax, min: xMin }, yRange } = view;
  const yMin = Math.min(yRange.min, yRange.max);
  const yMax = Math.max(yRange.min, yRange.max);
  const visible = new Uint32Array(places.count);
  let placeCount = 0;
  for (let place = 0; place < places.count; place += 1) {
    const x = places.x[place]!;
    const y = places.y[place]!;
    if (x >= xMin && x <= xMax && y >= yMin && y <= yMax) visible[placeCount++] = place;
    if (place % ROWS_PER_STEP === 0) yield;
  }
  yield;
  const bounds = { xMax, xMin, yMax, yMin };
  const { x: xValues, xOrder } = columns;
  // An order from the app tells nothing about the rows themselves.
  const rows = getVisibleRows(xValues, view.xRange, xOrder === undefined && isScatterXSorted(xValues));
  // Half of the limit is left for places with several rows, unless they need less.
  const limit = Math.max(view.limit - placeCount, Math.floor(view.limit / 2));
  const singles = new PixelPicker(limit, rows.end - rows.start > limit, selection !== null, view, bounds);
  // The mask of the places already tells which rows are hidden.
  const block = createRowBlock({ x: xValues }, yValues);
  const findSingles = createSingleFinder(xValues, yValues, places.isSingle, bounds);
  const dropHidden = singles.createFilter(xValues, yValues, selection?.bits);
  for (let end = rows.end; end > rows.start;) {
    const start = Math.max(rows.start - rows.start % 32, Math.ceil(end / STEP_ROWS - 1) * STEP_ROWS);
    const { count, marks } = findSingles(start, end);
    yield;
    const leftCount = count === null ? null : dropHidden?.(marks, start, end) ?? null;
    if (leftCount !== null) {
      singles.total += count! - leftCount;
      yield;
    }
    for (let first = start + Math.floor((end - 1 - start) / BLOCK_ROWS) * BLOCK_ROWS; first >= start; first -= BLOCK_ROWS) {
      const next = Math.min(end, first + BLOCK_ROWS);
      if (marks.subarray(first / 32, Math.ceil(next / 32)).every((word) => word === 0)) continue;
      block.read(first, next);
      yield* singles.addBlock(block, first, next - first, marks, selection?.bits);
      yield;
    }
    end = start;
  }
  const shownRows = yield* singles.finish();
  yield;

  const placeLimit = view.limit - shownRows.length;
  let shownPlaces: Uint32Array = visible.subarray(0, placeCount);
  if (placeCount > placeLimit) {
    yield* sortRowsInSteps(shownPlaces, places.counts);
    shownPlaces.reverse();
    const picker = new PixelPicker(placeLimit, true, selection !== null, view, bounds);
    yield* picker.addPlaces(shownPlaces, places, selection);
    shownPlaces = yield* picker.finish();
    yield;
  }

  const placeTotal = shownPlaces.length;
  const count = placeTotal + shownRows.length;
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const order = new Uint32Array(count);
  for (let index = 0; index < count; index += 1) {
    order[index] = index;
    if (index < placeTotal) {
      x[index] = places.x[shownPlaces[index]!]!;
      y[index] = places.y[shownPlaces[index]!]!;
    } else {
      const row = shownRows[index - placeTotal]!;
      x[index] = xValues[row]!;
      y[index] = yValues[row]!;
    }
    if (index % ROWS_PER_STEP === 0) yield;
  }
  yield* sortRowsInSteps(order, x);
  for (let start = 0, next = ROWS_PER_STEP; start < count;) {
    let end = start + 1;
    while (end < count && x[order[end]!] === x[order[start]!]) end += 1;
    if (end - start > ROWS_PER_STEP) yield* sortRowsInSteps(order.subarray(start, end), y);
    else if (end - start > 1) sortRows(order.subarray(start, end), y);
    start = end;
    if (start < next) continue;
    next = start + ROWS_PER_STEP;
    yield;
  }
  const result = {
    aggregateCount: count,
    centerX: new Float64Array(count),
    centerY: new Float64Array(count),
    counts: new Uint32Array(count).fill(1),
    hovered: new Uint8Array(count),
    keys: new Uint32Array(count),
    selectedCounts: new Uint32Array(count),
    singletonCount: shownRows.length,
    totalAggregateCount: placeCount + singles.total,
  };
  const { hoverRows } = view;
  const hoverPlaces = hoverRows.map((row) => places.find(xValues[row]!, yValues[row]!));
  for (let index = 0; index < count; index += 1) {
    const from = order[index]!;
    result.centerX[index] = x[from]!;
    result.centerY[index] = y[from]!;
    if (from < placeTotal) {
      const place = shownPlaces[from]!;
      result.counts[index] = places.counts[place]!;
      result.keys[index] = place;
      if (selection !== null) result.selectedCounts[index] = selection.counts[place]!;
      if (hoverPlaces.length > 0 && hoverPlaces.includes(place)) result.hovered[index] = 1;
    } else {
      const row = shownRows[from - placeTotal]!;
      result.keys[index] = row;
      if (selection !== null) result.selectedCounts[index] = (selection.bits[row >>> 5]! >>> (row & 31)) & 1;
      if (hoverRows.length > 0 && hoverRows.includes(row)) result.hovered[index] = 1;
    }
    if (index % ROWS_PER_STEP === 0) yield;
  }
  return result;
}

/** Gives the marks of the rows from a multiple of 32 on. A kernel counts them, and leaves out those outside of the bounds. */
function createSingleFinder(
  x: ArrayLike<number>, y: ArrayLike<number>, isSingle: Uint32Array, { xMax, xMin, yMax, yMin }: Bounds,
): (start: number, end: number) => { readonly count: number | null; readonly marks: Uint32Array } {
  const runner = x.length >= MIN_KERNEL_ROWS && isNumberArray(x) && isNumberArray(y) ? createRowRunner({
    args: [
      { mask: isSingle, op: 'mask' }, { max: xMax, min: xMin, op: 'range', values: x }, { max: yMax, min: yMin, op: 'range', values: y },
    ], op: 'and',
  }) : null;
  if (runner === null) return () => ({ count: null, marks: isSingle });
  const marks = new Uint32Array(isSingle.length);
  return (start, end) => ({ count: runner.run(start, end, marks).markedCount, marks });
}

/** The same bubbles with another selection. */
export function* selectBubbles(all: BubbleCounts, { bits, counts }: BubbleSelection): RowWork<BubbleCounts> {
  const selectedCounts = new Uint32Array(all.keys.length);
  for (let index = 0; index < selectedCounts.length; index += 1) {
    const key = all.keys[index]!;
    selectedCounts[index] = all.counts[index] === 1 ? (bits[key >>> 5]! >>> (key & 31)) & 1 : counts[key]!;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  return { ...all, selectedCounts };
}

/** The bubbles of a view, from all bubbles in the order of X. */
export function* filterBubbles(
  all: BubbleCounts, columns: BubbleColumns, yValues: ArrayLike<number>, { hoverRows, xRange, yRange }: BubbleView,
): RowWork<BubbleCounts> {
  const start = findIndex(all.centerX, (x) => x >= xRange.min);
  const end = findIndex(all.centerX, (x) => x > xRange.max);
  const yMin = Math.min(yRange.min, yRange.max);
  const yMax = Math.max(yRange.min, yRange.max);
  const { centerY, counts } = all;
  const shown = new Uint32Array(end - start);
  let count = 0;
  let singletonCount = 0;
  for (let index = start; index < end; index += 1) {
    if (index % ROWS_PER_STEP === 0) yield;
    if (!(centerY[index]! >= yMin && centerY[index]! <= yMax)) continue;
    shown[count++] = index;
    if (counts[index] === 1) singletonCount += 1;
  }
  const isComplete = count === end - start;
  function* pick<T extends Float64Array | Uint32Array>(column: T): RowWork<T> {
    if (isComplete && count > 0) return column.subarray(start, end) as T;
    const picked = new (column.constructor as new (length: number) => T)(count);
    for (let index = 0; index < count; index += 1) {
      picked[index] = column[shown[index]!]!;
      if (index % ROWS_PER_STEP === 0) yield;
    }
    return picked;
  }
  const result = {
    aggregateCount: count,
    centerX: yield* pick(all.centerX),
    centerY: yield* pick(centerY),
    counts: yield* pick(counts),
    hovered: new Uint8Array(count),
    keys: yield* pick(all.keys),
    selectedCounts: yield* pick(all.selectedCounts),
    singletonCount,
    totalAggregateCount: count,
  };
  for (const row of hoverRows) {
    for (let index = 0; index < count; index += 1) {
      if (result.centerX[index] === columns.x[row] && result.centerY[index] === yValues[row]) result.hovered[index] = 1;
    }
  }
  return result;
}

function findIndex(sorted: Float64Array, isPast: (value: number) => boolean): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (isPast(sorted[middle]!)) high = middle;
    else low = middle + 1;
  }
  return low;
}

interface Bounds {
  readonly xMax: number;
  readonly xMin: number;
  readonly yMax: number;
  readonly yMin: number;
}

/** Collects everything up to a limit, and past it only what adds to the image. */
class PixelPicker {
  /** All that were in view, whether they are kept or not. */
  total = 0;
  private readonly columnCount: number;
  private isThinned = false;
  private items: Uint32Array;
  private length = 0;
  private readonly lineCount: number;
  /** How many items a cell had before this one. */
  private ranks: Uint8Array;
  /** Selected items have cells of their own, so that no other item hides them. */
  private readonly used: Uint8Array | null;
  private readonly xOrigin: number;
  private readonly xScale: number;
  private readonly yOrigin: number;
  private readonly yScale: number;

  constructor(
    private readonly limit: number, isLimited: boolean, hasSelection: boolean, view: BubbleView,
    private readonly bounds: Bounds,
  ) {
    const width = Math.max(1, view.plotWidthPx);
    const height = Math.max(1, view.plotHeightPx);
    // A cell is a pixel, unless the chart has more pixels than items that may stay.
    const cellLimit = Math.max(1, 0.95 * (hasSelection ? limit / 2 : limit));
    const cellSize = Math.max(1, Math.sqrt(width * height / cellLimit));
    this.xScale = toScale(width / cellSize, bounds.xMax - bounds.xMin);
    this.yScale = toScale(height / cellSize, bounds.yMax - bounds.yMin);
    // Cells stay at the same data while the view moves, so that the picked items do not flicker.
    this.xOrigin = Math.floor(bounds.xMin * this.xScale);
    this.yOrigin = Math.floor(bounds.yMin * this.yScale);
    this.columnCount = Math.ceil(width / cellSize) + 2;
    this.lineCount = Math.ceil(height / cellSize) + 2;
    this.used = isLimited ? new Uint8Array(this.columnCount * this.lineCount * 2) : null;
    this.items = new Uint32Array(BLOCK_ROWS);
    this.ranks = new Uint8Array(isLimited ? this.items.length : 0);
  }

  *addPlaces(candidates: Uint32Array, places: BubblePlaces, selection: BubbleSelection | null): RowWork<void> {
    this.total = candidates.length;
    this.length = candidates.length;
    this.items = candidates;
    this.ranks = new Uint8Array(candidates.length);
    for (let index = 0; index < candidates.length; index += 1) {
      const place = candidates[index]!;
      this.ranks[index] = this.rank(places.x[place]!, places.y[place]!, selection !== null && selection.counts[place]! > 0);
      if (index % ROWS_PER_STEP === 0) yield;
    }
  }

  /** The marked rows of a block from the last to the first. */
  *addBlock(
    { x, y }: RowBlock, firstRow: number, length: number, marks: Uint32Array, selected: Uint32Array | undefined,
  ): RowWork<void> {
    this.reserve(length);
    const { bounds: { xMax, xMin, yMax, yMin }, items, used } = this;
    let next = this.length;
    let total = 0;
    // The last word can have rows after the block.
    let known = 0xffff_ffff >>> (-length & 31);
    for (let word = (length - 1) >>> 5; word >= 0; word -= 1, known = -1) {
      for (let bits = marks[(firstRow >>> 5) + word]! & known; bits !== 0;) {
        const place = 31 - Math.clz32(bits);
        bits ^= 1 << place;
        const index = word * 32 + place;
        const xValue = x[index]!;
        const yValue = y[index]!;
        if (!(xValue >= xMin && xValue <= xMax && yValue >= yMin && yValue <= yMax)) continue;
        const row = firstRow + index;
        total += 1;
        if (used !== null) {
          const rank = this.rank(xValue, yValue, selected !== undefined && (selected[row >>> 5]! & (1 << place)) !== 0);
          if (rank === MAX_PER_CELL && this.isThinned) continue;
          this.ranks[next] = rank;
        }
        items[next++] = row;
      }
    }
    this.length = next;
    this.total += total;
    if (!this.isThinned && next > this.limit) yield* this.thin(MAX_PER_CELL);
  }

  /**
   * Clears the marks of rows whose cell takes no more items, which is most of them when there are many. Tells how
   * many are left, or null before anything is thinned out. Null when only the loop over the rows can tell.
   */
  createFilter(
    x: ArrayLike<number>, y: ArrayLike<number>, selected: Uint32Array | undefined,
  ): ((marks: Uint32Array, start: number, end: number) => number | null) | null {
    const { columnCount, lineCount, used, xOrigin, xScale, yOrigin, yScale } = this;
    if (used === null || !isNumberArray(x) || !isNumberArray(y) || !(xScale > 0 && yScale > 0)) return null;
    const findStarts = (values: KernelNumbers, count: number, scale: number, origin: number) => {
      const starts = Float64Array.from({ length: count }, (_, cell) => {
        const guess = (origin + cell) / scale;
        return roundUp(values, findStart(guess, Math.abs(guess), (value) => Math.floor(value * scale) - origin < cell));
      });
      // Everything past the last cell belongs to it.
      return Float64Array.of(...starts, roundUp(values, Number.MAX_VALUE));
    };
    const [xStarts, yStarts] = [findStarts(x, columnCount, xScale, xOrigin), findStarts(y, lineCount, yScale, yOrigin)];
    const rows = { op: 'all' } as const;
    const places = {
      base: 0,
      paints: [
        { cells: { starts: yStarts, values: y }, factor: columnCount, first: 0, op: 'cells' as const, rows },
        { cells: { starts: xStarts, values: x }, first: 0, isAdded: true, op: 'cells' as const, rows },
      ],
    };
    const cellCount = columnCount * lineCount;
    let runner: RowRunner | null = null;
    let steps = 0;
    return (marks, start, end) => {
      if (!this.isThinned) return null;
      // Between two looks at the cells, some more get full.
      if (steps++ % FILTER_STEPS === 0) {
        const isOpen = new Uint32Array(Math.ceil((cellCount + columnCount + 1) / 32));
        for (let cell = 0, place = columnCount + 1; cell < cellCount; cell += 1, place += 1) {
          if (used[cell]! < MAX_PER_CELL) isOpen[place >>> 5]! |= 1 << (place & 31);
        }
        const open: RowKernel = { arg: { mask: marks, op: 'mask' }, marks: isOpen, op: 'places', places };
        // Selected items have cells of their own.
        runner = createRowRunner(selected === undefined ? open
          : { args: [{ args: [{ mask: marks, op: 'mask' }, { mask: selected, op: 'mask' }], op: 'and' }, open], op: 'or' });
      }
      return runner && runner.run(start, end, marks).markedCount;
    };
  }

  *finish(): RowWork<Uint32Array> {
    if (this.length > this.limit) {
      const counts = new Uint32Array(MAX_PER_CELL + 1);
      for (let index = 0; index < this.length; index += 1) {
        counts[this.ranks[index]!]! += 1;
        if (index % ROWS_PER_STEP === 0) yield;
      }
      let depth = 1;
      for (let kept = counts[0]! + counts[1]!; depth < MAX_PER_CELL && kept <= this.limit; kept += counts[depth]!) depth += 1;
      yield* this.thin(depth);
    }
    return this.items.slice(0, Math.min(this.length, this.limit));
  }

  private rank(x: number, y: number, isSelected: boolean): number {
    const { columnCount, lineCount } = this;
    const used = this.used!;
    const column = Math.floor(x * this.xScale) - this.xOrigin;
    const line = Math.floor(y * this.yScale) - this.yOrigin;
    const cell = ((isSelected ? lineCount : 0) + Math.min(lineCount - 1, line)) * columnCount + Math.min(columnCount - 1, column);
    const rank = used[cell]!;
    if (rank < MAX_PER_CELL) used[cell] = rank + 1;
    return rank;
  }

  private reserve(count: number): void {
    if (this.length + count <= this.items.length) return;
    const items = new Uint32Array(Math.max(this.items.length * 2, this.length + count));
    items.set(this.items.subarray(0, this.length));
    this.items = items;
    if (this.used === null) return;
    const ranks = new Uint8Array(items.length);
    ranks.set(this.ranks.subarray(0, this.length));
    this.ranks = ranks;
  }

  private *thin(depth: number): RowWork<void> {
    this.isThinned = true;
    let next = 0;
    for (let index = 0; index < this.length; index += 1) {
      if (index % ROWS_PER_STEP === 0) yield;
      if (this.ranks[index]! >= depth) continue;
      this.items[next] = this.items[index]!;
      this.ranks[next] = this.ranks[index]!;
      next += 1;
    }
    this.length = next;
  }
}

function toScale(cells: number, span: number): number {
  const scale = cells / span;
  return Number.isFinite(scale) ? scale : 0;
}

/** What the rows of the shown bubbles are, for everything that only some charts ever need. */
export class BubbleRows {
  private isAscending?: boolean;

  constructor(
    private readonly columns: BubbleColumns, private readonly yValues: ArrayLike<number>,
    private readonly places: BubblePlaces, private readonly keys: Uint32Array, private readonly counts: Uint32Array,
  ) {}

  /** The first and last source index of a bubble, or null if only the list of its rows tells. */
  getBounds(aggregate: number): { max: number; min: number } | null {
    const key = this.keys[aggregate]!;
    if (this.counts[aggregate] === 1) {
      const source = this.toSource(key);
      return { max: source, min: source };
    }
    return this.hasAscendingSource()
      ? { max: this.toSource(this.places.lastRows[key]!), min: this.toSource(this.places.firstRows[key]!) }
      : null;
  }

  /** The lowest source indices of a bubble, or null if only the list of its rows tells. */
  getFirst(aggregate: number, limit: number): Uint32Array | null {
    const { columns: { activeMask, x }, places, yValues } = this;
    const count = Math.min(limit, this.counts[aggregate]!);
    const key = this.keys[aggregate]!;
    if (count === 0) return new Uint32Array(0);
    if (this.counts[aggregate] === 1) return Uint32Array.of(this.toSource(key));
    if (!this.hasAscendingSource()) return null;
    const sources = new Uint32Array(count);
    const [xValue, yValue] = [places.x[key]!, places.y[key]!];
    let found = 0;
    for (let row = places.firstRows[key]!; found < count && row <= places.lastRows[key]!; row += 1) {
      if (x[row] !== xValue || yValues[row] !== yValue || ((activeMask?.[row >>> 5] ?? -1) & (1 << (row & 31))) === 0) continue;
      sources[found++] = this.toSource(row);
    }
    return sources;
  }

  /** Source indices of all shown bubbles, one after the other. */
  list(offsets: Uint32Array): Uint32Array {
    const { counts, keys } = this;
    const last = counts.length - 1;
    const list = new Uint32Array(last < 0 ? 0 : offsets[last]! + counts[last]!);
    this.visitPlaces((aggregate, row, index) => {
      if (index < counts[aggregate]!) list[offsets[aggregate]! + index] = this.toSource(row);
    });
    const isSorted = this.hasAscendingSource();
    for (let aggregate = 0; aggregate <= last; aggregate += 1) {
      if (counts[aggregate] === 1) list[offsets[aggregate]!] = this.toSource(keys[aggregate]!);
      else if (!isSorted) list.subarray(offsets[aggregate]!, offsets[aggregate]! + counts[aggregate]!).sort();
    }
    return list;
  }

  /** The row with the lowest source index of every bubble. */
  getFirstRows(): Uint32Array {
    const { counts, keys, places } = this;
    if (this.hasAscendingSource()) return keys.map((key, index) => counts[index] === 1 ? key : places.firstRows[key]!);
    const rows = keys.slice();
    this.visitPlaces((aggregate, row, index) => {
      if (index === 0 || this.toSource(row) < this.toSource(rows[aggregate]!)) rows[aggregate] = row;
    });
    return rows;
  }

  private visitPlaces(visit: (aggregate: number, row: number, index: number) => void): void {
    const { columns: { activeMask, x }, counts, keys, places, yValues } = this;
    const aggregates = new Uint32Array(places.count).fill(0xffff_ffff);
    for (let index = 0; index < keys.length; index += 1) if (counts[index]! > 1) aggregates[keys[index]!] = index;
    const visited = new Uint32Array(places.count);
    for (let start = 0; start < places.isShared.length; start += SCAN_WORDS) {
      visitMarkedRows(places.isShared, places.isShared, start, activeMask, (row) => {
        const place = places.find(x[row]!, yValues[row]!);
        const aggregate = place < 0 ? 0xffff_ffff : aggregates[place]!;
        if (aggregate !== 0xffff_ffff) visit(aggregate, row, visited[place]!++);
      });
    }
  }

  private toSource(row: number): number {
    return this.columns.sourceIndex?.[row] ?? row;
  }

  private hasAscendingSource(): boolean {
    this.isAscending ??= isAscending(this.columns.sourceIndex);
    return this.isAscending;
  }
}
