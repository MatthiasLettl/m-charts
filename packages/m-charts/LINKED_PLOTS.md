<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Linked plots

`createPlotLink` connects scatter plots, lines, maps, histograms, parallel coordinates
and tables that show the same rows. A selection in one filters the others.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#the-box-while-dragging).

```html
<p><button id="clear" type="button">Show all</button> <span id="count" aria-live="polite">&nbsp;</span></p>
<div style="display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr))">
  <div id="scatter" style="height: 260px"></div>
  <div id="histogram" style="height: 260px"></div>
</div>
<div id="table" style="height: 240px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultHistogramAxes, createDefaultHistogramBindings, createDefaultScatterAxes,
  createDefaultScatterBindings, createDefaultScatterViewport, createDefaultTableBindings, createHistogramClientDataView,
  createHistogramPlot, createPlotLink, createScatterClientDataView, createScatterPlot, createTableClientDataView,
  createTableColumns, createTablePlot,
} from '@matthiaslettl/m-charts';

// 200,000 taxi rides. Row 5 is the same ride in all three charts.
const count = 200_000;
const ids = Array.from({ length: count }, (_, row) => `ride-${row}`);
const distance = new Float32Array(count);
const fare = new Float32Array(count);
const hour = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  hour[row] = (15 + (Math.random() + Math.random() + Math.random() - 1.5) * 10 + 24) % 24;
  distance[row] = -8 * Math.log(1 - Math.random());
  fare[row] = 3 + distance[row]! * (hour[row]! < 6 ? 3 : 2) + Math.random() * 6;
}

const points = { ids, x: distance, xKey: 'distance', y: { fare, hour } };
const scatterSpec = { xLabel: 'Distance in km', plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }] };
const dataDomain = calculateScatterDomain(points, scatterSpec);
const scatter = await createScatterPlot(document.querySelector<HTMLElement>('#scatter')!, {
  clientView: { view: createScatterClientDataView({ columns: points }) }, columns: points, spec: scatterSpec, dataDomain,
  viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
scatter.use(createDefaultScatterBindings());
scatter.use(createDefaultScatterAxes());

const parameters = [{ key: 'hour', kind: 'numeric' as const, label: 'Hour', domain: { min: 0, max: 24 } }];
const bars = { ids, parameters, valuesByParameter: { hour } };
const histogram = await createHistogramPlot(document.querySelector<HTMLElement>('#histogram')!, {
  clientView: { view: createHistogramClientDataView({ columns: bars }) }, columns: bars,
  spec: { mode: 'histogram', parameters, subplots: [{ id: 'hour', label: 'Hour', parameterKey: 'hour' }] },
  binSizes: [{ binSize: 1, mode: 'continuous', parameterKey: 'hour', subplotId: 'hour' }],
});
histogram.use(createDefaultHistogramBindings());
histogram.use(createDefaultHistogramAxes());

const rows = createTableColumns(points);
const table = await createTablePlot(document.querySelector<HTMLElement>('#table')!, {
  clientView: { view: createTableClientDataView({ columns: rows }) }, columns: rows,
});
table.use(createDefaultTableBindings());

const link = createPlotLink({ rowCount: count });
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.connect('table', table);
const showCount = () => {
  document.querySelector('#count')!.textContent = `${link.getCount().toLocaleString('en')} of ${count.toLocaleString('en')} rides`;
};
link.on('change', showCount);
document.querySelector('#clear')!.addEventListener('click', () => link.clear());
showCount();
```

Drag with the right button over the bars or the points. "Show all" clears the selections.

## Link charts

Row `i` must be the same record in every chart. Give each chart its own client view.
The link filters through it, next to the filters you set yourself:

```ts
const link = createPlotLink({ rowCount: columns.ids.length });
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.on('change', () => console.log(`${link.getCount()} rows match`));
```

`connect` returns a disposable that unlinks the chart. Disposing a chart unlinks it
too. Both also remove its selection.

