import { GROUP_BYTES, type RowGrouping } from './rowKernelProgram.js';
import {
  createRowRunner, hasRowKernels, openOwnKernels, prepare, reserve, splitGroups, type Kernels, type RowGroups, type RowRunner,
} from './rowKernels.js';
import { isShared, mergeOnOtherThreads, toShared } from './rowKernelThreads.js';
import type { RowWork } from './rowWork.js';

/**
 * Counts rows by cell and color when there are thousands of colors. Every
 * thread has a small table that stays in its caches. What the tables find is
 * merged cell by cell, so that no two threads write to the same place.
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
/** The same when most rows are left out. */
const ROWS_PER_SEARCH = 1 << 20;
/** The threads merge what they have before more rows follow, so that they never need the memory for groups of all rows. */
const ROWS_PER_ROUND = 1 << 24;
const MAX_WAITING_BYTES = 1 << 27;

export interface GroupedRows {
  readonly lists: readonly GroupList[];
  /** The same, to add more rows to them. */
  readonly parts: readonly KnownGroups[];
}

/** Lists with every color once and in order are also parts. */
export type KnownGroups = readonly GroupList[] | RowGroups;

export interface RowGrouper {
  /** Groups the rows of some parts on this thread and adds them to those that are `known`. Each part starts at a multiple of 32. */
  group(parts: readonly (readonly [first: number, end: number])[], known?: readonly KnownGroups[]): RowWork<GroupedRows>;
  /** Leaves the rows from `from` to `to` to other threads. Null when they cannot do it. */
  groupLater(from: number, to: number, known?: readonly KnownGroups[]): Promise<GroupedRows | null>;
}

/**
 * `lists` has the cells of each result. When only few rows count, they are looked up first, so that no others get a color.
 * Null when this browser or this painting needs the slower way.
 */
export function createRowGrouper(allRows: RowGrouping, lists: readonly (readonly number[])[], hasFewRows = false): RowGrouper | null {
  const grouping: RowGrouping = hasFewRows ? { ...allRows, rows: { op: 'all' } } : allRows;
  const finder = hasFewRows ? createRowRunner(allRows.rows) : null;
  if (!hasRowKernels() || prepare(grouping) === null || (hasFewRows && finder === null)) return null;
  const cellCount = grouping.cells.starts.length;
  /** Other threads can only read shared memory. */
  const share = (part: KnownGroups): RowGroups => {
    if ('groups' in part) return isShared(part.groups) ? part : { ...part, groups: toShared(part.groups) };
    const bounds = new Uint32Array(cellCount * 2);
    const groups = new Uint8Array(new SharedArrayBuffer(part.reduce((sum, { byteLength }, index) => sum + (lists[index]!.length > 0 ? byteLength : 0), 0)));
    let at = 0;
    part.forEach((list, index) => {
      const [cell] = lists[index]!;
      if (cell === undefined) return;
      groups.set(new Uint8Array(list.buffer, list.byteOffset, list.byteLength), at);
      bounds[cell] = at;
      at += list.byteLength;
      bounds[cell + cellCount] = at;
    });
    return { bounds, cellCount, groups, isMerged: true };
  };
  return {
    * group(parts, known = []) {
      const rows = finder ? yield* findRows(finder, parts) : undefined;
      const kernels = unused.pop() ?? openOwnKernels()!;
      const run = prepare(grouping, kernels)!;
      const found: RowGroups[] = [];
      for (const [first, end] of rows ? [[0, rows.length] as const] : parts) {
        for (let from = first; from < end; from += ROWS_PER_STEP) {
          found.push(...run(from, Math.min(end, from + ROWS_PER_STEP), { rows }).groups);
          yield;
        }
      }
      if (kernels.program?.groups !== undefined) found.push(splitGroups(kernels, kernels.program.groups!));
      // The kernel only knew the places in the list.
      for (const { groups } of rows ? found : []) {
        const words = new Uint32Array(groups.buffer, groups.byteOffset, groups.length / 4);
        for (let at = ROW_WORD; at < words.length; at += GROUP_WORDS) words[at] = rows![words[at]!]!;
      }
      const result = yield* mergeGroups(kernels, lists, [...known, ...found]);
      if (unused.length < MAX_UNUSED) unused.push(kernels);
      return { lists: result, parts: [result] };
    },
    async groupLater(from, to, known = []) {
      // This thread finds them faster than others have started.
      if (hasFewRows) return null;
      const run = prepare(grouping);
      let waiting = known.map(share);
      let limit = MAX_WAITING_BYTES;
      for (let start = from; start < to; start += ROWS_PER_ROUND) {
        const found = await run?.later(start, Math.min(to, start + ROWS_PER_ROUND));
        if (!found) return null;
        waiting = [...waiting, ...found.groups].filter(({ groups }) => groups.length > 0);
        if (countBytes(waiting) <= limit || start + ROWS_PER_ROUND >= to) continue;
        const merged = await mergeOnOtherThreads(lists, waiting);
        if (merged === null) return null;
        waiting = [...merged];
        limit = Math.max(MAX_WAITING_BYTES, countBytes(waiting) * 2);
      }
      const parts = waiting.length === 0 ? [] : await mergeOnOtherThreads(lists, waiting);
      return parts && {
        lists: lists.map(([cell = 0]) => {
          const part = parts.find(({ bounds }) => bounds[cell + cellCount]! > bounds[cell]!);
          return part === undefined ? new Uint32Array(0)
            : new Uint32Array(part.groups.buffer, part.bounds[cell], (part.bounds[cell + cellCount]! - part.bounds[cell]!) / 4);
        }),
        parts,
      };
    },
  };
}

