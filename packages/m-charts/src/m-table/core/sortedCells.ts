import { getNext, roundUp } from '../../plot-engine/core/numberSteps.js';
import {
  createPlaceCounter, createPlaceCounts, type CellPaint, type KernelNumbers, type RowKernel, type RowPainting,
} from '../../plot-engine/core/rowKernels.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import type { RowWork } from './work.js';

/** Null stands for rows without a value, which come last. */
export type Key = bigint | number;

/** The numbers of a column for a kernel. */
export interface CellSource {
  readonly isDescending: boolean;
  /** The key of each code, when the numbers are not the keys themselves. */
  readonly keys?: readonly (Key | null)[];
  readonly values: KernelNumbers;
  /** The first number after those with the same key, when several can have it. The key is the smallest of them. */
  getEnd?(key: number): number;
}

/** Splits a column into cells that follow each other in its order. */
export interface SortedCells {
  /** The first number of each cell, and the one that the next cell starts with. */
  readonly bounds: readonly (readonly [from: number, to: number])[];
  /** The key of each cell in this order, or undefined for a cell with several ones. */
  readonly keys: readonly (Key | null | undefined)[];
  /** Each paint adds the number of a cell. */
  readonly paints: readonly CellPaint[];
  /** The place in this order for each of these numbers. */
  readonly places: readonly number[];
}

/** Cells of all columns together. More of them take longer to add up than to count. */
export const MAX_CELLS = 1 << 16;
/** Rows of one step, for one core and for all of them. Each takes some milliseconds. */
const [ROWS_PER_COUNT, ROWS_PER_JOB] = [1 << 20, 1 << 23];
/** A kernel finds a cell from regular positions. More cells at the same position take longer than a look at the column in parts. */
const [POSITIONS, CELLS_PER_POSITION] = [4096, 8];
const MAX_PARTS = 64;
const MAX_LOOKS = 4;

/** `known` are some keys of the column. One that is there twice gets a cell of its own. Null for more than `limit` cells. */
export function createSortedCells({ getEnd, isDescending, keys: codeKeys, values }: CellSource, known: readonly (Key | null)[], limit: number): SortedCells | null {
  const getNextValue = (value: number) => roundUp(values, getNext(value));
  const getNextKey = getEnd ?? getNextValue;
  let starts: number[];
  /** The key of each number that the kernel gives, and what sorts it. Number zero is for all values outside of the cells. */
  const cells: { readonly key: Key | null | undefined; readonly rank: number | null; readonly to?: number }[] = [{ key: null, rank: null }];
  if (codeKeys !== undefined) {
    // Their order is not the one of the codes.
    const count = codeKeys.reduce<number>((last, key, code) => key === null ? last : code + 1, 0);
    starts = Array.from({ length: count + 1 }, (_, code) => code);
    cells.push(...starts.map((code) => ({ key: codeKeys[code] ?? null, rank: (codeKeys[code] ?? null) as number | null })));
  } else {
    const numbers = Float64Array.from(known.filter((key) => key !== null && Math.abs(key as number) !== Infinity) as number[]).sort();
    const step = Math.max(1, Math.ceil(numbers.length * 2 / (limit - 4)));
    starts = [getNextValue(-Infinity)];
    for (let at = 0; at < numbers.length; at += step) {
      const value = numbers[at]!;
      if (value > starts.at(-1)!) starts.push(value);
      if (value === numbers[at - step] && getNextKey(value) > starts.at(-1)!) starts.push(getNextKey(value));
    }
    cells.push(...starts.map((rank, at) => ({ key: getNextKey(rank) === starts[at + 1] ? rank : undefined, rank, to: starts[at + 1] })));
    for (const rank of INFINITE) cells.push({ key: rank, rank });
  }
  starts.push(Infinity);
  const parts = splitStarts(starts, values);
  if (cells.length > limit || parts === null) return null;

  const ranks = [...new Set(cells.map(({ rank }) => rank))]
    .sort((left, right) => left === null ? 1 : right === null ? -1 : isDescending ? right - left : left - right);
  const placeOf = new Map(ranks.map((rank, place) => [rank, place]));
  const places = cells.map(({ rank }) => placeOf.get(rank)!);
  const keys: (Key | null | undefined)[] = ranks.map(() => undefined);
  const bounds = ranks.map((): [number, number] => [NaN, NaN]);
  cells.forEach(({ key, rank, to = Infinity }, number) => {
    keys[places[number]!] = key;
    bounds[places[number]!] = [rank ?? NaN, to];
  });
  const isFloat = values instanceof Float32Array || values instanceof Float64Array;
  return {
    bounds, keys, places,
    paints: [
      ...parts.map(({ at, some }): CellPaint => ({
        cells: { starts: Float64Array.from(some), values }, first: at, isAdded: true, op: 'cells',
        rows: parts.length === 1 ? { op: 'all' } : { max: -getNextValue(-some.at(-1)!), min: some[0]!, op: 'range', values },
      })),
      ...(isFloat ? INFINITE.map((value, index): CellPaint => ({
        cells: { starts: Float64Array.of(0, 1), values }, first: starts.length + index, isAdded: true, op: 'cells', rows: { max: value, min: value, op: 'range', values },
      })) : []),
    ],
  };
}

