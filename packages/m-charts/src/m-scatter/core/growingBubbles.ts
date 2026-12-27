import { ROWS_PER_STEP, type RowWork } from '../../plot-engine/core/rowWork.js';
import { hashBlock, hashPlace, isPlace, PlaceTable } from './bubblePlaces.js';
import { sortPlaces, type BubbleColumns, type BubbleCounts, type FoundBubbles } from './bubbles.js';
import { BLOCK_ROWS, createRowBlock } from './rowBlocks.js';
import type { SelectionKey } from './selectionBits.js';

/** With fewer rows, the processor is done before the graphics card has answered. */
const MIN_HELP_ROWS = 2 ** 17;
/** Shorter parts are copied one by one. */
const MIN_COPIED = 32;

export interface NewBubbleRows {
  readonly columns: BubbleColumns;
  /** Counts the rows from `start` on somewhere else. Null when that is not possible. */
  readonly countElsewhere?: ((start: number) => RowWork<FoundBubbles | null>) | undefined;
  readonly limit: number;
  readonly selection: { readonly bits: Uint32Array; readonly key: SelectionKey } | null;
  readonly yValues: ArrayLike<number>;
}

/**
 * All bubbles of a stream. New rows only cost something for themselves, and not
 * for the ones that are counted. Every step leaves it in order, so that a count
 * that somebody stops goes on from there the next time.
 */
export class GrowingBubbles {
  private isFilled = false;
  /** Places by X, then Y. New ones are not among them yet. */
  private order = new Uint32Array(0);
  /** Bubbles of the next rows, which are not all in the table yet. */
  private found: { readonly bubbles: FoundBubbles; readonly end: number; next: number } | null = null;
  /** By place, for the rows until `rowCount`. */
  private selected: { counts: Uint32Array; readonly key: SelectionKey; rowCount: number } | null = null;
  private readonly table = new PlaceTable();

  /** `last` has all bubbles of the first `rowCount` rows. */
  constructor(private last: BubbleCounts, private rowCount: number) {}

  /** An app can transfer the bubbles of a chart to a worker. Then all rows have to be counted again. */
  get isTransferred(): boolean {
    const { aggregateCount, centerX, centerY, counts, firstRows } = this.last;
    return [centerX, centerY, firstRows, ...(this.isFilled ? [] : [counts])].some(({ length }) => length < aggregateCount);
  }

  /** All bubbles with the new rows. Null when there are more than `limit`, or without the last ones. */
  *add(rows: NewBubbleRows): RowWork<BubbleCounts | null> {
    const { table } = this;
    if (!this.isFilled) yield* this.fill();
    if (this.isTransferred) return null;
    yield* this.count(rows);
    if (table.count > rows.limit) return null;
    if (rows.selection !== null) yield* this.countSelected(rows, rows.selection);
    return yield* this.read(rows.selection !== null);
  }

  private *fill(): RowWork<void> {
    const { last: { aggregateCount, centerX, centerY, counts, firstRows }, table } = this;
    yield* table.reserve(aggregateCount - table.count);
    for (let index = table.count; index < aggregateCount; index += 1) {
      const [x, y] = [centerX[index]!, centerY[index]!];
      table.add(x, y, hashPlace(x, y), firstRows[index]!, counts[index]);
      if (index % ROWS_PER_STEP === 0) yield;
    }
    this.order = Uint32Array.from({ length: aggregateCount }, (_, place) => place);
    this.isFilled = !this.isTransferred;
  }

  private *count({ columns, countElsewhere, limit, yValues }: NewBubbleRows): RowWork<void> {
    const { table } = this;
    const { x: { length: end } } = columns;
    const block = createRowBlock(columns, yValues);
    const hashes = new Uint32Array(BLOCK_ROWS);
    let canAsk = countElsewhere !== undefined;
    while (this.rowCount < end && table.count <= limit) {
      const start = this.rowCount;
      // The other counter starts with a whole word of a mask.
      const isWhole = start % 32 === 0;
      if (this.found === null && canAsk && isWhole && end - start >= MIN_HELP_ROWS) {
        const bubbles = yield* countElsewhere!(start);
        canAsk = bubbles !== null;
        if (bubbles !== null) this.found = { bubbles, end, next: 0 };
      }
      if (this.found !== null) {
        yield* this.addFound(this.found, columns.x, yValues);
        continue;
      }
      const next = Math.min(end, isWhole ? start + BLOCK_ROWS : Math.ceil(start / 32) * 32);
      yield* table.reserve(next - start);
      block.read(start, next);
      hashBlock(block, hashes, next - start);
      for (let index = 0; index < next - start; index += 1) {
        const x = block.x[index]!;
        const y = block.y[index]!;
        if (isPlace(x, y)) table.add(x, y, hashes[index]!, start + index);
      }
      this.rowCount = next;
      yield;
    }
  }

