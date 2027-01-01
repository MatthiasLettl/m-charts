import { QuickSteps, ROWS_PER_STEP, type RowWork } from '../../plot-engine/core/rowWork.js';
import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { createFullRowMask } from '../../client-data-view/core/rowMask.js';
import { findStart, roundUp } from '../../plot-engine/core/numberSteps.js';
import { createRowRunner, type RowPainting, type RowRunner } from '../../plot-engine/core/rowKernels.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { sortRows, sortRowsInSteps } from '../../plot-engine/core/sortRows.js';
import { createPlaceFinder, type BubblePlaces } from './bubblePlaces.js';
import { BLOCK_ROWS, createRowBlock, isAscending, type RowBlock } from './rowBlocks.js';
import type { SelectionBits } from './selectionBits.js';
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
export const MAX_PER_CELL = 4;
const SCAN_WORDS = BLOCK_ROWS / 32;
/** Rows that a kernel looks through at once. */
const STEP_ROWS = 2 ** 20;
const THREAD_STEP_ROWS = 2 ** 22;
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
  /** The first row of each bubble. */
  readonly firstRows: Uint32Array;
};

/** The bubbles of a view in any order. */
export interface FoundBubbles {
  readonly counts: Uint32Array;
  readonly firstRows: Uint32Array;
  /** Null without a selection. */
  readonly selectedCounts: Uint32Array | null;
  /** All in the view, whether they are among the found ones or not. */
  readonly total: number;
}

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
    let word = left[index]! & right[index]! & (activeMask === undefined ? -1 : activeMask[index]!);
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
  const bounds = getBounds(view);
  const { xMax, xMin, yMax, yMin } = bounds;
  const visible = new Uint32Array(places.count);
  let placeCount = 0;
  for (let place = 0; place < places.count; place += 1) {
    const x = places.x[place]!;
    const y = places.y[place]!;
    if (x >= xMin && x <= xMax && y >= yMin && y <= yMax) visible[placeCount++] = place;
    if (place % ROWS_PER_STEP === 0) yield;
  }
  yield;
  const { x: xValues, xOrder } = columns;
  // An order from the app tells nothing about the rows themselves.
  const rows = getVisibleRows(xValues, view.xRange, xOrder === undefined && isScatterXSorted(xValues));
  const firstRow = rows.start - rows.start % 32;
  // The mask of the places already tells which rows are hidden.
  let marks = places.isSingle;
  let total: number | null = null;
  const findSingles = createSingleFinder(xValues, yValues, marks, bounds);
  if (findSingles !== null) {
    marks = new Uint32Array(marks.length);
    total = placeCount;
    const steps = createSteps(xValues, yValues);
    for (let start = firstRow; start < rows.end;) {
      const end = Math.min(rows.end, start + steps.rows);
      total += steps.run(() => findSingles.run(start, end, marks).markedCount);
      start = end;
      yield;
    }
  }
  const isLimited = (total ?? placeCount + rows.end - rows.start) > view.limit;
  const picker = new PixelPicker(view.limit, isLimited, total ?? placeCount + rows.end - rows.start, isLimited && total !== null, createPixelGrid(view, selection !== null), bounds);
  const visiblePlaces = visible.subarray(0, placeCount);
  if (isLimited) {
    // Places are in the order of their first rows, and stay in it with equal counts.
    yield* sortRowsInSteps(visiblePlaces, places.counts);
    visiblePlaces.reverse();
  }
  yield* picker.addPlaces(visiblePlaces, places, selection);
  const block = createRowBlock({ x: xValues }, yValues);
  const dropHidden = total === null ? null : picker.createFilter(xValues, yValues, selection?.bits);
  const steps = createSteps(xValues, yValues);
  for (let end = rows.end; end > rows.start;) {
    const start = Math.max(firstRow, Math.ceil(end / steps.rows - 1) * steps.rows);
    if (dropHidden !== null) {
      steps.run(() => { dropHidden(marks, start, end); });
      yield;
    }
    for (let first = start + Math.floor((end - 1 - start) / BLOCK_ROWS) * BLOCK_ROWS; first >= start; first -= BLOCK_ROWS) {
      const next = Math.min(end, first + BLOCK_ROWS);
      if (marks.subarray(first / 32, Math.ceil(next / 32)).every((word) => word === 0)) continue;
      block.read(first, next);
      yield* picker.addBlock(block, first, next - first, marks, selection?.bits);
      yield;
    }
    end = start;
  }
  const { items, placeCount: shownPlaces } = yield* picker.finish();
  // Rows with a sorted X need no sorting then.
  items.reverse();
  const counts = new Uint32Array(items.length).fill(1);
  const selectedCounts = selection && new Uint32Array(items.length);
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (index >= items.length - shownPlaces) {
      items[index] = places.firstRows[item]!;
      counts[index] = places.counts[item]!;
      if (selection !== null) selectedCounts![index] = selection.counts[item]!;
    } else if (selection !== null) selectedCounts![index] = (selection.bits[item >>> 5]! >>> (item & 31)) & 1;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  const bubbles = yield* arrangeBubbles(columns, yValues, { counts, firstRows: items, selectedCounts, total: total ?? picker.total });
  markHovered(bubbles, columns, yValues, view.hoverRows);
  return bubbles;
}

