import { createSharedArray, isShared, MIN_THREAD_ROWS, runOnWorkers } from './rowKernelThreads.js';
import { ROWS_PER_STEP, type RowWork } from './rowWork.js';
import { sortRowsInSteps } from './sortRows.js';
import { PREFIX_BYTES } from './sortSource.js';
import { CHUNK_ROWS, findPlaces, sortColumn } from './sortThreads.js';

/** The key of each row, one after the other. No byte of a key is zero. */
export interface TextKeys {
  readonly bytes: Uint8Array;
  /** Where the key of each row starts, and where the last one ends. */
  readonly starts: Uint32Array;
}

/** The places of rows among each other. */
export interface RowRanks {
  /** The rows from the first to the last. */
  readonly order: Uint32Array;
  /** By row, the same place for equal rows, which is the one of their first. NaN for rows without one. */
  readonly ranks: Float64Array;
}

/**
 * Sorts rows by their keys, which count byte by byte like words in a dictionary. Compares the first bytes of all rows, and then the next ones of
 * those that are still equal.
 */
export function* rankKeys(keys: TextKeys, rows: Uint32Array): RowWork<RowRanks> {
  const rowCount = keys.starts.length - 1;
  const values = createSharedArray(Float64Array, rowCount);
  if (rows.length >= MIN_THREAD_ROWS && isShared(keys.bytes) && isShared(keys.starts)) {
    const codes = createSharedArray(Uint32Array, rowCount);
    let isDone = true;
    let open: TiedRows = { hasLongGroups: true, rows };
    for (let level = 0; isDone && open.rows.length > 0; level += 1) {
      const tied: Uint32Array = open.rows;
      const chunkCount: number = Math.ceil(tied.length / CHUNK_ROWS);
      const step: Readonly<Record<string, unknown>> = { bytes: keys.bytes, chunkRows: CHUNK_ROWS, codes, count: tied.length, level, rows: tied, starts: keys.starts, values };
      if (!open.hasLongGroups) {
        // Each worker can sort some of the groups by all bytes that are left.
        const ranks = createSharedArray(Uint32Array, tied.length, rowCount);
        isDone = (yield* runOnWorkers({ ...step, phase: 'sortGroups', ranks }, chunkCount)) && (yield* runOnWorkers({ ...step, phase: 'assignRanks', ranks }, chunkCount));
        break;
      }
      const next: TiedRows | undefined = (yield* runOnWorkers({ ...step, phase: 'prefix' }, chunkCount)) ? yield* refine(codes, tied, values, false) : undefined;
      isDone = next !== undefined;
      open = next ?? open;
    }
    const ranked = isDone ? yield* finish(codes, rows) : undefined;
    if (ranked !== undefined) return ranked;
  }
  const order = rows.slice();
  yield* sortByKeys(keys, order, values);
  const ranks = new Float64Array(rowCount).fill(NaN);
  let place = 0;
  for (let index = 0; index < order.length; index += 1) {
    if (index % ROWS_PER_STEP === 0) yield;
    if (index === 0 || compareKeys(keys, order[index - 1]!, order[index]!) !== 0) place = index;
    ranks[order[index]!] = place;
  }
  return { order, ranks };
}

/** Lets a number for each row decide between rows with the same rank. */
export function* rankTies({ order, ranks }: RowRanks, details: Float64Array): RowWork<RowRanks> {
  if (order.length >= MIN_THREAD_ROWS && isShared(ranks) && isShared(details)) {
    const codes = createSharedArray(Uint32Array, ranks.length);
    codes.set(ranks);
    const ranked = (yield* refine(codes, order, details, true)) && (yield* finish(codes, order));
    if (ranked !== undefined) return ranked;
  }
  yield* sortTies(order, ranks, details);
  return { order, ranks };
}

function* finish(codes: Uint32Array, rows: Uint32Array): RowWork<RowRanks | undefined> {
  const order = yield* sortColumn(codes, { rows });
  if (order === undefined) return undefined;
  const ranks = createSharedArray(Float64Array, codes.length);
  if (rows.length < codes.length) ranks.fill(NaN);
  for (let start = 0; start < rows.length; start += ROWS_PER_STEP) {
    copyRanks(codes, rows, ranks, start, Math.min(rows.length, start + ROWS_PER_STEP));
    yield;
  }
  return { order: order ?? rows, ranks };
}

function copyRanks(codes: Uint32Array, rows: Uint32Array, ranks: Float64Array, from: number, to: number): void {
  for (let index = from; index < to; index += 1) ranks[rows[index]!] = codes[rows[index]!]!;
}

/** Rows that still share their code with others, next to each other. */
interface TiedRows {
  /** Whether a worker would need long for some of them. */
  readonly hasLongGroups: boolean;
  readonly rows: Uint32Array;
}

/**
 * Sorts rows with the same code by `values` on all cores, gives them new codes, and returns those that still share one. Undefined when the page has
 * to do it.
 */
