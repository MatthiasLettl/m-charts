import type { KernelNumbers } from './rowKernelProgram.js';
import { createSharedArray, isShared, MIN_THREAD_ROWS, runOnWorkers, toShared } from './rowKernelThreads.js';
import type { RowWork } from './rowWork.js';
import { DIGIT_BITS, DIGITS, MEASURED } from './sortSource.js';

/** Rows that a worker takes at once. */
const CHUNK_ROWS = 2 ** 17;

/** A number for each row. */
export type SortNumbers = BigInt64Array | BigUint64Array | KernelNumbers;

export interface SortOptions {
  readonly isDescending?: boolean;
  /** The rows to sort, or all of them in their own order. Stays as it is. */
  readonly rows?: Uint32Array | null;
  /** Sorts rows with nearly equal numbers in place, fewer than are worth the workers. */
  sortFew(rows: Uint32Array): RowWork<unknown>;
}

/**
 * Sorts rows by a number on all cores but the one of the page. Rows with equal numbers keep their order, and rows without
 * a number come last. Every number gets a key of 32 bits with the same order. The workers sort the keys digit by digit:
 * each of them counts the digits of its chunks, which tells where its rows go (Satish, Harris, Garland, "Designing
 * Efficient Sorting Algorithms for Manycore GPUs", IPDPS 2009, https://doi.org/10.1109/IPDPS.2009.5161005).
 *
 * Returns undefined when this page has no workers or a worker died, and null for rows that are in order already.
 */
export function* sortOnWorkers(values: SortNumbers, options: SortOptions): RowWork<Uint32Array | null | undefined> {
  if ((options.rows ?? values).length < MIN_THREAD_ROWS || !isShared(values)) return undefined;
  if (!(values instanceof BigInt64Array || values instanceof BigUint64Array)) return yield* sortNumbers(values, options);
  // Their distances from one of them have the same order. Beyond 2 ** 53, some of the distances are rounded to the same number.
  const { buffer, byteOffset, length } = values;
  const words = values instanceof BigInt64Array ? new Int32Array(buffer, byteOffset, length * 2) : new Uint32Array(buffer, byteOffset, length * 2);
  const distances = createSharedArray(Float64Array, length);
  const low = new Uint32Array(buffer, byteOffset, length * 2);
  const isSpread = yield* runOnWorkers({
    chunkRows: CHUNK_ROWS, count: length, high: words, low, originHigh: words[1], originLow: low[0], phase: 'spread', values: distances,
  }, Math.ceil(length / CHUNK_ROWS));
  return isSpread ? yield* sortNumbers(distances, options, values) : undefined;
}

