<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Filters, calculated fields and styles

A **client data view** sits between your columns and a chart. It keeps the source as it
is, and describes on top which rows to show, which fields to compute and how rows look.
Changing it needs no server and does not load the data into the graphics card again.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#the-box-while-dragging).

```html
<label>Show fares up to <input id="limit" type="range" min="5" max="120" value="120" /> $<output id="value">120</output></label>
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterClientDataView, createScatterPlot,
} from '@matthiaslettl/m-charts';

const count = 500_000;
const distance = new Float32Array(count);
const fare = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  distance[row] = 30 * Math.random() ** 2;
  fare[row] = 3 + distance[row]! * (1.6 + Math.random() * 1.6) + Math.random() * 6;
}
const columns = {
  ids: Array.from({ length: count }, (_, row) => `ride-${row}`), x: distance, xKey: 'distance', y: { fare },
};
const view = createScatterClientDataView({ columns });

// A field that is not in the data: the price per kilometer. Points take their color from it.
view.addTransformation({
  id: 'per-km', op: 'calculate', output: 'perKm',
  expression: { op: 'divide', left: { op: 'field', field: 'fare' }, right: { op: 'field', field: 'distance' } },
});
view.addStyle({
  id: 'price', channels: { color: { op: 'continuous', field: 'perKm', domain: [1.5, 5], range: ['#3b82f6', '#e11d48'] } },
});

const spec = { xLabel: 'Distance in km', plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }] };
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  clientView: { view }, columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain),
  mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes());

const setLimit = (value: number) => {
  document.querySelector('#value')!.textContent = String(value);
  if (view.getFilters().length) view.removeFilter('limit');
  view.addFilter({ id: 'limit', predicate: { op: 'lte', field: 'fare', value } });
};
document.querySelector<HTMLInputElement>('#limit')!.addEventListener('input', (event) => {
  setLimit(Number((event.target as HTMLInputElement).value));
});
```

Use one when people explore the same data for a while. If your server prepares what to
show, you do not need it.

## Create and attach

Each chart has its own function to create a view. Pass the view when you create the chart:

```ts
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
[live chart](STREAMING.md#filter-compute-and-style-live-rows) makes a view for its growing rows
itself, and bars that you counted yourself take none.

## Filter

Each filter has an id, so that you can change or remove it later. Several filters all have
to match:

```ts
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

```ts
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

```ts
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

```ts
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

```ts
const { selectedSourceIndices } = plot.commands.getStateSnapshot();
view.addFilter({
  id: 'selection', predicate: { op: 'in', field: 'row', values: Array.from(selectedSourceIndices) },
});
```

It needs a field with the row number: `row: { kind: 'numeric', values: rowNumbers }`. For
rows that you know as numbers and that need not be saved, `view.setRowMask(mask)` is
faster:

```ts
import { createRowMask, getSelectedRowMask } from '@matthiaslettl/m-charts';

view.setRowMask(createRowMask(foundRows, view.dataset.rowCount));
view.setRowMask(null); // shows all again

// Keeps what somebody has selected last, also with millions of rows
let selected = createRowMask([], view.dataset.rowCount);
plot.on('selectionchange', (event) => { selected = getSelectedRowMask(event, view.dataset.rowCount); });
keepButton.addEventListener('click', () => view.setRowMask(selected));
```

To let the selection of one chart filter others, [link them](LINKED_PLOTS.md#linked-plots).

## Save and restore

```ts
const saved = JSON.stringify(view.exportState());
view.replaceState(JSON.parse(saved));
```

The state contains the rules, not the data. Pass `datasetKey` and `datasetVersion` when you
create the view, and it rejects rules for other data.

## Without blocking the page

Most changes take a few milliseconds, also with millions of rows, so you rarely need this. If many rules for
many rows take longer, a worker keeps the page responsive:

```ts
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

## Client data view

