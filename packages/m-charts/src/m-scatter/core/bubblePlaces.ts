import { createSharedArray, hasThreads, MIN_THREAD_ROWS, runOnWorkers } from '../../plot-engine/core/rowKernelThreads.js';
import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { CHUNK_ROWS } from '../../plot-engine/core/sortThreads.js';
import { countBits } from '../../client-data-view/core/rowMask.js';
import { sortRowsInSteps } from '../../plot-engine/core/sortRows.js';
import { BLOCK_ROWS, createRowBlock, type RowBlock } from './rowBlocks.js';
import type { FastScatterPointColumns } from './types.js';

/** At least this many bits of the filter per row. Then few rows take part in the second pass for nothing. */
const FILTER_BITS_PER_ROW = 8;
/** The filter of the repeated rows is this much smaller, as they are fewer. */
const REPEATED_SHARE = 1 / 4;
const BLOCK_WORDS = BLOCK_ROWS / 32;
/** Loads that nothing waits for overlap, so the places of so many rows get into the caches at once. */
const BATCH_ROWS = 256;

/** Marks rows that can share their place, and those without one. Null when that takes no time on the processor either. */
export type RepeatedRowFinder = (
  yKey: string, x: ArrayLike<number>, yValues: ArrayLike<number>,
) => Promise<Uint32Array | null> | null;

export const getFilterWordCount = (rowCount: number): number => 2 ** Math.max(5, Math.ceil(Math.log2(rowCount * FILTER_BITS_PER_ROW / 32 + 1)));

/** The places that more than one row shares, in the order of their first rows. */
export interface BubblePlaces {
  readonly count: number;
  readonly counts: Uint32Array;
  readonly firstRows: Uint32Array;
  /** One bit per row that shares its place. */
  readonly isShared: Uint32Array;
  /** One bit per row that is alone at its place. */
  readonly isSingle: Uint32Array;
  readonly singleCount: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  find(x: number, y: number): number;
}

/**
 * Finds rows with exactly the same X and Y without sorting. A Bloom filter (1970,
 * https://doi.org/10.1145/362686.362692) first sorts out the rows that are alone
 * for sure, which are nearly all rows of most data. Its bits of one row are in
 * the same word, which takes one access to memory, like the blocked filters of
 * Putze et al. (2007, https://doi.org/10.1007/978-3-540-72845-0_9). Only the
 * others get into a hash table. Pauses are possible between blocks of rows.
 * `repeated` are the marks of a {@link RepeatedRowFinder}, which had no filter.
 */
export function* findBubblePlaces(
  columns: Pick<FastScatterPointColumns, 'activeMask' | 'x'>, yValues: ArrayLike<number>, repeated: Uint32Array | null = null,
): RowWork<BubblePlaces> {
  const rowCount = columns.x.length;
  const table = new PlaceTable();
  const isShared = new Uint32Array(Math.ceil(rowCount / 32));
  const isSingle = new Uint32Array(isShared.length);
  const candidates = repeated ?? (columns.activeMask === undefined ? yield* findRepeatedRows(columns.x, yValues) : null);
  if (candidates === null) yield* addRows(columns, yValues, table, isShared, isSingle);
  else yield* addRepeatedRows(columns.x, yValues, candidates, table, isShared, isSingle);
  yield* table.dropSingles(isShared, isSingle);
  const { count, counts, firstRows, x, y } = table;
  return {
    count, counts, find: (left, right) => table.find(left, right), firstRows, isShared, isSingle,
    singleCount: yield* countRows(isSingle), x, y,
  };
}