function* sortNumbers(
  values: KernelNumbers, options: SortOptions, exact: BigInt64Array | BigUint64Array | null = null,
): RowWork<Uint32Array | null | undefined> {
  const { isDescending = false, rows = null, sortFew } = options;
  const count = rows?.length ?? values.length;
  if (count < MIN_THREAD_ROWS || rows !== null && !isShared(rows)) return undefined;
  const chunkCount = Math.ceil(count / CHUNK_ROWS);
  const measured = createSharedArray(Float64Array, chunkCount * MEASURED, count);
  const column = { chunkRows: CHUNK_ROWS, count, isDescending, rows, values };
  if (!(yield* runOnWorkers({ ...column, exact, measured, phase: 'measure' }, chunkCount))) return undefined;
  let [finiteCount, max, min, isSorted] = [0, -Infinity, Infinity, true];
  for (let at = 0; at < measured.length; at += MEASURED) {
    min = Math.min(min, measured[at]!);
    max = Math.max(max, measured[at + 1]!);
    finiteCount += measured[at + 2]!;
    isSorted &&= measured[at + 3] === 1;
  }
  if (isSorted) return null;

  // The first and the last keys are for infinite and missing numbers.
  const isWhole = exact !== null ? Math.max(max, -min) <= 2 ** 53 : !(values instanceof Float32Array || values instanceof Float64Array) && finiteCount === count;
  const isExact = isWhole && max - min <= 2 ** 32 - 5;
  const isFull = isWhole && !isExact && max - min < 2 ** 32;
  const passes = isExact ? Math.max(1, Math.ceil(Math.log2(max - min + 5) / DIGIT_BITS)) : 3;
  const last = 2 ** Math.min(32, passes * DIGIT_BITS) - 1;
  // Keeps the distance between the largest and between the smallest numbers there are within the range of a number.
  const unit = max - min === Infinity ? 0.25 : max - min < 1e-290 ? 2 ** 300 : 1;
  const scale = isExact || !(max > min) ? 1 : (last - 4) / (max * unit - min * unit);
  let [keys, nextKeys, order, nextOrder] = Array.from({ length: 4 }, () => createSharedArray(Uint32Array, count)) as [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
  const places = createSharedArray(Uint32Array, chunkCount * DIGITS, count);
  if (!(yield* runOnWorkers({ ...column, isFull, keys, last, low: min * unit, places, phase: 'keys', scale, unit }, chunkCount))) return undefined;
  for (let pass = 0; pass < passes; pass += 1) {
    const shift = pass * DIGIT_BITS;
    if (pass > 0 && !(yield* runOnWorkers({ chunkRows: CHUNK_ROWS, count, keys, phase: 'count', places, shift }, chunkCount))) return undefined;
    // Rows with a smaller digit come first, and those of earlier chunks within a digit.
    let place = 0;
    let isSame = false;
    for (let digit = 0; digit < DIGITS; digit += 1) {
      const first = place;
      for (let at = digit; at < places.length; at += DIGITS) {
        const size = places[at]!;
        places[at] = place;
        place += size;
      }
      isSame ||= place - first === count;
    }
    if (isSame && pass > 0) continue;
    if (!(yield* runOnWorkers({
      chunkRows: CHUNK_ROWS, count, keys, nextKeys, nextOrder, order: pass === 0 ? rows : order, phase: 'move', places, shift,
    }, chunkCount))) return undefined;
    [keys, nextKeys, order, nextOrder] = [nextKeys, keys, nextOrder, order];
    yield;
  }
  if (isExact || isFull) return order;

  // Numbers that share a key are next to each other now. Workers sort the short runs of them, and list the others.
  const runs = createSharedArray(Uint32Array, 1 + 2 * Math.ceil(count / MIN_RUN), count);
  if (!(yield* runOnWorkers({ ...column, exact, keys, last, minRun: MIN_RUN, order, phase: 'ties', runs }, chunkCount))) return undefined;
  for (let run = 0; run < runs[0]!; run += 1) {
    const some = order.subarray(runs[1 + run * 2], runs[2 + run * 2]);
    const sorted = yield* sortNumbers(values, { ...options, rows: some }, exact);
    if (sorted === undefined) yield* sortFew(some);
    else if (sorted !== null) some.set(sorted);
  }
  return order;
}

/** Longer runs are not sorted by insertion. */
const MIN_RUN = 49;

/** Leaves out the rows that are not in a mask, on all cores but the one of the page. Undefined like `sortOnWorkers`. */
export function* keepOnWorkers(rows: Uint32Array, mask: Uint32Array): RowWork<Uint32Array | undefined> {
  if (rows.length < MIN_THREAD_ROWS || !isShared(rows)) return undefined;
  const step = { mask: toShared(mask), rows };
  const places = yield* findPlaces('countKept', step, rows.length);
  if (places === undefined) return undefined;
  const kept = createSharedArray(Uint32Array, places.count, rows.length);
  return (yield* runOnWorkers({ ...places, ...step, count: rows.length, kept, phase: 'keep' }, places.chunkCount)) ? kept : undefined;
}

/**
 * Gives sorted rows with the same keys the same number, on all cores but the one of the page. The numbers follow the
 * order of the rows. Undefined like `sortOnWorkers`.
 */
export function* numberOnWorkers(
  rows: Uint32Array, keys: readonly SortNumbers[],
): RowWork<{ readonly codes: Uint32Array; readonly count: number } | undefined> {
  if (rows.length < MIN_THREAD_ROWS || !isShared(rows) || !keys.every(isShared)) return undefined;
  const places = yield* findPlaces('countParts', { keys, rows }, rows.length);
  if (places === undefined) return undefined;
  const codes = createSharedArray(Uint32Array, rows.length);
  const isDone = yield* runOnWorkers({ ...places, codes, count: rows.length, keys, phase: 'numberParts', rows }, places.chunkCount);
  return isDone ? { codes, count: places.count + 1 } : undefined;
}

/** Lets each chunk count something, and adds up what comes before it. */
function* findPlaces(phase: string, step: Readonly<Record<string, unknown>>, rowCount: number) {
  const chunkCount = Math.ceil(rowCount / CHUNK_ROWS);
  const places = createSharedArray(Uint32Array, chunkCount, rowCount);
  if (!(yield* runOnWorkers({ ...step, chunkRows: CHUNK_ROWS, count: rowCount, phase, places }, chunkCount))) return undefined;
  let count = 0;
  for (let chunk = 0; chunk < chunkCount; chunk += 1) {
    const size = places[chunk]!;
    places[chunk] = count;
    count += size;
  }
  return { chunkCount, chunkRows: CHUNK_ROWS, count, places };
}
