import type { TableColumnSource } from './columns.js';
import { sortRows, type TableSortKey } from './sort.js';
import { ROWS_PER_STEP, type RowWork } from './work.js';

/** Sorting all rows is as fast when the table has fewer known rows for each new one. */
export const isFasterToInsert = (addedCount: number, knownCount: number) => addedCount * 64 <= knownCount;
/** Rows that are copied at once, which takes about a millisecond. */
const COPIED_ROWS = 1 << 21;

/** Whether a few values of a column sort like all of them. Lists can mix numbers of different precision. */
export function canInsertRows({ axis, kind, values }: TableColumnSource): boolean {
  if (kind === 'categorical') return true;
  return ArrayBuffer.isView(values) && !(axis?.kind === 'datetime-ns' && axis.epochNsValues.length > 0);
}

/**
 * Sorts the rows from `knownCount` on into the order of the rows before them.
 * Only compares them with evenly spaced rows of that order, and then with the
 * rows between two of these. The result is the one of a new sort.
 */
export function* insertRows(
  keys: readonly TableSortKey[], known: Uint32Array | null, knownCount: number, rowCount: number, locale?: string,
): RowWork<Uint32Array | null> {
  const addedCount = rowCount - knownCount;
  if (!isFasterToInsert(addedCount, knownCount)) return yield* sortRows(keys, rowCount, locale);
  /** Sorts the new rows among the rows at some positions. Later numbers than these stand for the new rows. */
  function* sortAmong(positions: Uint32Array): RowWork<Uint32Array | null> {
    const rows = new Uint32Array(positions.length + addedCount);
    for (let index = 0; index < positions.length; index += 1) rows[index] = known === null ? positions[index]! : known[positions[index]!]!;
    for (let index = 0; index < addedCount; index += 1) rows[positions.length + index] = knownCount + index;
    return yield* sortRows(keys.map(({ isDescending, source }) => ({ isDescending, source: pickRows(source, rows) })), rows.length, locale);
  }

  // Most streams follow their time.
  if ((yield* sortAmong(Uint32Array.of(knownCount - 1))) === null) {
    if (known === null) return null;
    const order = reserve(rowCount);
    order.set(known);
    for (let row = knownCount; row < rowCount; row += 1) order[row] = row;
    return order;
  }

  const step = Math.floor(Math.sqrt(knownCount / addedCount));
  const spaced = Uint32Array.from({ length: Math.ceil(knownCount / step) }, (_, index) => index * step);
  const isTouched = new Uint8Array(spaced.length + 1);
  /** The first position at which each new row can be. */
  const lowest = new Uint32Array(addedCount);
  visit(yield* sortAmong(spaced), spaced.length, addedCount, (row, before) => {
    lowest[row] = before === 0 ? 0 : (before - 1) * step + 1;
    isTouched[before] = 1;
  });
  yield;
  const between = new Uint32Array(isTouched.reduce((sum, value) => sum + value, 0) * (step - 1));
  let length = 0;
  for (let gap = 1; gap < isTouched.length; gap += 1) {
    if (isTouched[gap] === 0) continue;
    for (let position = (gap - 1) * step + 1; position < Math.min(knownCount, gap * step); position += 1) between[length++] = position;
  }
  const positions = between.subarray(0, length);
  const sorted = yield* sortAmong(positions);

  const order = reserve(rowCount);
  let from = 0;
  let place = 0;
  function* copyKnown(to: number): RowWork<void> {
    while (from < to) {
      const end = Math.min(to, from + COPIED_ROWS);
      if (known !== null) order.set(known.subarray(from, end), place);
      else for (let row = from; row < end; row += 1) order[place + row - from] = row;
      place += end - from;
      if (Math.floor(from / COPIED_ROWS) !== Math.floor(end / COPIED_ROWS)) yield;
      from = end;
    }
  }
  const places = new Uint32Array(addedCount);
  const added = new Uint32Array(addedCount);
  let count = 0;
  visit(sorted, positions.length, addedCount, (row, before) => {
    places[count] = Math.max(lowest[row]!, before === 0 ? 0 : positions[before - 1]! + 1);
    added[count++] = knownCount + row;
  });
  yield;
  for (let index = 0; index < addedCount; index += 1) {
    if (places[index]! > from) yield* copyKnown(places[index]!);
    order[place++] = added[index]!;
  }
  yield* copyKnown(knownCount);
  return order;
}

/** Visits the new rows in their order, with the number of known rows before each. */
function visit(order: Uint32Array | null, knownCount: number, addedCount: number, onRow: (row: number, before: number) => void): void {
  let before = 0;
  for (let index = 0; index < knownCount + addedCount; index += 1) {
    const row = order === null ? index : order[index]!;
    if (row < knownCount) before += 1;
    else onRow(row - knownCount, before);
  }
}

/** An order of this length, with room for rows that a stream adds behind it. */
export function reserve(length: number): Uint32Array {
  return new Uint32Array(length + Math.max(ROWS_PER_STEP, length >>> 2)).subarray(0, length);
}

function pickRows(source: TableColumnSource, rows: Uint32Array): TableColumnSource {
  const { readNumber, values } = source;
  const picked = ArrayBuffer.isView(values) ? new (values.constructor as Uint32ArrayConstructor)(rows.length) : new Array<unknown>(rows.length);
  for (let index = 0; index < rows.length; index += 1) picked[index] = values[rows[index]!];
  return {
    ...source,
    length: rows.length,
    read: (row) => source.read(rows[row]!),
    readNumber: readNumber && ((row) => readNumber(rows[row]!)),
    values: picked as TableColumnSource['values'],
  };
}