/** Looks for them on all cores but the one of the page, like a {@link RepeatedRowFinder}. Null when the page has to do it. */
function* findRepeatedRows(x: ArrayLike<number>, y: ArrayLike<number>): RowWork<Uint32Array | null> {
  const { length } = x;
  if (length < MIN_THREAD_ROWS || !hasThreads([x, y])) return null;
  const wordCount = getFilterWordCount(length);
  const marks = createSharedArray(Uint32Array, Math.ceil(length / 32), length);
  const repeated = createSharedArray(Int32Array, wordCount * REPEATED_SHARE, length);
  const seen = createSharedArray(Int32Array, wordCount, length);
  const step = { chunkRows: CHUNK_ROWS, count: length, marks, repeated, seen, x, y };
  const chunkCount = Math.ceil(length / CHUNK_ROWS);
  return (yield* runOnWorkers({ ...step, phase: 'noteRepeated' }, chunkCount)) && (yield* runOnWorkers({ ...step, phase: 'markRepeated' }, chunkCount)) ? marks : null;
}

function* addRows(
  columns: Pick<FastScatterPointColumns, 'activeMask' | 'x'>, yValues: ArrayLike<number>,
  table: PlaceTable, isShared: Uint32Array, isSingle: Uint32Array,
): RowWork<void> {
  const rowCount = columns.x.length;
  const block = createRowBlock(columns, yValues);
  const hashes = new Uint32Array(BLOCK_ROWS);
  const seen = new Uint32Array(getFilterWordCount(rowCount));
  const repeated = new RepeatedHashes(rowCount);
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const end = Math.min(rowCount, start + BLOCK_ROWS);
    block.read(start, end);
    hashBlock(block, hashes, end - start);
    repeated.reserve(end - start);
    filterBlock(block, hashes, end - start, seen, repeated);
    yield;
  }
  const filter = repeated.getFilter();
  const rows = new Uint32Array(BLOCK_ROWS);
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const end = Math.min(rowCount, start + BLOCK_ROWS);
    block.read(start, end);
    hashBlock(block, hashes, end - start);
    const count = splitBlock(block, hashes, end - start, start, filter, rows, isSingle);
    yield* table.reserve(count);
    table.addRows(columns.x, yValues, rows.subarray(0, count), isShared);
    yield;
  }
}

function* addRepeatedRows(
  x: ArrayLike<number>, yValues: ArrayLike<number>, repeated: Uint32Array,
  table: PlaceTable, isShared: Uint32Array, isSingle: Uint32Array,
): RowWork<void> {
  const last = isSingle.length - 1;
  const rows = new Uint32Array(BLOCK_ROWS);
  for (let first = 0; first <= last; first += BLOCK_WORDS) {
    yield;
    let count = 0;
    for (let index = first; index <= Math.min(last, first + BLOCK_WORDS - 1); index += 1) {
      const word = repeated[index]!;
      isSingle[index] = ~word & (index < last ? -1 : 0xffff_ffff >>> (-x.length & 31));
      for (let left = word; left !== 0; left &= left - 1) rows[count++] = index * 32 + 31 - Math.clz32(left & -left);
    }
    if (count === 0) continue;
    yield* table.reserve(count);
    table.addRows(x, yValues, rows.subarray(0, count), isShared);
  }
}