function createSteps(x: ArrayLike<number>, y: ArrayLike<number>): QuickSteps {
  return hasThreads([x, y]) ? new QuickSteps(THREAD_STEP_ROWS, THREAD_STEP_ROWS) : new QuickSteps(STEP_ROWS);
}

/** Sorts the numbers of some places by X, then Y. */
export function* sortPlaces(order: Uint32Array, x: Float64Array, y: Float64Array, isSortedByX = false): RowWork<void> {
  if (!isSortedByX) yield* sortRowsInSteps(order, x);
  for (let start = 0, next = ROWS_PER_STEP; start < order.length;) {
    let end = start + 1;
    while (end < order.length && x[order[end]!] === x[order[start]!]) end += 1;
    if (end - start > ROWS_PER_STEP) yield* sortRowsInSteps(order.subarray(start, end), y);
    else if (end - start > 1) sortRows(order.subarray(start, end), y);
    start = end;
    if (start < next) continue;
    next = start + ROWS_PER_STEP;
    yield;
  }
}

/** Brings bubbles into the order of X, then Y. */
export function* arrangeBubbles(
  { x: xValues }: Pick<BubbleColumns, 'x'>, yValues: ArrayLike<number>, { counts, firstRows, selectedCounts, total }: FoundBubbles,
): RowWork<BubbleCounts> {
  const { length: count } = firstRows;
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const order = new Uint32Array(count);
  let singletonCount = 0;
  let [descentCount, tieCount] = [0, 0];
  // Browsers compile a loop much better outside of a generator.
  const readPlaces = (from: number, to: number) => {
    let singles = 0;
    let [descents, ties] = [0, 0];
    let last = from === 0 ? -Infinity : x[from - 1]!;
    for (let index = from; index < to; index += 1) {
      const row = firstRows[index]!;
      const xValue = xValues[row]!;
      order[index] = index;
      x[index] = xValue;
      y[index] = yValues[row]!;
      if (xValue < last) descents += 1;
      if (xValue === last) ties += 1;
      last = xValue;
      if (counts[index] === 1) singles += 1;
    }
    descentCount += descents;
    tieCount += ties;
    singletonCount += singles;
  };
  for (let from = 0; from < count; from += ROWS_PER_STEP) {
    readPlaces(from, Math.min(count, from + ROWS_PER_STEP));
    yield;
  }
  const others = { aggregateCount: count, hovered: new Uint8Array(count), singletonCount, totalAggregateCount: total };
  if (descentCount + tieCount === 0) {
    return { ...others, centerX: x, centerY: y, counts, firstRows, selectedCounts: selectedCounts ?? new Uint32Array(count) };
  }
  yield* sortPlaces(order, x, y, descentCount === 0);
  const result = {
    ...others,
    centerX: new Float64Array(count),
    centerY: new Float64Array(count),
    counts: new Uint32Array(count),
    firstRows: new Uint32Array(count),
    selectedCounts: new Uint32Array(count),
  };
  const arranged: readonly [ArrayLike<number>, Float64Array | Uint32Array][] = [
    [x, result.centerX], [y, result.centerY], [counts, result.counts], [firstRows, result.firstRows],
    ...(selectedCounts === null ? [] : [[selectedCounts, result.selectedCounts] as const]),
  ] as never;
  for (let from = 0; from < count; from += ROWS_PER_STEP) {
    const part = order.subarray(from, from + ROWS_PER_STEP);
    for (const [values, target] of arranged) gather(values, part, target, from);
    yield;
  }
  return result;
}

