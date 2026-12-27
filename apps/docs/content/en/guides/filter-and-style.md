---
title: Filters, calculated fields and styles
description: Filter rows, compute new fields and style by rule in the browser, without touching the source data.
---

A **client data view** sits between your columns and a chart. It keeps the source as it
is, and describes on top which rows to show, which fields to compute and how rows look.
Changing it needs no server and does not load the data into the graphics card again.

::example{name="filter" height="460"}

Use one when people explore the same data for a while. If your server prepares what to
show, you do not need it.

## Create and attach

Each chart has its own function to create a view. Pass the view when you create the chart:

```ts create
const view = createScatterClientDataView({
  columns,
  fields: {
    // Columns that the chart does not draw, for filters and colors.
    driver: { kind: 'categorical', values: drivers },
    isShared: { kind: 'boolean', values: sharedRides },
  },
});
const plot = await createScatterPlot(host, { ...options, clientView: { view }, columns });
```

| Chart | Function | Fields that already exist |
| --- | --- | --- |
| Scatter | `createScatterClientDataView` | `xKey`, or `x` without one, and the keys of `y` |
| Lines | `createLineClientDataView` | As for scatter, and `series` |
| Map | `createMapClientDataView` | As for scatter, and `series` |
| Histogram | `createHistogramClientDataView` | The keys of `valuesByParameter` |
| Parallel coordinates | `createParallelClientDataView` | The axes |
| Table | `createTableClientDataView` | The columns |

A view belongs to one set of rows. For new rows, create a new view and a new chart. A
[live chart](/guides/streaming/#filter-compute-and-style-live-rows) makes a view for its growing rows
itself, and bars that you counted yourself take none.

## Filter

Each filter has an id, so that you can change or remove it later. Several filters all have
to match:

```ts filters
view.addFilter({ id: 'fare', predicate: { op: 'between', field: 'fare', min: 5, max: 80 } });
view.addFilter({
  id: 'drivers',
  predicate: {
    op: 'or',
    args: [
      { op: 'in', field: 'driver', values: ['Kim', 'Lee'] },
      { op: 'startsWith', field: 'driver', value: 'A', caseSensitive: false },
    ],
  },
});
view.updateFilter('fare', { id: 'fare', predicate: { op: 'gte', field: 'fare', value: 10 } });
view.removeFilter('drivers');
```

| Conditions | |
| --- | --- |
| Compare | `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `between` |
| Lists | `in`, `notIn` |
| Text | `contains`, `startsWith`, `endsWith` |
| Missing values | `isNull`, `isValid` |
| Shapes | `pointInPolygon` |
| Combine | `and`, `or`, `not` |
| Two fields | `compare` with two expressions |

Missing values match no condition except `isNull`. `not` turns the whole result around, so
`not` around `eq` includes missing values. Add `isValid` if you do not want them.

`{ ...filter, enabled: false }` keeps a filter in the list without using it.

## Compute new fields

```ts calculate
view.addTransformation({
  id: 'per-km', op: 'calculate', output: 'perKm',
  expression: { op: 'divide', left: { op: 'field', field: 'fare' }, right: { op: 'field', field: 'distance' } },
});
```

- **`calculate`** takes an expression of `add`, `subtract`, `multiply`, `divide`, `modulo`,
  `power`, `min`, `max`, `abs`, `negate`, `log`, `log10`, `sqrt`, `exp`, `round`, `floor`,
  `ceil`, `lower`, `upper`, `trim`, `concat`, `coalesce` and `case`.
- **`affine`** computes `factor * input + offset`.
- **`difference`** subtracts the row before or after, optionally per group and in the order
  of another field:

```ts difference
view.addTransformation({
  id: 'change', op: 'difference', input: 'fare', output: 'change', direction: 'backward',
  orderBy: 'distance', partitionBy: ['driver'], missingValue: 'null',
});
```

A computed field works like any other. To draw one, map it when you create the chart:
`clientView: { view, yFieldByKey: { fare: 'perKm' } }`. With `output: 'fare'` it takes the
place of the original in the chart, while your array stays as it is.

## Style by rule

A rule sets `color`, `opacity`, `size`, `shape` or `rotation`. Where several rules match, the
last one wins, for each of these on its own:

```ts styles
view.addStyle({
  id: 'look',
  channels: {
    color: { op: 'hashedColor', field: 'driver' }, // the same driver always gets the same color
    size: { op: 'continuous', field: 'fare', domain: [0, 100], range: [2, 9] },
    opacity: {
      op: 'case',
      branches: [{ when: { op: 'eq', field: 'isShared', value: true }, value: { op: 'constant', value: 1 } }],
      fallback: { op: 'constant', value: 0.25 },
    },
  },
});
```

`categorical` assigns a value to each category, and `field` reads the look from a field.
Lines use `size` as their width. Histograms, parallel coordinates and tables use `color`
and `opacity`.

What no rule sets comes from your style columns. To start from the theme instead, set
`sourceStyleMode: 'ignore'`.

## The order

1. Filters on the source, which is the default.
2. Computed fields, in their order. A difference only sees the rows that are left.
3. Filters with `stage: 'transformed'`. They can use computed fields.
4. Styles, in their order.

## Keep or remove a selection

A selection does not filter by itself. This keeps only the selected rows:

```ts keep
const { selectedSourceIndices } = plot.commands.getStateSnapshot();
view.addFilter({
  id: 'selection', predicate: { op: 'in', field: 'row', values: Array.from(selectedSourceIndices) },
});
```

It needs a field with the row number: `row: { kind: 'numeric', values: rowNumbers }`. For
rows that you know as numbers and that need not be saved, `view.setRowMask(mask)` is
faster:

```ts mask
import { createRowMask, getSelectedRowMask } from '@matthiaslettl/m-charts';

view.setRowMask(createRowMask(foundRows, view.dataset.rowCount));
view.setRowMask(null); // shows all again

// Keeps what somebody has selected last, also with millions of rows
let selected = createRowMask([], view.dataset.rowCount);
plot.on('selectionchange', (event) => { selected = getSelectedRowMask(event, view.dataset.rowCount); });
keepButton.addEventListener('click', () => view.setRowMask(selected));
```

To let the selection of one chart filter others, [link them](/guides/linked-plots/).

## Save and restore

```ts save
const saved = JSON.stringify(view.exportState());
view.replaceState(JSON.parse(saved));
```

The state contains the rules, not the data. Pass `datasetKey` and `datasetVersion` when you
create the view, and it rejects rules for other data.

## Without blocking the page

Most changes take a few milliseconds, also with millions of rows, so you rarely need this. If many rules for
many rows take longer, a worker keeps the page responsive:

```ts worker
import { createClientDataViewWorkerEvaluator, createScatterClientDataView } from '@matthiaslettl/m-charts';

const worker = new Worker(
  new URL('@matthiaslettl/m-charts/client-data-view/worker', import.meta.url), { type: 'module' },
);
const view = createScatterClientDataView({
  columns, asyncEvaluator: createClientDataViewWorkerEvaluator(worker),
});
const isApplied = await view.batchAsync(() => {
  view.addFilter({ id: 'fare', predicate: { op: 'gte', field: 'fare', value: 10 } });
  view.addFilter({ id: 'distance', predicate: { op: 'lt', field: 'distance', value: 30 } });
});
```

`batchAsync` computes several changes at once. `isApplied` is `false` if a newer change
overtook this one. The worker keeps a copy of the columns, which needs memory. Some
bundlers want the path of a worker file instead: create one with
`import '@matthiaslettl/m-charts/client-data-view/worker'` in it.
