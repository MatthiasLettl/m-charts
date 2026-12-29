import { countRowMask, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createNumberCounter, createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { findStart, getNext, roundUp } from '../../plot-engine/core/numberSteps.js';
import type { NumberCounting } from '../../plot-engine/core/rowKernelProgram.js';
import { createSharedArray, hasThreads, MIN_THREAD_ROWS, toShared } from '../../plot-engine/core/rowKernelThreads.js';
import type { NumberScaling } from '../../plot-engine/core/sortThreads.js';
import { createColumnSource, type TableColumnSource } from './columns.js';
import {
  createListedOrder, createMaskedOrder, createPlainOrder, hasRow, intersectMasks, markRange, MAX_FLIPS, resizeRowMask, type TableRowOrder,
} from './rows.js';
import { getOrderedNumbers, rankCodes, sortRows, sortSomeRows, type TableSortKey } from './sort.js';
import {
  createCellCounter, createCellGrid, createSortedCells, lookAtRows, MAX_CELLS, splitCells, type CellGrid, type CellSource, type Key, type SortedCells,
} from './sortedCells.js';
import type { TableColumnKind } from './types.js';
import { runNow, type RowWork } from './work.js';

/** How a column sorts the rows. Rows without a value come last. */
interface SearchColumn {
  /** For kernels that count the rows between keys. They have no way for exact whole numbers of 64 bits. */
  readonly cells?: CellSource;
  /** Values so small that one look at the column counts all of them, and the key of each one. */
  readonly counted?: { readonly keys: readonly (Key | null)[]; readonly values: NumberCounting['counted'] };
  readonly first: Key;
  readonly isDescending: boolean;
  readonly last: Key;
  readonly source: TableColumnSource;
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
  /** Up to this many rows are listed for the marks of a selection. */
  readonly listed: number;
  /** Rows that are read around a position. */
  readonly page: number;
  /** Rows that tell where the values are. */
  readonly sample: number;
  /** Up to this many rows are sorted at once. */
  readonly sorted: number;
}

const LIMITS: SearchLimits = { flips: MAX_FLIPS, listed: 1 << 25, page: 8192, sample: 1 << 14, sorted: 1 << 17 };
/** Words of a mask that are read at once. */
const WORDS_PER_STEP = 1 << 14;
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
  /**
   * How many marked rows are before each of these positions, which ascend. It takes a few looks at the columns, and no
   * list of the rows. For columns that need one, the result is null, or takes a list for one part of the rows after the
   * other when there is no room for all of them.
   */
  countMarked(positions: readonly number[], marks: RowMask, canList?: boolean): RowWork<Float64Array | null>;
  /** How many of its rows are marked. */
  countRows(marks: RowMask): number;
  getNearRow(position: number): number;
  /** How long all searches for single rows took so far. */
  getSearchMs(): number;
  /** The marked ones of its rows, in the same order. */
  within(marks: RowMask): SearchedOrder;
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
    const keys = Array.from(ranks, (_, code) => readKey(code));
    return {
      cells: { isDescending, keys, values }, counted: { keys, values },
      first: isDescending ? Infinity : -Infinity, isDescending, last: isDescending ? -Infinity : Infinity, source,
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
  if (numbers === null || numbers.hasInfinite || numbers.values instanceof BigUint64Array) return null;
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
      first: isReversed ? max : min, gather, isDescending, last: isReversed ? min : max, readKey: (row) => own[row]!, source,
      select: (from, to) => ({ max: (isReversed ? from : to) as bigint, min: (isReversed ? to : from) as bigint, op: 'epochs', values: own }),
    };
  }
  if (numbers.rounding) {
    const groups = own instanceof Float32Array || own instanceof Float64Array ? createValueGroups(own, numbers.rounding) : null;
    return groups && {
      cells: { getEnd: groups.getEnd, isDescending: isReversed, values: own },
      first: isReversed ? Infinity : -Infinity, gather, isDescending, last: isReversed ? -Infinity : Infinity, source,
      readKey: (row) => Number.isNaN(own[row]) ? null : groups.getStart(own[row]!),
      select: (from, to) => {
        const [min, max] = (isReversed ? [to, from] : [from, to]) as [number, number];
        return { max: Math.abs(max) === Infinity ? max : -getNext(-groups.getEnd(max)), min, op: 'range', values: own };
      },
    };
  }
  return {
    cells: { isDescending: isReversed, values: own },
    ...(isCountable(own) && { counted: { keys: Array.from({ length: 256 ** own.BYTES_PER_ELEMENT }, (_, code) => code + getSmallest(own)), values: own } }),
    first: isReversed ? Infinity : -Infinity, gather, isDescending, last: isReversed ? -Infinity : Infinity, source,
    readKey: (row) => Number.isNaN(own[row]) ? null : own[row]!,
    select: (from, to) => ({ max: (isReversed ? from : to) as number, min: (isReversed ? to : from) as number, op: 'range', values: own }),
  };
}

