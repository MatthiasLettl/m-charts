import { GROUP_BYTES, type RowGrouping } from './rowKernelProgram.js';
import { hasRowKernels, openOwnKernels, prepare, reserve, splitGroups, type Kernels, type RowGroups } from './rowKernels.js';
import { isShared, mergeOnOtherThreads } from './rowKernelThreads.js';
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
/** The threads merge what they have before more rows follow, so that they never need the memory for groups of all rows. */
const ROWS_PER_ROUND = 1 << 24;
const MAX_WAITING_BYTES = 1 << 27;

export interface GroupedRows {
  readonly lists: readonly GroupList[];
  /** The same, to add more rows to them. */
  readonly parts: readonly RowGroups[];
}

export interface RowGrouper {
  /** Groups the rows of some parts on this thread and adds them to those that are `known`. Each part starts at a multiple of 32. */
  group(parts: readonly (readonly [first: number, end: number])[], known?: readonly RowGroups[]): RowWork<GroupedRows>;
  /** Leaves the rows from `from` to `to` to other threads. Null when they cannot do it. */
  groupLater(from: number, to: number, known?: readonly RowGroups[]): Promise<GroupedRows | null>;
  /** Lists that something else has made. */
  pack(lists: readonly GroupList[]): RowGroups;
}

/** `lists` has the cells of each result. Null when this browser or this painting needs the slower way. */
export function createRowGrouper(grouping: RowGrouping, lists: readonly (readonly number[])[]): RowGrouper | null {
  if (!hasRowKernels() || prepare(grouping) === null) return null;
  const cellCount = grouping.cells.starts.length;
  const pack = (made: readonly GroupList[]): RowGroups => {
    const bounds = new Uint32Array(cellCount * 2);
    const groups = new Uint8Array(made.reduce((sum, { byteLength }, index) => sum + (lists[index]!.length > 0 ? byteLength : 0), 0));
    let at = 0;
    made.forEach((list, index) => {
      const [cell] = lists[index]!;
      if (cell === undefined) return;
      groups.set(new Uint8Array(list.buffer, list.byteOffset, list.byteLength), at);
      bounds[cell] = at;
      at += list.byteLength;
      bounds[cell + cellCount] = at;
    });
    return { bounds, cellCount, groups };
  };
  return {
    pack,
    * group(parts, known = []) {
      const kernels = unused.pop() ?? openOwnKernels()!;
      const run = prepare(grouping, kernels)!;
      const found = [...known];
      for (const [first, end] of parts) {
        for (let from = first; from < end; from += ROWS_PER_STEP) {
          found.push(...run(from, Math.min(end, from + ROWS_PER_STEP)).groups);
          yield;
        }
      }
      if (kernels.program?.groups !== undefined) found.push(splitGroups(kernels, kernels.program.groups!));
      const result = yield* mergeGroups(kernels, lists, found);
      if (unused.length < MAX_UNUSED) unused.push(kernels);
      return { lists: result, parts: [pack(result)] };
    },
    async groupLater(from, to, known = []) {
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

/** Instances that other counts can use again. Each of them has some megabytes. */
const unused: Kernels[] = [];
const MAX_UNUSED = 2;

/** Other threads can only read shared memory. */
function share(part: RowGroups): RowGroups {
  if (isShared(part.groups)) return part;
  const groups = new Uint8Array(new SharedArrayBuffer(part.groups.length));
  groups.set(part.groups);
  return { ...part, groups };
}

const countBytes = (parts: readonly RowGroups[]): number => parts.reduce((sum, { groups }) => sum + groups.length, 0);

/** The same as in the workers, see `rowKernelThreads.ts`. */
function* mergeGroups(kernels: Kernels, lists: readonly (readonly number[])[], parts: readonly RowGroups[]): RowWork<readonly GroupList[]> {
  const { base, exports, memory } = kernels;
  const merge = exports.merge_groups as (groups: number, count: number, spare: number, slots: number, bits: number) => number;
  const result: GroupList[] = [];
  kernels.program = undefined;
  for (const cells of lists) {
    const found = cells.flatMap((cell) => parts.map(({ bounds, cellCount, groups }) => groups.subarray(bounds[cell], bounds[cell + cellCount])));
    const length = found.reduce((sum, part) => sum + part.length, 0);
    const count = length / GROUP_BYTES;
    const bits = 33 - Math.clz32(count);
    if (!reserve(kernels, base + length * 2 + 4 * 2 ** bits)) throw new RangeError('There is not enough memory for the colors of all rows.');
    const own = new Uint8Array(memory.buffer);
    let at = base;
    for (const part of found) {
      own.set(part, at);
      at += part.length;
    }
    result.push(new Uint32Array(memory.buffer.slice(base, base + merge(base, count, at, at + length, bits) * GROUP_BYTES)));
    yield;
  }
  return result;
}