function* findRows(finder: RowRunner, parts: readonly (readonly [first: number, end: number])[]): RowWork<Uint32Array> {
  const lists: Uint32Array[] = [];
  let count = 0;
  for (const [first, end] of parts) {
    for (let from = first; from < end; from += ROWS_PER_SEARCH) {
      const to = Math.min(end, from + ROWS_PER_SEARCH);
      const mask = new Uint32Array(Math.ceil((to - from) / 32));
      const rows = new Uint32Array(finder.run(from, to, mask, 0).markedCount);
      let at = 0;
      for (let index = 0; index < mask.length; index += 1) {
        for (let word = mask[index]!; word !== 0; word &= word - 1) rows[at++] = from + index * 32 + 31 - Math.clz32(word & -word);
      }
      lists.push(rows);
      count += rows.length;
      yield;
    }
  }
  const rows = new Uint32Array(count);
  lists.reduce((at, list) => {
    rows.set(list, at);
    return at + list.length;
  }, 0);
  return rows;
}

/** Instances that other counts can use again. Each of them has some megabytes. */
const unused: Kernels[] = [];
const MAX_UNUSED = 2;

const countBytes = (parts: readonly RowGroups[]): number => parts.reduce((sum, { groups }) => sum + groups.length, 0);

/** The same as in the workers, see `rowKernelThreads.ts`. */
function* mergeGroups(kernels: Kernels, lists: readonly (readonly number[])[], parts: readonly KnownGroups[]): RowWork<readonly GroupList[]> {
  const { base, exports, memory } = kernels;
  const merge = exports.merge_groups as (groups: number, known: number, count: number, spare: number, slots: number, bits: number) => number;
  const result: GroupList[] = [];
  kernels.program = undefined;
  for (const [index, cells] of lists.entries()) {
    // The longest list in order comes first and stays as it is.
    let known: Uint8Array = new Uint8Array(0);
    const found: Uint8Array[] = [];
    const add = (groups: Uint8Array, isMerged?: boolean) => {
      found.push(groups);
      if (isMerged && groups.length > known.length) known = groups;
    };
    for (const part of cells.length === 0 ? [] : parts) {
      if ('groups' in part) for (const cell of cells) add(part.groups.subarray(part.bounds[cell], part.bounds[cell + part.cellCount]), part.isMerged);
      else add(new Uint8Array(part[index]!.buffer, part[index]!.byteOffset, part[index]!.byteLength), true);
    }
    const length = found.reduce((sum, part) => sum + part.length, 0);
    const added = length - known.length;
    const bits = 33 - Math.clz32(added / GROUP_BYTES);
    if (!reserve(kernels, base + length + added + 4 * 2 ** bits)) throw new RangeError('There is not enough memory for the colors of all rows.');
    const own = new Uint8Array(memory.buffer);
    own.set(known, base);
    let at = base + known.length;
    for (const part of found) {
      if (part === known) continue;
      own.set(part, at);
      at += part.length;
    }
    const count = merge(base, known.length / GROUP_BYTES, length / GROUP_BYTES, at, at + added, bits);
    result.push(new Uint32Array(memory.buffer.slice(base, base + count * GROUP_BYTES)));
    yield;
  }
  return result;
}