/** Finds the neighbouring numbers that a scale and an offset round to the same value. Null when they turn a number into an infinite one. */
function createValueGroups(values: Float32Array | Float64Array, { offset, scale }: NumberScaling) {
  const size = Math.abs(scale);
  const calculate = (value: number) => value * size + (scale < 0 ? -offset : offset);
  const max = values instanceof Float32Array ? 2 ** 128 : Number.MAX_VALUE;
  if (!Number.isFinite(max * size + Math.abs(offset))) return null;
  const find = (value: number, isBefore: (other: number) => boolean) => roundUp(values, findStart(value, Math.abs(offset) / size, isBefore));
  return {
    /** The first number with a larger value. */
    getEnd(value: number): number {
      const own = calculate(value);
      const next = roundUp(values, getNext(value));
      return calculate(next) > own ? next : find(value, (other) => calculate(other) <= own);
    },
    /** The first number with the same value. */
    getStart(value: number): number {
      const own = calculate(value);
      return Math.abs(value) === Infinity || calculate(-roundUp(values, getNext(-value))) < own ? value : find(value, (other) => calculate(other) < own);
    },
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

/** Rows with the same key, among those with the same keys in the columns before. */
interface EqualRows {
  readonly count: number;
  readonly key: Key | null;
  /** How many of them are before a position. */
  readonly rest: number;
}

/** Where a position is, so that every selection can be counted from there. */
interface Boundary {
  readonly groups: readonly EqualRows[];
  /** The rows of the last group before the position are the first ones of a list, */
  readonly list?: { readonly rows: Uint32Array; readonly to: number };
  /** or they are all rows of the group before this one. */
  readonly row?: number;
}

/** A position whose groups of rows in the first columns are known. */
interface OpenPosition {
  readonly at: number;
  readonly groups: readonly EqualRows[];
  /** Rows of the last group before the position. */
  readonly rest: number;
}

/** The cell with a position in the next column. */
interface FoundCell {
  readonly bounds: readonly [from: number, to: number];
  readonly count: number;
  /** Undefined for a cell with several ones. */
  readonly key: Key | null | undefined;
  readonly position: OpenPosition;
  readonly rest: number;
}

/** Parts of the rows to look for positions among rows with equal keys. */
const ROW_PARTS = 512;

/** Parts of the rows that are listed one after the other when there is no room for all of them. */
const MIN_PARTS = 8;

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
  #boundaries: { readonly found: readonly Boundary[]; readonly positions: readonly number[] } | undefined;
  #page: Page = { from: 0, rows: new Uint32Array(0) };
  #searchMs = 0;

  constructor(columns: readonly SearchColumn[], within: RowMask | null, rowCount: number, locale: string, limits: SearchLimits) {
    this.#columns = columns;
    this.#limits = limits;
    this.#locale = locale;
    this.#rowCount = rowCount;
    this.count = within === null ? rowCount : countRowMask(within);
    this.#all = { before: 0, count: this.count, mask: within && shareMask(within) };
  }

  getSearchMs(): number {
    return this.#searchMs;
  }

  getRow(position: number): number {
    const startedAt = performance.now();
    const row = this.#getRow(position);
    this.#searchMs += performance.now() - startedAt;
    return row;
  }

  #getRow(position: number): number {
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
    const rows = new Uint32Array(to - from);
    this.#find(this.#all, 0, from, to, rows);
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
    return this.#markBetween(start === 0 ? undefined : this.#getRow(start), end === this.count ? undefined : this.#getRow(end - 1), rowCount) ??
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

  within(marks: RowMask): SearchedOrder {
    const mask = intersectMasks(resizeRowMask(marks, this.#rowCount), this.#all.mask);
    return new RowSearch(this.#columns, mask, this.#rowCount, this.#locale, this.#limits);
  }

  countRows(marks: RowMask): number {
    return createRowRunner({ args: [toKernel(this.#all), { mask: marks, op: 'mask' }], op: 'and' })!.run(0, this.#rowCount).markedCount;
  }

  *countMarked(positions: readonly number[], marks: RowMask, canList = true): RowWork<Float64Array | null> {
    return (yield* this.#countInCells(positions, marks)) ?? (canList ? null : yield* this.#countInParts(positions, marks));
  }

  *#countInParts(positions: readonly number[], marks: RowMask): RowWork<Float64Array | null> {
    const counts = new Float64Array(positions.length);
    const sample = this.#sample(this.#all, 0);
    // They are only about as long as each other, and all of them can be few rows for a device with little memory.
    const partCount = Math.max(MIN_PARTS, Math.ceil(this.count / this.#limits.listed * 2));
    const getStart = (part: number) => part === 0 || part === partCount ? undefined : sample[Math.floor(part / partCount * sample.length)]!;
    let [at, before, markedBefore] = [0, 0, 0];
    for (let part = 0; part < partCount; part += 1) {
      const [head, tail] = [getStart(part), getStart(part + 1)];
      if (head !== undefined && head === tail) continue;
      const mask = this.#markBetween(head, tail, this.#rowCount);
      if (mask === null) return null;
      // The next part starts with this one.
      if (tail !== undefined) mask[tail >>> 5]! &= ~(1 << (tail & 31));
      yield;
      const [count, markedCount] = [countRowMask(mask), countRowMask(intersectMasks(mask, marks)!)];
      let list: Uint32Array | undefined;
      for (let [last, own] = [0, 0]; at < positions.length && positions[at]! <= before + count; at += 1) {
        const rest = positions[at]! - before;
        if (markedCount === 0 || markedCount === count) own = markedCount === 0 ? 0 : rest;
        else {
          list ??= yield* this.#sortInSteps(yield* listInSteps({ before, count, mask }, this.#rowCount), 0);
          for (; last < rest; last += 1) if (hasRow(marks, list[last]!)) own += 1;
          yield;
        }
        counts[at] = markedBefore + own;
      }
      before += count;
      markedBefore += markedCount;
    }
    return counts;
  }

  *#countInCells(positions: readonly number[], marks: RowMask): RowWork<Float64Array | null> {
    const mask = shareMask(marks);
    const all = toKernel(this.#all);
    const marked: RowKernel = { args: [all, { mask, op: 'mask' }], op: 'and' };
    const runner = createRowRunner(marked);
    if (runner === null) return null;
    let total = 0;
    yield* this.#lookAtRows((from, to) => { total += runner.run(from, to).markedCount; });
    if (total === 0 || total === this.count) return Float64Array.from(positions, (position) => total === 0 ? 0 : position);
    const inside = positions.filter((position) => position > 0 && position < this.count);
    if (this.#boundaries === undefined || inside.length !== this.#boundaries.positions.length || inside.some((position, index) => position !== this.#boundaries!.positions[index])) {
      const found = yield* this.#findBoundaries(inside);
      if (found === null) return null;
      this.#boundaries = { found, positions: inside };
    }
    const { found } = this.#boundaries;
    const counts = new Map(found.map((boundary) => [boundary, 0]));
    const add = (boundary: Boundary, count: number) => { counts.set(boundary, counts.get(boundary)! + count); };

    // First the rows of all groups before the one of a position. Most groups have no marked row, or no other one.
    let open = [...found];
    for (const index of this.#columns.keys()) {
      const grids = this.#createGrids(open.filter(({ groups }) => groups.length > index), index);
      if (grids === null) return null;
      open = open.filter(({ groups }) => groups.length <= index);
      for (const { grid, some } of grids) {
        const starts = yield* this.#countCells(grid, marked);
        if (starts === null) return null;
        for (const boundary of some) {
          const keys = getKeys(boundary);
          const place = getPlace(grid, keys.slice(0, index + 1));
          const { count, rest } = boundary.groups[index]!;
          const markedCount = starts[place + 1]! - starts[place]!;
          add(boundary, starts[place]! - starts[getPlace(grid, keys.slice(0, index))]! + (markedCount === count ? rest : 0));
          if (markedCount > 0 && markedCount < count && rest > 0) open.push(boundary);
        }
      }
    }
    // Then those in the group itself. Several positions can be in the same one.
    let list: Uint32Array | undefined;
    let [last, count] = [0, 0];
    for (const boundary of open) {
      if (boundary.list === undefined) continue;
      const { rows, to } = boundary.list;
      if (rows !== list) [list, last, count] = [rows, 0, 0];
      for (; last < to; last += 1) if (hasRow(mask, rows[last]!)) count += 1;
      add(boundary, count);
    }
    const equal = open.filter(({ row }) => row !== undefined).sort((left, right) => left.row! - right.row!);
    if (equal.length > 0) {
      const grids = this.#createGrids(equal, this.#columns.length - 1);
      if (grids === null) return null;
      for (const { grid, some } of grids) {
        const count = createCellCounter(grid, marked);
        if (count === null) return null;
        const sums = new Float64Array(grid.count);
        let from = 0;
        for (const boundary of some) {
          const keys = getKeys(boundary);
          const row = boundary.row!;
          // Kernels need whole words of a mask.
          const end = row - row % 32;
          yield* this.#lookAtRows((start, to) => { count(start, to).forEach((size, place) => { sums[place]! += size; }); }, from, end);
          from = end;
          let rest = 0;
          for (let at = end; at < row; at += 1) {
            if (hasRow(mask, at) && (this.#all.mask === null || hasRow(this.#all.mask, at)) && this.#columns.every(({ readKey }, index) => readKey(at) === keys[index])) rest += 1;
          }
          add(boundary, sums[getPlace(grid, keys)]! + rest);
        }
      }
    }
    let at = 0;
    return Float64Array.from(positions, (position) => position <= 0 ? 0 : position >= this.count ? total : counts.get(found[at++]!)!);
  }

  /**
   * Finds many positions at once. One look at a column counts the rows in many cells, which tells the cell of each position.
   * A cell with a single key goes on with the next column. The rows of all others together are few enough for a list.
   */
  *#findBoundaries(positions: readonly number[]): RowWork<Boundary[] | null> {
    const all = toKernel(this.#all);
    const found: Boundary[] = [];
    const mixed: Omit<FoundCell, 'bounds' | 'key'>[] = [];
    const kernels: RowKernel[] = [];
    let open: OpenPosition[] = positions.map((rest, at) => ({ at, groups: [], rest }));
    for (const [index, { cells: source, readKey }] of this.#columns.entries()) {
      if (open.length === 0) break;
      const cells = yield* this.#findCells(open, index, Array.from(this.#sample(this.#all, 0), readKey));
      if (cells === null) return null;
      const single = cells.filter(({ key }) => key !== undefined);
      const wide = cells.filter(({ key }) => key === undefined);
      // Very many rows are counted once more for each number rather than listed. That takes longer, but needs little memory.
      const rowCount = sum(new Map(wide.map(({ count, position: { at }, rest }) => [positions[at]! - rest, count])).values());
      const groupCount = index === 0 ? 1 : this.#createGrid(open.map(getKeys), index - 1)!.count;
      const parts = rowCount > this.#limits.listed ? splitCells(source!, wide, MAX_CELLS * 2 / groupCount) : null;
      for (const { cells: some, numbers } of parts ?? []) {
        const exact = yield* this.#findCells(some.map(({ position }) => position), index, [...numbers], Infinity);
        if (exact === null) return null;
        single.push(...exact);
      }
      if (parts === null && wide.length > 0) {
        // A few cells are faster to look at than all of them.
        const few = this.#createGrid(open.map(getKeys), index, [...new Set(wide.flatMap(({ bounds }) => bounds))], Infinity)!;
        const placeOf = new Map(few.columns[index]!.bounds.map(([from], place) => [from, place]));
        const places = new Set(wide.map(({ bounds: [from], position }) => getPlace(few, getKeys(position)) + placeOf.get(from)!));
        const marks = new Uint32Array(Math.ceil(few.count / 32));
        few.places.forEach((place, number) => { if (places.has(place)) marks[number >>> 5]! |= 1 << (number & 31); });
        kernels.push({ arg: all, marks, op: 'places', places: few.painting });
        mixed.push(...wide);
      }
      open = [];
      for (const { count, key, position: { at, groups }, rest } of single) {
        const next = { at, groups: [...groups, { count, key: key!, rest }], rest };
        if (rest === 0) found[at] = next;
        else open.push(next);
      }
    }
    if (!(yield* this.#findEqual(all, open, found))) return null;
    if (mixed.length === 0) return found;

    const some = yield* this.#selectInSteps({ args: kernels, op: 'or' });
    // With so many rows, a list of all of them is not much more.
    if (some === null || some.count > this.count / 2) return null;
    const sorted = yield* this.#sortInSteps(yield* listInSteps(some, this.#rowCount), 0);
    // The cells follow each other there without the rows in between.
    let before = 0;
    const places = mixed.sort((left, right) => left.position.at - right.position.at).map(({ count, position: { at, groups }, rest }, index) => {
      const to = before + rest;
      const next = mixed[index + 1];
      if (next !== undefined && positions[next.position.at]! - next.rest !== positions[at]! - rest) before += count;
      const columns = this.#columns.slice(0, groups.length + 1);
      const keys = columns.map(({ readKey }) => readKey(sorted[to]!));
      const from = findFirst(0, to, (place) => columns.every(({ readKey }, column) => readKey(sorted[place]!) === keys[column]));
      return { at, from, groups: [...groups, { count: Infinity, key: keys.at(-1)!, rest: to - from }], to };
    });
    // Only the rows with the same keys are needed again, for all positions in between once.
    let list = new Uint32Array(0);
    let first = -1;
    for (const { at, from, groups, to } of places.reverse()) {
      if (from !== first) [first, list] = [from, sorted.slice(from, to)];
      found[at] = { groups, list: { rows: list, to: to - from } };
    }
    return found;
  }

  /** Counts the rows in cells of a column that start at some keys. */
  *#findCells(open: readonly OpenPosition[], index: number, known: readonly (Key | null)[], maxCells?: number): RowWork<FoundCell[] | null> {
    const grid = this.#createGrid(open.map(getKeys), index, known, maxCells);
    const starts = grid && (yield* this.#countCells(grid, toKernel(this.#all)));
    if (grid === null || starts === null) return null;
    const { bounds, keys } = grid.columns[index]!;
    return open.map((position) => {
      const first = getPlace(grid, getKeys(position));
      const target = starts[first]! + position.rest;
      const place = findFirst(first, first + keys.length, (cell) => starts[cell + 1]! > target);
      return { bounds: bounds[place - first]!, count: starts[place + 1]! - starts[place]!, key: keys[place - first], position, rest: target - starts[place]! };
    });
  }

  /** Rows with the same keys keep their own order. One part of the rows after the other is counted until all positions are found. */
  *#findEqual(all: RowKernel, open: readonly OpenPosition[], found: Boundary[]): RowWork<boolean> {
    const grids = this.#createGrids(open, this.#columns.length - 1);
    if (grids === null) return false;
    for (const { grid, some } of grids) {
      const count = createCellCounter(grid, all);
      if (count === null) return false;
      const sums = new Float64Array(grid.count);
      // All cores only help with many rows at once.
      const step = Math.ceil(Math.max(this.#rowCount / ROW_PARTS, hasThreads(this.#getValues()) ? MIN_THREAD_ROWS : 0) / 32) * 32;
      let left = some.map((position) => ({ ...position, place: getPlace(grid, getKeys(position)) }));
      for (let from = 0; from < this.#rowCount && left.length > 0; from += step) {
        const to = Math.min(this.#rowCount, from + step);
        const sizes = count(from, to);
        const orders = new Map<number, TableRowOrder>();
        for (const { at, groups, place, rest } of left) {
          if (rest >= sums[place]! + sizes[place]!) continue;
          let order = orders.get(place);
          if (order === undefined) {
            const mask = new Uint32Array(Math.ceil(step / 32));
            createRowRunner({ args: [all, ...groups.map(({ key }, index) => this.#selectKey(index, key))], op: 'and' })!.run(from, to, mask, 0);
            orders.set(place, order = createMaskedOrder(mask));
            yield;
          }
          found[at] = { groups, row: from + order.getRow(rest - sums[place]!) };
        }
        sizes.forEach((size, place) => { sums[place]! += size; });
        left = left.filter(({ place, rest }) => rest >= sums[place]!);
        yield;
      }
    }
    return true;
  }

  /** Cells for some keys of the columns up to one. In that column, they can start at the keys of a sample instead. */
  #createGrid(known: readonly (readonly (Key | null)[])[], last: number, sample?: readonly (Key | null)[], maxCells = MAX_CELLS): ColumnGrid | null {
    const columns: SortedCells[] = [];
    let limit = maxCells;
    for (const [index, { cells }] of this.#columns.slice(0, last + 1).entries()) {
      const own = index === last ? sample : undefined;
      const keys = own ?? [...new Set(known.map((groups) => groups[index]!))].flatMap((key) => [key, key]);
      const next = cells && createSortedCells(cells, keys, own ? limit : Infinity);
      if (!next) return null;
      columns.push(next);
      limit = Math.floor(limit / next.places.length);
    }
    return limit < 1 ? null : { ...createCellGrid(columns), columns };
  }

  /** Cells for the groups of some positions. Several looks at the columns share too many of them. */
  #createGrids<T extends Pick<Boundary, 'groups'>>(some: readonly T[], last: number): { readonly grid: ColumnGrid; readonly some: readonly T[] }[] | null {
    if (some.length === 0) return [];
    const grid = this.#createGrid(some.map(getKeys), last);
    if (grid !== null) return [{ grid, some }];
    const middle = some.length >>> 1;
    const first = middle === 0 ? null : this.#createGrids(some.slice(0, middle), last);
    const others = first && this.#createGrids(some.slice(middle), last);
    return others && [...first!, ...others];
  }

  /** How many rows are before each cell, and before the end. */
  *#countCells(grid: ColumnGrid, rows: RowKernel): RowWork<Float64Array | null> {
    const count = createCellCounter(grid, rows);
    if (count === null) return null;
    const starts = new Float64Array(grid.count + 1);
    yield* this.#lookAtRows((from, to) => { count(from, to).forEach((size, place) => { starts[place + 1]! += size; }); });
    for (let place = 0; place < grid.count; place += 1) starts[place + 1]! += starts[place]!;
    return starts;
  }

  *#selectInSteps(kernel: RowKernel): RowWork<RowSet | null> {
    const runner = createRowRunner(kernel);
    if (runner === null) return null;
    const mask = createSharedArray(Uint32Array, rowMaskLength(this.#rowCount), this.#rowCount);
    let count = 0;
    yield* this.#lookAtRows((from, to) => { count += runner.run(from, to, mask).markedCount; });
    return { before: 0, count, mask };
  }

  #lookAtRows(look: (from: number, to: number) => void, from = 0, to = this.#rowCount): RowWork<void> {
    return lookAtRows(this.#getValues(), look, from, to);
  }

  #getValues(): readonly ArrayLike<unknown>[] {
    return this.#columns.flatMap(({ cells }) => cells?.values ?? []);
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
    return runNow(this.#sortInSteps(rows, index));
  }

  *#sortInSteps(rows: Uint32Array, index: number): RowWork<Uint32Array> {
    const columns = this.#columns.slice(index);
    const sorted = yield* sortSomeRows(columns, rows, this.#rowCount, this.#locale);
    if (sorted !== undefined) return sorted;
    const keys: TableSortKey[] = [];
    for (const { gather, isDescending } of columns) {
      keys.push({ isDescending, source: gather(rows) });
      yield;
    }
    return (yield* sortRows(keys, rows.length, this.#locale))?.map((at) => rows[at]!) ?? rows;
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
    const counts = counted && createNumberCounter({ counted: counted.values, rows: toKernel(rows) })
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

/** The cells of the first columns of a sort. */
interface ColumnGrid extends CellGrid {
  readonly columns: readonly SortedCells[];
}

const getKeys = ({ groups }: Pick<Boundary, 'groups'>): (Key | null)[] => groups.map(({ key }) => key);
const toKernel = ({ mask }: RowSet): RowKernel => mask === null ? { op: 'all' } : { mask, op: 'mask' };

/** The first cell of the rows that have these keys in the first columns. */
const getPlace = ({ columns, steps }: ColumnGrid, keys: readonly (Key | null)[]): number =>
  keys.reduce<number>((place, key, index) => place + columns[index]!.keys.indexOf(key) * steps[index]!, 0);

const sum = (counts: Iterable<number>): number => [...counts].reduce((total, count) => total + count, 0);

/** The first position from which on a condition holds, or `to`. */
export function findFirst(from: number, to: number, holds: (position: number) => boolean): number {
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

/** All cores can read the mask of many rows then. */
const shareMask = (mask: RowMask): RowMask => mask.length * 32 >= MIN_THREAD_ROWS && globalThis.crossOriginIsolated ? toShared(mask) : mask;

const listRows = (rows: RowSet): Uint32Array => runNow(listInSteps(rows, rows.count));

/** In memory for all cores if they work on so many rows. */
function* listInSteps({ count, mask }: RowSet, rowCount: number): RowWork<Uint32Array> {
  const rows = createSharedArray(Uint32Array, count, rowCount);
  const read = (from: number, to: number, place: number) => {
    for (let word = from; word < to; word += 1) {
      for (let bits = mask![word]!; bits !== 0; place += 1) {
        const bit = bits & -bits;
        rows[place] = word * 32 + 31 - Math.clz32(bit);
        bits ^= bit;
      }
    }
    return place;
  };
  if (mask === null) for (let row = 0; row < count; row += 1) rows[row] = row;
  else for (let place = 0, word = 0; word < mask.length; word += WORDS_PER_STEP) {
    place = read(word, Math.min(mask.length, word + WORDS_PER_STEP), place);
    yield;
  }
  return rows;
}

function toOrder({ count, mask }: RowSet): TableRowOrder {
  return mask === null ? createPlainOrder(count) : createMaskedOrder(mask);
}
