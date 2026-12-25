import { BLOCK_ROWS, createRowBlock, type RowBlock } from './rowBlocks.js';
import type { FastScatterPointColumns } from './types.js';

/** At least this many bits of the filter per row. Then few rows take part in the second pass for nothing. */
const FILTER_BITS_PER_ROW = 8;
const NONE = 0xffff_ffff;

/** The places that more than one row shares, in the order of their first rows. */
export interface BubblePlaces {
  readonly count: number;
  readonly counts: Uint32Array;
  readonly firstRows: Uint32Array;
  /** One bit per row that shares its place. */
  readonly isShared: Uint32Array;
  readonly lastRows: Uint32Array;
  /** Rows that are alone at their place. */
  readonly singleCount: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  find(x: number, y: number): number;
}

/**
 * Finds rows with exactly the same X and Y without sorting. A Bloom filter (1970,
 * https://doi.org/10.1145/362686.362692) first sorts out the rows that are alone
 * for sure, which are nearly all rows of most data. Its bits of one row are in
 * the same word, which takes one access to memory. Only the others get into a
 * hash table. Pauses are possible between blocks of rows.
 */
export function* findBubblePlaces(
  columns: Pick<FastScatterPointColumns, 'activeMask' | 'x'>, yValues: ArrayLike<number>,
): Generator<void, BubblePlaces> {
  const rowCount = columns.x.length;
  const block = createRowBlock(columns, yValues);
  const hashes = new Uint32Array(BLOCK_ROWS);
  const filterWords = 2 ** Math.max(5, Math.ceil(Math.log2(rowCount * FILTER_BITS_PER_ROW / 32 + 1)));
  const seen = new Uint32Array(filterWords);
  const isRepeated = new Uint32Array(filterWords);
  let shownCount = 0;
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const end = Math.min(rowCount, start + BLOCK_ROWS);
    block.read(start, end);
    hashBlock(block, hashes, end - start);
    shownCount += filterBlock(block, hashes, end - start, seen, isRepeated);
    yield;
  }
  const table = new PlaceTable();
  const isShared = new Uint32Array(Math.ceil(rowCount / 32));
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const end = Math.min(rowCount, start + BLOCK_ROWS);
    block.read(start, end);
    hashBlock(block, hashes, end - start);
    addBlock(block, hashes, end - start, start, isRepeated, table, isShared);
    yield;
  }
  table.dropSingles(isShared);
  const { count, counts, firstRows, lastRows, x, y } = table;
  return {
    count, counts, find: (left, right) => table.find(left, right), firstRows, isShared, lastRows,
    singleCount: counts.reduce((left, rows) => left - rows, shownCount), x, y,
  };
}

function isPlace(x: number, y: number): boolean {
  return x - x === 0 && y - y === 0;
}

/** Growing columns, one row per place, and an open addressing table over them. */
class PlaceTable {
  count = 0;
  counts = new Uint32Array(1024);
  firstRows = new Uint32Array(1024);
  lastRows = new Uint32Array(1024);
  x = new Float64Array(1024);
  y = new Float64Array(1024);
  private hashes = new Uint32Array(1024);
  private slots = new Uint32Array(4096).fill(NONE);

  add(x: number, y: number, hash: number, row: number): void {
    const mask = this.slots.length - 1;
    let slot = (hash >>> 7) & mask;
    for (let place = this.slots[slot]!; place !== NONE; place = this.slots[slot]!) {
      if (this.x[place] === x && this.y[place] === y) {
        this.counts[place]! += 1;
        this.lastRows[place] = row;
        return;
      }
      slot = (slot + 1) & mask;
    }
    if (this.count === this.counts.length) this.resize(this.count * 2, this.count);
    const place = this.count++;
    this.counts[place] = 1;
    this.firstRows[place] = row;
    this.hashes[place] = hash;
    this.lastRows[place] = row;
    this.x[place] = x;
    this.y[place] = y;
    this.slots[slot] = place;
    if (this.count * 2 > this.slots.length) this.fillSlots(this.slots.length * 2);
  }

  find(x: number, y: number): number {
    const mask = this.slots.length - 1;
    for (let slot = (hashPlace(x, y) >>> 7) & mask; ; slot = (slot + 1) & mask) {
      const place = this.slots[slot]!;
      if (place === NONE) return -1;
      if (this.x[place] === x && this.y[place] === y) return place;
    }
  }

