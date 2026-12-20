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
