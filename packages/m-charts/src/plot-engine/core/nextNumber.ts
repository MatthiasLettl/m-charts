const number = new Float64Array(1);
const numberBits = new BigInt64Array(number.buffer);

/** The next larger (1) or smaller (-1) 64-bit float. */
export function nextNumber(value: number, direction: -1 | 1): number {
  if (value === 0) return direction * Number.MIN_VALUE;
  number[0] = value;
  numberBits[0]! += value > 0 === direction > 0 ? 1n : -1n;
  return number[0]!;
}