function* refine(codes: Uint32Array, rows: Uint32Array, values: Float64Array, isLast: boolean): RowWork<TiedRows | undefined> {
  const byValue = yield* sortColumn(values, { rows });
  const byCode = byValue === undefined ? undefined : yield* sortColumn(codes, { rows: byValue ?? rows });
  // Few rows are left to this thread.
  const sorted = byCode === undefined ? yield* sortFew(codes, byValue ?? rows, values) : byCode ?? byValue ?? rows;
  const { length } = sorted;
  const run = (phase: string, step: Readonly<Record<string, unknown>>) =>
    runOnWorkers({ ...step, chunkRows: CHUNK_ROWS, count: length, phase }, Math.ceil(length / CHUNK_ROWS));
  const found = createSharedArray(Float64Array, Math.ceil(length / CHUNK_ROWS) * 2, codes.length);
  if (!(yield* run('findStarts', { codes, found, rows: sorted, values }))) return undefined;
  // Each chunk goes on with the group and the part that the one before ends with.
  let [group, part] = [0, 0];
  for (let at = 0; at < found.length; at += 2) {
    const [lastGroup, lastPart] = [found[at]!, found[at + 1]!];
    found[at] = group;
    found[at + 1] = part;
    if (lastGroup >= 0) group = lastGroup;
    if (lastPart >= 0) part = lastPart;
  }
  const ranks = createSharedArray(Uint32Array, length, codes.length);
  const step = { codes, found, isLast, ranks, rows: sorted, values };
  if (!(yield* run('rankParts', step)) || !(yield* run('assignRanks', step))) return undefined;
  const places = yield* findPlaces('countTied', step, length, codes.length);
  if (places === undefined) return undefined;
  const kept = createSharedArray(Uint32Array, places.count, codes.length);
  if (!(yield* runOnWorkers({ ...places, ...step, count: length, kept, phase: 'keepTied' }, places.chunkCount))) return undefined;
  let hasLongGroups = false;
  for (let end = CHUNK_ROWS; end <= length; end += CHUNK_ROWS) hasLongGroups ||= ranks[end - CHUNK_ROWS] === ranks[end - 1];
  return { hasLongGroups, rows: kept };
}

function* sortFew(codes: Uint32Array, rows: Uint32Array, values: Float64Array): RowWork<Uint32Array> {
  const sorted = createSharedArray(Uint32Array, rows.length, codes.length);
  sorted.set(rows);
  yield* sortRowsInSteps(sorted, values);
  yield* sortRowsInSteps(sorted, codes);
  return sorted;
}

function* sortByKeys(keys: TextKeys, order: Uint32Array, values: Float64Array): RowWork<void> {
  if (order.length <= FEW) return sortFewKeys(keys, order);
  /** Rows whose first `level` numbers are equal. Long texts can share thousands of them. */
  const open = [{ level: 0, rows: order }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { level, rows } = next;
    for (let start = 0; start < rows.length; start += ROWS_PER_STEP) {
      readPrefixes(keys, rows, level, values, start, Math.min(rows.length, start + ROWS_PER_STEP));
      yield;
    }
    yield* sortRowsInSteps(rows, values);
    for (let start = 0, end = 1; end <= rows.length; end += 1) {
      const value = values[rows[start]!]!;
      if (end < rows.length && values[rows[end]!] === value) continue;
      // Keys with a zero in their number have ended.
      if (end - start > 1 && value % 256 !== 0) {
        const tied = rows.subarray(start, end);
        if (tied.length > FEW) open.push({ level: level + 1, rows: tied });
        else sortFewKeys(keys, tied);
        yield;
      }
      start = end;
    }
  }
}

/** Compares the rows directly. */
function sortFewKeys(keys: TextKeys, rows: Uint32Array): void {
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index]!;
    let at = index;
    for (; at > 0 && compareKeys(keys, rows[at - 1]!, row) > 0; at -= 1) rows[at] = rows[at - 1]!;
    rows[at] = row;
  }
}

const FEW = 24;

function readPrefixes({ bytes, starts }: TextKeys, rows: Uint32Array, level: number, values: Float64Array, from: number, to: number): void {
  for (let index = from; index < to; index += 1) {
    const row = rows[index]!;
    const end = starts[row + 1]!;
    const first = starts[row]! + level * PREFIX_BYTES;
    let value = 0;
    for (let at = first; at < first + PREFIX_BYTES; at += 1) value = value * 256 + (at < end ? bytes[at]! : 0);
    values[row] = value;
  }
}

function compareKeys({ bytes, starts }: TextKeys, left: number, right: number): number {
  const [a, b] = [starts[left]!, starts[right]!];
  const [size, other] = [starts[left + 1]! - a, starts[right + 1]! - b];
  for (let at = 0; at < Math.min(size, other); at += 1) {
    const difference = bytes[a + at]! - bytes[b + at]!;
    if (difference !== 0) return difference;
  }
  return size - other;
}

function* sortTies(order: Uint32Array, ranks: Float64Array, details: Float64Array): RowWork<void> {
  for (let start = 0, end = 1; end <= order.length; end += 1) {
    if (end % ROWS_PER_STEP === 0) yield;
    const place = ranks[order[start]!]!;
    if (end < order.length && ranks[order[end]!] === place) continue;
    const rows = order.subarray(start, end);
    if (rows.some((row) => details[row] !== details[rows[0]!])) {
      yield* sortRowsInSteps(rows, details);
      for (let index = 1, first = 0; index < rows.length; index += 1) {
        if (details[rows[index]!] !== details[rows[index - 1]!]) first = index;
        ranks[rows[index]!] = place + first;
      }
    }
    start = end;
  }
}
