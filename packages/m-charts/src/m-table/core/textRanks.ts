import { prepareRowKernels } from '../../plot-engine/core/rowKernels.js';
import { createSharedArray, MIN_THREAD_ROWS } from '../../plot-engine/core/rowKernelThreads.js';
import { rankKeys, rankTies, type RowRanks } from '../../plot-engine/core/sortTexts.js';
import { getCollation, MAX_DETAILS, writeDetails, writeLetters, type Collation } from './collation.js';
import { ROWS_PER_STEP, type RowWork } from './work.js';

/** With fewer texts, the collator alone is fast enough. */
const FEW_TEXTS = 500;
const SAMPLES = 1 << 14;
const RUN_LENGTH = 4096;

/** The place of each text in the order of a language, the same one for equal texts, or NaN for null. */
export function* rankTexts(read: (row: number) => string | null, rowCount: number, locale?: string): RowWork<Float64Array> {
  const { compare } = new Intl.Collator(locale, { numeric: true });
  const samples: string[] = [];
  for (let index = 0; index < Math.min(rowCount, SAMPLES); index += 1) {
    const text = read(Math.floor(index / Math.min(rowCount, SAMPLES) * rowCount));
    if (text !== null) samples.push(text);
  }
  const collation = rowCount <= FEW_TEXTS ? null : getCollation(locale, samples);
  const others: number[] = [];
  let ranked: RowRanks = { order: new Uint32Array(0), ranks: new Float64Array(rowCount).fill(NaN) };
  if (collation === null) {
    for (let row = 0; row < rowCount; row += 1) {
      if (read(row) !== null) others.push(row);
      if (row % ROWS_PER_STEP === 0) yield;
    }
  } else ranked = yield* rankWeighted(read, rowCount, collation, others);
  if (others.length > 0) yield* addOthers(ranked, others, (row) => read(row)!, compare);
  return ranked.ranks;
}

/** Bytes for keys, more when they get full. */
class KeyWriter {
  bytes: Uint8Array;
  end = 0;
  readonly starts: Uint32Array;
  readonly #rowCount: number;

  constructor(rowCount: number, byteLength: number) {
    this.#rowCount = rowCount;
    this.bytes = createSharedArray(Uint8Array, byteLength, rowCount);
    this.starts = createSharedArray(Uint32Array, rowCount + 1, rowCount);
  }

