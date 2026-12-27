import { countRowMask, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createNumberCounter, createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import type { NumberCounting } from '../../plot-engine/core/rowKernelProgram.js';
import { createSharedArray, MIN_THREAD_ROWS, toShared } from '../../plot-engine/core/rowKernelThreads.js';
import { createColumnSource, type TableColumnSource } from './columns.js';
import { createListedOrder, createMaskedOrder, createPlainOrder, hasRow, markRange, MAX_FLIPS, type TableRowOrder } from './rows.js';
import { getOrderedNumbers, rankCodes, sortRows, type TableSortKey } from './sort.js';
import type { TableColumnKind } from './types.js';
import { runNow } from './work.js';

type Key = bigint | number;

/** How a column sorts the rows. Rows without a value come last. */
interface SearchColumn {
  /** Values so small that one look at the column counts all of them, and the key of each one. */
  readonly counted?: { readonly keys: readonly (Key | null)[]; readonly values: NumberCounting['counted'] };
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
  /** Up to this many rows are marked one after the other. */
  readonly flips: number;
  /** Rows that are read around a position. */
  readonly page: number;
  /** Rows that tell where the values are. */
  readonly sample: number;
  /** Up to this many rows are sorted at once. */
  readonly sorted: number;
}

const LIMITS: SearchLimits = { flips: MAX_FLIPS, page: 8192, sample: 1 << 14, sorted: 1 << 17 };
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
  /** The same order for who knows the list of all rows by now. Its keys tell where a row is and which rows a range has. */
  withRows(rows: Uint32Array): TableRowOrder;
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
      counted: { keys: Array.from(ranks, (_, code) => readKey(code)), values },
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
    ...(isCountable(own) && { counted: { keys: Array.from({ length: 256 ** own.BYTES_PER_ELEMENT }, (_, code) => code + getSmallest(own)), values: own } }),
    first: isReversed ? Infinity : -Infinity, gather, isDescending, last: isReversed ? -Infinity : Infinity,
    readKey: (row) => Number.isNaN(own[row]) ? null : own[row]!,
    select: (from, to) => ({ max: (isReversed ? from : to) as number, min: (isReversed ? to : from) as number, op: 'range', values: own }),
  };
}

const isCountable = (values: object): values is NumberCounting['counted'] =>
  values instanceof Uint8Array || values instanceof Int8Array || values instanceof Uint16Array || values instanceof Int16Array;
const getSmallest = (values: object) => values instanceof Int8Array ? -128 : values instanceof Int16Array ? -32_768 : 0;

/** All rows of a set with the same key. */
interface KeyGroup {
  readonly before: number;
  readonly count: number;
  readonly key: Key | null;
}

/** Sets of rows that a search remembers. Each has a mark for every row. */
const MAX_KNOWN_SETS = 4;