/** The places that are left of all when a filter hides rows. */
export function* filterBubblePlaces(
  all: BubblePlaces, activeMask: Uint32Array, x: ArrayLike<number>, yValues: ArrayLike<number>,
): RowWork<BubblePlaces> {
  const { length } = all.isShared;
  const [isShared, isSingle] = [new Uint32Array(length), new Uint32Array(length)];
  const [counts, firstRows] = [new Uint32Array(all.count), new Uint32Array(all.count)];
  for (let index = 0; index < length; index += 1) {
    if (index % BLOCK_WORDS === 0) yield;
    const shown = activeMask[index] ?? 0;
    isSingle[index] = all.isSingle[index]! & shown;
    let word = isShared[index] = all.isShared[index]! & shown;
    for (; word !== 0; word &= word - 1) {
      const row = index * 32 + 31 - Math.clz32(word & -word);
      const place = all.find(x[row]!, yValues[row]!);
      if (counts[place]!++ === 0) firstRows[place] = row;
    }
  }
  const order = new Uint32Array(all.count);
  let count = 0;
  for (let place = 0; place < all.count; place += 1) {
    if (place % ROWS_PER_STEP === 0) yield;
    if (counts[place]! > 1) order[count++] = place;
    else if (counts[place] === 1) moveBit(isShared, isSingle, firstRows[place]!);
  }
  const places = order.subarray(0, count);
  yield* sortRowsInSteps(places, firstRows);
  /** Numbers of the places that are left plus 1. */
  const numbers = new Uint32Array(all.count);
  for (let place = 0; place < count; place += 1) numbers[places[place]!] = place + 1;
  yield;
  const pick = <T extends Float64Array | Uint32Array>(from: T): T => {
    const to = new (from.constructor as new (length: number) => T)(count);
    for (let place = 0; place < count; place += 1) to[place] = from[places[place]!]!;
    return to;
  };
  return {
    count, counts: pick(counts),
    find: (left, right) => {
      const place = all.find(left, right);
      return place < 0 ? -1 : numbers[place]! - 1;
    },
    firstRows: pick(firstRows), isShared, isSingle, singleCount: yield* countRows(isSingle), x: pick(all.x), y: pick(all.y),
  };
}

function* countRows(rows: Uint32Array): RowWork<number> {
  let count = 0;
  for (let index = 0; index < rows.length; index += 1) {
    if (index % ROWS_PER_STEP === 0) yield;
    count += countBits(rows[index]!);
  }
  return count;
}

function moveBit(from: Uint32Array, to: Uint32Array, row: number): void {
  const bit = 1 << (row & 31);
  from[row >>> 5]! &= ~bit;
  to[row >>> 5]! |= bit;
}

export function isPlace(x: number, y: number): boolean {
  return x - x === 0 && y - y === 0;
}

/** Finds the number of a place among some, or -1. */
export function createPlaceFinder(x: Float64Array, y: Float64Array): (x: number, y: number) => number {
  const table = new PlaceTable();
  runNow(table.reserve(x.length));
  for (let place = 0; place < x.length; place += 1) table.add(x[place]!, y[place]!, hashPlace(x[place]!, y[place]!), place);
  return (left, right) => table.find(left, right);
}

/** Growing columns, one row per place, and an open addressing table over them. */
export class PlaceTable {
  count = 0;
  counts = new Uint32Array(0);
  firstRows = new Uint32Array(0);
  x = new Float64Array(0);
  y = new Float64Array(0);
  private hashes = new Uint32Array(0);
  /** Something has to come out of loads, or browsers leave them out. */
  touched = 0;
  /** Numbers of the places plus 1, since new memory is 0. */
  private slots = new Uint32Array(4);

  /** Needs `reserve` before. Returns the number of the place. */
  add(x: number, y: number, hash: number, row: number, count = 1): number {
    const mask = this.slots.length - 1;
    let slot = hash & mask;
    for (let place = this.slots[slot]! - 1; place >= 0; place = this.slots[slot]! - 1) {
      if (this.x[place] === x && this.y[place] === y) {
        this.counts[place]! += count;
        return place;
      }
      slot = (slot + 1) & mask;
    }
    const place = this.count++;
    this.counts[place] = count;
    this.firstRows[place] = row;
    this.hashes[place] = hash;
    this.x[place] = x;
    this.y[place] = y;
    this.slots[slot] = place + 1;
    return place;
  }

