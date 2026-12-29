import { forgetRowNumbers } from '../../plot-engine/core/rowNumbers.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import type { XyColumns } from './types.js';

type RowLookup = (id: number) => number;

/** IDs up to so many times the number of rows get a place of their own. */
const MAX_PLACES_PER_ROW = 4;

// Most interactions already have the displayed row or need only a few
// markers. Avoid materializing a Map entry for every row of a large plot.
const lookups = new WeakMap<Uint32Array, Map<number, number> | RowLookup>();

export function invalidateRows(source: Uint32Array): void {
  lookups.delete(source);
  forgetRowNumbers(source);
}

export function findRow(source: Uint32Array, id: number): number {
  if (source[id] === id) return id;
  let lookup = lookups.get(source);
  if (!lookup) {
    lookup = new Map<number, number>();
    lookups.set(source, lookup);
  }
  if (lookup instanceof Map) {
    const cached = lookup.get(id);
    if (cached !== undefined) return cached;
    if (lookup.size < 16) {
      const row = source.indexOf(id);
      lookup.set(id, row);
      return row;
    }
    lookup = createRowLookup(source);
    lookups.set(source, lookup);
  }
  return lookup(id);
}

/** Batch exports need repeated reverse lookups. Like `indexOf`, it finds the first row of an ID. */
function createRowLookup(source: Uint32Array): RowLookup {
  const { length } = source;
  let max = 0;
  for (let row = 0; row < length; row += 1) if (source[row]! > max) max = source[row]!;
  if (max < length * MAX_PLACES_PER_ROW) {
    // Zero for an ID without a row.
    const places = new Uint32Array(max + 1);
    for (let row = length - 1; row >= 0; row -= 1) places[source[row]!] = row + 1;
    return (id) => (places[id] ?? 0) - 1;
  }
  // Keep storage proportional to the displayed row count, independent of the largest source ID.
  const rows = new Uint32Array(length);
  for (let row = 0; row < length; row += 1) rows[row] = row;
  sortRows(rows, source);
  return (id) => {
    let low = 0;
    let high = length;
    while (low < high) {
      const mid = low + Math.floor((high - low) / 2);
      if (source[rows[mid]!]! < id) low = mid + 1;
      else high = mid;
    }
    const row = rows[low];
    return row !== undefined && source[row] === id ? row : -1;
  };
}

// Prefer IDs in source order. Sparse external indices may only have a
// corresponding ID at the displayed row.
export function resolveRowId(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'>,
  sourceIndex: number,
): string | undefined {
  return columns.ids[sourceIndex] ?? (columns.sourceIndex
    ? columns.ids[findRow(columns.sourceIndex, sourceIndex)]
    : undefined);
}

export function normalizeHoverSourceIndex(
  id: number | null | undefined,
  columns: Pick<XyColumns, 'sourceIndex' | 'x'>,
): number | null {
  if (id == null) return null;
  const normalized = Math.floor(id);
  const limit = columns.sourceIndex ? 0x1_0000_0000 : columns.x.length;
  return Number.isSafeInteger(normalized) && normalized >= 0 && normalized < limit ? normalized : null;
}