class RowSearch implements SearchedOrder {
  readonly count: number;
  readonly #all: RowSet;
  readonly #columns: readonly SearchColumn[];
  readonly #limits: SearchLimits;
  readonly #locale: string;
  readonly #rowCount: number;
  /** The number of rows with each key, in the order of the keys, for the first column. */
  #groups: readonly KeyGroup[] | null | undefined;
  /** The rows with some of these keys, those of the last search first. */
  #known: (readonly [Key | null, RowSet])[] = [];
  readonly #samples = new WeakMap<RowSet, { readonly index: number; readonly sample: Uint32Array }>();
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
    const near = this.#sample(this.#all, 0);
    return near[Math.floor((position + 0.5) / this.count * near.length)]!;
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
    return this.#markBetween(start === 0 ? undefined : this.getRow(start), end === this.count ? undefined : this.getRow(end - 1), rowCount) ??
      createListedOrder(this.read(start, end)).mark(0, end - start, rowCount);
  }

  withRows(rows: Uint32Array): TableRowOrder {
    const count = rows.length;
    const markMany = (from: number, to: number, rowCount: number) =>
      this.#markBetween(from === 0 ? undefined : rows[from]!, to === count ? undefined : rows[to - 1]!, rowCount);
    return {
      ...createListedOrder(rows, markMany, this.#limits.flips),
      getPosition: (row) => {
        const { mask } = this.#all;
        if (row < 0 || row >= this.#rowCount || (mask !== null && !hasRow(mask, row))) return -1;
        const keys = this.#columns.map(({ readKey }) => readKey(row));
        return findFirst(0, count, (position) => {
          const other = rows[position]!;
          for (const [index, column] of this.#columns.entries()) {
            const key = column.readKey(other);
            if (key !== keys[index]) return isAfter(column, key, keys[index]!);
          }
          return other >= row;
        });
      },
    };
  }

  /**
   * Marks the rows from `head` to `tail` in the order of the columns, with a single look at each of them. Both
   * are part of it. Without them it begins with the first row, or ends with the last one. Null when there are too many columns.
   */
  #markBetween(head: number | undefined, tail: number | undefined, rowCount: number): RowMask | null {
    const all = Math.max(rowCount, this.#rowCount);
    const createMask = () => createSharedArray(Uint32Array, rowMaskLength(all), all);
    const parts: RowKernel[] = [];
    const add = (index: number, same: readonly RowKernel[], from: number | undefined, to: number | undefined) => {
      const column = this.#columns[index];
      if (from === undefined && to === undefined) parts.push({ args: same, op: 'and' });
      else if (column === undefined) {
        // Rows with the same keys keep their own order.
        const mask = createMask();
        markRange(mask, from ?? 0, (to ?? this.#rowCount - 1) + 1);
        parts.push({ args: [...same, { mask, op: 'mask' }], op: 'and' });
      } else {
        const { first, last, readKey, select } = column;
        const selectKey = (key: Key | null) => this.#selectKey(index, key);
        const [start, end] = [from === undefined ? undefined : readKey(from), to === undefined ? undefined : readKey(to)];
        if (start === end) {
          add(index + 1, [...same, selectKey(start!)], from, to);
          return;
        }
        // Only a part of the rows with the first and the last key can belong to it. The ones in between do as a whole.
        const ends = [start, end].flatMap((key): RowKernel[] => key === undefined ? [] : [{ arg: selectKey(key), op: 'not' }]);
        if (start !== null) {
          const between: RowKernel = end !== undefined ? select(start ?? first, end ?? last) : { arg: select(first, start!), op: 'not' };
          parts.push({ args: [...same, between, ...ends], op: 'and' });
        }
        if (start !== undefined) add(index + 1, [...same, selectKey(start)], from, undefined);
        if (end !== undefined) add(index + 1, [...same, selectKey(end)], undefined, to);
      }
    };
    const { mask } = this.#all;
    add(0, mask === null ? [{ op: 'all' }] : [{ mask, op: 'mask' }], head, tail);
    const marked = createMask();
    if (createRowRunner({ args: parts, op: 'or' })?.run(0, this.#rowCount, marked) === undefined) return null;
    return marked.subarray(0, rowMaskLength(rowCount));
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
    const known = this.#samples.get(rows);
    if (known?.index === index) return known.sample;
    const order = toOrder(rows);
    const size = Math.min(rows.count, this.#limits.sample);
    // Not in regular steps, as many columns have a rhythm.
    let seed = 1;
    const sample = Uint32Array.from({ length: size }, (_, at) => {
      seed = Math.imul(seed, 48_271) >>> 0;
      return order.getRow(Math.min(rows.count - 1, Math.floor((at + seed / 2 ** 32) / size * rows.count)));
    });
    const sorted = this.#sort(sample, index);
    this.#samples.set(rows, { index, sample: sorted });
    return sorted;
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
    const groups = this.#countGroups(rows, index);
    if (groups !== null) {
      this.#findGroups(rows, index, groups, from, to, out);
      return;
    }
    const sample = this.#sample(rows, index);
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

  /** Null for columns with many different values. */
  #countGroups(rows: RowSet, index: number): readonly KeyGroup[] | null {
    const { counted, first, last } = this.#columns[index]!;
    if (index > 0) return null;
    if (this.#groups !== undefined) return this.#groups;
    const counts = counted && createNumberCounter({ counted: counted.values, rows: rows.mask === null ? { op: 'all' } : { mask: rows.mask, op: 'mask' } })
      ?.count(0, this.#rowCount);
    if (!counts) return this.#groups = null;
    // Several codes can have the same key.
    const sizes = new Map<Key | null, number>();
    for (let code = 0; code < counts.length; code += 1) {
      if (counts[code] !== 0) sizes.set(counted!.keys[code]!, (sizes.get(counted!.keys[code]!) ?? 0) + counts[code]!);
    }
    const keys = [...sizes.keys()].sort((left, right) => left === right ? 0 : left === null ? 1 : right === null ? -1 : left > right === last > first ? 1 : -1);
    let before = 0;
    return this.#groups = keys.map((key) => {
      const count = sizes.get(key)!;
      before += count;
      return { before: before - count, count, key };
    });
  }

  /** The same as `#find` for a set whose keys are counted. */
  #findGroups(rows: RowSet, index: number, groups: readonly KeyGroup[], from: number, to: number, out: Uint32Array): void {
    const { sorted } = this.#limits;
    let at = groups.findIndex(({ before, count }) => before + count > from);
    while (at < groups.length && groups[at]!.before < to) {
      const { before, count, key } = groups[at]!;
      let next = at + 1;
      let size = count;
      // Groups with few rows are read together.
      while (key !== null && next < groups.length && groups[next]!.before < to && groups[next]!.key !== null && size + groups[next]!.count <= sorted) {
        size += groups[next]!.count;
        next += 1;
      }
      const isSingle = next === at + 1;
      const [start, end] = [Math.max(from, before), Math.min(to, before + size)];
      const set = isSingle ? this.#getGroup(rows, index, key) : this.#select(rows, this.#columns[index]!.select(key!, groups[next - 1]!.key!));
      this.#find(set, isSingle ? index + 1 : index, start - before, end - before, out.subarray(start - from, end - from));
      at = next;
    }
  }

  #getGroup(rows: RowSet, index: number, key: Key | null): RowSet {
    const set = this.#known.find(([known]) => known === key)?.[1] ?? this.#select(rows, this.#selectKey(index, key));
    this.#known = [[key, set] as const, ...this.#known.filter(([known]) => known !== key)].slice(0, MAX_KNOWN_SETS);
    return set;
  }

  #selectKey(index: number, key: Key | null): RowKernel {
    const { first, last, select } = this.#columns[index]!;
    return key === null ? { arg: select(first, last), op: 'not' } : select(key, key);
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

/** The first position from which on a condition holds, or `to`. */
function findFirst(from: number, to: number, holds: (position: number) => boolean): number {
  let [low, high] = [from, to];
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (holds(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** Whether a key comes after another one that is not the same. */
function isAfter({ first, last }: SearchColumn, key: Key | null, other: Key | null): boolean {
  if (key === null || other === null) return key === null;
  return key > other === last > first;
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

function toOrder({ count, mask }: RowSet): TableRowOrder {
  return mask === null ? createPlainOrder(count) : createMaskedOrder(mask);
}
