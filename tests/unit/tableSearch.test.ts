import assert from 'node:assert/strict';

import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { createTableClientDataView, createTableViewReader, getRowLooks } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import { createColumnSource, getNumberKernel } from '../../packages/m-charts/src/m-table/core/columns.ts';
import { insertRows } from '../../packages/m-charts/src/m-table/core/insertRows.ts';
import { createNumberLevels } from '../../packages/m-charts/src/m-table/core/levels.ts';
import { filterOrder, hasRow } from '../../packages/m-charts/src/m-table/core/rows.ts';
import { createSearchedOrder } from '../../packages/m-charts/src/m-table/core/search.ts';
import { rankCodes, sortRows, type TableSortKey } from '../../packages/m-charts/src/m-table/core/sort.ts';
import type { TableColumns, TablePlotSpec } from '../../packages/m-charts/src/m-table/core/types.ts';
import { runNow } from '../../packages/m-charts/src/m-table/core/work.ts';
import { createTableSources } from './fixtures/tableSources.ts';

let state = 5;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

// Single pages of an order equal the same positions of the whole order, for every kind of column, with ties, gaps and filters.
{
  const count = 40_000;
  const sources = createTableSources(count, random);
  const kinds = Object.keys(sources) as (keyof typeof sources)[];
  const limits = { flips: 200, listed: 200, page: 100, sample: 500, sorted: 900 };
  const filters = [null, createRowMask(Array.from({ length: count }, (_, row) => row).filter((row) => row % 3 === 0 || (row >>> 10) % 5 === 1), count)];
  let pageCount = 0;
  for (const [index, first] of kinds.entries()) {
    const second = kinds[(index * 5 + 3) % kinds.length]!;
    const third = kinds[(index * 3 + 7) % kinds.length]!;
    for (const names of [[first], [first, second], [second, first, third]]) {
      const keys: TableSortKey[] = names.map((name) => ({ isDescending: random() < 0.5, source: sources[name] }));
      const sorted = runNow(sortRows(keys, count, 'en'));
      for (const [filter, mask] of filters.entries()) {
        const order = runNow(filterOrder(sorted, mask, count));
        const search = createSearchedOrder(keys, mask, count, 'en', limits)!;
        assert.equal(search.count, order.count);
        const known = search.withRows(order.read(0, order.count).slice());
        const label = `${names.join()} ${keys.map(({ isDescending }) => isDescending).join()} ${filter}`;
        for (let step = 0; step < 6; step += 1) {
          const from = step === 0 ? 0 : step === 1 ? Math.max(0, order.count - 60) : Math.floor(random() * order.count);
          const to = Math.min(order.count, from + (step === 5 ? 7000 : 60));
          assert.deepEqual(search.read(from, to), order.read(from, to).slice(), `${label} ${from} to ${to}`);
          pageCount += 1;
          const row = order.getRow(from);
          assert.deepEqual([search.getRow(from), search.getPosition(row)], [row, from], label);
          assert.equal(known.getPosition(row), from, label);
          const end = to + [0, 9000, 500, 20_000, 1, 3000][step]!;
          const marks = order.mark(from, end, count);
          assert.deepEqual(search.mark(from, end, count), marks, `${label} marks ${from}`);
          assert.deepEqual(known.mark(from, end, count), marks, `${label} marks ${from} to ${end} of known rows`);
          // Someone who drags goes on from there.
          for (const [start, stop] of [[from, end + 90], [from + 120, end + 80], [from - 40, end - 30]] as const) {
            assert.deepEqual(known.mark(start, stop, count), order.mark(start, stop, count), `${label} marks ${start} to ${stop} after ${from} to ${end}`);
          }
        }
        assert.ok(mask === null || Array.from({ length: 50 }, (_, line) => search.getNearRow(Math.floor(line * order.count / 50))).every((row) => hasRow(mask, row)));
        const hidden = mask === null ? count : 1;
        assert.deepEqual([search.getPosition(hidden), known.getPosition(hidden)], [-1, -1]);
      }
    }
  }
  assert.ok(pageCount > 300);
  // Texts and times with a list of exact ones need the whole order.
  assert.equal(createSearchedOrder([{ isDescending: false, source: createColumnSource(['b', 'a'], 2) }], null, 2, 'en'), null);
}

