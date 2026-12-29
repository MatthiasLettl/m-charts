import assert from 'node:assert/strict';

import { createRowMask, countRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import {
  createColumnSource, createDefaultTableSpec, createTableSources, createTimeFormat, getTableRowCount, resolveTableColumns,
} from '../../packages/m-charts/src/m-table/core/columns.ts';
import { createTableClientDataView, createTableViewReader, getRowLooks, viewSources } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import { clampTableViewport, createTableGeometry, getBoxRange, getMinRowHeight } from '../../packages/m-charts/src/m-table/core/layout.ts';
import { BLOCK_ROWS, countSelectedRows, createCategoryLevels, createNumberLevels, createSelectionMarks, findCategories } from '../../packages/m-charts/src/m-table/core/levels.ts';
import { createTableColumns } from '../../packages/m-charts/src/m-table/core/pointColumns.ts';
import { createRowLooks, toCssColor } from '../../packages/m-charts/src/m-table/core/looks.ts';
import { getBarDomain } from '../../packages/m-charts/src/m-table/core/renderer.ts';
import {
  appendRows, clipOrder, createListedOrder, createMaskedOrder, createOwnOrder, createPlainOrder, filterOrder, growRowMask, hasRow, intersectMasks, keepsPlaces,
  resizeRowMask, type TableRowOrder,
} from '../../packages/m-charts/src/m-table/core/rows.ts';
import { canInsertRows, insertRows } from '../../packages/m-charts/src/m-table/core/insertRows.ts';
import { sortRows, type TableSortKey } from '../../packages/m-charts/src/m-table/core/sort.ts';
import { createReadonlyArrayView } from '../../packages/m-charts/src/plot-engine/core/growingColumn.ts';
import type { TableColumns, TablePlotSpec } from '../../packages/m-charts/src/m-table/core/types.ts';
import { runInSlices, runNow } from '../../packages/m-charts/src/m-table/core/work.ts';

let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

// Sorting equals a stable sort of the language, for every kind of value and direction.
{
  const count = 6_000;
  const pick = <T>(create: (value: number) => T, missing: T) => Array.from({ length: count }, (_, row) => (row % 37 === 0 ? missing : create(random())));
  const numbers = pick((value) => (value - 0.5) * 1e4, Number.NaN);
  const columns: Record<string, ArrayLike<never>> = {
    bigint: BigInt64Array.from({ length: count }, () => BigInt(Math.floor((random() - 0.5) * 1e15))),
    // Too close for a double.
    bigints: pick<bigint | null>((value) => 9_007_199_254_740_992n + BigInt(Math.floor(value * 50)), null),
    // Ids of 64 bits without a sign.
    bigids: pick<bigint | null>((value) => (value < 0.1 ? 0n : 1n << 63n) + BigInt(Math.floor(value * 500)), null),
    boolean: pick<boolean | null>((value) => value > 0.5, null),
    byte: Uint8Array.from({ length: count }, () => random() * 6),
    date: pick<string | null>((value) => new Date(Math.floor(value * 1e12)).toISOString(), null),
    double: Float64Array.from(numbers),
    float: Float32Array.from(numbers, (value, row) => (row % 41 === 0 ? -Infinity : row % 43 === 0 ? 0 : row % 47 === 0 ? -0 : value)),
    int: Int32Array.from({ length: count }, () => (random() - 0.5) * 4e9),
    numbers: pick<number | null | undefined>((value) => Math.round(value * 50) - 25, undefined),
    moment: Float32Array.from(numbers, (value, row) => (row % 3 === 0 ? value : Math.round(value))),
    short: Int16Array.from({ length: count }, () => (random() - 0.5) * 6e4),
    text: pick<string | null>((value) => ['Öl', 'Zebra', 'apfel', 'Apfel', 'item 10', 'item 9'][Math.floor(value * 6)]!, null),
    // Only whole numbers are times.
    time: Float64Array.from(numbers, (value, row) => (row % 3 === 0 ? value : Math.round(value * 1e9))),
    uint: Uint32Array.from({ length: count }, () => random() * 4e9),
  } as never;
  const kinds: Record<string, 'datetime-ns' | 'numeric' | undefined> = { bigids: 'numeric', bigints: 'numeric', date: 'datetime-ns', moment: 'datetime-ns', time: 'datetime-ns' };
  const sources = Object.fromEntries(Object.entries(columns).map(([key, values]) => [key, createColumnSource(values, count, undefined, kinds[key])]));
  const collator = new Intl.Collator('en', { numeric: true });
  const compare = ({ isDescending, source }: TableSortKey) => (left: number, right: number) => {
    const [a, b] = [source.read(left), source.read(right)];
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    const result = typeof a === 'string' ? collator.compare(a, b as string) : a < b! ? -1 : a > b! ? 1 : 0;
    return isDescending ? -result : result;
  };
  const rows = Array.from({ length: count }, (_, row) => row);
  const check = (keys: TableSortKey[], label: string) => {
    const order = runNow(sortRows(keys, count, 'en')) ?? Uint32Array.from(rows);
    const expected = [...rows].sort((left, right) => {
      for (const key of keys) {
        const result = compare(key)(left, right);
        if (result !== 0) return result;
      }
      return left - right;
    });
    assert.deepEqual([...order], expected, label);
  };
  const copies = structuredClone(columns);
  for (const [key, source] of Object.entries(sources)) {
    for (const isDescending of [false, true]) check([{ isDescending, source }], `${key} ${isDescending ? 'down' : 'up'}`);
  }
  check([{ isDescending: true, source: sources.byte! }, { isDescending: false, source: sources.text! }, { isDescending: true, source: sources.float! }], 'three columns');
  // Rows of a stream get the same places as in a new sort.
  const checkInserted = (keys: TableSortKey[], label: string) => {
    let known: Uint32Array | null = null;
    let knownCount = 0;
    for (const end of [1, 900, 901, 913, 5_000, 5_050, 5_128, count]) {
      const work = insertRows(keys, known, knownCount, end, 'en');
      known = runNow(work);
      knownCount = end;
      assert.deepEqual(known ?? Uint32Array.from(rows.slice(0, end)), runNow(sortRows(keys, end, 'en')) ?? Uint32Array.from(rows.slice(0, end)), `${label} ${end}`);
    }
  };
  for (const [key, source] of Object.entries({ ...sources, ascending: createColumnSource(Uint32Array.from(rows), count) })) {
    assert.equal(canInsertRows(source), !['bigids', 'bigints', 'boolean', 'date', 'numbers'].includes(key), key);
    if (canInsertRows(source)) for (const isDescending of [false, true]) checkInserted([{ isDescending, source }], `${key} ${isDescending ? 'down' : 'up'}`);
  }
  checkInserted([{ isDescending: true, source: sources.byte! }, { isDescending: false, source: sources.text! }, { isDescending: true, source: sources.float! }], 'three columns');
  assert.deepEqual(columns, copies, 'sorting leaves the values of the application alone');
  // Rows that are in order need no memory for one.
  assert.equal(runNow(sortRows([{ isDescending: false, source: createColumnSource(Uint32Array.from(rows), count) }], count)), null);
  assert.equal(runNow(sortRows([], count)), null);

  // Encoded times can be the same for times that are not. The list has the exact ones.
  const origin = 1_700_000_000_000_000_000n;
  const createTimes = (values: BigInt64Array | BigUint64Array | Float64Array | Uint32Array, exact: readonly string[], encodedScaleMs = 1) => createColumnSource(values, 3, {
    columnKey: 'time', datetimeOriginNs: String(origin), datetimeOriginNsBigInt: origin, domain: { max: 5, min: 5 }, encodedScaleMs, epochNsValues: exact, kind: 'datetime-ns',
    parameterName: 'time', title: 'Time',
  });
  const exact = [origin + 3n, origin + 1n, origin + 2n].map(String);
  for (const values of [Uint32Array.of(5, 5, 5), Float64Array.of(5, 5, 5)]) {
    // The columns of a client view make a text when somebody reads it.
    for (const list of [exact, createReadonlyArrayView(3, (row) => exact[row])]) {
      assert.deepEqual(runNow(sortRows([{ isDescending: false, source: createTimes(values, list) }], 3)), Uint32Array.of(1, 2, 0));
    }
    assert.equal(runNow(sortRows([{ isDescending: false, source: createTimes(values, []) }], 3)), null);
  }
  // Numbers without an end are no times.
  const endless = createTimes(Float64Array.of(1, Infinity, -Infinity), []);
  assert.deepEqual([0, 1, 2].map((row) => endless.read(row)), [origin + 1_000_000n, null, null]);
  // Larger numbers can stand for earlier times, or all of them for the same one.
  for (const isDescending of [false, true]) {
    const sort = (scale: number) => runNow(sortRows([{ isDescending, source: createTimes(Float64Array.of(1, 3, 2), [], scale) }], 3));
    assert.deepEqual([sort(1), sort(-2), sort(0)], isDescending ? [Uint32Array.of(1, 2, 0), Uint32Array.of(0, 2, 1), Uint32Array.of(0, 1, 2)] : [Uint32Array.of(0, 2, 1), Uint32Array.of(1, 2, 0), Uint32Array.of(0, 1, 2)]);
    // Whole numbers of 64 bits are the times themselves.
    for (const values of [BigInt64Array.of(1n, 3n, 2n), BigUint64Array.of(1n, 3n, 2n)]) {
      const readNumber = createTimes(values, []).readNumber!;
      assert.deepEqual([0, 1, 2].map((row) => typeof readNumber(row)), ['number', 'number', 'number']);
      assert.deepEqual([0, 1, 2].map((row) => Math.round(readNumber(row) * 1_000_000)), [0, 2, 1]);
      for (const scale of [1, -2, 0]) assert.deepEqual(runNow(sortRows([{ isDescending, source: createTimes(values, [], scale) }], 3)), isDescending ? Uint32Array.of(1, 2, 0) : Uint32Array.of(0, 2, 1));
    }
    // The same for whole numbers of 64 bits with an encoding. Equal ones keep their order.
    for (const values of [[1n, 3n, 2n], [1n, 3n, 2n, null], BigInt64Array.of(1n, 3n, 2n), BigUint64Array.of(1n, 3n, 2n)]) {
      const sort = (encodedScale: number) => {
        const axis = { columnKey: 'n', encodedOffset: 1, encodedScale, kind: 'numeric' as const, parameterName: 'n', title: 'N' };
        const order = runNow(sortRows([{ isDescending, source: createColumnSource(values, values.length, axis) }], values.length));
        return Array.from(order ?? values.keys()).slice(0, 3);
      };
      assert.deepEqual([sort(1), sort(-2), sort(0)], isDescending ? [[1, 2, 0], [0, 2, 1], [0, 1, 2]] : [[0, 2, 1], [1, 2, 0], [0, 1, 2]]);
    }
  }
}

// Orders, filters and rows between two positions. Every kind of order equals a plain list of its rows.
{
  const count = 5_000;
  const even = createRowMask(Array.from({ length: count / 2 }, (_, index) => index * 2), count);
  const some = createRowMask(Array.from({ length: count }, (_, row) => row).filter((row) => (row >>> 9) % 2 === 1 || row % 97 === 0), count);
  const backwards = Uint32Array.from({ length: count }, (_, position) => count - 1 - position);
  const filtered = runNow(filterOrder(backwards, even, count));
  // The rows of a stream go through the same filter. Some batches end inside a word.
  const shows = (row: number) => row < count ? row % 2 === 0 : row % 3 === 0;
  const readStream = (length: number, known: Uint32Array) => {
    const mask = growRowMask(known, length);
    for (let row = known.length * 32 - 40; row < length; row += 1) if (shows(row)) mask[row >>> 5]! |= 1 << (row & 31);
    return mask;
  };
  const streamed = [count + 3, count + 40, count + 90_000].reduce<{ mask: Uint32Array; order: TableRowOrder; own: TableRowOrder }>(({ mask, order, own }, length) => {
    const next = readStream(length, mask);
    const all = createOwnOrder(next, length, own);
    assert.ok((length === count + 3 || keepsPlaces(all, own)) && !keepsPlaces(createOwnOrder(next.slice(), length), own));
    return { mask: next, order: appendRows(order, all), own: all };
  }, { mask: even.slice(), order: filtered, own: createOwnOrder(even.slice(), count) });
  const added = Array.from({ length: 90_000 }, (_, index) => count + index).filter(shows);
  const orders: Record<string, TableRowOrder> = {
    appended: appendRows(appendRows(createListedOrder(backwards), createPlainOrder(count + 3)), createPlainOrder(count + 40)), empty: createMaskedOrder(new Uint32Array(200)), filtered,
    listed: createListedOrder(backwards), longer: appendRows(createPlainOrder(count), createPlainOrder(count + 100)), masked: createMaskedOrder(some),
    plain: createPlainOrder(count), shorter: clipOrder(filtered, 100), streamed: streamed.order, streamedInPlace: streamed.own,
  };
  const lists: Record<string, number[]> = {
    appended: [...backwards, ...Array.from({ length: 40 }, (_, index) => count + index)],
    empty: [], filtered: Array.from({ length: count / 2 }, (_, index) => count - 2 - index * 2), listed: [...backwards],
    longer: Array.from({ length: count + 100 }, (_, row) => row), masked: Array.from({ length: count }, (_, row) => row).filter((row) => hasRow(some, row)),
    plain: Array.from({ length: count }, (_, row) => row), shorter: Array.from({ length: 50 }, (_, index) => 98 - index * 2),
    streamed: [...Array.from({ length: count / 2 }, (_, index) => count - 2 - index * 2), ...added],
    streamedInPlace: [...Array.from({ length: count / 2 }, (_, index) => index * 2), ...added],
  };
  assert.equal(orders.longer!.isPlain, true);
  // A filter that hides the first row only now, or one that already hid some.
  assert.ok(keepsPlaces(createMaskedOrder(createRowMask([0, 1, 2, 9], 40)), createPlainOrder(3)) && !keepsPlaces(createMaskedOrder(createRowMask([0, 2, 3, 9], 40)), createPlainOrder(3)));
  for (const [name, order] of Object.entries(orders)) {
    const list = lists[name]!;
    assert.equal(order.count, list.length, name);
    assert.deepEqual([...order.read(0, order.count)], list, name);
    for (let step = 0; step < 60; step += 1) {
      const from = Math.floor(random() * list.length);
      const to = Math.min(list.length, from + Math.floor(random() ** 3 * list.length));
      assert.deepEqual([...order.read(from, to)], list.slice(from, to), `${name} ${from} to ${to}`);
      if (list.length > 0) assert.deepEqual([order.getRow(from), order.getPosition(list[from]!)], [list[from], from], name);
      const mask = order.mark(from - 1, to, count + 90_000);
      assert.equal(countRowMask(mask), to - Math.max(0, from - 1), name);
      assert.ok(list.slice(Math.max(0, from - 1), to).every((row) => hasRow(mask, row)), name);
    }
    assert.equal(countRowMask(order.mark(0, order.count, count + 90_000)), order.count, name);
  }
  for (const [order, row] of [[filtered, 97], [orders.masked!, 1], [orders.plain!, count], [orders.masked!, count + 1000], [orders.appended!, count + 40]] as const) assert.equal(order.getPosition(row), -1);
  assert.equal(runNow(filterOrder(null, null, 100)).isPlain, true);
  assert.equal(runNow(filterOrder(null, Uint32Array.of(0xffff_ffff, 0xffff_ffff), 40)).isPlain, true, 'bits past the last row do not count');
  assert.equal(countRowMask(intersectMasks(even, createPlainOrder(count).mark(0, 10, count))!), 5);
  assert.equal(intersectMasks(null, undefined), null);
  assert.equal(countRowMask(resizeRowMask(even, count * 2)), count / 2);
  // The word of the last row can lose rows without getting shorter.
  assert.deepEqual([...resizeRowMask(Uint32Array.of(0b1101), 3)], [0b101]);
  assert.deepEqual([...resizeRowMask(Uint32Array.of(0xffff_ffff), 32)], [0xffff_ffff]);
}

// A row is found in a long list, wherever it is.
{
  const count = 2 ** 22 + 100;
  const order = createListedOrder(Uint32Array.from({ length: count }, (_, position) => (count - 1 - position) * 2));
  for (const position of [0, 1, 40_000, 2 ** 22 - 1, 2 ** 22, count - 1]) assert.equal(order.getPosition(order.getRow(position)), position);
  for (const row of [1, -1, count * 2]) assert.equal(order.getPosition(row), -1);
}

// The overview shows the same averages and shares as reading every row.
{
  const count = BLOCK_ROWS * 40 + 17;
  const values = Float32Array.from({ length: count }, (_, row) => (row % 11 === 0 ? Number.NaN : Math.round(random() * 1000)));
  const rows = Uint32Array.from({ length: count }, (_, position) => count - 1 - position);
  const order = createListedOrder(rows);
  const levels = runNow(createNumberLevels(order, (row) => values[row]!));
  assert.equal(levels.kind, 'numbers');
  for (const level of levels.kind === 'numbers' ? levels.levels : []) {
    for (let block = 0; block * level.rows < count; block += 1) {
      const own = [...rows.subarray(block * level.rows, (block + 1) * level.rows)].map((row) => values[row]!).filter((value) => !Number.isNaN(value));
      assert.equal(level.count[block], own.length);
      assert.equal(level.max[block], Math.max(...own));
      assert.equal(level.min[block], Math.min(...own));
      assert.ok(Math.abs(level.mean[block]! - own.reduce((sum, value) => sum + value, 0) / own.length) < 1e-3);
    }
  }
  // Rows that a stream adds go on from what is known.
  for (const known of [5, BLOCK_ROWS * 32, BLOCK_ROWS * 36 + 3, count]) {
    const first = createListedOrder(rows.subarray(0, known));
    const read = (row: number) => values[row]!;
    const getCode = (row: number) => (row % 13 === 4 ? -1 : row % 9);
    assert.deepEqual(runNow(createNumberLevels(order, read, { count: known, levels: runNow(createNumberLevels(first, read)) })), levels);
    assert.deepEqual(
      runNow(createCategoryLevels(order, getCode, { count: known, levels: runNow(createCategoryLevels(first, getCode)) })),
      runNow(createCategoryLevels(order, getCode)),
    );
  }
  // Large numbers keep their small differences.
  const near = runNow(createNumberLevels(createPlainOrder(2 * BLOCK_ROWS), (row) => 1_000_000 + (row < BLOCK_ROWS ? 0.01 : 0.02)));
  assert.ok(near.kind === 'numbers' && near.levels[0]!.max[1]! - near.levels[0]!.max[0]! > 0.009);
  const codes = runNow(createCategoryLevels(createPlainOrder(count), (row) => (row % 5 === 4 ? -1 : row % 5)));
  assert.deepEqual([...codes.kind === 'categories' ? codes.levels[0]!.counts.subarray(0, 9) : []], [26, 26, 26, 25, 0, 0, 0, 0, 0]);
  const chosen = createPlainOrder(count).mark(100, 300, count);
  assert.deepEqual([...runNow(countSelectedRows(createPlainOrder(count), chosen)).subarray(0, 4)], [28, 128, 44, 0]);
  assert.deepEqual([...runNow(countSelectedRows(order, chosen)).subarray(-4)], [27, 128, 45, 0]);
  // Marks are at the rows, also when a block is higher than a pixel or a row is.
  const markRow = (rowCount: number, row: number, length: number) => {
    const all = createPlainOrder(rowCount);
    const mask = all.mark(row, row + 1, rowCount);
    const marks = createSelectionMarks(all, mask, runNow(countSelectedRows(all, mask)), length);
    return [...marks.keys()].filter((mark) => marks[mark]! > 0);
  };
  assert.deepEqual([markRow(100, 99, 600), markRow(100, 0, 200), markRow(10_000, 5_000, 100), markRow(1_000_000, 999_999, 100)], [[594, 595, 596, 597, 598, 599], [0, 1], [50], [99]]);
  const zones = createColumnSource(Array.from({ length: 100 }, (_, row) => (row % 10 === 0 ? 'b' : 'a')), 100);
  const rowList = Array.from({ length: 100 }, (_, row) => row);
  assert.deepEqual(findCategories(zones, rowList), ['a', 'b']);
  assert.equal(findCategories(createColumnSource(rowList.map((row) => `name ${row}`), 100), rowList), null);
}

// Texts of the cells
const resolve = (columns: TableColumns, spec: TablePlotSpec = createDefaultTableSpec(columns), locale = 'en') =>
  resolveTableColumns(columns, spec, createTableSources(columns, spec), locale);
{
  const start = BigInt(Date.UTC(2026, 0, 1)) * 1_000_000n;
  const columns: TableColumns = {
    axisByColumn: {
      zone: {
        categories: [{ encoded: 0, label: 'Innenstadt', value: 'city' }], columnKey: 'zone', domain: { max: 1, min: 0 }, kind: 'categorical', parameterName: 'zone', title: 'Zone',
      },
      time: {
        columnKey: 'time', datetimeOriginNs: String(start), datetimeOriginNsBigInt: start, domain: { max: 1, min: 0 }, encodedScaleMs: 1000, epochNsValues: [],
        kind: 'datetime-ns', parameterName: 'time', title: 'Time',
      },
    },
    values: {
      big: [1_234_567, 2], exact: BigInt64Array.of(9_007_199_254_740_993n, -1n), float: Float32Array.of(0.1, 12.25), year: Uint16Array.of(1999, 2026),
      flag: [true, null], name: ['a', null], time: Float32Array.of(90, 3600), zone: Uint8Array.of(0, 7),
    },
  };
  const texts = Object.fromEntries(resolve(columns).map(({ format, id }) => [id, [format(0), format(1)]]));
  assert.deepEqual(texts, {
    big: ['1,234,567', '2'], exact: ['9,007,199,254,740,993', '-1'], flag: ['true', ''], float: ['0.10', '12.25'], name: ['a', ''],
    time: ['2026-01-01 00:01:30', '2026-01-01 01:00:00'], year: ['1999', '2026'], zone: ['Innenstadt', ''],
  });
  const german = resolve(columns, { columns: [{ key: 'big' }, { format: (value) => `${String(value)}!`, id: 'own', key: 'float' }] }, 'de');
  assert.deepEqual(german.map(({ format }) => format(0)), ['1.234.567', `${Math.fround(0.1)}!`]);
  const time = resolve(columns, { columns: [{ key: 'time' }] })[0]!;
  assert.deepEqual([time.label, time.unit, time.align, time.source.read(0)], ['Time', 'UTC', 'left', start + 90_000_000_000n]);
  assert.equal(createTimeFormat([1n])(1_000_001n), '1970-01-01 00:00:00.001000001');
  assert.equal(createTimeFormat([0n])(-1n), '1969-12-31 23:59:59.999999999');
  // Rows between the samples keep what the samples do not need.
  const day = 86_400_000_000_000n;
  const formatTime = createTimeFormat([0n, day]);
  assert.deepEqual([0n, day / 2n, day + 1_000_000_000n].map(formatTime), ['1970-01-01', '1970-01-01 12:00', '1970-01-02 00:00:01']);
  const doubles = resolve({ values: { double: Float64Array.of(10_000_000.25, 10_000_000.375), single: Float32Array.of(0.1, 1) } });
  assert.deepEqual(doubles.map(({ format }) => [format(0), format(1)]), [['10,000,000.250', '10,000,000.375'], ['0.1', '1.0']]);
  assert.deepEqual([0, 1].map(resolve({ values: { value: Float64Array.of(4_194_303.75, 4_194_304) } })[0]!.format), ['4,194,303.75', '4,194,304.00']);
  // Calculated amounts keep their cents, although one of them is 34847.950000000004.
  const amounts = resolve({ values: { amount: Float64Array.of(99.95, 3 * 2771.17, 41 * 849.95, 12.35, 150 * 89.99) } })[0]!;
  assert.deepEqual([0, 1, 2, 3, 4].map(amounts.format), ['99.95', '8313.51', '34,847.95', '12.35', '13,498.50']);
  // The noise of single precision belongs to the stored numbers, not to an offset that comes later.
  const encoded = resolve({
    axisByColumn: { near: { columnKey: 'near', domain: { max: 1, min: 0 }, encodedOffset: 1_000_000, kind: 'numeric', parameterName: 'near', title: 'Near' } },
    values: { near: Float32Array.of(0.01, 0.02, 0.05), seconds: Float64Array.of(1_766_592_000.123456, 1, 2) },
  });
  assert.deepEqual(encoded.map(({ format }) => format(0)), ['1,000,000.01', '1,766,592,000.123456']);
  // Numbers between the samples keep their decimals too.
  const whole = Float64Array.from({ length: 10_000 }, (_, row) => row * 1000);
  whole.set([0.4, 2.5, 1 / 3, 0.0000015, 1_234_567.123456], 1);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(resolve({ values: { whole } })[0]!.format), ['0', '0.4', '2.5', '0.333333', '0.0000015', '1,234,567.123456', '6000']);
}

