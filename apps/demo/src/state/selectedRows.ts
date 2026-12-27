import { rowMaskToIndices, type RowMask } from '@matthiaslettl/m-charts';

export const NO_ROWS = new Uint32Array();

export function listRows(mask: RowMask | null): Uint32Array {
  return mask === null ? NO_ROWS : rowMaskToIndices(mask);
}

/** A list of all rows would take as long as it is. */
export function getFirstRows(mask: RowMask, limit: number): Uint32Array {
  const rows: number[] = [];
  for (let index = 0; index < mask.length && rows.length < limit; index += 1) {
    for (let word = mask[index]!; word !== 0 && rows.length < limit; word &= word - 1) rows.push(index * 32 + 31 - Math.clz32(word & -word));
  }
  return Uint32Array.from(rows);
}

/** The rows of `before` that are selected, or the ones that are not. */
export function narrowRows(before: RowMask | null, selected: RowMask, rowCount: number, isInside: boolean): RowMask {
  const mask = new Uint32Array(selected.length);
  for (let index = 0; index < mask.length; index += 1) {
    mask[index] = (isInside ? selected[index]! : ~selected[index]!) & (before === null ? -1 : before[index]!);
  }
  if (rowCount % 32 !== 0) mask[mask.length - 1]! &= (1 << rowCount % 32) - 1;
  return mask;
}

/** A few milliseconds of work, and whole words of a mask. */
const SLICE_ROWS = 1 << 21;

/** Runs `step` over all rows without stopping the page. A few million of them are done at once. False when `isCurrent` ended it. */
export async function goThroughRows(rowCount: number, isCurrent: () => boolean, step: (start: number, end: number) => void): Promise<boolean> {
  for (let start = 0; start < rowCount; start += SLICE_ROWS) {
    if (start > 0) await new Promise((resolve) => { setTimeout(resolve); });
    if (!isCurrent()) return false;
    step(start, Math.min(rowCount, start + SLICE_ROWS));
  }
  return isCurrent();
}
