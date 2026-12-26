/**
 * Numbers from 0 to 1, the same ones for the same seed. This is Mulberry32 by Tommy Ettinger, which is in the public domain:
 * https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
 */
export function createRandom(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = state + 0x6d2b_79f5 | 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 2 ** 32;
  };
}

/** Row numbers in the order of their values. Takes a constant number of steps per row, so it also suits many millions. */
export function sortRows(values: Float32Array): Uint32Array {
  const count = values.length;
  // The bits of floats sort like numbers once negative ones are turned around.
  let keys = new Uint32Array(new Uint32Array(values.buffer, values.byteOffset, count));
  for (let row = 0; row < count; row += 1) keys[row] = keys[row]! >>> 31 === 1 ? ~keys[row]! : keys[row]! | 0x8000_0000;
  let rows = new Uint32Array(count);
  for (let row = 0; row < count; row += 1) rows[row] = row;
  let nextKeys = new Uint32Array(count);
  let nextRows = new Uint32Array(count);
  for (const shift of [0, 11, 22]) {
    const starts = new Uint32Array(2049);
    for (let row = 0; row < count; row += 1) starts[(keys[row]! >>> shift & 2047) + 1]! += 1;
    for (let digit = 0; digit < 2048; digit += 1) starts[digit + 1]! += starts[digit]!;
    for (let row = 0; row < count; row += 1) {
      const place = starts[keys[row]! >>> shift & 2047]!++;
      nextKeys[place] = keys[row]!;
      nextRows[place] = rows[row]!;
    }
    [keys, nextKeys] = [nextKeys, keys];
    [rows, nextRows] = [nextRows, rows];
  }
  return rows;
}
