/**
 * Mixes the bits of a whole number, so that neighboring numbers give results
 * without a pattern, from 0 to 2^32 - 1. These are the last steps of MurmurHash3
 * by Austin Appleby, which is in the public domain:
 * https://github.com/aappleby/smhasher/blob/master/src/MurmurHash3.cpp
 */
export function mixBits(value: number): number {
  let bits = Math.imul(value ^ value >>> 16, 0x85eb_ca6b);
  bits = Math.imul(bits ^ bits >>> 13, 0xc2b2_ae35);
  return (bits ^ bits >>> 16) >>> 0;
}
