import { forgetRowNumbers } from '../../plot-engine/core/rowNumbers.js';
import type { XyColumns } from './types.js';

// Most interactions already have the displayed row or need only a few
// markers. Avoid materializing a Map entry for every row of a large plot.
const lookups = new WeakMap<Uint32Array, Map<number, number> | Uint32Array>();

export function invalidateRows(source: Uint32Array): void {
  lookups.delete(source);
  forgetRowNumbers(source);
}

export function findRow(source: Uint32Array, id: number): number {
  if (source[id] === id) return id;
  let index = lookups.get(source);
  if (!index) {
    index = new Map<number, number>();
    lookups.set(source, index);
  }
  if (index instanceof Map) {
    const cached = index.get(id);
    if (cached !== undefined) return cached;
    if (index.size < 16) {
      const row = source.indexOf(id);
      index.set(id, row);
      return row;
    }
    // Batch exports need repeated reverse lookups. Keep storage proportional
    // to the displayed row count, independent of the largest source ID.
    index = new Uint32Array(source.length);
    for (let i = 0; i < source.length; i++) index[i] = i;
    index.sort((a, b) => source[a]! - source[b]!);
    lookups.set(source, index);
  }
  let low = 0;
  let high = index.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (source[index[mid]!]! < id) low = mid + 1;
    else high = mid;
  }
  const row = index[low];
  return row !== undefined && source[row] === id ? row : -1;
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