  private *addFound(found: NonNullable<GrowingBubbles['found']>, x: ArrayLike<number>, yValues: ArrayLike<number>): RowWork<void> {
    const { bubbles: { counts, firstRows }, end } = found;
    yield* this.table.reserve(firstRows.length);
    for (; found.next < firstRows.length; found.next += 1) {
      const row = firstRows[found.next]!;
      const [xValue, yValue] = [x[row]!, yValues[row]!];
      this.table.add(xValue, yValue, hashPlace(xValue, yValue), row, counts[found.next]);
      if (found.next % ROWS_PER_STEP === 0) {
        found.next += 1;
        yield;
        found.next -= 1;
      }
    }
    this.found = null;
    this.rowCount = end;
  }

  private *countSelected(
    { columns: { activeMask, x }, yValues }: NewBubbleRows, { bits, key }: NonNullable<NewBubbleRows['selection']>,
  ): RowWork<void> {
    const { rowCount, table } = this;
    if (this.selected?.key !== key) this.selected = { counts: new Uint32Array(table.count), key, rowCount: 0 };
    const { selected } = this;
    if (selected.counts.length < table.count) {
      const longer = new Uint32Array(Math.max(table.count, selected.counts.length * 2));
      longer.set(selected.counts);
      selected.counts = longer;
    }
    const { counts } = selected;
    while (selected.rowCount < rowCount) {
      const end = Math.min(rowCount, selected.rowCount + BLOCK_ROWS);
      for (let row = selected.rowCount; row < end;) {
        const index = row >>> 5;
        const next = Math.min(end, (index + 1) * 32);
        let word = (bits[index] ?? 0) & (activeMask === undefined ? -1 : activeMask[index] ?? 0) & (-1 << (row & 31));
        for (; word !== 0; word &= word - 1) {
          const at = index * 32 + 31 - Math.clz32(word & -word);
          const place = at < next ? table.find(x[at]!, yValues[at]!) : -1;
          if (place >= 0) counts[place]! += 1;
        }
        row = next;
      }
      selected.rowCount = end;
      yield;
    }
  }

  private *read(hasSelection: boolean): RowWork<BubbleCounts | null> {
    const { last, table: { count, counts: rows, firstRows, x, y } } = this;
    const { length: knownCount } = this.order;
    const added = Uint32Array.from({ length: count - knownCount }, (_, index) => knownCount + index);
    yield* sortPlaces(added, x, y);
    const places = yield* findInsertions(last, added, x, y);
    const order = yield* insert(this.order, places, added, added);
    const columns = {
      centerX: yield* insert(last.centerX, places, added, x), centerY: yield* insert(last.centerY, places, added, y),
      firstRows: yield* insert(last.firstRows, places, added, firstRows),
    };
    const counts = new Uint32Array(count);
    const selectedCounts = new Uint32Array(count);
    let singletonCount = 0;
    for (let index = 0; index < count; index += 1) {
      const place = order[index]!;
      counts[index] = rows[place]!;
      if (hasSelection) selectedCounts[index] = this.selected!.counts[place]!;
      if (counts[index] === 1) singletonCount += 1;
      if (index % ROWS_PER_STEP === 0) yield;
    }
    if (this.isTransferred) return null;
    this.order = order;
    return this.last = {
      ...columns, aggregateCount: count, counts, hovered: new Uint8Array(count), selectedCounts, singletonCount, totalAggregateCount: count,
    };
  }
}

/** The number of known bubbles before each added place. */
function* findInsertions({ aggregateCount, centerX, centerY }: BubbleCounts, added: Uint32Array, x: Float64Array, y: Float64Array): RowWork<Uint32Array> {
  const places = new Uint32Array(added.length);
  for (let index = 0, place = 0; index < added.length; index += 1) {
    const xValue = x[added[index]!]!;
    const yValue = y[added[index]!]!;
    // With many added places, the next one is not far away.
    let step = 1;
    let isRising = true;
    while (step > 0) {
      const at = place + step - 1;
      const isBefore = at < aggregateCount && (centerX[at]! < xValue || (centerX[at] === xValue && centerY[at]! < yValue));
      if (isBefore) place += step;
      isRising &&= isBefore;
      step = isRising ? step * 2 : step >>> 1;
    }
    places[index] = place;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  return places;
}

/** A column with the values of the added places in between. */
function* insert<T extends Float64Array | Uint32Array>(column: T, places: Uint32Array, added: Uint32Array, values: T): RowWork<T> {
  const { length } = added;
  if (length === 0) return column;
  const isOrder = values as Float64Array | Uint32Array === added;
  const next = new (column.constructor as new (length: number) => T)(column.length + length);
  for (let index = 0, start = 0; index <= length; index += 1) {
    const end = index < length ? places[index]! : column.length;
    if (end - start >= MIN_COPIED) next.set(column.subarray(start, end) as Float64Array, start + index);
    else for (let at = start; at < end; at += 1) next[at + index] = column[at]!;
    if (index < length) next[end + index] = values[isOrder ? index : added[index]!]!;
    start = end;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  yield;
  return next;
}