  /** The filter also lets rows through that only share their hash with another. */
  dropSingles(isShared: Uint32Array): void {
    let count = 0;
    for (let place = 0; place < this.count; place += 1) {
      if (this.counts[place] === 1) {
        const row = this.firstRows[place]!;
        isShared[row >>> 5]! &= ~(1 << (row & 31));
        continue;
      }
      for (const column of [this.counts, this.firstRows, this.hashes, this.lastRows, this.x, this.y]) {
        column[count] = column[place]!;
      }
      count += 1;
    }
    this.count = count;
    this.resize(count, count);
    let size = 4;
    while (size < count * 2) size *= 2;
    this.fillSlots(size);
  }

  private resize(capacity: number, count: number): void {
    const copy = <T extends Float64Array | Uint32Array>(from: T, to: T): T => {
      to.set(from.subarray(0, count));
      return to;
    };
    this.counts = copy(this.counts, new Uint32Array(capacity));
    this.firstRows = copy(this.firstRows, new Uint32Array(capacity));
    this.hashes = copy(this.hashes, new Uint32Array(capacity));
    this.lastRows = copy(this.lastRows, new Uint32Array(capacity));
    this.x = copy(this.x, new Float64Array(capacity));
    this.y = copy(this.y, new Float64Array(capacity));
  }

  private fillSlots(size: number): void {
    this.slots = new Uint32Array(size).fill(NONE);
    for (let place = 0; place < this.count; place += 1) {
      let slot = (this.hashes[place]! >>> 7) & (size - 1);
      while (this.slots[slot] !== NONE) slot = (slot + 1) & (size - 1);
      this.slots[slot] = place;
    }
  }
}

function filterBlock(
  { x, y }: RowBlock, hashes: Uint32Array, length: number, seen: Uint32Array, isRepeated: Uint32Array,
): number {
  const mask = seen.length - 1;
  let shownCount = 0;
  for (let index = 0; index < length; index += 1) {
    if (!isPlace(x[index]!, y[index]!)) continue;
    shownCount += 1;
    const hash = hashes[index]!;
    const bits = getFilterBits(hash);
    const word = hash & mask;
    const known = seen[word]!;
    if ((known & bits) === bits) isRepeated[word]! |= bits;
    else seen[word] = known | bits;
  }
  return shownCount;
}

function getFilterBits(hash: number): number {
  const mixed = Math.imul(hash, 0x9e37_79b1);
  return (1 << (mixed >>> 27)) | (1 << ((mixed >>> 22) & 31)) | (1 << ((mixed >>> 17) & 31));
}

function addBlock(
  { x, y }: RowBlock, hashes: Uint32Array, length: number, firstRow: number,
  isRepeated: Uint32Array, table: PlaceTable, isShared: Uint32Array,
): void {
  const mask = isRepeated.length - 1;
  for (let index = 0; index < length; index += 1) {
    const hash = hashes[index]!;
    const bits = getFilterBits(hash);
    if ((isRepeated[hash & mask]! & bits) !== bits) continue;
    if (!isPlace(x[index]!, y[index]!)) continue;
    const row = firstRow + index;
    table.add(x[index]!, y[index]!, hash, row);
    isShared[row >>> 5]! |= 1 << (row & 31);
  }
}

/** The bits of both values, mixed like the final step of MurmurHash3. */
function mix(xLow: number, xHigh: number, yLow: number, yHigh: number): number {
  let hash = Math.imul(xLow ^ Math.imul(xHigh, 0x9e37_79b1), 0x85eb_ca6b);
  hash = Math.imul(hash ^ (hash >>> 15) ^ yLow, 0xc2b2_ae35) ^ Math.imul(yHigh, 0x27d4_eb2f);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85eb_ca6b);
  return (hash ^ (hash >>> 13)) >>> 0;
}

function hashBlock(block: RowBlock, hashes: Uint32Array, length: number): void {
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

function hashPlace(x: number, y: number): number {
  pair[0] = x + 0;
  pair[1] = y + 0;
  return mix(pairBits[0]!, pairBits[1]!, pairBits[2]!, pairBits[3]!);
}
