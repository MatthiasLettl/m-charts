import type { KernelNumbers } from './rowKernelProgram.js';
import { createSharedArray, isShared, MIN_THREAD_ROWS, runOnWorkers, toShared } from './rowKernelThreads.js';
import type { RowWork } from './rowWork.js';
import { DIGIT_BITS, DIGITS, MEASURED } from './sortSource.js';

/** Rows that a worker takes at once. */
export const CHUNK_ROWS = 2 ** 17;

/** A number for each row. */
export type SortNumbers = BigInt64Array | BigUint64Array | KernelNumbers;

export interface SortOptions {
  readonly isDescending?: boolean;
  /** The rows to sort, or all of them in their own order. Stays as it is. */
  readonly rows?: Uint32Array | null;
}

/** From here on, workers sort some of the rows faster than one thread. */
export const MIN_SORT_ROWS = 2 ** 18;

/**
 * Sorts rows by a number on all cores but the one of the page. Rows with equal numbers keep their order, and rows without
 * a number come last. Every number gets a key of 32 bits with the same order. The workers sort the keys digit by digit:
 * each of them counts the digits of its chunks, which tells where its rows go (Satish, Harris, Garland, "Designing
 * Efficient Sorting Algorithms for Manycore GPUs", IPDPS 2009, https://doi.org/10.1109/IPDPS.2009.5161005).
 *
 * Returns undefined when this page has no workers or a worker died, and null for rows that are in order already.
 */
export function* sortColumn(values: SortNumbers, options: SortOptions = {}): RowWork<Uint32Array | null | undefined> {
  const { rows = null } = options;
  if (values.length < MIN_THREAD_ROWS || !isShared(values) || rows !== null && (rows.length < MIN_SORT_ROWS || !isShared(rows))) return undefined;
  if (!(values instanceof BigInt64Array || values instanceof BigUint64Array)) return yield* sortNumbers(values, options);
  // Their distances from one of them have the same order. Beyond 2 ** 53, some of the distances are rounded to the same number.
  const distances = createSharedArray(Float64Array, values.length);
  return (yield* spread(values, distances, rows)) ? yield* sortNumbers(distances, options, values) : undefined;
}

/** What a value is for a number of a column: `number * scale + offset`. */
export interface NumberScaling {
  readonly offset: number;
  readonly scale: number;
}

/** Calculates the values of some rows, or of all. Undefined like `sortColumn`. */
export function* scaleOnWorkers(numbers: KernelNumbers, { offset, scale }: NumberScaling, rows: Uint32Array | null): RowWork<Float64Array | undefined> {
  if (numbers.length < MIN_THREAD_ROWS || !isShared(numbers) || rows !== null && !isShared(rows)) return undefined;
  const count = rows?.length ?? numbers.length;
  const values = createSharedArray(Float64Array, numbers.length);
  return (yield* runOnWorkers({ chunkRows: CHUNK_ROWS, count, numbers, offset, phase: 'scale', rows, scale, values }, Math.ceil(count / CHUNK_ROWS))) ? values : undefined;
}

/** Writes how far whole numbers are from the first one of these rows. All of them are exact when they have a range of less than 2 ** 53. */
function spread(exact: BigInt64Array | BigUint64Array, values: KernelNumbers, rows: Uint32Array | null): RowWork<boolean> {
  const { buffer, byteOffset } = exact;
  const words = exact.length * 2;
  const high = exact instanceof BigInt64Array ? new Int32Array(buffer, byteOffset, words) : new Uint32Array(buffer, byteOffset, words);
  const low = new Uint32Array(buffer, byteOffset, words);
  const origin = rows?.[0] ?? 0;
  const count = rows?.length ?? exact.length;
  return runOnWorkers({
    chunkRows: CHUNK_ROWS, count, high, low, originHigh: high[origin * 2 + 1], originLow: low[origin * 2], phase: 'spread', rows, values,
  }, Math.ceil(count / CHUNK_ROWS));
}