// What a table does not accept, and columns without values
{
  const columns: TableColumns = { values: { a: [1, 2, 3], b: [1] } };
  const render = () => {};
  assert.throws(() => resolve(columns, { columns: [{ key: 'c' }] }), /not in columns\.values/u);
  assert.throws(() => resolve(columns, { columns: [{ key: 'b' }] }), /1 values for 3 rows/u);
  assert.throws(() => resolve(columns, { columns: [{ key: 'a' }, { key: 'a' }] }), /not unique/u);
  assert.throws(() => resolve(columns, { columns: [{ id: 'info' }] }), /"key" or "render"/u);
  assert.throws(() => resolve(columns, { columns: [{ render }] }), /"key" or an "id"/u);
  assert.throws(() => resolve({ opacity: new Float32Array(2), values: { a: [1, 2, 3] } }), /"opacity" has 2 values/u);
  const [info] = resolve(columns, { columns: [{ id: 'info', render }] });
  assert.deepEqual([info!.label, info!.sortable, info!.format(0), info!.source.read(0)], ['', false, '', null]);
  assert.equal(getTableRowCount({ ids: ['a', 'b'], values: {} }), 2);
  // The colors of a row are the ones of the other charts, in both formats.
  const packed = createRowLooks({ color: Uint32Array.of(0xff000080, 0), values: {} }).readColor!;
  assert.deepEqual([packed(0), packed(1)].map(toCssColor), [`rgb(255 0 0 / ${128 / 255})`, null]);
  assert.equal(toCssColor(createRowLooks({ color: Uint8Array.of(1, 2, 3, 255), colorFormat: 'rgba8', values: {} }).readColor!(0)), 'rgb(1 2 3 / 1)');
  const points = createTableColumns({ x: Float32Array.of(1, 2), xKey: 'time', y: { speed: Float32Array.of(3, 4) } } as never);
  assert.deepEqual([Object.keys(points.values), points.rowCount], [['time', 'speed'], 2]);
}