function gather(values: ArrayLike<number>, order: Uint32Array, target: Float64Array | Uint32Array, start: number): void {
  for (let index = 0; index < order.length; index += 1) target[start + index] = values[order[index]!]!;
}

/** The same bubbles with a mark at those of other rows. */
export function moveHover(
  bubbles: BubbleCounts, columns: Pick<BubbleColumns, 'x'>, yValues: ArrayLike<number>, hoverRows: readonly number[],
): BubbleCounts {
  const result = { ...bubbles, hovered: new Uint8Array(bubbles.aggregateCount) };
  markHovered(result, columns, yValues, hoverRows);
  return result;
}

function markHovered(
  { centerX, centerY, hovered }: BubbleCounts, { x }: Pick<BubbleColumns, 'x'>, yValues: ArrayLike<number>, hoverRows: readonly number[],
): void {
  for (const row of hoverRows) {
    const xValue = x[row]!;
    for (let index = findIndex(centerX, (value) => value >= xValue); centerX[index] === xValue; index += 1) {
      if (centerY[index] === yValues[row]) hovered[index] = 1;
    }
  }
}

/** What another processor counts for {@link collectBubbles}. */
export interface BubbleQuery {
  readonly bounds: Bounds;
  /** Stays the same object until another filter hides other rows. */
  readonly filter: object;
  /** Without it, only up to `limit` bubbles are wanted, and none if there are more. */
  readonly grid: PixelGrid | null;
  /** False when no row is hidden for sure. */
  readonly isFiltered: boolean;
  readonly limit: number;
  /** About how many rows are in view. */
  readonly rowEstimate: number;
  readonly selection: SelectionBits | null;
  /** The first row to count, a multiple of 32. */
  readonly start?: number;
  /** About how many rows are not hidden, in view or not. */
  readonly visibleEstimate: number;
  readonly x: ArrayLike<number>;
  readonly yKey: string;
  readonly yValues: ArrayLike<number>;
}

/** `isCut` tells whether rows are left out that are not in view. Null when that processor cannot tell. */
export type BubbleCounter = (query: BubbleQuery, isCurrent: () => boolean) => Promise<(FoundBubbles & { readonly isCut: boolean }) | null> | null;

/** Marks the rows of `isSingle` between the bounds. Null when only a loop can do it. */
function createSingleFinder(
  x: ArrayLike<number>, y: ArrayLike<number>, isSingle: Uint32Array, { xMax, xMin, yMax, yMin }: Bounds,
): RowRunner | null {
  return x.length >= MIN_KERNEL_ROWS && isNumberArray(x) && isNumberArray(y) ? createRowRunner({
    args: [
      { mask: isSingle, op: 'mask' }, { max: xMax, min: xMin, op: 'range', values: x }, { max: yMax, min: yMin, op: 'range', values: y },
    ], op: 'and',
  }) : null;
}

