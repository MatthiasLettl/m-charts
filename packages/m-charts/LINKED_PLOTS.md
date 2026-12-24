# Linked plots

`createPlotLink` connects scatter plots, lines, maps, histograms, parallel
coordinates and tables that show the same rows. A selection in one plot filters the others.

- [Link plots](#link-plots)
- [How selections combine](#how-selections-combine)
- [Select from your application](#select-from-your-application)
- [Previews](#previews)
- [Select without blocking the page](#select-without-blocking-the-page)
- [Share one GPU device](#share-one-gpu-device)
- [What the link does and what stays in your application](#what-the-link-does-and-what-stays-in-your-application)

## Link plots

Row `i` must be the same record in every plot. Give each plot its own client
view: the link filters through it, next to the filters you set yourself.

```ts
import {
  createDefaultHistogramBindings, createDefaultScatterBindings, createHistogramClientDataView, createHistogramPlot,
  createPlotLink, createScatterClientDataView, createScatterPlot,
} from '@matthiaslettl/m-charts';

const ids = ['A', 'B', 'C', 'D'];
const price = new Float32Array([4, 9, 14, 30]);
const weight = new Float32Array([0.2, 0.5, 0.9, 2]);

const points = { ids, x: weight, y: { price } };
const scatter = await createScatterPlot(document.querySelector<HTMLElement>('#scatter')!, {
  axisMode: 'xy', clientView: { view: createScatterClientDataView({ columns: points }) }, columns: points, mode: 'select',
  spec: { plots: [{ id: 'price', label: 'Price', yKey: 'price' }], xLabel: 'Weight' },
  viewport: { x: { max: 2, min: 0 }, yByPlot: { price: { max: 30, min: 0 } } },
});
const parameters = [{ domain: { max: 30, min: 0 }, key: 'price', kind: 'numeric' as const, label: 'Price' }];
const bars = { ids, parameters, valuesByParameter: { price } };
const histogram = await createHistogramPlot(document.querySelector<HTMLElement>('#histogram')!, {
  clientView: { view: createHistogramClientDataView({ columns: bars }) }, columns: bars,
  spec: { mode: 'histogram', parameters, subplots: [{ id: 'price', label: 'Price', parameterKey: 'price' }] },
});
scatter.use(createDefaultScatterBindings());
histogram.use(createDefaultHistogramBindings());

const link = createPlotLink({ rowCount: ids.length });
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.on('change', () => console.log(`${link.getCount()} rows match`));
```

`connect` returns a disposable that unlinks the plot. Disposing a plot unlinks
it too. Both also remove its selection. `connect` throws for plots without a
client view, with another number of rows, with a `sourceIndex` column that
reorders the rows, for streaming plots and for pre-aggregated bars. It also
throws when a `validateWith` check of a view refuses the rows, and then changes
nothing. When a check refuses a later selection, that call throws, while the
selection counts and the other plots follow it.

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
selection.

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

## Previews

Linked plots follow a gesture while it runs. Histograms count ranges on one
column (a parallel axis or a histogram brush) from prepared tables, so each
step costs well under a millisecond at any size. Plots that draw single rows
follow up to `previewRowLimit` rows, 1,000,000 by default, and change at the
end of the gesture above it. The same limit applies to histograms with more than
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
The [live demo](https://m-charts.matthiaslettl.com/explorer) links these charts for a million rows.

The ways to combine selections (crossfilter, intersect, union and single) and the
counts prepared in advance for instant previews follow ideas from
[Mosaic](https://idl.uw.edu/mosaic/) by the UW Interactive Data Lab. The code of
m-charts is its own.