// Bars begin at zero, unless all values are far away from it.
assert.deepEqual(getBarDomain({ max: 10, min: 2 }, { key: 'a' }), { max: 10, min: 0, zero: 0 });
assert.deepEqual(getBarDomain({ max: 2026, min: 1999 }, { key: 'a' }), { max: 2026, min: 1999, zero: 1999 });
assert.deepEqual(getBarDomain({ max: 5, min: -5 }, { key: 'a' }), { max: 5, min: -5, zero: 0 });
assert.deepEqual(getBarDomain({ max: 5, min: 5 }, { domain: { max: 9, min: 1 }, key: 'a' }), { max: 9, min: 1, zero: 1 });

// Places of the columns, with boxes, pinned ones and a table that is too narrow for them
{
  const columns = resolve({ values: { a: [1], b: [1], c: [1] } });
  const states = [{ id: 'a', width: 100 }, { id: 'b', pinned: true, width: 80 }, { hidden: true, id: 'c', width: 50 }];
  const place = (width: number, checkboxes = false) => createTableGeometry({ checkboxes, columns, headerHeight: 30, height: 230, scrollbars: true, states, width });
  const wide = place(400, true);
  assert.deepEqual(wide.boxes.map(({ column, isPinned, offset }) => [column.id, isPinned, offset]), [['b', true, 40], ['a', false, 0]]);
  assert.deepEqual([wide.bodyWidth, wide.pinnedWidth, wide.contentWidth, wide.hasHorizontalScrollbar, wide.bodyHeight], [386, 120, 100, false, 200]);
  assert.deepEqual(getBoxRange(wide.boxes[1]!, wide, 90), { from: 120, to: 130 });
  assert.equal(getBoxRange(wide.boxes[1]!, wide, 100), null);
  const narrow = place(130);
  assert.deepEqual([narrow.pinnedWidth, narrow.contentWidth, narrow.hasHorizontalScrollbar, narrow.bodyHeight], [0, 180, true, 186]);
  assert.equal(getMinRowHeight(200, 1000, 28), 0.2);
  assert.equal(getMinRowHeight(200, 2, 28), 28);
  assert.deepEqual(clampTableViewport({ left: 999, rowHeight: 0, rows: null, top: 5000 }, wide, 1000, 28), { left: 0, rowHeight: 0.2, rows: null, top: 0 });
  assert.deepEqual(clampTableViewport({ left: -5, rowHeight: 20, rows: null, top: 5000 }, narrow, 1000, 28), { left: 0, rowHeight: 20, rows: null, top: 1000 - 186 / 20 });
}

