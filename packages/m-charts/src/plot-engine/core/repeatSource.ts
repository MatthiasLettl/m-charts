/** Rows whose values stay in the fast caches of a core. */
const PART_ROWS = 2 ** 14;
/** Loads that nothing waits for overlap, so the words of so many rows get into the caches at once. */
const BATCH_ROWS = 2 ** 8;

/**
 * How workers look for rows with the same X and Y, see `findBubblePlaces`. All of them use the same filters. Whoever sets bits
 * also learns which ones another worker has set until then, so no row is missed. It is a text for the reason that `rowKernelThreads.ts` has.
 */
export const REPEAT_SOURCE = `
let placeBlock;
/** Rows without a place have no bits. */
function hashPlaces(x, y, from, to) {
  placeBlock ??= { bits: new Int32Array(${PART_ROWS}), hashes: new Uint32Array(${PART_ROWS}), values: new Float64Array(${PART_ROWS * 2}) };
  const { bits, hashes, values } = placeBlock;
  const words = new Uint32Array(values.buffer);
  values.set(x.subarray(from, to));
  values.set(y.subarray(from, to), ${PART_ROWS});
  for (let index = 0; index < to - from; index += 1) {
    // Adding 0 turns -0 into 0, which is the same place.
    const left = values[index] += 0, right = values[index + ${PART_ROWS}] += 0;
    let hash = Math.imul(words[index * 2] ^ Math.imul(words[index * 2 + 1], 0x9e3779b1), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 15) ^ words[index * 2 + ${PART_ROWS * 2}], 0xc2b2ae35) ^ Math.imul(words[index * 2 + ${PART_ROWS * 2 + 1}], 0x27d4eb2f);
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash ^= hash >>> 13;
    const mixed = Math.imul(hash, 0x9e3779b1);
    hashes[index] = hash;
    bits[index] = left - left === 0 && right - right === 0 ? (1 << (mixed >>> 27)) | (1 << (mixed >>> 22 & 31)) | (1 << (mixed >>> 17 & 31)) : 0;
  }
  return placeBlock;
}
sortPhases.noteRepeated = ({ repeated, seen, x, y }, start, end) => {
  const mask = seen.length - 1, repeatedMask = repeated.length - 1;
  for (let from = start; from < end; from += ${PART_ROWS}) {
    const count = Math.min(${PART_ROWS}, end - from);
    const { bits, hashes } = hashPlaces(x, y, from, from + count);
    for (let first = 0; first < count; first += ${BATCH_ROWS}) {
      const last = Math.min(count, first + ${BATCH_ROWS});
      let sum = 0;
      for (let index = first; index < last; index += 1) sum ^= seen[hashes[index] & mask];
      placeBlock.sum = sum;
      for (let index = first; index < last; index += 1) {
        const own = bits[index], word = hashes[index] & mask;
        if ((seen[word] & own) !== own && (Atomics.or(seen, word, own) & own) !== own) continue;
        const place = hashes[index] & repeatedMask;
        if ((repeated[place] & own) !== own) Atomics.or(repeated, place, own);
      }
    }
  }
};
sortPhases.markRepeated = ({ marks, repeated, x, y }, start, end) => {
  const mask = repeated.length - 1;
  for (let from = start; from < end; from += ${PART_ROWS}) {
    const count = Math.min(${PART_ROWS}, end - from);
    const { bits, hashes } = hashPlaces(x, y, from, from + count);
    for (let first = 0; first < count; first += 32) {
      let word = 0;
      for (let index = first; index < Math.min(count, first + 32); index += 1) {
        if ((repeated[hashes[index] & mask] & bits[index]) === bits[index]) word |= 1 << (index - first);
      }
      marks[(from + first) >>> 5] = word;
    }
  }
};`;