/**
 * Splits cells of a column with whole numbers into parts that have at most `limit` numbers each. Null for other columns,
 * and when they are too many for a few looks at the column.
 */
export function splitCells<T extends { readonly bounds: SortedCells['bounds'][number] }>(
  { keys, values }: CellSource, cells: readonly T[], limit: number,
): { readonly cells: T[]; readonly numbers: Set<number> }[] | null {
  if (keys !== undefined || values instanceof Float32Array || values instanceof Float64Array) return null;
  const parts: { readonly cells: T[]; readonly numbers: Set<number> }[] = [];
  for (const cell of cells) {
    const [from, to] = cell.bounds;
    if (!(to - from < limit)) return null;
    let part = parts.at(-1);
    if (part === undefined || part.numbers.size + to - from >= limit) {
      if (parts.length === MAX_LOOKS) return null;
      parts.push(part = { cells: [], numbers: new Set() });
    }
    part.cells.push(cell);
    // The next cell starts with the last one.
    for (let number = from; number <= to; number += 1) part.numbers.add(number);
  }
  return parts;
}

/** They are outside of all cells. */
const INFINITE = [Infinity, -Infinity] as const;

/** Parts whose cells are not too close to each other. The last start of one is the first one of the next. */
function splitStarts(starts: readonly number[], values: KernelNumbers, at = 0): { readonly at: number; readonly some: readonly number[] }[] | null {
  const inner = starts.slice(1, -1);
  const scale = POSITIONS / (inner.at(-1)! - inner[0]!);
  const counts = new Uint32Array(POSITIONS + 1);
  const isEven = values.BYTES_PER_ELEMENT < 4 || inner.length <= CELLS_PER_POSITION ||
    inner.every((start) => (counts[Math.floor((start - inner[0]!) * scale)]! += 1) <= CELLS_PER_POSITION);
  if (isEven) return [{ at, some: starts }];
  const middle = starts.length >>> 1;
  const [first, last] = [splitStarts(starts.slice(0, middle + 1), values, at), splitStarts(starts.slice(middle), values, at + middle)];
  return first === null || last === null || first.length + last.length > MAX_PARTS ? null : [...first, ...last];
}

/** Cells of several columns. The first column counts most. */
export interface CellGrid {
  readonly count: number;
  readonly painting: RowPainting;
  /** The place of each painted number in the order of the cells. */
  readonly places: Uint32Array;
  /** By how many places the next cell of each column is ahead. */
  readonly steps: readonly number[];
}

export function createCellGrid(columns: readonly SortedCells[]): CellGrid {
  const steps = columns.map((_, index) => columns.slice(index + 1).reduce((step, { places }) => step * places.length, 1));
  const count = steps[0]! * columns[0]!.places.length;
  return {
    count, steps,
    painting: {
      base: 0,
      paints: columns.flatMap(({ paints }, index) => paints.map((paint) => ({ ...paint, factor: steps[index]!, first: paint.first * steps[index]! }))),
    },
    places: Uint32Array.from({ length: count }, (_, number) =>
      columns.reduce((place, { places }, index) => place + places[Math.floor(number / steps[index]!) % places.length]! * steps[index]!, 0)),
  };
}

/** Counts the rows from one to another one that are in each cell, in the order of the cells. */
export function createCellCounter({ count, painting, places }: CellGrid, rows: RowKernel): ((from: number, to: number) => Float64Array) | null {
  const counter = createPlaceCounter({ places: { ...painting, count }, rows });
  return counter && ((from, to) => {
    const sums = createPlaceCounts(count);
    const sorted = new Float64Array(count);
    counter.add(sums, from, to);
    for (let number = 0; number < count; number += 1) sorted[places[number]!]! += sums.counts[number]!;
    return sorted;
  });
}

/** Lets a kernel look at some rows, one step after the other. */
export function* lookAtRows(columns: readonly ArrayLike<unknown>[], look: (from: number, to: number) => void, from: number, to: number): RowWork<void> {
  const step = hasThreads(columns) ? ROWS_PER_JOB : ROWS_PER_COUNT;
  for (let start = from; start < to; start += step) {
    look(start, Math.min(to, start + step));
    yield;
  }
}