// A client view filters, colors and adds columns. Unchanged ones keep their arrays.
{
  const values = Float32Array.of(1, 2, 3, 4);
  const columns: TableColumns = { color: Uint32Array.of(0x11, 0, 0, 0x44), values: { value: values } };
  const view = createTableClientDataView({
    columns,
    state: {
      filters: [{ id: 'f', predicate: { field: 'value', op: 'gt', value: 1 } }],
      transformations: [{ factor: 2, id: 't', input: 'value', offset: 0, op: 'affine', output: 'twice' }],
    },
  });
  const spec: TablePlotSpec = { columns: [{ key: 'value' }, { key: 'twice' }, { id: 'info', render: () => {} }] };
  const read = createTableViewReader({ view }, columns);
  const first = read(spec);
  assert.equal(countRowMask(first.activeMask), 3);
  const sources = viewSources.get(first.columns)!;
  assert.equal(sources.value!.values, values);
  // Rows that a filter hides are not computed.
  assert.deepEqual([0, 1, 2, 3].map((row) => sources.twice!.read(row)), [null, 4, 6, 8]);
  assert.equal(sources.info!.read(0), null);
  const readColors = (shown: TableColumns) => [0, 1, 2, 3].map((row) => getRowLooks(shown).readColor!(row).toString(16));
  assert.deepEqual(readColors(first.columns), ['11', '0', '0', '44']);
  view.addStyle({ channels: { color: { op: 'constant', value: '#ff0000' } }, id: 's', when: { field: 'value', op: 'eq', value: 2 } });
  assert.deepEqual(readColors(read(spec).columns), ['11', 'ff0000ff', '0', '44']);
  assert.throws(() => read({ columns: [{ key: 'other' }] }), /"other" is missing/u);
  assert.throws(() => createTableViewReader({ view }, { values: { value: [1] } })(spec), /4 rows for 1 rows/u);
}

