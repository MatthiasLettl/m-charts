export const DIGIT_BITS = 11;
export const DIGITS = 2 ** DIGIT_BITS;
/** What a chunk finds out about its values, see `measure`. */
export const MEASURED = 4;

/** Bytes of a text that make one number. */
export const PREFIX_BYTES = 6;

/** What a worker does in each step of `sortOnWorkers`. It is a text for the reason that `rowKernelThreads.ts` has. */
export const SORT_SOURCE = `
function toSortKey(value, { isDescending, isWhole, last, low, scale, unit }) {
  if (isWhole) return isDescending ? last - (value - low) : value - low;
  if (value - value !== 0) return value !== value ? last : value > 0 === isDescending ? 0 : last - 1;
  const key = (value * unit - low) * scale + 1;
  return (isDescending ? last - 1 - Math.floor(key) : key) >>> 0;
}
function isNewPart(keys, row, before) {
  for (const key of keys) {
    const [left, right] = [key[row], key[before]];
    if (left !== right && (left === left || right === right)) return 1;
  }
  return 0;
}
function readPrefix(bytes, from, end) {
  let value = 0;
  for (let at = from; at < from + ${PREFIX_BYTES}; at += 1) value = value * 256 + (at < end ? bytes[at] : 0);
  return value;
}
function isTied({ isLast, ranks, rows, values }, index) {
  return (ranks[index] === ranks[index - 1] || ranks[index] === ranks[index + 1]) && (isLast || values[rows[index]] % 256 !== 0) ? 1 : 0;
}
function compareBytes(bytes, starts, left, right, skipped) {
  let a = starts[left] + skipped, b = starts[right] + skipped;
  const endA = starts[left + 1], endB = starts[right + 1];
  for (; a < endA && b < endB; a += 1, b += 1) if (bytes[a] !== bytes[b]) return bytes[a] - bytes[b];
  return Math.max(0, endA - a) - Math.max(0, endB - b);
}
let runKeys = [], runRows = [];
/** Sorts a part of the rows on this thread, whatever its numbers are like. */
function sortRun(rows, from, to, read, compareTies) {
  const count = to - from;
  if (runRows.length === 0 || runRows[0].length < count) {
    const size = Math.max(count, 1024);
    runKeys = [new Float64Array(size), new Float64Array(size)];
    runRows = [new Uint32Array(size), new Uint32Array(size)];
  }
  let [keys, nextKeys] = runKeys, [own, nextOwn] = runRows;
  for (let index = 0; index < count; index += 1) {
    const row = rows[from + index], key = read(row);
    let at = index;
    for (; at % 8 > 0 && (keys[at - 1] > key || keys[at - 1] === key && compareTies(own[at - 1], row) > 0); at -= 1) {
      keys[at] = keys[at - 1];
      own[at] = own[at - 1];
    }
    keys[at] = key;
    own[at] = row;
  }
  for (let size = 8; size < count; size *= 2) {
    for (let start = 0; start < count; start += size * 2) {
      const middle = Math.min(count, start + size), end = Math.min(count, start + size * 2);
      let left = start, right = middle;
      for (let place = start; place < end; place += 1) {
        const isLeft = left < middle && (right >= end || keys[left] < keys[right] || keys[left] === keys[right] && compareTies(own[left], own[right]) <= 0);
        const at = isLeft ? left++ : right++;
        nextKeys[place] = keys[at];
        nextOwn[place] = own[at];
      }
    }
    [keys, nextKeys, own, nextOwn] = [nextKeys, keys, nextOwn, own];
  }
  for (let index = 0; index < count; index += 1) rows[from + index] = own[index];
}
const sortPhases = {
  spread({ high, low, originHigh, originLow, rows, values }, start, end) {
    for (let index = start; index < end; index += 1) {
      const row = rows ? rows[index] : index;
      values[row] = (high[row * 2 + 1] - originHigh) * 4294967296 + (low[row * 2] - originLow);
    }
  },
  scale({ numbers, offset, rows, scale, values }, start, end) {
    for (let index = start; index < end; index += 1) {
      const row = rows ? rows[index] : index;
      values[row] = numbers[row] * scale + offset;
    }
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
      if (nextKeys) nextKeys[place] = key;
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
  sortRuns({ exact, isDescending, maxRun, order, runs, values }, start, end) {
    const sign = isDescending ? -1 : 1;
    const compareTies = exact ? (left, right) => exact[left] === exact[right] ? 0 : exact[left] < exact[right] ? -sign : sign : () => 0;
    for (let run = start; run < end; run += 1) {
      const from = runs[1 + run * 2], to = runs[2 + run * 2];
      if (to - from <= maxRun) sortRun(order, from, to, (row) => sign * values[row], compareTies);
    }
  },
  findRuns({ codes, starts, values }, start, end) {
    let code = codes[start - 1], last = values[start - 1];
    for (let index = start; index < end; index += 1) {
      const value = values[index];
      if (codes[index] !== code) {
        const at = Atomics.add(starts, 0, 1) + 1;
        if (at < starts.length) starts[at] = index;
        code = codes[index];
        last = value;
      }
      if (value < last || value - value !== 0 || starts[0] >= starts.length) {
        Atomics.store(starts, 0, starts.length);
        return;
      }
      last = value;
    }
  },
  gather({ rows, sorted, values }, start, end) {
    for (let index = start; index < end; index += 1) sorted[index] = values[rows[index]];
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
  prefix({ bytes, level, rows, starts, values }, start, end) {
    for (let index = start; index < end; index += 1) {
      const row = rows ? rows[index] : index;
      values[row] = readPrefix(bytes, starts[row] + level * ${PREFIX_BYTES}, starts[row + 1]);
    }
  },
  findStarts({ codes, found, rows, values }, start, end, chunk) {
    let group = -1, part = -1;
    for (let index = start; index < end; index += 1) {
      const row = rows[index], before = rows[index - 1];
      if (index === 0 || codes[row] !== codes[before]) group = part = index;
      else if (values[row] !== values[before]) part = index;
    }
    found.set([group, part], chunk * 2);
  },
  rankParts({ codes, found, ranks, rows, values }, start, end, chunk) {
    let group = found[chunk * 2], part = found[chunk * 2 + 1];
    for (let index = start; index < end; index += 1) {
      const row = rows[index], before = rows[index - 1];
      if (index === 0 || codes[row] !== codes[before]) group = part = index;
      else if (values[row] !== values[before]) part = index;
      ranks[index] = codes[row] + part - group;
    }
  },
  sortGroups({ bytes, codes, count, level, ranks, rows, starts }, start, end) {
    const skipped = level * ${PREFIX_BYTES};
    const read = (row) => readPrefix(bytes, starts[row] + skipped, starts[row + 1]);
    const compareTies = (left, right) => compareBytes(bytes, starts, left, right, skipped);
    let index = start;
    // A group belongs to the chunk that it starts in.
    if (index > 0) while (index < end && codes[rows[index]] === codes[rows[index - 1]]) index += 1;
    while (index < end) {
      const first = index, code = codes[rows[index]];
      while (index < count && codes[rows[index]] === code) index += 1;
      sortRun(rows, first, index, read, compareTies);
      for (let at = first, part = first; at < index; at += 1) {
        if (at > first && compareTies(rows[at - 1], rows[at]) !== 0) part = at;
        ranks[at] = code + part - first;
      }
    }
  },
  assignRanks({ codes, ranks, rows }, start, end) {
    for (let index = start; index < end; index += 1) codes[rows[index]] = ranks[index];
  },
  countTied(data, start, end, chunk) {
    let count = 0;
    for (let index = start; index < end; index += 1) count += isTied(data, index);
    data.places[chunk] = count;
  },
  keepTied(data, start, end, chunk) {
    let place = data.places[chunk];
    for (let index = start; index < end; index += 1) if (isTied(data, index)) data.kept[place++] = data.rows[index];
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
