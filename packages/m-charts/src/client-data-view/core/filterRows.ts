import { BLOCK_ROWS, createAllTest, findRows, runBlocks, withKernel, type BlockTest } from './columnScan.js';
import { extendRowMask, type RowMask } from './rowMask.js';

/** Tells filters apart, without what they read. That can be much larger than the rows of many searches. */
interface PartKey {
  /** What it compares, as a text. */
  readonly key: string;
  /** What it reads, see `getLine`. A stream can have added rows to it. */
  readonly inputs: readonly object[];
}

/** One of several filters that a row has to pass. */
export interface FilterPart extends PartKey {
  /** Set when its rows are known already. */
  readonly mask?: RowMask;
  compile(): BlockTest;
}

/** The rows that pass some filters. */
interface FoundRows {
  readonly mask: RowMask;
  readonly parts: readonly PartKey[];
  readonly rowCount: number;
}

/** Rows of the last searches, the latest one first. */
export type KnownRows = readonly FoundRows[];

/** Each of them takes one bit per row. */
const MIN_KNOWN = 3;
const MAX_KNOWN = 16;
const MAX_KNOWN_BYTES = 2 ** 28;

/** Marks the rows of a mask. */
export function createMaskTest(mask: RowMask): BlockTest {
  return withKernel((start, count, out, at) => {
    out.set(mask.subarray(start >>> 5, (start >>> 5) + Math.ceil(count / 32)), at);
  }, { mask, op: 'mask' });
}

const isSamePart = (left: PartKey, right: PartKey) =>
  left.key === right.key && left.inputs.length === right.inputs.length && left.inputs.every((input, index) => input === right.inputs[index]);
const hasPart = (parts: readonly PartKey[], part: PartKey) => parts.some((other) => isSamePart(other, part));
const without = <Part extends PartKey>(parts: readonly Part[], others: readonly PartKey[]) => parts.filter((part) => !hasPart(others, part));
const getKeys = (parts: readonly FilterPart[]) => parts.map(({ inputs, key }): PartKey => ({ inputs, key }));

const createTest = (parts: readonly FilterPart[], masks: readonly RowMask[] = []) =>
  createAllTest([...masks.map(createMaskTest), ...parts.map((part) => part.mask === undefined ? part.compile() : createMaskTest(part.mask))]);

/** Looks at the rows that a stream has added since a search. `parts` are the filters with all rows. */
function addNewRows(found: FoundRows, parts: readonly FilterPart[], rowCount: number): FoundRows {
  if (found.rowCount === rowCount) return found;
  const own = parts.filter((part) => hasPart(found.parts, part));
  const from = found.rowCount - found.rowCount % BLOCK_ROWS;
  const mask = extendRowMask(found.mask, found.rowCount, rowCount, from >>> 5);
  runBlocks(createTest(own), from, rowCount, mask);
  return { mask, parts: found.parts, rowCount };
}

/**
 * The rows that pass all filters. Someone who drags one of them only changes this one, so the rows of the others are kept
 * as masks, and each step reads a single column.
 */
export function findFilteredRows(filters: readonly FilterPart[], rowCount: number, known: KnownRows = []): { readonly known: KnownRows; readonly mask: RowMask } {
  const parts = filters.filter((part, index) => filters.findIndex((other) => isSamePart(other, part)) === index);
  const maxKnown = Math.max(MIN_KNOWN, Math.min(MAX_KNOWN, Math.floor(MAX_KNOWN_BYTES * 8 / rowCount)));
  const find = (some: readonly FilterPart[], from: KnownRows) => from.find((found) => found.parts.length === some.length && without(some, found.parts).length === 0);
  const remember = (found: FoundRows, others: KnownRows) => ({ known: [found, ...others.filter((other) => other !== found)].slice(0, maxKnown), mask: found.mask });
  const same = find(parts, known);
  if (same !== undefined) return remember(addNewRows(same, parts, rowCount), known.filter((other) => other !== same));

  const changed = known.length === 0 ? parts : without(parts, known[0]!.parts);
  let latest = known;
  if (changed.length === 1) {
    // Each of the others on its own also helps when another filter changes next. With very many rows, all of them share a mask.
    const others = without(parts, changed).filter(({ mask }) => mask === undefined);
    const groups = others.length + 2 <= maxKnown ? others.map((part) => [part]) : [others];
    for (const group of groups) if (find(group, latest) === undefined) ({ known: latest } = findFilteredRows(group, rowCount, latest));
  }
  const masks: RowMask[] = [];
  let rest = parts;
  for (;;) {
    let best: FoundRows | undefined;
    for (const found of latest) {
      if (without(found.parts, parts).length === 0 && countShared(found, rest) > (best === undefined ? 0 : countShared(best, rest))) best = found;
    }
    if (best === undefined) break;
    const found = addNewRows(best, parts, rowCount);
    latest = latest.map((other) => other === best ? found : other);
    masks.push(found.mask);
    rest = without(rest, found.parts);
  }
  const mask = findRows(createTest(rest, masks), rowCount);
  // The masks of the others are in use as well.
  return remember({ mask, parts: getKeys(parts), rowCount }, [...latest.filter(({ mask }) => masks.includes(mask)), ...latest.filter(({ mask }) => !masks.includes(mask))]);
}

const countShared = ({ parts }: FoundRows, others: readonly PartKey[]) => parts.filter((part) => hasPart(others, part)).length;
