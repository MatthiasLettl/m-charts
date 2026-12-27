import assert from 'node:assert/strict';

import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { createTableClientDataView, createTableViewReader, getRowLooks } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import { createColumnSource } from '../../packages/m-charts/src/m-table/core/columns.ts';
import { filterOrder, hasRow } from '../../packages/m-charts/src/m-table/core/rows.ts';
import { createSearchedOrder } from '../../packages/m-charts/src/m-table/core/search.ts';
import { sortRows, type TableSortKey } from '../../packages/m-charts/src/m-table/core/sort.ts';
import type { TableColumns, TablePlotSpec } from '../../packages/m-charts/src/m-table/core/types.ts';
import { runNow } from '../../packages/m-charts/src/m-table/core/work.ts';

let state = 5;
const random = () => (state = (state * 1_103_515_245 + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

// Single pages of an order equal the same positions of the whole order, for every kind of column, with ties, gaps and filters.
{
  const count = 40_000;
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
  const sources = {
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
  const kinds = Object.keys(sources) as (keyof typeof sources)[];
  const limits = { flips: 200, page: 100, sample: 500, sorted: 900 };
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
