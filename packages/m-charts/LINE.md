# Lines and areas

`createLinePlot` draws lines and filled areas over a shared X axis, on WebGPU or
WebGL2. It has the data format, gestures, commands and events of the
[scatter plot](SCATTER.md), so an application can switch between the two or show
both over the same columns.

- [Draw lines](#draw-lines)
- [Data](#data)
- [Several lines](#several-lines)
- [Colors, widths and dashes](#colors-widths-and-dashes)
- [Areas](#areas)
- [Gaps](#gaps)
- [Many points](#many-points)
- [Hover, selection and gestures](#hover-selection-and-gestures)
- [Axes, legend and reference lines](#axes-legend-and-reference-lines)
- [Filters and linked plots](#filters-and-linked-plots)
- [Live data](#live-data)
- [Options](#options)
- [Fixed renderers and source copies](#fixed-renderers-and-source-copies)

## Draw lines

```ts
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
} from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['A', 'B', 'C', 'D'],
  x: new Float64Array([0, 1, 2, 3]),
  y: { indoor: new Float32Array([20.5, 21, 21.4, 21.2]), outdoor: new Float32Array([4, 6.5, 9, 7.5]) },
};
const spec = {
  xLabel: 'Hour',
  plots: [{ id: 'temperature', label: 'Temperature', lines: [{ yKey: 'indoor' }, { yKey: 'outdoor' }] }],
};
const dataDomain = calculateLineDomain(columns, spec);
const plot = await createLinePlot(host, {
  columns, spec, dataDomain, viewport: createDefaultLineViewport(dataDomain),
  mode: 'select', axisMode: 'xy',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes()); // optional
```

Startup, fallback and `renderer` work as in [Choosing a renderer](PLOTS.md).

## Data

| Column | Meaning |
| --- | --- |
| `ids` | One ID per row. |
| `x` | `Float32Array` or `Float64Array`. Use `Float64Array` for timestamps. |
| `y` | One array per key. |
| `series` | Optional codes from 0. Rows with the same code form one line. |
| `color` with `colorFormat`, `opacity`, `width` | Optional looks of single rows. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` and the other scatter columns | As in the [scatter plot](SCATTER.md#data-contract). |

Rows can come in any order. The plot sorts them by X for itself and leaves your
arrays alone. Events and selections use your row numbers. Rows that are already
sorted, also within each series, start faster.

For new data pass a new `columns` object to `plot.update({ columns })`, even if
it holds the same arrays.

## Several lines

Each entry of `spec.plots` is a subplot. All of them share the X axis.

**One column per line.** List the columns in `lines`. A subplot with a single
line can give `yKey` instead, like a scatter plot.

**One row per value and series**, as databases often return it. Set
`columns.series` to a code per row. Every line of the spec is then drawn once
per series, and `spec.series` names and styles the codes:

```ts
const columns = {
  ids, x: time, y: { load },
  series: new Uint16Array([0, 1, 0, 1]), // two machines
};
const spec = {
  xLabel: 'Time',
  plots: [{ id: 'load', label: 'Load', yKey: 'load' }],
  series: [{ label: 'Machine A' }, { label: 'Machine B', dash: 'dashed' }],
};
```

`plot.commands.getLines()` returns the label, ID and looks of every line.

## Colors, widths and dashes

| Setting | Per line (`lines`, `series`) | Per row (`columns`) | For all |
| --- | --- | --- | --- |
| Color | `color: [r, g, b, a]` from 0 to 255 | `color` | `theme.lineColors` |
| Opacity | `opacity` | `opacity` | `opacityScale` |
| Width in CSS pixels | `width`, 1.5 by default | `width` | `lineWidthScale` |
| Line type | `dash: 'solid' \| 'dashed' \| 'dotted' \| 'dash-dot'` | | |

A row sets the look of the line from itself to the next row, and wins over the
line. A color with alpha 0 or a width of 0 keeps the look of the line.
Lines without a color take the next one of `theme.lineColors`. The default
colors are chosen for light backgrounds. Pass `DEFAULT_LINE_COLORS_DARK` on dark
ones. To keep the colors while you hide lines, set them yourself.

Dashes need room. A line that moves up and down within every few pixels is drawn
solid, and gets its dashes back when you zoom in.

## Areas

`visualizationMode: 'area'` also fills the space between each line and
`areaBaseline`. The baseline is 0 by default. Pass another value, or `'bottom'`
or `'top'` for an edge of the plot. `areaOpacity` (0.2) is relative to the line.

```ts
const dataDomain = calculateLineDomain(columns, spec, { areaBaseline: 0 }); // keeps 0 in view
plot.update({ visualizationMode: 'area', areaBaseline: 0 });
```

Areas overlap. They are not stacked.

## Gaps

A row with a missing (`NaN`) value interrupts its line, and so does a row that a
filter hides. The gap shows that something is missing, instead of suggesting
values that nobody measured. A single row between two gaps is drawn as a dot.
`connectGaps: true` draws the line across. Rows without a finite X are left out.

A pause without any rows is not a gap, because the plot cannot know how often you
measure. Add a row with `NaN` to show one.

## Many points

A line can only be as detailed as the screen. Where many rows share a pixel
column, the plot draws the first, lowest, highest and last of them. These are
rows of your data, not averages, so every peak stays visible and hover finds it.
The idea comes from
[M4: A Visualization-Oriented Time Series Data Aggregation](https://doi.org/10.14778/2732951.2732953)
by Jugel, Jerzak, Hackenbroich and Markl (2014). The implementation is our own.

A pixel column with up to three gaps keeps them. With more of them it is filled
from its lowest to its highest value.
Nothing is prepared ahead per zoom level: a small index of minimums and maximums
takes less than half a byte per value, and zooming in shows every row again.
Rows that are not in the order of their lines, such as tables with a series
column, also need a sorted copy of X and of each drawn column.

Row colors, opacities and widths follow the drawn rows. All lines together get
up to 1.5 million points per image, and fewer while the view moves if the
computer needs that. With thousands of long lines, neighboring pixels then share
four points. The peaks stay. [docs/benchmarks.md](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#lines)
has measurements.

## Hover, selection and gestures

`createDefaultLineBindings` has the same defaults as the scatter plot for mouse,
keyboard and touch, and the same `gestures` option. See
[GESTURES.md](GESTURES.md). Two things differ:

**The wheel changes the line width.** The plot asks, and your application
decides:

```ts
plot.on('linewidthadjustrequest', ({ delta, lineWidthScale }) => {
  plot.update({ lineWidthScale: stepLineWidthScale(lineWidthScale, delta) });
});
```

**Hover reports every line.** `hoverchange` has the line under the pointer in
`line`, and in `values` the value of each line of every subplot at that position.
Each has `label`, the `color` of its row, `x`, `y` and `sourceIndex`. Lines without a row
nearby are left out, and so is a line that only crosses the view between two
rows outside of it. New data brings the event again, with the new values or with
`null` if the row is gone. The plot marks the values and draws a vertical guide. Set
`theme.hoverGuideColor` to change it.

A rectangle or lasso selects the rows inside, on any line. They are drawn with a
halo in `theme.selectedOverlayColor`. `selectionchange`, `selectRectangle`,
`selectLasso`, their `Async` versions and the option `selectedSourceIndices` work
as in the scatter plot.

## Axes, legend and reference lines

`createDefaultLineAxes()` takes the options of the
[scatter axes](SCATTER.md#default-axes). The class names start with
`line-plot-overlay` instead of `scatter-fast-overlay`. Dates, categories and
draggable [X reference lines](SCATTER.md#x-reference-lines) work the same way.

Your application draws the legend, from `plot.commands.getLines()`:

```ts
for (const { color: [r, g, b], label } of plot.commands.getLines()) {
  const item = document.createElement('li');
  item.textContent = label;
  item.style.borderLeft = `12px solid rgb(${r} ${g} ${b})`;
  legend.append(item);
}
```

To hide a line, pass a spec without it. Give the others a `color`, so that they
keep theirs.

## Filters and linked plots

`createLineClientDataView({ columns })` filters, transforms and styles resident
rows, as described in [Client Data Views](CLIENT_DATA_VIEW.md). It styles color,
opacity and width (the `size` channel), and `series` is a field of its own.

```ts
const view = createLineClientDataView({ columns });
const plot = await createLinePlot(host, { clientView: { view }, columns, spec, viewport, mode: 'select', axisMode: 'xy' });
view.addFilter({ id: 'first-machine', predicate: { field: 'series', op: 'eq', value: 0 } });
```

With a view, `createPlotLink` connects the plot to scatter plots, histograms and
parallel coordinates of the same rows. See [LINKED_PLOTS.md](LINKED_PLOTS.md).
`sharedGpu` shares one GPU device between them.

## Live data

`createLineStreamingPlot` shows the first batch at once and appends the rest. It
takes the batches of a [scatter stream](SCATTER_WEBGPU.md#streaming-sources), so
one source can feed either plot:

```ts
import { createDefaultLineBindings, createLineStreamingPlot } from '@matthiaslettl/m-charts';

const plot = await createLineStreamingPlot(host, {
  dataSource: { batches, expectedCount, spec }, // batches yield { columns }
  mode: 'select', axisMode: 'xy', viewportPolicy: 'expand',
});
plot.use(createDefaultLineBindings());
await plot.streaming.done;
```

Batches in order of X are cheapest, since the plot then only extends its index.
Batches with `series` or in another order are sorted in again. A stream does not
read `activeMask`, which is for columns that are already complete. To leave out a
row, give it the value `NaN`. `viewportPolicy`
decides whether the view follows, see
[streaming viewport](https://github.com/MatthiasLettl/m-charts/blob/main/docs/streaming-viewport.md).

## Options

`createLinePlot` needs `columns`, `spec`, `viewport`, `mode` and `axisMode`. The
options below can also change with `plot.update`:

| Option | Default | Effect |
| --- | --- | --- |
| `visualizationMode` | `'line'` | `'area'` also fills. |
| `areaBaseline` | `0` | Y value, `'bottom'` or `'top'`. |
| `areaOpacity` | `0.2` | Relative to the line. |
| `connectGaps` | `false` | Draw across missing and filtered rows. |
| `lineWidthScale` | `1` | Multiplies all widths. |
| `opacityScale` | `1` | Multiplies all opacities. |
| `theme` | light | `backgroundColor`, `subplotBackgroundColor`, `selectedOverlayColor` and `hoverGuideColor` from 0 to 1, `lineColors` from 0 to 255. |
| `focusedPlotId`, `selectedSourceIndices`, `hoverSourceIndex`, `navigatorCssPx`, `referenceLines` | | As in the scatter plot. |

`clientView`, `sharedGpu`, `renderer` and `signal` are fixed at creation.

## Fixed renderers and source copies

`@matthiaslettl/m-charts/m-line` has the synchronous WebGL2 factory and
`@matthiaslettl/m-charts/m-line-webgpu` the WebGPU one, both named
`createLinePlot`. WebGPU plots also have `interactive`, `ready`,
`waitForGpuIdle()` and `getWebgpuDiagnostics()`. From the package root they are
`MLine.createLinePlot` and `MLineWebgpu.createLinePlot`.

To copy the source, take `plot-engine`, `client-data-view`, `xy-plot`,
`m-line/core` and `m-line/engine`. Add `plot-engine-webgpu`, `m-line-webgpu/core`
and `m-line-webgpu/engine` for WebGPU, and `m-line-webgpu/adapters` for streams.