/** The same bubbles with another selection. */
export function* selectBubbles(all: BubbleCounts, places: BubblePlaces, { bits, counts }: BubbleSelection): RowWork<BubbleCounts> {
  const selectedCounts = new Uint32Array(all.aggregateCount);
  for (let index = 0; index < selectedCounts.length; index += 1) {
    const row = all.firstRows[index]!;
    selectedCounts[index] = all.counts[index] === 1 ? (bits[row >>> 5]! >>> (row & 31)) & 1
      : counts[places.find(all.centerX[index]!, all.centerY[index]!)]!;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  return { ...all, selectedCounts };
}

/** The bubbles of a view, from all bubbles in the order of X. */
export function* filterBubbles(
  all: BubbleCounts, columns: BubbleColumns, yValues: ArrayLike<number>, view: BubbleView,
): RowWork<BubbleCounts> {
  const { xMax, xMin, yMax, yMin } = getBounds(view);
  const start = findIndex(all.centerX, (x) => x >= xMin);
  const end = findIndex(all.centerX, (x) => x > xMax);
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
    firstRows: yield* pick(all.firstRows),
    hovered: new Uint8Array(count),
    selectedCounts: yield* pick(all.selectedCounts),
    singletonCount,
    totalAggregateCount: count,
  };
  markHovered(result, columns, yValues, view.hoverRows);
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

export interface Bounds {
  readonly xMax: number;
  readonly xMin: number;
  readonly yMax: number;
  readonly yMin: number;
}

export function getBounds({ xRange, yRange }: Pick<BubbleView, 'xRange' | 'yRange'>): Bounds {
  return { xMax: xRange.max, xMin: xRange.min, yMax: Math.max(yRange.min, yRange.max), yMin: Math.min(yRange.min, yRange.max) };
}

/** Cells with at most a few bubbles each. */
export interface PixelGrid {
  readonly columnCount: number;
  /** Selected items have cells of their own, so that no other item hides them. */
  readonly hasSelection: boolean;
  readonly lineCount: number;
  readonly xOrigin: number;
  readonly xScale: number;
  readonly yOrigin: number;
  readonly yScale: number;
}

export function createPixelGrid(view: BubbleView, hasSelection: boolean): PixelGrid {
  const { xMax, xMin, yMax, yMin } = getBounds(view);
  const width = Math.max(1, view.plotWidthPx);
  const height = Math.max(1, view.plotHeightPx);
  // A cell is a pixel, unless the chart has more pixels than items that may stay.
  const cellLimit = Math.max(1, 0.95 * (hasSelection ? view.limit / 2 : view.limit));
  const cellSize = Math.max(1, Math.sqrt(width * height / cellLimit));
  const xScale = toScale(width / cellSize, xMax - xMin);
  const yScale = toScale(height / cellSize, yMax - yMin);
  return {
    columnCount: Math.ceil(width / cellSize) + 2, hasSelection, lineCount: Math.ceil(height / cellSize) + 2,
    // Cells stay at the same data while the view moves, so that the picked items do not flicker.
    xOrigin: Math.floor(xMin * xScale), xScale, yOrigin: Math.floor(yMin * yScale), yScale,
  };
}

/** The first number of each column and of each line. Null when numbers cannot tell. */
export function findCellStarts(
  { columnCount, lineCount, xOrigin, xScale, yOrigin, yScale }: PixelGrid, x: ArrayLike<number>, y: ArrayLike<number>,
): { readonly x: Float64Array; readonly y: Float64Array } | null {
  if (!(xScale > 0 && yScale > 0)) return null;
  const findStarts = (values: ArrayLike<number>, count: number, scale: number, origin: number) => Float64Array.from({ length: count }, (_, cell) => {
    const guess = (origin + cell) / scale;
    return roundUp(values, findStart(guess, Math.abs(guess), (value) => Math.floor(value * scale) - origin < cell));
  });
  return { x: findStarts(x, columnCount, xScale, xOrigin), y: findStarts(y, lineCount, yScale, yOrigin) };
}

/** Up to this many of the ranks have room for all of their items. */
export function getPickDepth(itemsByRank: ArrayLike<number>, limit: number): number {
  let depth = 1;
  for (let kept = itemsByRank[0]! + itemsByRank[1]!; depth < MAX_PER_CELL && kept <= limit; kept += itemsByRank[depth]!) depth += 1;
  return depth;
}

/** Collects everything up to a limit, and past it only what adds to the image. Places come before single rows. */
class PixelPicker {
  /** All that were in view, whether they are kept or not. */
  total = 0;
  /** Has room for all items that can stay at once, and for a block more. Browsers only take the memory of the part in use. */
  private readonly items: Uint32Array;
  private length = 0;
  private placeCount = 0;
  /** How many items a cell had before this one. */
  private readonly ranks: Uint8Array;
  private readonly used: Uint8Array | null;

  constructor(
    private readonly limit: number, isLimited: boolean,
    /** The most items that can come. */
    candidateCount: number,
    /** Whether items are left out that do not add to the image, which starts by itself once there are too many. */
    private isThinned: boolean, private readonly grid: PixelGrid, private readonly bounds: Bounds,
  ) {
    this.used = isLimited ? new Uint8Array(grid.columnCount * grid.lineCount * 2) : null;
    this.items = new Uint32Array(Math.min(candidateCount, Math.max(limit, MAX_PER_CELL * (this.used?.length ?? 0))) + BLOCK_ROWS);
    this.ranks = new Uint8Array(isLimited ? this.items.length : 0);
  }

  *addPlaces(candidates: Uint32Array, places: BubblePlaces, selection: BubbleSelection | null): RowWork<void> {
    const { length } = candidates;
    this.total = length;
    if (this.used === null) {
      this.items.set(candidates);
      this.length = this.placeCount = length;
      return;
    }
    this.isThinned ||= length > this.limit;
    for (let start = 0; start < length; start += ROWS_PER_STEP) {
      this.rankPlaces(candidates.subarray(start, start + ROWS_PER_STEP), places, selection);
      yield;
    }
    this.placeCount = this.length;
  }

  // Browsers compile a loop much better outside of a generator.
  private rankPlaces(candidates: Uint32Array, places: BubblePlaces, selection: BubbleSelection | null): void {
    const { items, isThinned, ranks } = this;
    for (let index = 0; index < candidates.length; index += 1) {
      const place = candidates[index]!;
      const rank = this.rank(places.x[place]!, places.y[place]!, selection !== null && selection.counts[place]! > 0);
      if (rank === MAX_PER_CELL && isThinned) continue;
      ranks[this.length] = rank;
      items[this.length++] = place;
    }
  }

  /** The marked rows of a block from the last to the first. */
  *addBlock(
    { x, y }: RowBlock, firstRow: number, length: number, marks: Uint32Array, selected: Uint32Array | undefined,
  ): RowWork<void> {
    const { bounds: { xMax, xMin, yMax, yMin }, items, ranks, used } = this;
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
          ranks[next] = rank;
        }
        items[next++] = row;
      }
    }
    this.length = next;
    this.total += total;
    if (!this.isThinned && next > this.limit) yield* this.thin(MAX_PER_CELL);
  }

  /**
   * Clears the marks of most rows whose cell takes no more items after the rows behind them. Null when only the loop over the
   * rows can tell, or when all of them stay.
   */
  createFilter(
    x: ArrayLike<number>, y: ArrayLike<number>, selected: Uint32Array | undefined,
  ): ((marks: Uint32Array, start: number, end: number) => void) | null {
    const { grid, used } = this;
    const starts = used === null || !isNumberArray(x) || !isNumberArray(y) ? null : findCellStarts(grid, x, y);
    if (starts === null || used === null || !isNumberArray(x) || !isNumberArray(y)) return null;
    const { columnCount, lineCount } = grid;
    // Everything past the last cell belongs to it.
    const [xStarts, yStarts] = [Float64Array.of(...starts.x, roundUp(x, Number.MAX_VALUE)), Float64Array.of(...starts.y, roundUp(y, Number.MAX_VALUE))];
    const rows = { op: 'all' } as const;
    const xCells = { starts: xStarts, values: x };
    const cellCount = columnCount * lineCount;
    const places: RowPainting = {
      base: 0,
      paints: [
        { cells: { starts: yStarts, values: y }, factor: columnCount, first: 0, op: 'cells', rows },
        { cells: xCells, first: 0, isAdded: true, op: 'cells', rows },
        // Selected items have cells of their own.
        ...(selected === undefined ? [] : [{ cells: xCells, factor: 0, first: cellCount, isAdded: true, op: 'cells', rows: { mask: selected, op: 'mask' } } as const]),
      ],
    };
    // A kernel numbers columns and lines from one on.
    const counts = new Uint8Array((selected === undefined ? 1 : 2) * cellCount + columnCount + 1);
    return (marks, start, end) => {
      counts.set(used.subarray(0, counts.length - columnCount - 1), columnCount + 1);
      createRowRunner({ arg: { mask: marks, op: 'mask' }, counts, limit: MAX_PER_CELL, op: 'latest', places })?.run(start, end, marks);
    };
  }

  *finish(): RowWork<{ readonly items: Uint32Array; readonly placeCount: number }> {
    if (this.length > this.limit) {
      const counts = new Uint32Array(MAX_PER_CELL + 1);
      const { length, ranks } = this;
      const count = (start: number, end: number) => { for (let index = start; index < end; index += 1) counts[ranks[index]!]! += 1; };
      for (let start = 0; start < length; start += ROWS_PER_STEP) {
        count(start, Math.min(length, start + ROWS_PER_STEP));
        yield;
      }
      yield* this.thin(getPickDepth(counts, this.limit));
    }
    const length = Math.min(this.length, this.limit);
    return { items: this.items.slice(0, length), placeCount: Math.min(this.placeCount, length) };
  }

  private rank(x: number, y: number, isSelected: boolean): number {
    const { columnCount, lineCount, xOrigin, xScale, yOrigin, yScale } = this.grid;
    const used = this.used!;
    const column = Math.floor(x * xScale) - xOrigin;
    const line = Math.floor(y * yScale) - yOrigin;
    const cell = ((isSelected ? lineCount : 0) + Math.min(lineCount - 1, line)) * columnCount + Math.min(columnCount - 1, column);
    const rank = used[cell]!;
    if (rank < MAX_PER_CELL) used[cell] = rank + 1;
    return rank;
  }

  private *thin(depth: number): RowWork<void> {
    this.isThinned = true;
    const { length, placeCount } = this;
    let next = 0;
    for (let start = 0; start < length;) {
      if (start === placeCount) this.placeCount = next;
      const end = Math.min(length, start < placeCount ? placeCount : length, start + ROWS_PER_STEP);
      next = this.keep(start, end, next, depth);
      start = end;
      yield;
    }
    if (placeCount === length) this.placeCount = next;
    this.length = next;
  }

  private keep(start: number, end: number, target: number, depth: number): number {
    const { items, ranks } = this;
    let next = target;
    for (let index = start; index < end; index += 1) {
      const rank = ranks[index]!;
      if (rank >= depth) continue;
      items[next] = items[index]!;
      ranks[next] = rank;
      next += 1;
    }
    return next;
  }
}