  /** The same for some rows with their X and Y. Marks those that have a place. */
  addRows(x: ArrayLike<number>, y: ArrayLike<number>, rows: Uint32Array, isAdded: Uint32Array): void {
    const hashes = new Uint32Array(BATCH_ROWS);
    const mask = this.slots.length - 1;
    for (let first = 0; first < rows.length; first += BATCH_ROWS) {
      const count = Math.min(BATCH_ROWS, rows.length - first);
      let sum = 0;
      for (let index = 0; index < count; index += 1) {
        const row = rows[first + index]!;
        const hash = hashes[index] = hashPlace(x[row]!, y[row]!);
        sum ^= this.slots[hash & mask]!;
      }
      for (let index = 0; index < count; index += 1) {
        const place = this.slots[hashes[index]! & mask]!;
        if (place > 0) sum ^= this.x[place - 1]! ^ this.y[place - 1]!;
      }
      this.touched = sum;
      for (let index = 0; index < count; index += 1) {
        const row = rows[first + index]!;
        const [left, right] = [x[row]!, y[row]!];
        if (!isPlace(left, right)) continue;
        this.add(left, right, hashes[index]!, row);
        isAdded[row >>> 5]! |= 1 << (row & 31);
      }
    }
  }

  find(x: number, y: number): number {
    const mask = this.slots.length - 1;
    for (let slot = hashPlace(x, y) & mask; ; slot = (slot + 1) & mask) {
      const place = this.slots[slot]! - 1;
      if (place < 0 || (this.x[place] === x && this.y[place] === y)) return place;
    }
  }

  /** Makes room for this many more places. */
  *reserve(added: number): RowWork<void> {
    const needed = this.count + added;
    if (needed > this.counts.length) yield* this.resize(Math.max(needed, this.counts.length * 2));
    if (needed * 2 > this.slots.length) yield* this.fillSlots(needed);
  }

  /** The filter also lets rows through that only share their hash with another. */
  *dropSingles(isShared: Uint32Array, isSingle: Uint32Array): RowWork<void> {
    const { counts, firstRows, hashes, x, y } = this;
    let count = 0;
    for (let place = 0; place < this.count; place += 1) {
      if (place % ROWS_PER_STEP === 0) yield;
      if (counts[place] === 1) {
        moveBit(isShared, isSingle, firstRows[place]!);
        continue;
      }
      counts[count] = counts[place]!;
      firstRows[count] = firstRows[place]!;
      hashes[count] = hashes[place]!;
      x[count] = x[place]!;
      y[count] = y[place]!;
      count += 1;
    }
    this.count = count;
    yield* this.resize(count);
    yield* this.fillSlots(count);
  }

  private *resize(capacity: number): RowWork<void> {
    const { count } = this;
    function* copy<T extends Float64Array | Uint32Array>(from: T, to: T): RowWork<T> {
      for (let start = 0; start < count; start += ROWS_PER_STEP) {
        to.set(from.subarray(start, Math.min(count, start + ROWS_PER_STEP)), start);
        yield;
      }
      return to;
    }
    const counts = yield* copy(this.counts, new Uint32Array(capacity));
    const firstRows = yield* copy(this.firstRows, new Uint32Array(capacity));
    const hashes = yield* copy(this.hashes, new Uint32Array(capacity));
    const x = yield* copy(this.x, new Float64Array(capacity));
    const y = yield* copy(this.y, new Float64Array(capacity));
    // Whoever stops in between leaves a table that still works.
    Object.assign(this, { counts, firstRows, hashes, x, y });
  }

  private *fillSlots(placeCount: number): RowWork<void> {
    let size = 4;
    while (size < placeCount * 2) size *= 2;
    const slots = new Uint32Array(size);
    const { count, hashes } = this;
    for (let place = 0; place < count; place += 1) {
      let slot = hashes[place]! & (size - 1);
      while (slots[slot] !== 0) slot = (slot + 1) & (size - 1);
      slots[slot] = place + 1;
      if (place % ROWS_PER_STEP === 0) yield;
    }
    this.slots = slots;
  }
}

/** Hashes that were seen before. Few of them need a filter that is small enough for the caches of a CPU core. */
class RepeatedHashes {
  /** As in `PlaceTable`. */
  touched = 0;
  private count = 0;
  private filter: Uint32Array | null = null;
  private readonly list: Uint32Array;

  constructor(private readonly rowCount: number) {
    this.list = new Uint32Array(BLOCK_ROWS + (rowCount >>> 5));
  }

