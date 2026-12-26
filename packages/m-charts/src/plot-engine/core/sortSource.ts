export const DIGIT_BITS = 11;
export const DIGITS = 2 ** DIGIT_BITS;
/** What a chunk finds out about its values, see `measure`. */
export const MEASURED = 4;

/** What a worker does in each step of `sortOnWorkers`. It is a text for the reason that `rowKernelThreads.ts` has. */
export const SORT_SOURCE = `
function toSortKey(value, { isDescending, isFull, last, low, scale, unit }) {
  if (value - value !== 0) return value !== value ? last : value > 0 === isDescending ? 0 : last - 1;
  const key = isFull ? value * unit - low : (value * unit - low) * scale + 1;
  return (isDescending ? isFull ? last - key : last - 1 - Math.floor(key) : key) >>> 0;
}
function isNewPart(keys, row, before) {
  for (const key of keys) {
    const [left, right] = [key[row], key[before]];
    if (left !== right && (left === left || right === right)) return 1;
  }
  return 0;
}
const sortPhases = {
  spread({ high, low, originHigh, originLow, values }, start, end) {
    for (let row = start; row < end; row += 1) values[row] = (high[row * 2 + 1] - originHigh) * 4294967296 + (low[row * 2] - originLow);
  },
  measure({ exact, isDescending, measured, rows, values }, start, end, chunk) {
    let min = Infinity, max = -Infinity, finiteCount = 0, isSorted = 1;
    let last = start > 0 ? values[rows ? rows[start - 1] : start - 1] : NaN;
    // Nothing follows a missing number but others like it.
    let isAfterMissing = start > 0 && last !== last;
    for (let index = start; index < end; index += 1) {
      const value = values[rows ? rows[index] : index];
      if (value !== value) isAfterMissing = true;
      else if (isAfterMissing || (isDescending ? value > last : value < last)) isSorted = 0;
      else if (exact && value === last) {
        const [before, now] = [exact[rows ? rows[index - 1] : index - 1], exact[rows ? rows[index] : index]];
        if (isDescending ? now > before : now < before) isSorted = 0;
      }
      last = value;
      if (value - value !== 0) continue;
      finiteCount += 1;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    measured.set([min, max, finiteCount, isSorted], chunk * ${MEASURED});
  },
  keys(data, start, end, chunk) {
    const { keys, places, rows, values } = data;
    const counts = new Uint32Array(${DIGITS});
    for (let index = start; index < end; index += 1) {
      const key = toSortKey(values[rows ? rows[index] : index], data);
      keys[index] = key;
      counts[key & ${DIGITS - 1}] += 1;
    }
    places.set(counts, chunk * ${DIGITS});
  },
  count({ keys, places, shift }, start, end, chunk) {
    const counts = new Uint32Array(${DIGITS});
    for (let index = start; index < end; index += 1) counts[keys[index] >>> shift & ${DIGITS - 1}] += 1;
    places.set(counts, chunk * ${DIGITS});
  },
  move({ keys, nextKeys, nextOrder, order, places, shift }, start, end, chunk) {
    const own = new Uint32Array(${DIGITS});
    own.set(places.subarray(chunk * ${DIGITS}, (chunk + 1) * ${DIGITS}));
    for (let index = start; index < end; index += 1) {
      const key = keys[index];
      const place = own[key >>> shift & ${DIGITS - 1}]++;
      nextKeys[place] = key;
      nextOrder[place] = order ? order[index] : index;
    }
  },
  ties({ count, exact, isDescending, keys, last, minRun, order, runs, values }, start, end) {
    const numbers = exact || values;
    const read = (index) => numbers[order[index]];
    let index = start;
    // A run belongs to the chunk that it starts in.
    if (index > 0) while (index < end && keys[index] === keys[index - 1]) index += 1;
    while (index < end) {
      const first = index;
      const key = keys[index];
      while (index < count && keys[index] === key) index += 1;
      // Infinite and missing numbers are equal ones.
      if (index - first === 1 || key === 0 || key >= last - 1) continue;
      if (index - first >= minRun) {
        const value = read(first);
        let isSame = true;
        for (let at = first + 1; at < index && isSame; at += 1) isSame = read(at) === value;
        if (!isSame) runs.set([first, index], 1 + 2 * Atomics.add(runs, 0, 1));
        continue;
      }
      for (let from = first + 1; from < index; from += 1) {
        const row = order[from];
        const value = read(from);
        let at = from;
        for (; at > first && (isDescending ? read(at - 1) < value : read(at - 1) > value); at -= 1) order[at] = order[at - 1];
        order[at] = row;
      }
    }
  },
  countParts({ keys, places, rows }, start, end, chunk) {
    let count = 0;
    for (let index = Math.max(1, start); index < end; index += 1) count += isNewPart(keys, rows[index], rows[index - 1]);
    places[chunk] = count;
  },
  numberParts({ codes, keys, places, rows }, start, end, chunk) {
    let part = places[chunk];
    for (let index = start; index < end; index += 1) {
      if (index > 0) part += isNewPart(keys, rows[index], rows[index - 1]);
      codes[rows[index]] = part;
    }
  },
  countKept({ mask, places, rows }, start, end, chunk) {
    let count = 0;
    for (let index = start; index < end; index += 1) count += mask[rows[index] >>> 5] >>> (rows[index] & 31) & 1;
    places[chunk] = count;
  },
  keep({ kept, mask, places, rows }, start, end, chunk) {
    let place = places[chunk];
    for (let index = start; index < end; index += 1) if (mask[rows[index] >>> 5] >>> (rows[index] & 31) & 1) kept[place++] = rows[index];
  },
};
`;
