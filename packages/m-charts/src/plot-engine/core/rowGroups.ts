import { GROUP_BYTES, type KernelCells, type RowGrouping } from './rowKernelProgram.js';
import {
  createPartGrouper, hasRowKernels, openOwnKernels, prepare, reserve, splitGroups, type Kernels, type RowGroups,
} from './rowKernels.js';
import { mergeOnOtherThreads, toShared } from './rowKernelThreads.js';
import type { RowWork } from './rowWork.js';

/**
 * Counts rows by cell and color when there are thousands of colors. Threads
 * split the rows by their color first. Then each of them counts the rows of
 * other colors, in a small table that stays in its caches. What the tables
 * find is merged cell by cell, so that no two threads write to the same place.
 */

/** Words of each group: two for its smallest value, then its color, the rows up to its end, its rows and the first row with that value. */
export const GROUP_WORDS = GROUP_BYTES / 4;
export const COLOR_WORD = 2;
export const END_WORD = 3;
export const COUNT_WORD = 4;
export const ROW_WORD = 5;

/** The groups of a list of cells, by their first value and row. */
export type GroupList = Uint32Array;

/** Rows between two looks at the clock. */
const ROWS_PER_STEP = 1 << 18;
/** This thread finds a few of so many rows faster than others have started. */
const MAX_ROWS_ALONE = 1 << 23;
/** With more groups, the threads merge what they have before more rows follow, so that they never need the memory for groups of all rows. */
const MAX_WAITING_BYTES = 1 << 27;

/** A column whose cells get their colors counted. */
export interface GroupedColumn {
  readonly cells: KernelCells;
  /** The cells of each result. */
  readonly lists: readonly (readonly number[])[];
}

export interface GroupedRows {
  readonly lists: readonly GroupList[];
  /** The same, to add more rows to them. */
  readonly parts: readonly KnownGroups[];
}

/** Lists with every color once and in order are also parts. */
export type KnownGroups = readonly GroupList[] | RowGroups;

/** What is known about each column. */
type KnownColumns = readonly (readonly KnownGroups[])[];

export interface RowGrouper {
  /** Groups the rows of some parts on this thread and adds them to those that are `known`. Each part starts at a multiple of 32. */
  group(parts: readonly (readonly [first: number, end: number])[], known?: KnownColumns): RowWork<readonly GroupedRows[]>;
  /** Leaves the rows from `from` to `to` to other threads. Null when they cannot do it, or after `signal`. */
  groupLater(from: number, to: number, known?: KnownColumns, signal?: AbortSignal): Promise<readonly GroupedRows[] | null>;
}

/**
 * Counts several columns in one pass, as the color of each row often takes most of the time. `hasFewRows` tells that most
 * of them are left out. Null when this browser or this painting needs the slower way.
 */
export function createRowGrouper(allRows: Omit<RowGrouping, 'cells'>, columns: readonly GroupedColumn[], hasFewRows = false): RowGrouper | null {
  const grouping: RowGrouping = { ...allRows, cells: columns.map(({ cells }) => cells) };
  if (!hasRowKernels() || prepare(grouping) === null) return null;
  // The cells of a column follow those of the one before.
  const firstCells = columns.map((_, index) => columns.slice(0, index).reduce((sum, { cells: { starts } }) => sum + starts.length, 0));
  const cellCount = firstCells.at(-1)! + columns.at(-1)!.cells.starts.length;
  const lists = columns.flatMap((column, index) => column.lists.map((cells) => cells.map((cell) => firstCells[index]! + cell)));
  const joinParts = (parts: readonly { readonly column: number; readonly part: RowGroups }[]): RowGroups[] => parts.map(({ column, part }) => {
    const bounds = new Uint32Array(cellCount * 2);
    bounds.set(part.bounds.subarray(0, part.cellCount), firstCells[column]);
    bounds.set(part.bounds.subarray(part.cellCount), cellCount + firstCells[column]!);
    return { ...part, bounds, cellCount };
  });
  const splitParts = (parts: readonly RowGroups[], read: (list: number) => GroupList): GroupedRows[] => {
    let firstList = 0;
    return columns.map((column, index) => {
      const own = { cellCount: column.cells.starts.length, first: firstCells[index]!, firstList };
      firstList += column.lists.length;
      const result = column.lists.map((_, list) => read(own.firstList + list));
      return {
        lists: result,
        parts: parts.length === 0 ? [result] : parts.map(({ bounds, ...part }) => ({
          ...part, cellCount: own.cellCount,
          bounds: Uint32Array.from({ length: own.cellCount * 2 }, (_, at) => bounds[own.first + (at < own.cellCount ? at : cellCount + at - own.cellCount)]!),
        })),
      };
    });
  };
  return {
    * group(parts, known = []) {
      const kernels = unused.pop() ?? openOwnKernels()!;
      const run = prepare(grouping, kernels)!;
      const found: RowGroups[] = [];
      for (const [first, end] of parts) {
        for (let from = first; from < end; from += ROWS_PER_STEP) {
          found.push(...run(from, Math.min(end, from + ROWS_PER_STEP)).groups);
          yield;
        }
      }
      if (kernels.program?.groups !== undefined) found.push(splitGroups(kernels, kernels.program.groups!));
      const knownParts = known.flatMap((list, column) => list.flatMap((part) => 'groups' in part ? [{ column, part }] : []));
      const knownLists = columns.flatMap((column, index) => column.lists.map((_, list) => (known[index] ?? []).flatMap((part) => 'groups' in part ? [] : [part[list]!])));
      const result = yield* mergeGroups(kernels, lists, [...joinParts(knownParts), ...found], knownLists);
      if (unused.length < MAX_UNUSED) unused.push(kernels);
      return splitParts([], (list) => result[list]!);
    },
    async groupLater(from, to, known = [], signal) {
      if (hasFewRows && to - from <= MAX_ROWS_ALONE) return null;
      const grouper = createPartGrouper(grouping);
      if (grouper === null) return null;
      const { rowsAtOnce } = grouper;
      // Other threads can only read shared memory.
      let waiting = joinParts(known.flatMap((parts, column) => parts.map((part) => ({
        column, part: 'groups' in part ? { ...part, groups: toShared(part.groups) } : joinLists(columns[column]!, part),
      }))));
      let limit = MAX_WAITING_BYTES;
      for (let start = from; start < to; start += rowsAtOnce) {
        const end = Math.min(to, start + rowsAtOnce);
        const found = await grouper.group(start, end, signal);
        if (found === null) return null;
        waiting = [...waiting, ...found].filter(({ groups }) => groups.length > 0);
        if (countBytes(waiting) <= limit || end === to) continue;
        const merged = await mergeOnOtherThreads(lists, waiting, signal);
        if (merged === null) return null;
        waiting = [...merged];
        limit = Math.max(MAX_WAITING_BYTES, countBytes(waiting) * 2);
      }
      const parts = waiting.length === 0 ? [] : await mergeOnOtherThreads(lists, waiting, signal);
      return parts && splitParts(parts, (list) => {
        const [cell] = lists[list]!;
        const part = cell === undefined ? undefined : parts.find(({ bounds }) => bounds[cell + cellCount]! > bounds[cell]!);
        return cell === undefined || part === undefined ? new Uint32Array(0)
          : new Uint32Array(part.groups.buffer, part.bounds[cell], (part.bounds[cell + cellCount]! - part.bounds[cell]!) / 4);
      });
    },
  };
}