  /** Needs `reserve` before. */
  add(hash: number): void {
    this.list[this.count++] = hash;
  }

  reserve(added: number): void {
    if (this.count + added <= this.list.length) return;
    this.filter ??= new Uint32Array(getFilterWordCount(this.rowCount));
    this.fill(this.filter);
  }

  getFilter(): Uint32Array {
    this.filter ??= new Uint32Array(getFilterWordCount(this.count * 2));
    this.fill(this.filter);
    return this.filter;
  }

  private fill(filter: Uint32Array): void {
    for (let index = 0; index < this.count; index += 1) {
      const hash = this.list[index]!;
      filter[hash & (filter.length - 1)]! |= getFilterBits(hash);
    }
    this.count = 0;
  }
}

function filterBlock(
  { x, y }: RowBlock, hashes: Uint32Array, length: number, seen: Uint32Array, repeated: RepeatedHashes,
): void {
  const mask = seen.length - 1;
  let sum = 0;
  for (let index = 0; index < length; index += 1) {
    if (index % BATCH_ROWS === 0) for (let next = index; next < Math.min(length, index + BATCH_ROWS); next += 1) sum ^= seen[hashes[next]! & mask]!;
    if (!isPlace(x[index]!, y[index]!)) continue;
    const hash = hashes[index]!;
    const bits = getFilterBits(hash);
    const word = hash & mask;
    const known = seen[word]!;
    if ((known & bits) === bits) repeated.add(hash);
    else seen[word] = known | bits;
  }
  repeated.touched = sum;
}

function getFilterBits(hash: number): number {
  const mixed = Math.imul(hash, 0x9e37_79b1);
  return (1 << (mixed >>> 27)) | (1 << ((mixed >>> 22) & 31)) | (1 << ((mixed >>> 17) & 31));
}

/** Marks the rows that are alone at their place for sure and lists the others. Returns how many these are. */
function splitBlock(
  { x, y }: RowBlock, hashes: Uint32Array, length: number, firstRow: number, isRepeated: Uint32Array, others: Uint32Array, isSingle: Uint32Array,
): number {
  const mask = isRepeated.length - 1;
  let count = 0;
  for (let index = 0; index < length; index += 1) {
    const hash = hashes[index]!;
    const bits = getFilterBits(hash);
    if (!isPlace(x[index]!, y[index]!)) continue;
    const row = firstRow + index;
    if ((isRepeated[hash & mask]! & bits) === bits) others[count++] = row;
    else isSingle[row >>> 5]! |= 1 << (row & 31);
  }
  return count;
}

/** The bits of both values, mixed like the last steps of MurmurHash3, see `mixBits`. */
function mix(xLow: number, xHigh: number, yLow: number, yHigh: number): number {
  let hash = Math.imul(xLow ^ Math.imul(xHigh, 0x9e37_79b1), 0x85eb_ca6b);
  hash = Math.imul(hash ^ (hash >>> 15) ^ yLow, 0xc2b2_ae35) ^ Math.imul(yHigh, 0x27d4_eb2f);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85eb_ca6b);
  return (hash ^ (hash >>> 13)) >>> 0;
}

export function hashBlock(block: RowBlock, hashes: Uint32Array, length: number): void {
  const x = new Uint32Array(block.x.buffer);
  const y = new Uint32Array(block.y.buffer);
  for (let index = 0; index < length; index += 1) {
    // Adding 0 turns -0 into 0, which is the same place.
    block.x[index]! += 0;
    block.y[index]! += 0;
    hashes[index] = mix(x[index * 2]!, x[index * 2 + 1]!, y[index * 2]!, y[index * 2 + 1]!);
  }
}

const pair = new Float64Array(2);
const pairBits = new Uint32Array(pair.buffer);

export function hashPlace(x: number, y: number): number {
  pair[0] = x + 0;
  pair[1] = y + 0;
  return mix(pairBits[0]!, pairBits[1]!, pairBits[2]!, pairBits[3]!);
}
