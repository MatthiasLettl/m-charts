import { createColumnSource } from '../../../packages/m-charts/src/m-table/core/columns.ts';

/** Every kind of column that a table can sort, with ties, gaps and values that are hard to compare. */
export function createTableSources(count: number, random: () => number) {
  const fill = <T extends { [row: number]: number }>(values: T, create: (row: number) => number): T => {
    for (let row = 0; row < count; row += 1) values[row] = create(row);
    return values;
  };
  const axis = { columnKey: 'a', domain: { max: 1, min: 0 }, kind: 'numeric', parameterName: 'a', title: 'A' } as const;
  const names = ['Öl', 'Zebra', 'apfel', 'Apfel', 'item 10', 'item 9'];
  const zone = {
    categories: names.map((label, encoded) => ({ encoded, label, value: label })), columnKey: 'zone', domain: { max: 1, min: 0 }, kind: 'categorical',
    parameterName: 'zone', title: 'Zone',
  } as const;
  return {
    bigint: createColumnSource(BigInt64Array.from({ length: count }, (_, row) => BigInt(row % 5) * (1n << 60n) - (1n << 62n) + BigInt(Math.floor(random() * 90))), count),
    boolean: createColumnSource(fill(new Uint8Array(count), () => Math.floor(random() * 3)), count, undefined, 'boolean'),
    // Nearly all rows have the same value.
    constant: createColumnSource(fill(new Float32Array(count), () => (random() < 0.001 ? random() - 0.5 : 0)), count),
    double: createColumnSource(fill(new Float64Array(count), () => (random() < 0.1 ? NaN : random() < 0.01 ? Infinity : (random() - 0.5) * 1e9)), count),
    empty: createColumnSource(new Float32Array(count).fill(NaN), count),
    float: createColumnSource(fill(new Float32Array(count), (row) => (row % 41 === 0 ? -Infinity : row % 43 === 0 ? 0 : row % 47 === 0 ? -0 : row % 53 === 0 ? NaN : random())), count),
    integer: createColumnSource(fill(new Int16Array(count), () => (random() - 0.5) * 700), count),
    mirrored: createColumnSource(fill(new Float32Array(count), () => random()), count, { ...axis, encodedOffset: 5, encodedScale: -2 }),
    skewed: createColumnSource(fill(new Float32Array(count), () => random() ** 20 * 1e12), count),
    sorted: createColumnSource(fill(new Float32Array(count), (row) => Math.floor(row / 7)), count),
    // So many different texts get a number when they are sorted for the first time.
    text: createColumnSource(Array.from({ length: count }, (_, row) => (row % 61 === 0 ? null : `${names[row % 5]!} ${Math.floor(random() * 1e5)}${row % 77 === 0 ? ' 😀' : ''}`)), count),
    zone: createColumnSource(fill(new Uint8Array(count), () => Math.floor(random() * 7)), count, zone),
  };
}