How to use it is described in [Filters, calculated fields and styles](#filters-calculated-fields-and-styles).

### Create

The functions `createScatterClientDataView`, `createLineClientDataView`, `createMapClientDataView`,
`createHistogramClientDataView`, `createParallelClientDataView` and `createTableClientDataView` take
`columns`, for parallel coordinates `buffers`, and the options below except `dataset`.
`createClientDataView` takes a dataset that you put together yourself.

| Name | Type | Meaning |
| --- | --- | --- |
| `dataset` (required) | `ClientDataSet` | The columns the view reads. |
| `asyncEvaluator` | `ClientDataAsyncEvaluator` | Evaluates in a worker instead of on the main thread. |
| `onListenerError` | `(error: unknown, event: ClientDataViewChangeEvent) => void` | Receives subscriber errors after commit; other subscribers still run. Defaults to console.error. |
| `state` | `Partial<Omit<ClientDataViewState, 'revision' \| 'version'>>` | Filters, transformations and styles to start with. |

A field in `fields`:

| Name | Type | Meaning |
| --- | --- | --- |
| `kind` | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | How the values are read: as numbers, categories, booleans or times. |
| `values` | `ClientDataFieldValues` | One value per source row. After you write other values into the same array, call `updateFields` of the view, which remembers its results. |

### Methods

| Name | Type | Meaning |
| --- | --- | --- |
| `dataset` | `ClientDataSet` | The columns this view reads. They are never changed. |
| `addFilter` | `(filter: ClientDataFilter) => void` | Adds a filter at the end of the list. Throws when the id is taken. |
| `addStyle` | `(style: ClientStyleRule) => void` | Adds a style rule at the end of the list. Later rules win. |
| `addTransformation` | `(transformation: ClientDataTransformation) => void` | Adds a calculated field at the end of the list. Later steps can read it. |
| `evaluate` | `() => ClientDataViewEvaluation` | Runs the current filters, calculations and styles and returns the result. On a cross-origin isolated page, results with a million rows and more can be in shared memory. |
| `validateWith` | `(validator: (evaluation: ClientDataViewEvaluation, state: ClientDataViewState) => void) => ClientDataViewUnsubscribe` | Reject a mutation before it becomes visible to any subscriber. |
| `exportState` | `() => ClientDataViewState` | A detached copy of the state that can be stored as JSON. |
| `getFilters` | `() => ClientDataFilter[]` | The current filters, in order, as a frozen snapshot. |
| `getState` | `() => Readonly<ClientDataViewState>` | The current state as a frozen snapshot. |
| `getStyles` | `() => ClientStyleRule[]` | The current style rules, in order, as a frozen snapshot. |
| `getTransformations` | `() => ClientDataTransformation[]` | The current transformations, in order, as a frozen snapshot. |
| `on` | `(event: 'change' \| 'filterchange' \| 'stylechange' \| 'transformationchange', listener: ClientDataViewListener) => ClientDataViewUnsubscribe` | Calls the listener after a change. Returns a function that stops listening. |
| `removeFilter` | `(id: string) => void` | Removes the filter with this id. |
| `removeStyle` | `(id: string) => void` | Removes the style rule with this id. |
| `removeTransformation` | `(id: string) => void` | Removes the transformation with this id. |
| `reorderFilters` | `(ids: string[]) => void` | Puts the filters in this order. Pass every id once. |
| `reorderStyles` | `(ids: string[]) => void` | Puts the style rules in this order. Pass every id once. |
| `reorderTransformations` | `(ids: string[]) => void` | Puts the transformations in this order. Pass every id once. |
| `replaceState` | `(state: ClientDataViewState) => void` | Replaces the whole state in one step, for example with a stored one. |
| `replaceStateAsync` | `(state: ClientDataViewState) => Promise<boolean>` | Atomic worker evaluation. Resolves false if superseded by another mutation. |
| `batchAsync` | `(action: () => void) => Promise<boolean>` | Stage ordinary mutations synchronously, evaluate once in the configured worker. |
| `updateFields` | `(fields: Readonly<Record<string, ClientDataField>>, datasetVersion?: string) => void` | Replace same-row metadata columns; attached plots validate their mappings first. Pass the same arrays again after you wrote other values into them. Only what follows from these columns is worked out again. An empty object works everything out again. |
| `dispose` | `() => void` | Releases the optional evaluator and all subscriptions. Dispose plots first. |
| `setRowMask` | `(mask: Uint32Array \| null) => void` | Show only the marked rows, in addition to the view's own filters. One bit per source row, least significant bit first; `null` removes the mask. The view keeps the array, so pass a new one for each change. Transformations and styles keep the values they have without the mask, and `exportState()` does not contain it. Emits `change` and `filterchange` with the operation `replace` and no `targetId`. |
| `updateFilter` | `(id: string, filter: ClientDataFilter) => void` | Replaces the filter with this id and keeps its position. |
| `updateStyle` | `(id: string, style: ClientStyleRule) => void` | Replaces the style rule with this id and keeps its position. |
| `updateTransformation` | `(id: string, transformation: ClientDataTransformation) => void` | Replaces the transformation with this id and keeps its position. |

### Filters

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Unique id among all filters, transformations and styles. |
| `predicate` (required) | `ClientDataPredicate` | Rows that match stay visible. |
| `stage` | `'source' \| 'transformed'` | Defaults to source. Transformed filters do not feed back into differences. |
| `enabled` | `boolean` | `false` keeps it in the list without using it. |

```ts
type ClientDataPredicate = { op: 'compare'; left: ClientDataExpression; right: ClientDataExpression; comparison: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' } | { op: 'contains' | 'startsWith' | 'endsWith'; field: string; value: string; caseSensitive?: boolean } | { op: 'and'; args: ClientDataPredicate[] } | { op: 'or'; args: ClientDataPredicate[] } | { op: 'not'; arg: ClientDataPredicate } | { op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'; field: string; value: ClientDataScalar } | { op: 'between'; field: string; min: ClientDataScalar; max: ClientDataScalar; inclusive?: boolean } | { op: 'in' | 'notIn'; field: string; values: ClientDataScalar[] } | { op: 'pointInPolygon'; points: { x: number; y: number }[]; xField: string; yField: string } | { op: 'isNull' | 'isValid'; field: string }
```

- `and` without conditions is true, `or` without conditions is false.
- `between` includes both ends, unless `inclusive` is `false`.
- Categories compare exactly: `1` is not `'1'`.
- Times take nanoseconds since 1970 as text or a safe integer.
- `in` without values matches nothing. `notIn` without values matches all that are not missing.

### Calculated fields

```ts
type ClientDataTransformation = { op: 'calculate'; id: string; enabled?: boolean; output: string; expression: ClientDataExpression } | ClientDataAffineTransformation | ClientDataDifferenceTransformation
```

```ts
type ClientDataExpression = { op: 'field'; field: string } | { op: 'literal'; value: ClientDataScalar | null } | { op: 'add' | 'subtract' | 'multiply' | 'divide' | 'modulo' | 'power' | 'min' | 'max'; left: ClientDataExpression; right: ClientDataExpression } | { op: 'abs' | 'negate' | 'log' | 'log10' | 'sqrt' | 'exp' | 'round' | 'floor' | 'ceil' | 'lower' | 'upper' | 'trim'; input: ClientDataExpression } | { op: 'coalesce' | 'concat'; args: ClientDataExpression[] } | { op: 'case'; branches: { when: ClientDataPredicate; value: ClientDataExpression }[]; fallback: ClientDataExpression }
```

A result that does not exist, such as a division by zero, is missing. `concat` treats missing
parts as empty.

### Styles

| Name | Type | Meaning |
| --- | --- | --- |
| `channels` (required) | `Partial<Readonly<Record<ClientStyleChannel, ClientStyleExpression>>>` | Color, opacity, size, shape or rotation to set. |
| `id` (required) | `string` | Unique id among all filters, transformations and styles. |
| `enabled` | `boolean` | `false` keeps it in the list without using it. |
| `when` | `ClientDataPredicate` | Only styles rows that match. Styles all rows without it. |

```ts
type ClientStyleExpression = { op: 'field'; field: string } | { op: 'constant'; value: ClientStyleValue } | { op: 'categorical'; field: string; values?: Readonly<Record<string, ClientStyleValue>>; fallback?: ClientStyleExpression } | { op: 'hashedColor'; field: string } | { clamp?: boolean; domain: [number, number]; field: string; op: 'continuous'; range: [ClientStyleValue, ClientStyleValue] } | { branches: { value: ClientStyleExpression; when: ClientDataPredicate }[]; fallback?: ClientStyleExpression; op: 'case' }
```

| Chart | Looks it can draw |
| --- | --- |
| Scatter | `color`, `opacity`, `size`, `shape`, `rotation` |
| Lines | `color`, `opacity`, `size` as the width of the line |
| Map | `color`, `opacity`, `size`, `shape`, `rotation` |
| Histogram, parallel coordinates, table | `color`, `opacity` |

### Which field a chart draws

`clientView` takes the view and, optionally, other names for what the chart draws. They cannot
change later.

| Chart | Names |
| --- | --- |
| Scatter, lines, map | `xField`, `yFieldByKey` |
| Histogram | `fieldByParameter` |
| Parallel coordinates | `fieldByAxis` |
| Table | `fieldByKey` |
