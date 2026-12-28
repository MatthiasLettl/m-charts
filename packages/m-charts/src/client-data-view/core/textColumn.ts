import { createSharedArray, MIN_THREAD_ROWS, runOnWorkers } from '../../plot-engine/core/rowKernelThreads.js';
import { prepareRowKernels } from '../../plot-engine/core/rowKernels.js';
import { runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { rowMaskLength, type RowMask } from './rowMask.js';
import type { ClientDataValue } from './types.js';

/** Texts that all threads can read: one after the other in UTF-8, as strings belong to the page alone. */
export interface TextColumn {
  readonly bytes: Uint8Array;
  /** Whether every character is a single byte. */
  readonly isAscii: boolean;
  /** Where the text of each row starts, and where the last one ends. */
  readonly starts: Uint32Array;
  /** Rows with a text. */
  readonly rows: RowMask;
}

export interface TextPredicate {
  readonly caseSensitive?: boolean;
  readonly op: 'contains' | 'endsWith' | 'eq' | 'ne' | 'startsWith';
  readonly value: string;
}

/** Texts that are joined before they are encoded, which is faster than one call for each. */
const JOINED = 1024;
/** Rows that a worker takes at once. */
const CHUNK_ROWS = 2 ** 15;
const MAX_BYTES = 2 ** 31;
/** Stands for characters that UTF-8 does not have. */
const REPLACEMENT = '\ufffd';

/** Null when a column has values of other kinds, halves of characters next to each other, or too many characters. */
export function* encodeTexts(values: ArrayLike<ClientDataValue>, isLowered = false): RowWork<TextColumn | null> {
  const { length } = values;
  const encoder = new TextEncoder();
  const rows = createSharedArray(Uint32Array, rowMaskLength(length), length);
  const starts = createSharedArray(Uint32Array, length + 1);
  let bytes = createSharedArray(Uint8Array, length * 16, length);
  let buffer = new Uint8Array(2 ** 16);
  let [end, isAscii] = [0, true];
  const texts: string[] = [];
  for (let start = 0; start < length; start += JOINED) {
    const count = Math.min(JOINED, length - start);
    if (!readTexts(values, start, count, isLowered, texts, rows)) return null;
    const joined = texts.join('');
    if (joined.length * 3 > buffer.length) buffer = new Uint8Array(joined.length * 3);
    const { written } = encoder.encodeInto(joined, buffer);
    if (end + written >= MAX_BYTES) return null;
    if (end + written > bytes.length) {
      const larger = createSharedArray(Uint8Array, Math.min(MAX_BYTES, Math.ceil(length / (start + count) * (end + written) * 1.1)), length);
      larger.set(bytes.subarray(0, end));
      bytes = larger;
    }
    bytes.set(buffer.subarray(0, written), end);
    const isSimple = written === joined.length;
    isAscii &&= isSimple;
    for (let index = 0; index < count; index += 1) {
      starts[start + index] = end;
      end += isSimple ? texts[index]!.length : countBytes(texts[index]!);
    }
    // Two halves of a character in different rows have become a whole one.
    if (end !== written + starts[start]!) return null;
    yield;
  }
  starts[length] = end;
  return { bytes, isAscii, rows, starts };
}

/** False for a value that is neither a text nor missing. */
function readTexts(
  values: ArrayLike<ClientDataValue>, start: number, count: number, isLowered: boolean, texts: string[], rows: RowMask,
): boolean {
  texts.length = count;
  for (let index = 0; index < count; index += 1) {
    const value = values[start + index];
    if (typeof value === 'string') {
      rows[(start + index) >>> 5]! |= 1 << (index & 31);
      texts[index] = isLowered ? value.toLowerCase() : value;
    } else if (value == null) texts[index] = '';
    else return false;
  }
  return true;
}

/** The bytes of a text in UTF-8. */
function countBytes(text: string): number {
  let count = text.length;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) continue;
    count += code < 0x800 ? 1 : 2;
    // Two codes that belong together have four bytes.
    if (code >= 0xd800 && code < 0xdc00 && index + 1 < text.length && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) index += 1;
  }
  return count;
}

/**
 * Marks the rows that pass, on all cores but the one of the page. Null while the texts are not ready for them, which the
 * first call prepares in quiet moments, and when only the page can tell.
 */
export function findTexts(columns: TextColumns, values: ArrayLike<ClientDataValue>, { caseSensitive, op, value }: TextPredicate): RowMask | null {
  let column = getTextColumn(columns.own, values, false);
  if (column === undefined) return null;
  let ignoresCase = caseSensitive === false;
  if (ignoresCase && !column.isAscii) {
    column = getTextColumn(columns.lowered, values, true);
    ignoresCase = false;
  }
  const text = caseSensitive === false ? value.toLowerCase() : value;
  const needle = new TextEncoder().encode(text);
  // Broken characters have lost their code.
  if (column === undefined || text.includes(REPLACEMENT) || new TextDecoder().decode(needle) !== text) return null;
  const { bytes, rows, starts } = column;
  const count = starts.length - 1;
  const mask = createSharedArray(Uint32Array, rows.length, count);
  const isDone = runNow(runOnWorkers({
    bytes, chunkRows: CHUNK_ROWS, count, ignoresCase, mask, needle, op, phase: 'findTexts', rows, starts,
  }, Math.ceil(count / CHUNK_ROWS)));
  return isDone ? mask : null;
}

type KnownTexts = WeakMap<object, TextColumn | 'pending' | 'useless'>;

/** The texts of columns that a filter has looked at before. */
export interface TextColumns {
  /** Texts with letters like "Ä", all of them in lower case. */
  readonly lowered: KnownTexts;
  readonly own: KnownTexts;
}

export const createTextColumns = (): TextColumns => ({ lowered: new WeakMap(), own: new WeakMap() });

function getTextColumn(columns: KnownTexts, values: ArrayLike<ClientDataValue>, isLowered: boolean): TextColumn | undefined {
  if (values.length < MIN_THREAD_ROWS || !globalThis.crossOriginIsolated || !Array.isArray(values)) return undefined;
  const known = columns.get(values);
  if (known === undefined) {
    columns.set(values, 'pending');
    void runInSlices(encodeTexts(values, isLowered), () => true, true).then(async (column) => {
      // Only they can use the texts, and the page searches row by row until then.
      if (column !== null) await prepareRowKernels([column.starts], Infinity);
      columns.set(values, column ?? 'useless');
      // Without memory for them, the page goes on searching.
    }).catch(() => { columns.set(values, 'useless'); });
  }
  return typeof known === 'object' ? known : undefined;
}
