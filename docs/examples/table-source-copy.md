# Table Source-Copy Example

Copy `plot-engine`, `client-data-view`, `xy-plot`, `m-table/core` and
`m-table/engine` from `packages/m-charts/src` to `src/vendor/m-charts`, with their
relative layout. Rewrite the import prefix to match your host file. Add
`m-table/adapters` for live data.

```ts
import type { TableColumns, TableColumnState, TablePlotSpec } from './vendor/m-charts/m-table/core/index.js';
import { createDefaultTableBindings, createTablePlot } from './vendor/m-charts/m-table/engine/index.js';

const STORAGE_KEY = 'orders-table';

export function mountTableExample(host: HTMLDivElement): () => void {
  const columns: TableColumns = {
    ids: ['row-1', 'row-2', 'row-3'],
    values: {
      customer: ['Ada', 'Grace', 'Linus'],
      total: new Float64Array([1200, 80.5, 430]),
    },
  };
  const spec: TablePlotSpec = {
    columns: [
      { key: 'customer', label: 'Customer', pinned: true },
      { bar: true, key: 'total', label: 'Total', unit: '€' },
    ],
  };
  const stored = localStorage.getItem(STORAGE_KEY);

  const plot = createTablePlot(host, {
    columnLayout: stored === null ? undefined : JSON.parse(stored) as TableColumnState[],
    columns,
    label: 'Orders',
    spec,
  });
  plot.use(createDefaultTableBindings());
  plot.on('selectionchange', ({ sourceIndices }) => console.log(sourceIndices));
  plot.on('columnlayoutchange', ({ layout, phase }) => {
    if (phase === 'commit') localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  });

  return () => plot.dispose();
}
```

The host needs a height. See [TABLE.md](../../packages/m-charts/TABLE.md) for the API.
