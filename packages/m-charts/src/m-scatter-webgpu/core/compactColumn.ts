/** Columns that the GPU keeps with 8 or 16 bits per row. */
export type CompactColumn = Int8Array | Int16Array | Uint8Array | Uint16Array;

const isSigned = (values: ArrayLike<number>): boolean => values instanceof Int8Array || values instanceof Int16Array;

export const isCompact = (values: ArrayLike<number>): values is CompactColumn =>
  values instanceof Uint8Array || values instanceof Uint16Array || isSigned(values);

/** Compact numbers with a sign are stored from their smallest one on, so that shaders read all of them alike. */
export const getCompactEncoding = (values: CompactColumn): { readonly offset: number; readonly scale: number } =>
  ({ offset: isSigned(values) ? -(2 ** (values.BYTES_PER_ELEMENT * 8 - 1)) : 0, scale: 1 });

/** Whole words of a compact column. `start` has to be the first row of one. */
export function getCompactBytes(values: CompactColumn, start: number, end: number): Uint8Array<ArrayBuffer> {
  const size = values.BYTES_PER_ELEMENT;
  const bytes = new Uint8Array(values.buffer as ArrayBuffer, values.byteOffset + start * size, (end - start) * size);
  if (bytes.length % 4 === 0 && !isSigned(values)) return bytes;
  const words = new Uint32Array(Math.ceil(bytes.length / 4));
  const copy = new Uint8Array(words.buffer);
  copy.set(bytes);
  const signs = size === 1 ? 0x8080_8080 : 0x8000_8000;
  if (isSigned(values)) for (let word = 0; word < words.length; word += 1) words[word]! ^= signs;
  return copy;
}