  reserve(length: number): void {
    if (this.end + length <= this.bytes.length) return;
    const bytes = createSharedArray(Uint8Array, Math.ceil(this.bytes.length * 1.5) + length, this.#rowCount);
    bytes.set(this.bytes.subarray(0, this.end));
    this.bytes = bytes;
  }
}

function* rankWeighted(read: (row: number) => string | null, rowCount: number, collation: Collation, others: number[]): RowWork<RowRanks> {
  const writer = new KeyWriter(rowCount, rowCount * 16);
  // Texts are often the only long column. Then nobody has started the workers yet.
  const threads = rowCount >= MIN_THREAD_ROWS ? prepareRowKernels([writer.starts]) : undefined;
  const rows = createSharedArray(Uint32Array, rowCount);
  const cases = createSharedArray(Float64Array, rowCount);
  /** Rows whose accents and cases need more than a number. */
  const detailed: number[] = [];
  const state: WeightState = { count: 0, detailed, hasCases: false, others };
  for (let start = 0; start < rowCount; start += ROWS_PER_STEP >> 2) {
    writeRows(read, collation, writer, rows, cases, state, start, Math.min(rowCount, start + (ROWS_PER_STEP >> 2)));
    yield;
  }
  yield threads;
  let ranked = yield* rankKeys(writer, rows.subarray(0, state.count));
  if (detailed.length > 0 && (yield* writeRanks(read, collation, ranked, detailed, cases))) state.hasCases = true;
  if (state.hasCases) ranked = yield* rankTies(ranked, cases);
  return ranked;
}

interface WeightState {
  /** Rows with weights. */
  count: number;
  readonly detailed: number[];
  hasCases: boolean;
  readonly others: number[];
}

function writeRows(
  read: (row: number) => string | null, collation: Collation, writer: KeyWriter, rows: Uint32Array, cases: Float64Array, state: WeightState, from: number, to: number,
): void {
  const { starts } = writer;
  for (let row = from; row < to; row += 1) {
    const text = read(row);
    if (text !== null) {
      writer.reserve(text.length * 2);
      const end = writeLetters(text, collation, writer.bytes, writer.end, cases, row);
      if (end < 0) state.others.push(row);
      else {
        writer.end = end;
        rows[state.count] = row;
        state.count += 1;
        if (Number.isNaN(cases[row])) state.detailed.push(row);
        else if (cases[row]! > 0) state.hasCases = true;
      }
    }
    starts[row + 1] = writer.end;
  }
}

/** Replaces the numbers of all rows with the same letters as one of `detailed` by their place among each other. False without such rows. */
function* writeRanks(
  read: (row: number) => string | null, collation: Collation, { order, ranks }: RowRanks, detailed: readonly number[], cases: Float64Array,
): RowWork<boolean> {
  const found: number[] = [];
  const seen = new Set<number>();
  for (const [index, row] of detailed.entries()) {
    if (index % ROWS_PER_STEP === 0) yield;
    const place = ranks[row]!;
    // The place of a row is the one of the first row that has the same letters.
    if (ranks[order[place + 1]!] !== place) {
      cases[row] = 0;
      continue;
    }
    if (seen.has(place)) continue;
    seen.add(place);
    for (let at = place; at < order.length && ranks[order[at]!] === place; at += 1) found.push(order[at]!);
  }
  if (found.length === 0) return false;
  const writer = new KeyWriter(found.length, found.length * 32);
  for (let index = 0; index < found.length; index += 1) {
    if (index % (ROWS_PER_STEP >> 2) === 0) yield;
    const text = read(found[index]!)!;
    writer.reserve(text.length * MAX_DETAILS + 1);
    writer.end = writeDetails(text, collation, writer.bytes, writer.end);
    writer.starts[index + 1] = writer.end;
  }
  const all = createSharedArray(Uint32Array, found.length);
  for (let index = 0; index < all.length; index += 1) all[index] = index;
  const { ranks: places } = yield* rankKeys(writer, all);
  for (let index = 0; index < found.length; index += 1) cases[found[index]!] = places[index]!;
  return true;
}

/** Puts texts without weights between the others. */
function* addOthers(
  { order, ranks }: RowRanks, others: readonly number[], read: (row: number) => string, compare: (left: string, right: string) => number,
): RowWork<void> {
  const sorted = yield* sortTexts(others.map(read), compare);
  /** Where the texts that are nowhere else go into the order. */
  const places: number[] = [];
  let low = 0;
  let last: number | undefined;
  for (const [index, at] of sorted.entries()) {
    if (index % (RUN_LENGTH >> 4) === 0) yield;
    const row = others[at]!;
    const text = read(row);
    if (last === undefined || compare(read(last), text) !== 0) {
      // The first text that does not come before this one is mostly near the last one.
      const isBefore = (place: number) => compare(read(order[place]!), text) < 0;
      let step = 1;
      for (; low + step <= order.length && isBefore(low + step - 1); step *= 2) low += step;
      for (let high = Math.min(order.length, low + step - 1); low < high;) {
        const middle = (low + high) >>> 1;
        if (isBefore(middle)) low = middle + 1;
        else high = middle;
      }
      const isKnown = low < order.length && compare(read(order[low]!), text) === 0;
      ranks[row] = low + places.length;
      if (!isKnown) places.push(low);
      last = row;
    } else ranks[row] = ranks[last]!;
  }
  // All that come after them move on.
  for (let count = 1; count <= places.length; count += 1) {
    const end = places[count] ?? order.length;
    for (let start = places[count - 1]!; start < end; start += ROWS_PER_STEP) {
      moveRanks(order, ranks, count, start, Math.min(end, start + ROWS_PER_STEP));
      if (end - start > ROWS_PER_STEP) yield;
    }
    if (count % RUN_LENGTH === 0) yield;
  }
}

function moveRanks(order: Uint32Array, ranks: Float64Array, count: number, from: number, to: number): void {
  for (let index = from; index < to; index += 1) ranks[order[index]!]! += count;
}

/** Merges short runs, so that a column with millions of different texts does not block the page. */
function* sortTexts(texts: readonly string[], compare: (left: string, right: string) => number): RowWork<Uint32Array> {
  const count = texts.length;
  let from = Uint32Array.from({ length: count }, (_, index) => index);
  for (let start = 0; start < count; start += RUN_LENGTH) {
    from.subarray(start, start + RUN_LENGTH).sort((left, right) => compare(texts[left]!, texts[right]!));
    yield;
  }
  let to = new Uint32Array(count);
  for (let size = RUN_LENGTH; size < count; size *= 2) {
    for (let start = 0; start < count; start += size * 2) {
      const middle = Math.min(count, start + size);
      const end = Math.min(count, start + size * 2);
      let left = start;
      let right = middle;
      for (let index = start; index < end; index += 1) {
        const takesLeft = left < middle && (right >= end || compare(texts[from[left]!]!, texts[from[right]!]!) <= 0);
        to[index] = from[takesLeft ? left++ : right++]!;
        if (index % RUN_LENGTH === 0) yield;
      }
    }
    [from, to] = [to, from];
  }
  return from;
}
