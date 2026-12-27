import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRowsInSteps } from '../../plot-engine/core/sortRows.js';

/** Membership only, independent of the order or density of external source IDs. */
export type SourceSelection = Pick<ReadonlySet<number>, 'has'>;

type SourceIds = Uint32Array | readonly number[];

/** One bit for every possible ID costs no more than two numbers per selected one. */
const MAX_BITS_PER_ID = 64;

const empty: SourceSelection = { has: () => false };

export function createSourceSelection(ids: SourceIds | undefined, rowCount: number): SourceSelection {
  return runNow(createSourceSelectionInSteps(ids, rowCount));
}

/** The same with pauses in between. */
export function* createSourceSelectionInSteps(ids: SourceIds | undefined, rowCount: number): RowWork<SourceSelection> {
  if (!ids?.length) return empty;
  if (ids.length <= 4096) return new Set(ids);

  // A Set of millions of boxed numbers is expensive and can exceed the JS
  // engine's maximum collection size. IDs close to each other need just one bit.
  const limit = Math.max(rowCount, ids.length * MAX_BITS_PER_ID);
  let size = 0;
  let farCount = 0;
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index]!;
    // Non-integer filters still need exact numeric comparison.
    if (!isUint32(id)) return new Set(ids);
    if (id >= limit) farCount += 1;
    else if (id >= size) size = id + 1;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  const bits = new Uint32Array(Math.ceil(size / 32));
  const farPlaces = new Uint32Array(farCount);
  for (let index = 0, next = 0; index < ids.length; index += 1) {
    const id = ids[index]!;
    if (id < limit) bits[id >>> 5]! |= 1 << (id & 31);
    else farPlaces[next++] = index;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  yield* sortRowsInSteps(farPlaces, ids);
  // The IDs take the room of their places.
  const far = farPlaces;
  for (let index = 0; index < farCount; index += 1) {
    far[index] = ids[far[index]!]!;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  return {
    has(id) {
      if (!isUint32(id)) return false;
      if (id < size) return (bits[id >>> 5]! & (1 << (id & 31))) !== 0;
      let lo = 0;
      let hi = far.length;
      while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (far[mid]! < id) lo = mid + 1;
        else hi = mid;
      }
      return far[lo] === id;
    },
  };
}

function isUint32(value: number): boolean {
  return (value >>> 0) === value;
}
