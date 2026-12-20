import type { FastScatterPointColumns } from './types.js';

/** Membership only, independent of the order or density of external source IDs. */
export type SourceSelection = Pick<ReadonlySet<number>, 'has'>;

const empty: SourceSelection = { has: () => false };

export function createSourceSelection(ids: Uint32Array | undefined, rowCount: number): SourceSelection {
  if (!ids?.length) return empty;
  if (ids.length <= 4096) return new Set(ids);

  // A Set of millions of boxed numbers is expensive and can exceed the JS
  // engine's maximum collection size. Dense IDs need just one bit per row.
  const bits = new Uint32Array(Math.ceil(rowCount / 32));
  let outside = 0;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    if (id >= rowCount) outside++;
    else bits[id >>> 5] |= 1 << (id & 31);
  }
  const sparse = new Uint32Array(outside);
  if (outside) {
    for (let i = 0, j = 0; i < ids.length; i++) {
      const id = ids[i]!;
      if (id >= rowCount) sparse[j++] = id;
    }
    sparse.sort();
  }
  return {
    has(id) {
      if (id < rowCount) return (bits[id >>> 5]! & (1 << (id & 31))) !== 0;
      let lo = 0;
      let hi = sparse.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sparse[mid]! < id) lo = mid + 1;
        else hi = mid;
      }
      return sparse[lo] === id;
    },
  };
}

// Most interactions already have the displayed row or need only a few
// markers. Avoid materializing a Map entry for every row of a large plot.
const lookups = new WeakMap<Uint32Array, Map<number, number> | Uint32Array>();

export function findScatterRow(source: Uint32Array, id: number): number {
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
    const mid = (low + high) >>> 1;
    if (source[index[mid]!]! < id) low = mid + 1;
    else high = mid;
  }
  const row = index[low];
  return row !== undefined && source[row] === id ? row : -1;
}

export function normalizeHoverSourceIndex(
  id: number | null | undefined,
  columns: Pick<FastScatterPointColumns, 'sourceIndex' | 'x'>,
): number | null {
  if (id == null) return null;
  const normalized = Math.floor(id);
  const limit = columns.sourceIndex ? 0x1_0000_0000 : columns.x.length;
  return Number.isSafeInteger(normalized) && normalized >= 0 && normalized < limit ? normalized : null;
}