function toScale(cells: number, span: number): number {
  const scale = cells / span;
  return Number.isFinite(scale) ? scale : 0;
}

/** What the rows of the shown bubbles are, for everything that only some charts ever need. */
export class BubbleRows {
  private isAscending?: boolean;

  /** `shared` marks at least the rows of all places that have several ones. */
  constructor(
    public columns: BubbleColumns, private yValues: ArrayLike<number>,
    private readonly bubbles: Pick<BubbleCounts, 'counts' | 'firstRows'>, private readonly shared?: Uint32Array,
  ) {}

  /** Names the same values in other arrays. */
  renameValues(find: <V>(values: V) => V): void {
    this.columns = find(this.columns);
    this.yValues = find(this.yValues);
  }

  /** The first and last source index of a bubble, or null if only the list of its rows tells. */
  getBounds(aggregate: number): { max: number; min: number } | null {
    const row = this.bubbles.firstRows[aggregate]!;
    if (this.bubbles.counts[aggregate] !== 1 && !this.hasAscendingSource()) return null;
    const last = this.bubbles.counts[aggregate] === 1 ? row : this.findRows(aggregate, 1, true)[0] ?? row;
    return { max: this.toSource(last), min: this.toSource(row) };
  }

  /** The lowest source indices of a bubble, or null if only the list of its rows tells. */
  getFirst(aggregate: number, limit: number): Uint32Array | null {
    const total = this.bubbles.counts[aggregate]!;
    if (total > 1 && !this.hasAscendingSource()) return null;
    const count = Math.min(limit, total);
    if (count <= 1) return Uint32Array.from({ length: count }, () => this.toSource(this.bubbles.firstRows[aggregate]!));
    return Uint32Array.from(this.findRows(aggregate, count, false), (row) => this.toSource(row));
  }

