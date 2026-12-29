/** Texts that a worker searches at once. */
const PART_BYTES = 2 ** 18;

/** How a worker searches texts, see `findTexts`. It is a text for the reason that `rowKernelThreads.ts` has. */
export const TEXT_SOURCE = `
function hasBytes(bytes, at, needle, fold) {
  for (let index = 0; index < needle.length; index += 1) if (fold[bytes[at + index]] !== needle[index]) return false;
  return true;
}
function findBytes({ bytes, ignoresCase, mask, needle, starts }, start, end) {
  const { base, exports } = kernels;
  const startsAt = base + Math.ceil(needle.length / 8) * 8;
  const marksAt = startsAt + (end - start + 1) * 4;
  const wordCount = Math.ceil((end - start) / 32);
  const textsAt = marksAt + wordCount * 4;
  for (let row = start; row < end;) {
    // A part of the texts that stays in the cache.
    const from = row;
    do row += 1; while (row < end && starts[row + 1] - starts[from] <= ${PART_BYTES});
    const own = reserve(kernels, textsAt + starts[row] - starts[from] + needle.length + 32);
    if (from === start) {
      own.set(needle, base);
      own.fill(0, marksAt, textsAt);
      new Uint32Array(own.buffer, startsAt, end - start + 1).set(starts.subarray(start, end + 1));
    }
    own.set(bytes.subarray(starts[from], starts[row]), textsAt);
    exports.find_texts(textsAt, startsAt, from - start, row - from, base, needle.length, Number(ignoresCase), marksAt);
  }
  mask.set(new Uint32Array(exports.memory.buffer, marksAt, wordCount), start >>> 5);
}
sortPhases.findTexts = ({ bytes, ignoresCase, mask, needle, op, rows, starts }, start, end) => {
  const { length } = needle;
  const fold = Uint8Array.from({ length: 256 }, (_, byte) => ignoresCase && byte > 64 && byte < 91 ? byte + 32 : byte);
  const mark = (row) => { mask[row >>> 5] |= 1 << (row & 31); };
  if (op === 'contains' && length > 0) findBytes({ bytes, ignoresCase, mask, needle, starts }, start, end);
  else {
    const isWhole = op === 'eq' || op === 'ne';
    for (let row = start; row < end; row += 1) {
      const from = starts[row], size = starts[row + 1] - from;
      if ((isWhole ? size === length : size >= length) && hasBytes(bytes, op === 'endsWith' ? from + size - length : from, needle, fold)) mark(row);
    }
  }
  for (let word = start >>> 5; word * 32 < end; word += 1) mask[word] = op === 'ne' ? rows[word] & ~mask[word] : rows[word] & mask[word];
};`;
