import { countRowMask, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { createSharedArray, MIN_THREAD_ROWS, toShared } from '../../plot-engine/core/rowKernelThreads.js';
import { createColumnSource, type TableColumnSource } from './columns.js';
import { createListedOrder, createMaskedOrder, createPlainOrder, hasRow, type TableRowOrder } from './rows.js';
import { getOrderedNumbers, rankCodes, sortRows, type TableSortKey } from './sort.js';
import type { TableColumnKind } from './types.js';
import { runNow } from './work.js';

type Key = bigint | number;

/** How a column sorts the rows. Rows without a value come last. */
interface SearchColumn {
  readonly first: Key;
  readonly isDescending: boolean;
  readonly last: Key;
  /** The values of some rows, for `sortRows`. */
  gather(rows: Uint32Array): TableColumnSource;
  /** Null without a value. */
  readKey(row: number): Key | null;
  /** Rows from one key to another one that comes later, both included. */
  select(from: Key, to: Key): RowKernel;
}

/** Some of the rows, in their own order. */
interface RowSet {
  /** The rows of all sets that come before this one. */
  readonly before: number;
  readonly count: number;
  /** Null for all rows. */
  readonly mask: RowMask | null;
}

/** Rows next to a position that are ready. */
interface Page {
  readonly from: number;
  readonly rows: Uint32Array;
}

/** Smaller numbers let a test get through all steps with few rows. */
export interface SearchLimits {
  /** Rows that are read around a position. */
  readonly page: number;
  /** Rows that tell where the values are. */
  readonly sample: number;
  /** Up to this many rows are sorted at once. */
  readonly sorted: number;
}

const EMPTY = new Uint32Array(0);
const LIMITS: SearchLimits = { page: 8192, sample: 1 << 14, sorted: 1 << 17 };
/** Names that repeat less have no order that is quick to know. */
const MAX_CODES = 4096;

/**
 * Finds the sorted rows at a position without sorting all of them. A sample
 * tells between which two values they are, one pass over the column marks the
 * rows in between, and only those are sorted. It is exact: the pass also counts the rows before, and with a bad
 * sample the search goes on with a wider range (Floyd and Rivest, "Expected time
 * bounds for selection", CACM 1975, https://doi.org/10.1145/360680.360691).
 */
export interface SearchedOrder extends TableRowOrder {
  getNearRow(position: number): number;
  /** How long all searches took so far. */
  getSearchMs(): number;
}

/** Null when this browser or a column needs the whole order. */
export function createSearchedOrder(
  keys: readonly TableSortKey[], within: RowMask | null, rowCount: number, locale: string, limits = LIMITS,
): SearchedOrder | null {
  const columns = keys.map((key) => createSearchColumn(key, locale));
  if (columns.includes(null) || createRowRunner({ op: 'all' }) === null) return null;
  return new RowSearch(columns as readonly SearchColumn[], within, rowCount, locale, limits);
}

function createSearchColumn({ isDescending, source }: TableSortKey, locale: string): SearchColumn | null {
  const { axis, kind, values } = source;
  if ((kind === 'categorical' || kind === 'boolean') && (values instanceof Uint8Array || values instanceof Uint16Array)) {
    if (values instanceof Uint16Array && kind === 'categorical' && !(axis?.kind === 'categorical' && axis.categories.length <= MAX_CODES)) return null;
    const ranks = runNow(rankCodes(source, locale))!;
    const readKey = (code: number) => Number.isNaN(ranks[code]) ? null : ranks[code]!;
    return {
      first: isDescending ? Infinity : -Infinity, isDescending, last: isDescending ? -Infinity : Infinity,
      gather: (rows) => createColumnSource(Float64Array.from(rows, (row) => ranks[values[row]!]!), rows.length),
      readKey: (row) => readKey(values[row]!),
      select: (from, to) => {
        const [min, max] = isDescending ? [to, from] : [from, to];
        const marks = Uint8Array.from(ranks, (rank) => Number(rank >= min && rank <= max));
        return { marks, op: 'codes', values };
      },
    };
  }
  const numbers = getOrderedNumbers(source, locale);
  if (numbers === null || numbers.values instanceof BigUint64Array) return null;
  const { values: own } = numbers;
  const isReversed = isDescending !== numbers.isReversed;
  const isText = (kind as TableColumnKind) === 'categorical';
  const gather = (rows: Uint32Array) => {
    const some = new (own.constructor as Float64ArrayConstructor)(rows.length);
    for (let index = 0; index < rows.length; index += 1) some[index] = own[rows[index]!] as number;
    return isText ? createColumnSource(some, rows.length) : createColumnSource(some, rows.length, axis, kind);
  };
  if (own instanceof BigInt64Array) {
    const [min, max] = [-(1n << 63n), (1n << 63n) - 1n];
    return {
      first: isReversed ? max : min, gather, isDescending, last: isReversed ? min : max, readKey: (row) => own[row]!,
      select: (from, to) => ({ max: (isReversed ? from : to) as bigint, min: (isReversed ? to : from) as bigint, op: 'epochs', values: own }),
    };
  }
  return {
    first: isReversed ? Infinity : -Infinity, gather, isDescending, last: isReversed ? -Infinity : Infinity,
    readKey: (row) => Number.isNaN(own[row]) ? null : own[row]!,
    select: (from, to) => ({ max: (isReversed ? from : to) as number, min: (isReversed ? to : from) as number, op: 'range', values: own }),
  };
}

class RowSearch implements SearchedOrder {
  readonly count: number;
  readonly #all: RowSet;
  readonly #columns: readonly SearchColumn[];
  readonly #limits: SearchLimits;
  readonly #locale: string;
  readonly #rowCount: number;
  #near: Uint32Array | null = null;
  #page: Page = { from: 0, rows: new Uint32Array(0) };
  #searchMs = 0;

  constructor(columns: readonly SearchColumn[], within: RowMask | null, rowCount: number, locale: string, limits: SearchLimits) {
    this.#columns = columns;
    this.#limits = limits;
    this.#locale = locale;
    this.#rowCount = rowCount;
    this.count = within === null ? rowCount : countRowMask(within);
    this.#all = { before: 0, count: this.count, mask: within && within.length * 32 >= MIN_THREAD_ROWS && globalThis.crossOriginIsolated ? toShared(within) : within };
  }

  getSearchMs(): number {
    return this.#searchMs;
  }

  getRow(position: number): number {
    const { from, rows } = this.#page;
    if (position < from || position >= from + rows.length) {
      const { page } = this.#limits;
      // Most of them lie ahead, as people read on.
      const start = Math.max(0, Math.min(position - (page >>> 2), this.count - page));
      this.#page = { from: start, rows: this.read(start, Math.min(this.count, start + page)) };
    }
    return this.#page.rows[position - this.#page.from]!;
  }

  getNearRow(position: number): number {
    this.#near ??= this.#sample(this.#all, 0);
    return this.#near[Math.floor((position + 0.5) / this.count * this.#near.length)]!;
  }

  read(from: number, to: number): Uint32Array {
    const startedAt = performance.now();
    const rows = new Uint32Array(to - from);
    this.#find(this.#all, 0, from, to, rows);
    this.#searchMs += performance.now() - startedAt;
    return rows;
  }

  getPosition(row: number): number {
    const { mask } = this.#all;
    if (row < 0 || row >= this.#rowCount || (mask !== null && !hasRow(mask, row))) return -1;
    let rows = this.#all;
    let position = 0;
    for (const [index, column] of this.#columns.entries()) {
      rows = this.#getEqual(rows, index, column.readKey(row));
      position += rows.before;
    }
    return position + toOrder(rows).getPosition(row);
  }

  mark(from: number, to: number, rowCount: number): RowMask {
    const [start, end] = [Math.max(0, from), Math.min(this.count, to)];
    if (end - start <= this.#limits.page * 4) return createListedOrder(this.read(start, Math.max(start, end))).mark(0, end - start, rowCount);
    const all = Math.max(rowCount, this.#rowCount);
    const marked = createSharedArray(Uint32Array, rowMaskLength(all), all);
    this.#mark(this.#all, 0, start, end, marked, start === 0 ? undefined : this.getRow(start), end === this.count ? undefined : this.getRow(end - 1));
    return marked.subarray(0, rowMaskLength(rowCount));
  }

  /**
   * Marks the positions `from` to `to` of a set, sorted by the columns from one
   * on. `head` and `tail` are the first and the last row, unless they are the ones of the set.
   */
  #mark(rows: RowSet, index: number, from: number, to: number, out: RowMask, head?: number, tail?: number): void {
    const column = this.#columns[index];
    if (column === undefined || (head === undefined && tail === undefined)) {
      addRows(out, column === undefined ? toOrder(rows).mark(from, to, this.#rowCount) : this.#select(rows, { op: 'all' }).mask!);
      return;
    }
    const { first, last, readKey, select } = column;
    const start = head === undefined ? first : readKey(head);
    const end = tail === undefined ? last : readKey(tail);
    const heads = head === undefined ? undefined : this.#getEqual(rows, index, start);
    if (heads !== undefined && tail !== undefined && start === end) {
      this.#mark(heads, index + 1, from - heads.before, to - heads.before, out, head, tail);
      return;
    }
    // Only a part of the rows with the first and the last key can belong to it. The ones in between do as a whole.
    const tails = tail === undefined ? undefined : this.#getEqual(rows, index, end);
    if (start !== null) {
      const between = this.#select(rows, tail === undefined ? { arg: select(first, start), op: 'not' } : select(start, end ?? last));
      addRows(out, between.mask!, heads?.mask, tails?.mask);
    }
    if (heads !== undefined) this.#mark(heads, index + 1, from - heads.before, heads.count, out, head);
    if (tails !== undefined) this.#mark(tails, index + 1, 0, to - tails.before, out, undefined, tail);
  }

  /** Rows with the same key, or the ones without a value. */
  #getEqual(rows: RowSet, index: number, key: Key | null): RowSet {
    const { first, last, select } = this.#columns[index]!;
    if (key !== null) return this.#between(rows, index, key, key);
    return { ...this.#select(rows, { arg: select(first, last), op: 'not' }), before: this.#select(rows, select(first, last)).count };
  }

  /** Marks the rows of a set that a kernel selects. */
  #select({ mask }: RowSet, kernel: RowKernel): RowSet {
    return this.#run(mask === null ? kernel : { args: [{ mask, op: 'mask' }, kernel], op: 'and' });
  }

  /** Rows of a set from one key to another one, and how many rows of the set come before them. */
  #between(rows: RowSet, index: number, from: Key, to: Key): RowSet {
    const { first, last, select } = this.#columns[index]!;
    if (from === first) return this.#select(rows, select(first, to));
    const upTo = select(first, to);
    const { mask } = rows;
    return this.#run({
      args: [{ arg: mask === null ? upTo : { args: [{ mask, op: 'mask' }, upTo], op: 'and' }, op: 'count' }, select(from, last)], op: 'and',
    });
  }

  #run(kernel: RowKernel): RowSet {
    const mask = createSharedArray(Uint32Array, rowMaskLength(this.#rowCount), this.#rowCount);
    const { count, markedCount } = createRowRunner(kernel)!.run(0, this.#rowCount, mask);
    return { before: Math.max(0, count - markedCount), count: markedCount, mask };
  }

  /** Rows from all over a set, sorted by the columns from one on. */
  #sample(rows: RowSet, index: number): Uint32Array {
    const order = toOrder(rows);
    const size = Math.min(rows.count, this.#limits.sample);
    // Not in regular steps, as many columns have a rhythm.
    let seed = 1;
    const sample = Uint32Array.from({ length: size }, (_, at) => {
      seed = Math.imul(seed, 48_271) >>> 0;
      return order.getRow(Math.min(rows.count - 1, Math.floor((at + seed / 2 ** 32) / size * rows.count)));
    });
    return this.#sort(sample, index);
  }

  /** Sorts a few rows, which are in their own order, by the columns from one on. */
  #sort(rows: Uint32Array, index: number): Uint32Array {
    const keys = this.#columns.slice(index).map(({ gather, isDescending }) => ({ isDescending, source: gather(rows) }));
    return runNow(sortRows(keys, rows.length, this.#locale))?.map((at) => rows[at]!) ?? rows;
  }

  /** Writes the rows at the positions `from` to `to` of a set that is sorted by the columns from one on. */
  #find(rows: RowSet, index: number, from: number, to: number, out: Uint32Array): void {
    if (from >= to) return;
    const column = this.#columns[index];
    if (column === undefined) {
      out.set(toOrder(rows).read(from, to));
      return;
    }
    if (rows.count <= this.#limits.sorted) {
      out.set(this.#sort(listRows(rows), index).subarray(from, to));
      return;
    }
    const sample = index === 0 && rows === this.#all ? this.#near ??= this.#sample(rows, 0) : this.#sample(rows, index);
    const readKey = (at: number): Key | null => at < 0 ? column.first : at >= sample.length ? null : column.readKey(sample[at]!);
    const scale = sample.length / rows.count;
    const share = (from + to) / 2 / rows.count;
    for (let slack = 8 + 3 * Math.sqrt(sample.length * share * (1 - share)); ; slack *= 4) {
      const [first, last] = [readKey(Math.floor(from * scale - slack)), readKey(Math.ceil(to * scale + slack))];
      // The rows without a value come after all others.
      const start = first ?? column.first;
      const end = last ?? column.last;
      const found = this.#between(rows, index, start, end);
      const next = found.before + found.count;
      if (from < found.before || (to > next && last !== null)) continue;
      const split = Math.min(to, next);
      const inside = out.subarray(0, Math.max(0, split - from));
      const key = this.#getMiddleKey(sample, column, (from + split) / 2 * scale);
      if (start === end) this.#find(found, index + 1, from - found.before, split - found.before, inside);
      else if (key === null || found.count <= Math.max(this.#limits.sorted, rows.count / 2)) this.#find(found, index, from - found.before, split - found.before, inside);
      else this.#findAround(rows, index, key, from, split, inside);
      if (to > next) this.#find(this.#getEqual(rows, index, null), index + 1, Math.max(from, next) - next, to - next, out.subarray(inside.length));
      return;
    }
  }

  /** Null when no row of a sample has a value. */
  #getMiddleKey(sample: Uint32Array, { readKey }: SearchColumn, at: number): Key | null {
    for (let index = Math.min(sample.length - 1, Math.floor(at)); index >= 0; index -= 1) {
      const key = readKey(sample[index]!);
      if (key !== null) return key;
    }
    return null;
  }

  /** The same with the rows before a key, with it and after it, for a key of many rows and for positions that are far apart. */
  #findAround(rows: RowSet, index: number, key: Key, from: number, to: number, out: Uint32Array): void {
    const { first, last, select } = this.#columns[index]!;
    const equal = this.#between(rows, index, key, key);
    const others = { arg: { mask: equal.mask!, op: 'mask' }, op: 'not' } as const;
    const end = equal.before + equal.count;
    const parts = [
      { find: () => this.#select(rows, { args: [select(first, key), others], op: 'and' }), first: 0, last: equal.before, next: index },
      { find: () => equal, first: equal.before, last: end, next: index + 1 },
      { find: () => this.#select(rows, { args: [select(key, last), others], op: 'and' }), first: end, last: Infinity, next: index },
    ];
    for (const part of parts) {
      const [start, stop] = [Math.max(from, part.first), Math.min(to, part.last)];
      if (start < stop) this.#find(part.find(), part.next, start - part.first, stop - part.first, out.subarray(start - from, stop - from));
    }
  }
}

function listRows({ count, mask }: RowSet): Uint32Array {
  const rows = new Uint32Array(count);
  let place = 0;
  if (mask === null) for (; place < count; place += 1) rows[place] = place;
  for (let word = 0; place < count; word += 1) {
    for (let bits = mask![word]!; bits !== 0; place += 1) {
      const bit = bits & -bits;
      rows[place] = word * 32 + 31 - Math.clz32(bit);
      bits ^= bit;
    }
  }
  return rows;
}

/** Adds the rows of a mask, without those of others. */
function addRows(out: RowMask, rows: RowMask, ...without: readonly (RowMask | null | undefined)[]): void {
  const others = without.flatMap((mask): RowKernel[] => mask ? [{ arg: { mask, op: 'mask' }, op: 'not' }] : []);
  const kernel: RowKernel = { args: [{ mask: out, op: 'mask' }, { args: [{ mask: rows, op: 'mask' }, ...others], op: 'and' }], op: 'or' };
  const runner = createRowRunner(kernel);
  if (runner !== null) {
    runner.run(0, rows.length * 32, out);
    return;
  }
  const [first = EMPTY, second = EMPTY] = without.map((mask) => mask ?? EMPTY);
  for (let word = 0; word < rows.length; word += 1) out[word]! |= rows[word]! & ~first[word]! & ~second[word]!;
}

function toOrder({ count, mask }: RowSet): TableRowOrder {
  return mask === null ? createPlainOrder(count) : createMaskedOrder(mask);
}