  /** Source indices of all shown bubbles, one after the other. */
  list(offsets: Uint32Array): Uint32Array {
    const { counts, firstRows } = this.bubbles;
    const last = counts.length - 1;
    const list = new Uint32Array(last < 0 ? 0 : offsets[last]! + counts[last]!);
    this.visitRows((aggregate, row, index) => {
      if (index < counts[aggregate]!) list[offsets[aggregate]! + index] = this.toSource(row);
    });
    const isSorted = this.hasAscendingSource();
    for (let aggregate = 0; aggregate <= last; aggregate += 1) {
      if (counts[aggregate] === 1) list[offsets[aggregate]!] = this.toSource(firstRows[aggregate]!);
      else if (!isSorted) list.subarray(offsets[aggregate]!, offsets[aggregate]! + counts[aggregate]!).sort();
    }
    return list;
  }

  /** The row with the lowest source index of every bubble. */
  getFirstRows(): Uint32Array {
    const rows = this.bubbles.firstRows.slice();
    if (!this.hasAscendingSource()) {
      this.visitRows((aggregate, row) => {
        if (this.toSource(row) < this.toSource(rows[aggregate]!)) rows[aggregate] = row;
      });
    }
    return rows;
  }

  /** The first rows of a bubble, or the last ones from the end on. */
  private findRows(aggregate: number, limit: number, isLast: boolean): number[] {
    const { bubbles: { firstRows }, columns: { activeMask, x }, yValues } = this;
    const firstRow = firstRows[aggregate]!;
    const [xValue, yValue] = [x[firstRow]!, yValues[firstRow]!];
    const runner = x.length >= MIN_KERNEL_ROWS && isNumberArray(x) && isNumberArray(yValues) ? createRowRunner({
      args: [{ max: xValue, min: xValue, op: 'range', values: x }, { max: yValue, min: yValue, op: 'range', values: yValues }], op: 'and',
    }) : null;
    const rows: number[] = [];
    const steps = Math.ceil(x.length / STEP_ROWS) - Math.floor(firstRow / STEP_ROWS);
    for (let step = 0; step < steps && rows.length < limit; step += 1) {
      const start = (Math.floor(firstRow / STEP_ROWS) + (isLast ? steps - 1 - step : step)) * STEP_ROWS;
      const end = Math.min(x.length, start + STEP_ROWS);
      if (runner?.run(start, end).markedCount === 0) continue;
      for (let index = 0; index < end - start && rows.length < limit; index += 1) {
        const row = isLast ? end - 1 - index : start + index;
        if (x[row] === xValue && yValues[row] === yValue && (activeMask === undefined || (activeMask[row >>> 5]! & (1 << (row & 31))) !== 0)) rows.push(row);
      }
    }
    return rows;
  }

  /** The rows of all bubbles with several ones, in ascending order. */
  private visitRows(visit: (aggregate: number, row: number, index: number) => void): void {
    const { bubbles: { counts, firstRows }, columns: { activeMask, x }, shared = createFullRowMask(x.length), yValues } = this;
    if (counts.every((count) => count === 1)) return;
    const find = createPlaceFinder(Float64Array.from(firstRows, (row) => x[row]!), Float64Array.from(firstRows, (row) => yValues[row]!));
    const visited = new Uint32Array(counts.length);
    for (let start = 0; start < shared.length; start += SCAN_WORDS) {
      visitMarkedRows(shared, shared, start, activeMask, (row) => {
        const aggregate = find(x[row]!, yValues[row]!);
        if (aggregate >= 0 && counts[aggregate]! > 1) visit(aggregate, row, visited[aggregate]!++);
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
