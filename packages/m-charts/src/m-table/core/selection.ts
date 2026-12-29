import { countRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';

/** Selected rows, which can be most of a large table. Their list is only made for those who read it. */
export interface TableSelectedRows {
  readonly count: number;
  /** Set when every row is its own source index. */
  readonly mask: RowMask | null;
  readonly sourceIndices: Uint32Array;
  getFirst(count: number): Uint32Array;
}

export function createListedSelection(sourceIndices: Uint32Array): TableSelectedRows {
  return { count: sourceIndices.length, getFirst: (count) => sourceIndices.subarray(0, count), mask: null, sourceIndices };
}

export function createMaskedSelection(mask: RowMask, count = countRowMask(mask)): TableSelectedRows {
  let list: Uint32Array | undefined;
  return {
    count,
    getFirst(count) {
      if (list !== undefined) return list.subarray(0, count);
      // Each word that is not empty has at least one of them.
      let end = 0;
      for (let found = 0; end < mask.length && found < count; end += 1) if (mask[end] !== 0) found += 1;
      return rowMaskToIndices(mask.subarray(0, end)).subarray(0, count);
    },
    mask,
    get sourceIndices() { return list ??= rowMaskToIndices(mask); },
  };
}
