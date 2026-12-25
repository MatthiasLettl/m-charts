const KEY_BITS = 32;
const PASS_BITS = 11;
const BUCKETS = 1 << PASS_BITS;
/** Short lists are quicker to sort by insertion. */
const MAX_INSERTION = 24;

/**
 * Sorts rows by their values, in place. Rows with equal values keep their order,
 * and no value may be NaN or infinite. A radix sort over whole numbers that
 * grow with the values: three passes over the rows instead of one per doubling.
 */
export function sortRows(rows: Uint32Array, values: ArrayLike<number>): Uint32Array {
  sortPart(rows, values, 0, rows.length);
  return rows;
}

function sortPart(rows: Uint32Array, values: ArrayLike<number>, start: number, end: number): void {
  if (end - start > MAX_INSERTION) {
    sortByKeys(rows.subarray(start, end), values);
    return;
  }
  for (let index = start + 1; index < end; index += 1) {
    const row = rows[index]!;
    const value = values[row]!;
    let at = index;
    for (; at > start && values[rows[at - 1]!]! > value; at -= 1) rows[at] = rows[at - 1]!;
    rows[at] = row;
  }
}

function sortByKeys(rows: Uint32Array, values: ArrayLike<number>): void {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let isSorted = true;
  let previous = min;
  for (let index = 0; index < rows.length; index += 1) {
    const value = values[rows[index]!]!;
    if (value < min) min = value;
    if (value > max) max = value;
    if (index > 0 && value < previous) isSorted = false;
    previous = value;
  }
  if (isSorted) return;

  // Halves keep the span finite, whatever the values are.
  const scale = (2 ** KEY_BITS - 1) / (max / 2 - min / 2) / 2;
  let keys = new Uint32Array(rows.length);
  const counts = Array.from({ length: Math.ceil(KEY_BITS / PASS_BITS) }, () => new Uint32Array(BUCKETS));
  const [low, middle, high] = counts as [Uint32Array, Uint32Array, Uint32Array];
  for (let index = 0; index < rows.length; index += 1) {
    const key = Math.min(2 ** KEY_BITS - 1, (values[rows[index]!]! - min) * scale) >>> 0;
    keys[index] = key;
    low[key & (BUCKETS - 1)]! += 1;
    middle[(key >>> PASS_BITS) & (BUCKETS - 1)]! += 1;
    high[key >>> (2 * PASS_BITS)]! += 1;
  }
  let source: Uint32Array = rows;
  let target: Uint32Array = new Uint32Array(rows.length);
  let nextKeys = new Uint32Array(rows.length);
  counts.forEach((count, pass) => {
    distribute(source, target, keys, nextKeys, count, pass * PASS_BITS);
    [source, target] = [target, source];
    [keys, nextKeys] = [nextKeys, keys];
  });
  if (source !== rows) rows.set(source);

  // Values that are too close for different keys.
  for (let start = 0; start < rows.length;) {
    let end = start + 1;
    while (end < rows.length && keys[end] === keys[start]) end += 1;
    if (end - start > 1) sortPart(rows, values, start, end);
    start = end;
  }
}

function distribute(
  source: Uint32Array, target: Uint32Array, keys: Uint32Array, nextKeys: Uint32Array, counts: Uint32Array, shift: number,
): void {
  let sum = 0;
  for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
    const count = counts[bucket]!;
    counts[bucket] = sum;
    sum += count;
  }
  for (let index = 0; index < source.length; index += 1) {
    const key = keys[index]!;
    const at = counts[(key >>> shift) & (BUCKETS - 1)]!++;
    nextKeys[at] = key;
    target[at] = source[index]!;
  }
}
