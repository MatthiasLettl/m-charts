import { createAllTest, findRows, withKernel, type BlockTest } from './columnScan.js';
import type { RowMask } from './rowMask.js';

/** One of several filters that a row has to pass. */
export interface FilterPart {
  /** What it compares, as a text. */
  readonly key: string;
  /** What it reads. */
  readonly inputs: readonly object[];
  compile(): BlockTest;
}

/** The rows that pass some filters. */
interface FoundRows {
  readonly mask: RowMask;
  readonly parts: readonly FilterPart[];
}

/** Rows of the last searches, the latest one first. */
export type KnownRows = readonly FoundRows[];

/** Each of them takes one bit per row. */
const MAX_KNOWN = 3;

/** Marks the rows of a mask. */
export function createMaskTest(mask: RowMask): BlockTest {
  return withKernel((start, count, out, at) => {
    out.set(mask.subarray(start >>> 5, (start >>> 5) + Math.ceil(count / 32)), at);
  }, { mask, op: 'mask' });
}

const isSamePart = (left: FilterPart, right: FilterPart) =>
  left === right || (left.key === right.key && left.inputs.length === right.inputs.length && left.inputs.every((input, index) => input === right.inputs[index]));
const hasPart = (parts: readonly FilterPart[], part: FilterPart) => parts.some((other) => isSamePart(other, part));
const without = (parts: readonly FilterPart[], others: readonly FilterPart[]) => parts.filter((part) => !hasPart(others, part));

/**
 * The rows that pass all filters. Someone who drags one of them only changes this one, so the rows of all the others
 * are kept as a mask, and each step reads a single column.
 */
export function findFilteredRows(parts: readonly FilterPart[], rowCount: number, known: KnownRows = []): { readonly known: KnownRows; readonly mask: RowMask } {
  const same = known.find((found) => found.parts.length === parts.length && without(parts, found.parts).length === 0 && without(found.parts, parts).length === 0);
  const remember = (found: FoundRows, others = known) => ({ known: [found, ...others.filter((other) => other !== found)].slice(0, MAX_KNOWN), mask: found.mask });
  if (same !== undefined) return remember(same);
  const changed = known.length === 0 ? parts : without(parts, known[0]!.parts);
  // The others alone come first when just one of several filters is new.
  let latest = known;
  if (changed.length === 1 && parts.length > 1) ({ known: latest } = findFilteredRows(without(parts, changed), rowCount, known));
  let best: FoundRows | undefined;
  for (const found of latest) {
    if (found.parts.length > (best?.parts.length ?? 0) && without(found.parts, parts).length === 0) best = found;
  }
  const rest = best === undefined ? parts : without(parts, best.parts);
  const tests = rest.map((part) => part.compile());
  return remember({ mask: findRows(createAllTest(best === undefined ? tests : [createMaskTest(best.mask), ...tests]), rowCount), parts }, latest);
}