function* sortNumbers(
  values: KernelNumbers, options: SortOptions, exact: BigInt64Array | BigUint64Array | null = null,
): RowWork<Uint32Array | null | undefined> {
  const { isDescending = false, rows = null } = options;
  const count = rows?.length ?? values.length;
  const chunkCount = Math.ceil(count / CHUNK_ROWS);
  const measured = createSharedArray(Float64Array, chunkCount * MEASURED, values.length);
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

  // Whole numbers are their own keys, from the smallest one on. For others, the first and the last key are for infinite and missing ones.
  const range = max - min;
  const isWhole = range < 2 ** 32 && (exact !== null || !(values instanceof Float32Array || values instanceof Float64Array) && finiteCount === count);
  const passes = isWhole ? Math.max(1, Math.ceil(Math.log2(range + 1) / DIGIT_BITS)) : 3;
  const last = isWhole ? range : 2 ** 32 - 1;
  // Keeps the distance between the largest and between the smallest numbers there are within the range of a number.
  const unit = range === Infinity ? 0.25 : range > 0 && range < 1e-290 ? 2 ** 300 : 1;
  const scale = max > min ? (last - 4) / (max * unit - min * unit) : 1;
  const places = createSharedArray(Uint32Array, chunkCount * DIGITS, values.length);
  let keys = takeArray(count, values.length);
  if (!(yield* runOnWorkers({ ...column, isWhole, keys, last, low: min * unit, places, phase: 'keys', scale, unit }, chunkCount))) return undefined;
  let spareKeys: Uint32Array | null = null;
  let order!: Uint32Array;
  let spareOrder: Uint32Array | null = null;
  const finish = () => {
    keepArrays([keys, spareKeys, spareOrder]);
    return order;
  };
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
    // After the last pass, only equal keys of other numbers need another look.
    const nextKeys: Uint32Array | null = isWhole && pass === passes - 1 ? null : spareKeys ?? takeArray(count, values.length);
    const nextOrder: Uint32Array = spareOrder ?? takeArray(count, values.length);
    if (!(yield* runOnWorkers({
      chunkRows: CHUNK_ROWS, count, keys, nextKeys, nextOrder, order: pass === 0 ? rows : order, phase: 'move', places, shift,
    }, chunkCount))) return undefined;
    [spareOrder, order] = [pass === 0 ? null : order, nextOrder];
    if (nextKeys !== null) [spareKeys, keys] = [keys, nextKeys];
    yield;
  }
  if (isWhole) return finish();

  // Numbers that share a key are next to each other now. The workers sort the short runs of them, and list the others.
  const runs = createSharedArray(Uint32Array, 1 + 2 * Math.ceil(count / MIN_RUN), values.length);
  if (!(yield* runOnWorkers({ ...column, exact, keys, last, minRun: MIN_RUN, order, phase: 'ties', runs }, chunkCount))) return undefined;
  const [runCount] = runs as unknown as [number];
  if (runCount === 0) return finish();
  const chunkRows = Math.ceil(runCount / 256);
  if (!(yield* runOnWorkers({
    chunkRows, count: runCount, exact, isDescending, maxRun: CHUNK_ROWS, order, phase: 'sortRuns', runs, values,
  }, Math.ceil(runCount / chunkRows)))) return undefined;
  for (let run = 0; run < runCount; run += 1) {
    const some = order.subarray(runs[1 + run * 2], runs[2 + run * 2]);
    if (some.length <= CHUNK_ROWS) continue;
    // Numbers that were rounded to the same one are apart when they are close to the origin.
    if (exact !== null && !(yield* spread(exact, values, some))) return undefined;
    const sorted = yield* sortNumbers(values, { isDescending, rows: some }, exact);
    if (sorted === undefined) return undefined;
    if (sorted !== null) some.set(sorted);
  }
  return finish();
}

/** Arrays of the last sorts and orders. Browsers give shared memory back late, so the next one of about as many rows uses it again. */
let kept: WeakRef<SharedArrayBuffer>[] = [];
const MAX_KEPT = 4;

/** For numbers that workers write, which can still have others. */
export function takeArray(length: number, rowCount: number): Uint32Array {
  const bytes = length * 4;
  for (const own of kept) {
    const buffer = own.deref();
    if (buffer === undefined || buffer.byteLength < bytes || buffer.byteLength > bytes * 2) continue;
    kept = kept.filter((other) => other !== own);
    return new Uint32Array(buffer, 0, length);
  }
  return createSharedArray(Uint32Array, length, rowCount);
}

/** Nobody may use them afterwards. */
export function keepArrays(arrays: readonly (Uint32Array | null)[]): void {
  const own = arrays.flatMap((array) => array === null ? [] : [new WeakRef(array.buffer as unknown as SharedArrayBuffer)]);
  kept = [...own, ...kept].slice(0, MAX_KEPT);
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

/**
 * Where the rows with one code end and those with another one start, in any order, on all cores but the one of the page. Null for more than
 * `maxCount` runs, or when the values within one of them do not ascend or are not finite. Undefined like `sortColumn`.
 */
export function* findRunsOnWorkers(codes: KernelNumbers, values: KernelNumbers, maxCount: number): RowWork<Uint32Array | null | undefined> {
  if (codes.length < MIN_THREAD_ROWS || !isShared(codes) || !isShared(values)) return undefined;
  const starts = createSharedArray(Uint32Array, maxCount + 1, codes.length);
  const isDone = yield* runOnWorkers({ chunkRows: CHUNK_ROWS, codes, count: codes.length, phase: 'findRuns', starts, values }, Math.ceil(codes.length / CHUNK_ROWS));
  return !isDone ? undefined : starts[0]! > maxCount ? null : starts.subarray(1, starts[0]! + 1);
}

/** Copies the values of some rows, one after the other, on all cores but the one of the page. False when nothing is copied. */
export function* gatherOnWorkers(values: KernelNumbers, rows: Uint32Array, sorted: KernelNumbers): RowWork<boolean> {
  if (rows.length < MIN_THREAD_ROWS || ![rows, sorted, values].every(isShared)) return false;
  return yield* runOnWorkers({ chunkRows: CHUNK_ROWS, count: rows.length, phase: 'gather', rows, sorted, values }, Math.ceil(rows.length / CHUNK_ROWS));
}

/** Lets each chunk count something, and adds up what comes before it. */
export function* findPlaces(phase: string, step: Readonly<Record<string, unknown>>, rowCount: number, jobRows = rowCount) {
  const chunkCount = Math.ceil(rowCount / CHUNK_ROWS);
  const places = createSharedArray(Uint32Array, chunkCount, jobRows);
  if (!(yield* runOnWorkers({ ...step, chunkRows: CHUNK_ROWS, count: rowCount, phase, places }, chunkCount))) return undefined;
  let count = 0;
  for (let chunk = 0; chunk < chunkCount; chunk += 1) {
    const size = places[chunk]!;
    places[chunk] = count;
    count += size;
  }
  return { chunkCount, chunkRows: CHUNK_ROWS, count, places };
}
