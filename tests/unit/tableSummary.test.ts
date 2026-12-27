import assert from 'node:assert/strict';

import { createColumnSource, getNumberKernel, type TableColumnSource } from '../../packages/m-charts/src/m-table/core/columns.ts';
import { countSelectedRows, createCategoryLevels, createNumberLevels, type NumberLevel } from '../../packages/m-charts/src/m-table/core/levels.ts';
import { createListedOrder, createMaskedOrder, createPlainOrder } from '../../packages/m-charts/src/m-table/core/rows.ts';
import { runNow } from '../../packages/m-charts/src/m-table/core/work.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};

// Kernels see the same in every group of rows as the loop for one row after the other.
for (const rowCount of [1, 127, 4097, 32_768 * 3 + 77]) {
  const numbers = Float32Array.from({ length: rowCount }, (_, row) => row % 700 < 140 ? NaN : random() * 100 - 50);
  const time = 1_766_000_000_123_456_789n;
  const datetime = {
    columnKey: 'time', datetimeOriginNs: String(time), datetimeOriginNsBigInt: time, domain: { max: 1, min: 0 }, encodedScaleMs: 1, kind: 'datetime-ns', parameterName: 'Time', title: 'Time',
  } as const;
  const sources: Record<string, TableColumnSource> = {
    encoded: createColumnSource(Float64Array.from({ length: rowCount }, (_, row) => row * 0.25), rowCount, datetime),
    epochs: createColumnSource(BigInt64Array.from({ length: rowCount }, () => time - BigInt(Math.floor(random() * 2 ** 50))), rowCount, undefined, 'datetime-ns'),
    flags: createColumnSource(Uint8Array.from({ length: rowCount }, () => random() * 3), rowCount, undefined, 'boolean'),
    numbers: createColumnSource(numbers, rowCount),
    scaled: createColumnSource(Int16Array.from({ length: rowCount }, () => random() * 60_000 - 30_000), rowCount, {
      columnKey: 'scaled', domain: { max: 1, min: 0 }, encodedOffset: 3, encodedScale: -0.25, kind: 'numeric', parameterName: 'Scaled', title: 'Scaled',
    }),
  };
  const createMask = () => {
    const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() * 2 ** 32);
    if (rowCount % 32 > 0) mask[mask.length - 1]! &= 2 ** (rowCount % 32) - 1;
    return mask;
  };
  const shuffled = Uint32Array.from({ length: rowCount }, (_, row) => row).sort((left, right) => Math.imul(left, 0x9e3779b1) - Math.imul(right, 0x9e3779b1));
  const orders = { listed: createListedOrder(shuffled), masked: createMaskedOrder(createMask()), plain: createPlainOrder(rowCount) };
  for (const [orderName, order] of Object.entries(orders)) {
    for (const [name, source] of Object.entries(sources)) {
      const kernel = getNumberKernel(source);
      assert.ok(kernel, name);
      const expected = runNow(createNumberLevels(order, source.readNumber!)).levels as readonly NumberLevel[];
      const levels = runNow(createNumberLevels(order, source.readNumber!, undefined, kernel)).levels as readonly NumberLevel[];
      for (const [index, level] of levels.entries()) {
        const { mean, ...rest } = expected[index]!;
        assert.deepEqual({ count: level.count, max: level.max, min: level.min, rows: level.rows }, rest, `${name} ${orderName} ${rowCount}`);
        // The numbers are added in another order.
        assert.ok(mean.every((value, block) => Math.abs(value - level.mean[block]!) <= 1e-12 * Math.max(1, Math.abs(level.max[block]!), Math.abs(level.min[block]!))), `${name} ${orderName} mean`);
      }
    }
    for (const Codes of [Uint8Array, Uint16Array]) {
      const codes = Codes.from({ length: rowCount }, () => random() * 12);
      const getCode = (code: number) => code < 8 ? code : code === 11 ? -1 : 8;
      const kinds = Uint8Array.from({ length: 1 << 8 * Codes.BYTES_PER_ELEMENT }, (_, code) => getCode(code));
      assert.deepEqual(runNow(createCategoryLevels(order, (row) => getCode(codes[row]!), undefined, { codes, kinds })), runNow(createCategoryLevels(order, (row) => getCode(codes[row]!))));
    }
    const chosen = createMask();
    const rows = order.read(0, order.count).slice();
    const counts = new Uint8Array(Math.ceil(order.count / 128));
    rows.forEach((row, position) => { counts[position >>> 7]! += chosen[row >>> 5]! >>> (row & 31) & 1; });
    assert.deepEqual(runNow(countSelectedRows(order, chosen)), counts);
  }
}
assert.equal(getNumberKernel(createColumnSource(['a', 'b'], 2)), null);
assert.equal(getNumberKernel(createColumnSource([1, null], 2)), null);

console.log('Table summaries passed.');