/** Puts lists into shared memory, as the kernels leave them. */
function joinLists({ cells: { starts: { length: cellCount } }, lists }: GroupedColumn, known: readonly GroupList[]): RowGroups {
  const bounds = new Uint32Array(cellCount * 2);
  const groups = new Uint8Array(new SharedArrayBuffer(known.reduce((sum, { byteLength }, index) => sum + (lists[index]!.length > 0 ? byteLength : 0), 0)));
  let at = 0;
  known.forEach((list, index) => {
    const [cell] = lists[index]!;
    if (cell === undefined) return;
    groups.set(new Uint8Array(list.buffer, list.byteOffset, list.byteLength), at);
    bounds[cell] = at;
    at += list.byteLength;
    bounds[cell + cellCount] = at;
  });
  return { bounds, cellCount, groups, isMerged: true };
}

/** Instances that other counts can use again. Each of them has some megabytes. */
const unused: Kernels[] = [];
const MAX_UNUSED = 2;

const countBytes = (parts: readonly RowGroups[]): number => parts.reduce((sum, { groups }) => sum + groups.length, 0);

/** The same as in the workers, see `rowKernelThreads.ts`. Next to the parts, `known` has more groups of each list, in order. */
function* mergeGroups(
  kernels: Kernels, lists: readonly (readonly number[])[], parts: readonly RowGroups[], known: readonly (readonly GroupList[])[],
): RowWork<readonly GroupList[]> {
  const { base, exports, memory } = kernels;
  const merge = exports.merge_groups as (groups: number, known: number, count: number, spare: number, slots: number, bits: number) => number;
  const result: GroupList[] = [];
  kernels.program = undefined;
  for (const [index, cells] of lists.entries()) {
    const found = cells.flatMap((cell) => parts.map(({ bounds, cellCount, groups, isMerged }) => ({ isMerged, part: groups.subarray(bounds[cell], bounds[cell + cellCount]) })));
    for (const list of known[index] ?? []) found.push({ isMerged: true, part: new Uint8Array(list.buffer, list.byteOffset, list.byteLength) });
    // The longest list in order comes first and stays as it is.
    const first = found.reduce<Uint8Array>((longest, { isMerged, part }) => isMerged && part.length > longest.length ? part : longest, new Uint8Array(0));
    const length = found.reduce((sum, { part }) => sum + part.length, 0);
    const added = length - first.length;
    const bits = 33 - Math.clz32(added / GROUP_BYTES);
    if (!reserve(kernels, base + length + added + 4 * 2 ** bits)) throw new RangeError('There is not enough memory for the colors of all rows.');
    const own = new Uint8Array(memory.buffer);
    own.set(first, base);
    let at = base + first.length;
    for (const { part } of found) {
      if (part === first) continue;
      own.set(part, at);
      at += part.length;
    }
    const count = merge(base, first.length / GROUP_BYTES, length / GROUP_BYTES, at, at + added, bits);
    result.push(new Uint32Array(memory.buffer.slice(base, base + count * GROUP_BYTES)));
    yield;
  }
  return result;
}