Without `rowCount`, the link takes the number of rows from its charts and grows with
[live charts](STREAMING.md#link-live-charts).

`connect` throws for charts without a client view, with another number of rows, with a
`sourceIndex` column that reorders the rows and for bars that were counted before. It also throws when
a `validateWith` check of a view refuses the rows, and then changes nothing. Without `rowCount`, the number of
rows may differ as long as a linked live chart is still loading.

## How selections combine

Every linked plot, and every other source, has at most one selection. `resolve`
decides which rows a plot shows:

| `resolve` | A plot shows |
| --- | --- |
| `crossfilter` (default) | The rows that match the selections of all *other* plots. A plot does not filter itself, so you can still widen its selection. |
| `intersect` | The rows that match all selections. |
| `union` | The rows that match at least one selection. |
| `single` | The rows of the latest selection. A new one clears the one before. |

A selection can also just mark rows. `connect(id, plot, { filters: false })` shows a
plot the filtered rows, and keeps its own selection out of the link. That suits a
table where people pick rows to work with:

```ts
import {
  createDefaultTableBindings, createTableClientDataView, createTablePlot, type PlotLink, type TableColumns,
} from '@matthiaslettl/m-charts';

export async function addTable(host: HTMLElement, link: PlotLink, columns: TableColumns) {
  const table = await createTablePlot(host, { checkboxes: true, clientView: { view: createTableClientDataView({ columns }) }, columns });
  table.use(createDefaultTableBindings());
  link.connect('table', table, { filters: false });
  return table;
}
```

The subplots of one histogram share its selection. Use one histogram per
column when they should filter each other.

`getCount()` and `getRowMask()` without an id combine all selections. With an
id they answer for that plot. `getSelection(id)` returns the rows of one
selection. If you only want to know whether there is one, `hasSelection(id)`
does not list its rows.

## Select from your application

A selection does not need a plot or a mouse. Every id works, and the way to
combine rows is an argument, not a modifier key:

```ts
import { createPlotLink } from '@matthiaslettl/m-charts';

const link = createPlotLink({ rowCount: 1000 });
link.setSelection('list', [3, 5, 8]);
link.setSelection('list', [13], { kind: 'append' }); // or 'replace', 'intersect', 'subtract'
link.setSelection('search', [], { keepEmpty: true }); // no hits, so no rows
link.setSelection('search', null); // removes one selection
link.clear(); // removes all of them
```

Select rows of a linked plot through the link, or with the commands of the plot
such as `selectBins` or `setSelectedSourceIndices`. They replace a parallel
brush. The controlled option `selectedSourceIndices` only marks rows and does
not filter other plots. `connect` takes over what gestures and commands selected
before, unless the link already has a selection with this id.

A parallel brush or histogram bins without any rows leave the other plots
empty until you clear them, as the plot still shows the brush. An empty selection
in a scatter plot, a line plot, a map or a table removes the selection. So does `setSelection` without rows, as for a
list where nothing is selected. Pass `keepEmpty: true` where no rows means no
hits, as for a search or a filter.

Rows are row numbers or `{ mask }` with one bit per row. Always wrap a mask: on
its own, its words would count as row numbers. `createRowMask` and
`rowMaskToIndices` convert between the two.

With millions of selected rows, a mask is much faster than a list. `getSelectedRowMask(event, rowCount)`
reads one from `selectionchange`, and `plot.update(selectRowMask(mask, rowCount))` marks its rows in a
plot without a link.

## Previews

Linked plots follow a gesture while it runs. Histograms count ranges on one
column (a parallel axis or a histogram brush) from prepared tables, so each
step costs well under a millisecond at any size. Plots that draw single rows
follow at any size as well. With many rows they can be a few frames behind the
gesture, and plots that are out of view follow later. To let them change only at
the end of a gesture, set `previewRowLimit` to the number of rows from which that
should happen. The limit also applies to histograms with more than
64 colors, or with so many bins that a table would need more than 8 million cells.

A gesture prepares the tables with its start, on parallel coordinates with its
first move. To prepare them earlier, call `link.prepare(id)`, for example when
a chart scrolls into view. No hover is needed. `link.preview(id, rows)` shows a preview from
your own input. It ends with a selection for the same id, `link.clear()` or
`link.cancelPreview()`. One preview runs at a time, so another one takes its place.

A cancelled gesture changes nothing: `pointercancel`, `brushcancel` and
`link.cancelPreview()` drop the preview, and committed selections stay as they
are. Parallel coordinates have `commands.cancelBrushPreview()` for bindings of
your own.

## Select without blocking the page

`selectLassoAsync` and `selectRectangleAsync` on scatter plots, lines and maps find the
same rows as `selectLasso` and `selectRectangle`. WebGPU scatter plots search on
the GPU from 100,000 rows on. WebGL2, lines and maps search on the CPU in slices of
8 ms.

```ts
import { createDefaultScatterBindings, type ScatterPlotInstance } from '@matthiaslettl/m-charts';

declare const plot: ScatterPlotInstance;
const controller = new AbortController();
const selection = await plot.commands.selectRectangleAsync({
  bounds: { x: { max: 5, min: 0 }, y: { max: 10, min: 0 }, yKey: 'price' },
  kind: 'append', plotId: 'price', signal: controller.signal,
});
if (selection === null) console.log('Aborted, or replaced by a newer selection');

// The default gestures can use them too.
plot.use(createDefaultScatterBindings({ asyncSelection: true }));
```

An aborted or outdated search resolves to `null` and leaves the selection
alone. Heat maps select whole cells and still answer at once. Storing the
selected rows and updating linked plots stays on the main thread.

## Share one GPU device

By default every WebGPU plot has its own device and its own copy of the data.
Pass one `createSharedGpu()` to all of them to use a single device:

```ts
import { createSharedGpu } from '@matthiaslettl/m-charts';

const sharedGpu = createSharedGpu();
// await createScatterPlot(host, { ...options, sharedGpu });
// await createHistogramPlot(host, { ...options, sharedGpu });
console.log(sharedGpu.getDiagnostics().savedBytes);
```

Scatter plots that use the same typed array objects for `x` or `y` then also
share the uploaded columns. Do not change the content of these arrays in
place; pass a new array instead. `sharedGpu` is fixed at creation, and WebGL2
ignores it. The device closes with its last plot and opens again for the next.
If the device is lost, all of its plots are affected.

## What the link does and what stays in your application

| m-charts | Your application |
| --- | --- |
| Draw, zoom, hover and select | Load data and decide which charts to show |
| Combine selections and filter the linked plots | Search field, export and undo |
| Default gestures, replaceable through `plot.use(...)` | Which input means what, and when to select |
| Events and commands with explicit parameters | URL, permissions and storage |

Measured times are in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md).
The [live demo](https://m-charts.matthiaslettl.com/explorer) links these charts for a million rows, and for up to 100 million
if your computer allows it. Its button "Play through" moves a filter with every picture.

The ways to combine selections (crossfilter, intersect, union and single) and the
counts prepared in advance for instant previews follow ideas from
[Mosaic](https://idl.uw.edu/mosaic/) by the UW Interactive Data Lab. Such counts are also
described in [Falcon](https://doi.org/10.1145/3290605.3300924) by Dominik Moritz, Bill Howe
and Jeffrey Heer (2019). While a brush moves, only the rows that it adds or takes away are counted, an
idea from [Crossfilter](https://github.com/crossfilter/crossfilter). The code of m-charts is its own.

## Linked plots

How to use it is described in [Linked plots](#linked-plots).

### Create

`createPlotLink(options)`:

| Name | Type | Meaning |
| --- | --- | --- |
| `resolve` | `'crossfilter' \| 'intersect' \| 'single' \| 'union'` | Defaults to `crossfilter`. |
| `rowCount` | `number` | Number of rows that all linked charts share. Without it, the link reads the number from its charts and follows their streams. New rows wait until every linked stream has them, so that all charts show the same rows. Brushes on parallel axes and selected histogram bars also select among new rows. Any other selection is a list of rows and has none of them. |
| `previewRowLimit` | `number` | While a gesture is running, plots that draw single rows follow it up to this many rows. Above it they change when the gesture ends. Histograms follow ranges on one column at any size. Without a limit, plots with more than 10,000,000 rows follow as long as the browser keeps up. |

### Methods

| Name | Type | Meaning |
| --- | --- | --- |
| `connect` | `(id: string, plot: LinkablePlot, options?: PlotLinkConnectOptions) => Disposable` | Link a plot under an id. Its selections become the link's selections, and the link sets the row mask of its client view. Every plot needs its own view. Dispose the result to unlink the plot. |
| `clear` | `(id?: string) => void` | Remove one selection, or all of them. |
| `cancelPreview` | `() => void` | Drop a running preview. Committed selections stay as they are. |
| `dispose` | `() => void` | Disconnects all charts and clears the link. |
| `getCount` | `(id?: string) => number` | Number of rows that match, see `getRowMask`. |
| `getSelection` | `(id: string) => Uint32Array \| null` | The rows of one selection, or null when there is none. `hasSelection` does not list them. |
| `hasSelection` | `(id: string) => boolean` | Whether there is a selection with this id. |
| `getRowMask` | `(id?: string) => RowMask \| null` | The rows a plot shows because of the link, or null without a restriction. Without an id this combines all selections. |
| `on` | `(type: 'change', listener: (event: PlotLinkChangeEvent) => void) => Unsubscribe` | Calls the listener after every change. Returns a function that stops listening. |
| `prepare` | `(id: string, dimension?: string) => void` | Prepare instant previews before a gesture starts, for example when a view becomes visible. A gesture prepares them itself otherwise. `dimension` is a histogram subplot id or a parallel axis and defaults to all of the plot. |
| `preview` | `(id: string, rows: PlotLinkRows, options?: PlotLinkSelectionOptions) => void` | Show rows as if they were selected, until a selection with this id or `cancelPreview()`. |
| `setSelection` | `(id: string, rows: PlotLinkRows \| null, options?: PlotLinkSelectionOptions) => void` | Select rows from application code. The id can name a linked plot or any other source, such as a table or a form. An empty result removes the selection, unless `keepEmpty` is set. |

Options of `connect`:

| Name | Type | Meaning |
| --- | --- | --- |
| `filters` | `boolean` | False when the selection of this plot only marks rows and should not hide them in the other plots. The others still filter this one. Defaults to true. |

Options of `setSelection`:

| Name | Type | Meaning |
| --- | --- | --- |
| `keepEmpty` | `boolean` | Whether a result without rows still counts and hides every row, for example for a search without hits. By default it removes the selection. |
| `kind` | `'replace' \| 'append' \| 'intersect' \| 'subtract'` | How the rows combine with the selection of the same id. `replace` by default. |

### The event `change`

| Name | Type | Meaning |
| --- | --- | --- |
| `id` | `string \| null` | The changed selection, or null when several changed at once, for example with `single`. |

### Masks

| Function | Result |
| --- | --- |
| `createRowMask(rows, rowCount)` | One bit per row |
| `countRowMask(mask)` | How many rows are marked |
| `rowMaskToIndices(mask)` | Their row numbers |
| `selectRowMask(mask, rowCount)` | The rows as an option for `plot.update` of any chart |
| `getSelectedRowMask(event, rowCount)` | The rows of a `selectionchange` event of any chart |