// Numbers that a scale and an offset round to the same value are ties, as in a plain sort of the values.
{
  const count = 6000;
  const limits = { flips: 200, listed: 200, page: 100, sample: 300, sorted: 200 };
  const small = () => random() < 0.01 ? random() < 0.5 ? NaN : -Infinity : (random() - 0.5) * 1e-6;
  for (const [values, encodedScale, encodedOffset] of [
    [Float32Array.from({ length: count }, small), 1, 1.7e9], [Float64Array.from({ length: count }, small), -0.1, 5e7],
    // Neighbours that a scale alone rounds to the same number.
    [Float64Array.from({ length: count }, () => 1.9 + Math.floor(random() * 50) * Number.EPSILON), 0.55, 0],
    [Int32Array.from({ length: count }, () => random() * 900), 1, 1.7e18],
  ] as const) {
    const axis = { columnKey: 'a', domain: { max: 1, min: 0 }, encodedOffset, encodedScale, kind: 'numeric', parameterName: 'a', title: 'A' } as const;
    const source = createColumnSource(values, count, axis);
    const shown = Array.from(values, (value) => value * encodedScale + encodedOffset);
    assert.ok(new Set(shown).size < new Set(values).size / 1.5);
    for (const isDescending of [false, true]) {
      const compare = (left: number, right: number) => Number.isNaN(left) || Number.isNaN(right) ? Number(Number.isNaN(left)) - Number(Number.isNaN(right))
        : left === right ? 0 : left < right === isDescending ? 1 : -1;
      const expected = Uint32Array.from(shown.keys()).sort((left, right) => compare(shown[left]!, shown[right]!) || left - right);
      const label = `${values.constructor.name} ${encodedScale} ${encodedOffset} ${isDescending}`;
      assert.deepEqual(Uint32Array.from(runNow(sortRows([{ isDescending, source }], count))!), expected, label);
      const search = createSearchedOrder([{ isDescending, source }], null, count, 'en', limits);
      assert.equal(search === null, values instanceof Int32Array);
      if (search === null) continue;
      for (const from of [0, 1500, 4000]) {
        assert.deepEqual(search.read(from, from + 90), expected.slice(from, from + 90), label);
        assert.equal(search.getPosition(expected[from]!), from, label);
        assert.deepEqual(search.mark(from, from + 1700, count), createRowMask(expected.slice(from, from + 1700), count), label);
      }
      const marked = createRowMask(expected.filter((_, position) => position % 3 === 0), count);
      const positions = [0, 1, 700, 2999, 4500, count];
      assert.deepEqual([...runNow(search.countMarked(positions, marked))!], positions.map((position) => Math.ceil(position / 3)), label);
    }
  }
  // Neither the bits of a number nor its rounding decide where true, false and missing values are.
  assert.deepEqual([...runNow(rankCodes(createColumnSource(Uint8Array.of(1, 0, 2), 3, undefined, 'boolean')))!.slice(0, 4)], [0, 1, NaN, NaN]);
}

