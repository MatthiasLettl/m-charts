/** Membership only, independent of the order or density of external source IDs. */
export type SourceSelection = Pick<ReadonlySet<number>, 'has'>;

const empty: SourceSelection = { has: () => false };

export function createSourceSelection(ids: Uint32Array | readonly number[] | undefined, rowCount: number): SourceSelection {
  if (!ids?.length) return empty;
  // Non-integer filters still need exact numeric comparison.
  if (ids.length <= 4096 || (!(ids instanceof Uint32Array) && !ids.every(isUint32))) {
    return new Set(ids);
  }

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
      if (!isUint32(id)) return false;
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

function isUint32(value: number): boolean {
  return (value >>> 0) === value;
}
