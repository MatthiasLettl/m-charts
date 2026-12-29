import assert from 'node:assert/strict';

import { countRowMask, createRowMask, type RowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { countSelectedRows, createSelectionMarks, searchSelectionMarks } from '../../packages/m-charts/src/m-table/core/levels.ts';
import { filterOrder, hasRow, type TableRowOrder } from '../../packages/m-charts/src/m-table/core/rows.ts';
import { createSearchedOrder } from '../../packages/m-charts/src/m-table/core/search.ts';
import { sortRows, type TableSortKey } from '../../packages/m-charts/src/m-table/core/sort.ts';
import { runNow } from '../../packages/m-charts/src/m-table/core/work.ts';
import { createTableSources } from './fixtures/tableSources.ts';

let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const count = 40_000;
const sources = createTableSources(count, random);
type Kind = keyof typeof sources;
// Without them, only a small set of rows would be sorted at once.
const limits = { flips: 200, listed: 200, page: 100, sample: 2000, sorted: 300 };
const rows = Array.from({ length: count }, (_, row) => row);
const selectRows = (isSelected: (row: number) => boolean): RowMask => createRowMask(rows.filter(isSelected), count);

function createSelections(order: TableRowOrder): Record<string, RowMask> {
  const [from, to] = [random(), random()].map((share) => Math.floor(share * order.count)).sort((left, right) => left - right) as [number, number];
  return {
    all: selectRows(() => true), early: selectRows((row) => row < 9000 && row % 3 === 0), none: selectRows(() => false),
    page: order.mark(from, to, count), row: selectRows((row) => row === order.getRow(from)), scattered: selectRows(() => random() < 0.2),
  };
}

// The marks at the scrollbar are at the same pixels as those from a list of all rows, and as strong.
{
  const kinds = Object.keys(sources) as Kind[];
  const filter = selectRows((row) => row % 3 === 0 || (row >>> 10) % 5 === 1);
  const sorts = kinds.flatMap((first, index): Kind[][] => {
    const [second, third] = [kinds[(index * 5 + 3) % kinds.length]!, kinds[(index * 3 + 7) % kinds.length]!];
    return [[first], [first, second], [second, first, third]];
  });
  const lengths = [37, 1, 120];
  let foundCount = 0;
  for (const [index, names] of sorts.entries()) {
    const keys: TableSortKey[] = names.map((name) => ({ isDescending: random() < 0.5, source: sources[name] }));
    const mask = index % 2 === 0 ? null : filter;
    const order = runNow(filterOrder(runNow(sortRows(keys, count, 'en')), mask, count));
    // With some rows to list, or numbers to count.
    const search = createSearchedOrder(keys, mask, count, 'en', { ...limits, listed: index % 5 === 0 ? count : 200 })!;
    for (const [at, [name, selected]] of Object.entries(createSelections(order)).entries()) {
      // With more pixels than blocks of rows, each row counts on its own.
      const length = at === 5 && index % 4 === 0 ? 900 : lengths[(index + at) % 3]!;
      const label = `${names.join()} ${keys.map(({ isDescending }) => isDescending).join()} ${name} ${length}`;
      // Some columns need a list, or one for each part of the rows.
      const canList = at % 2 === 0;
      const found = runNow(searchSelectionMarks(search, selected, length, canList));
      const total = countRowMask(mask === null ? selected : selected.map((word, place) => word & mask[place]!));
      assert.equal(search.countRows(selected), total, label);
      const shown = search.within(selected);
      assert.deepEqual([...shown.read(0, Math.min(150, shown.count))], [...order.read(0, order.count)].filter((row) => hasRow(selected, row)).slice(0, 150), label);
      if (found === null) {
        assert.ok(names.includes('bigint') && canList, label);
        continue;
      }
      foundCount += 1;
      const counts = runNow(countSelectedRows(order, selected));
      const marks = createSelectionMarks(order, selected, counts, length);
      assert.equal(found.total, total, label);
      assert.equal(found.shares.length, length);
      found.shares.forEach((share, pixel) => {
        const isSame = share > 0 === marks[pixel]! > 0 && Math.abs(share - marks[pixel]!) < 1e-4;
        assert.ok(isSame, `${label}: ${share} instead of ${marks[pixel]} at pixel ${pixel}`);
      });
    }
  }
  assert.ok(foundCount > 150);
}

console.log('Table selection mark tests passed');