// An infinite number is no time. Such rows come last like others without a value, as in a plain list.
for (const Type of [Float32Array, Float64Array]) for (const encodedScaleMs of [1, -0.5]) for (const count of [90, 6000]) {
  const values = Type.from({ length: count }, () => random() < 0.1 ? [NaN, Infinity, -Infinity][Math.floor(random() * 3)]! : Math.floor(random() * count / 4) * 2);
  const cleaned = values.map((value) => Math.abs(value) === Infinity ? NaN : value);
  const axis = {
    columnKey: 'a', datetimeOriginNs: '5', datetimeOriginNsBigInt: 5n, domain: { max: 1, min: 0 }, encodedScaleMs, epochNsValues: [], kind: 'datetime-ns', parameterName: 'a', title: 'A',
  } as const;
  const sort = (list: ArrayLike<number>, isDescending: boolean, known: number) => {
    const keys = [{ isDescending, source: createColumnSource(list, count, axis) }];
    const first = [{ isDescending, source: createColumnSource(list, known, axis) }];
    return known === count ? runNow(sortRows(keys, count)) : runNow(insertRows(keys, runNow(sortRows(first, known)), known, count));
  };
  for (const isDescending of [false, true]) {
    const expected = sort(Array.from(values), isDescending, count);
    for (const known of [count, count - 1]) assert.deepEqual(sort(values, isDescending, known), expected, `${Type.name} ${encodedScaleMs} ${isDescending} ${known}`);
    const search = (list: typeof values) => createSearchedOrder([{ isDescending, source: createColumnSource(list, count, axis) }], null, count, 'en');
    assert.equal(search(values), null);
    assert.notEqual(search(cleaned), null);
  }
  // Bars and the overview leave them out.
  const order = runNow(filterOrder(null, null, count));
  const summarize = (list: typeof values, hasKernel: boolean) => {
    const source = createColumnSource(list, count, axis);
    return runNow(createNumberLevels(order, source.readNumber!, undefined, hasKernel ? getNumberKernel(source) : null)).levels;
  };
  for (const hasKernel of [false, true]) assert.deepEqual(summarize(values, hasKernel), summarize(cleaned, false));
}

// Colors and opacities of a view are read one row at a time, and equal the arrays of all rows.
{
  const count = 70_000;
  const values = Float32Array.from({ length: count }, (_, row) => (row % 13 === 0 ? NaN : (row * 7919 % count) / count));
  const zone = Uint8Array.from({ length: count }, (_, row) => row % 5);
  const own = Uint32Array.from({ length: count }, (_, row) => Math.imul(row, 0x9e37_79b1) >>> 0);
  const spec: TablePlotSpec = { columns: [{ key: 'values' }] };
  const sources: TableColumns[] = [
    { values: { values, zone } },
    { color: own, opacity: Float32Array.from({ length: count }, (_, row) => (row % 9) / 9), values: { values, zone } },
    { color: new Uint8Array(own.buffer), colorFormat: 'rgba8', values: { values, zone } },
  ];
  for (const columns of sources) {
    const view = createTableClientDataView({ columns });
    view.addStyle({ channels: { color: { clamp: true, domain: [0, 1], field: 'values', op: 'continuous', range: ['#102030', '#ffeedd'] } }, id: 'ramp', when: { field: 'values', op: 'gt', value: 0.4 } });
    view.addStyle({ channels: { color: { op: 'constant', value: '#ff000080' }, opacity: { op: 'constant', value: 0.25 } }, id: 'zone', when: { field: 'zone', op: 'eq', value: 2 } });
    for (const mode of ['preserve', 'ignore'] as const) {
      view.replaceState({ ...view.getState(), sourceStyleMode: mode });
      const looks = getRowLooks(createTableViewReader({ view }, columns)(spec).columns);
      const plain = mode === 'preserve' ? getRowLooks(columns) : {};
      const { color, opacity } = view.evaluate().styles;
      for (let step = 0; step < 4000; step += 1) {
        const row = Math.floor(random() * count);
        assert.equal(looks.readColor!(row), color!.assigned[row] === 0 ? plain.readColor?.(row) ?? 0 : color!.values[row], `color of row ${row}`);
        assert.equal(looks.readOpacity!(row), opacity!.assigned[row] === 0 ? plain.readOpacity?.(row) ?? 1 : opacity!.values[row], `opacity of row ${row}`);
      }
    }
  }
}

console.log('Table search tests passed');