// Encoded times without a list of exact ones stay readable in a view that changes other columns.
{
  const origin = 1_700_000_000_000_000_000n;
  const columns: TableColumns = {
    axisByColumn: {
      time: {
        columnKey: 'time', datetimeOriginNs: String(origin), datetimeOriginNsBigInt: origin, domain: { max: 5, min: 0 }, epochNsValues: [], kind: 'datetime-ns',
        parameterName: 'time', title: 'Time',
      },
    },
    values: { time: Float64Array.of(0, 5) },
  };
  assert.deepEqual([...Array.from(createTableClientDataView({ columns }).evaluate().fields.time!.values)], [origin, origin + 5_000_000n]);
  // Row numbers that stand for other values are filtered by what the table shows.
  const sourceValues = Float32Array.of(20, 30);
  const indexed: TableColumns = {
    axisByColumn: { row: { columnKey: 'row', domain: { max: 1, min: 0 }, indexDisplay: { sourceValues }, kind: 'numeric', parameterName: 'row', title: 'Row' } },
    values: { row: Float32Array.of(0, 1) },
  };
  const view = createTableClientDataView({ columns: indexed });
  view.addFilter({ id: 'high', predicate: { field: 'row', op: 'gte', value: 25 } });
  const indexedSpec = createDefaultTableSpec(indexed);
  const shown = createTableViewReader({ view }, indexed)(indexedSpec);
  assert.deepEqual([shown.activeMask[0], viewSources.get(shown.columns)!.row!.read(1)], [0b10, 30]);
}

// Work that somebody replaced ends without a result.
let isCurrent = true;
function* work() {
  for (let step = 0; step < 1e6; step += 1) {
    if (step === 1000) isCurrent = false;
    yield;
  }
  return 'done';
}
assert.equal(await runInSlices(work(), () => isCurrent), null);

console.log('Table core tests passed');
