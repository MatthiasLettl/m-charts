<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Lines and areas

`createLinePlot` draws lines over a shared X axis. It takes the same columns,
gestures, commands and events as the [scatter plot](SCATTER.md#scatter-plots), so you can
switch between the two or show both.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
} from '@matthiaslettl/m-charts';

// Half a million measurements of two sensors. One sensor was off for a while.
const count = 500_000;
const start = Date.UTC(2026, 0, 1);
const time = new Float64Array(count);
const indoor = new Float32Array(count);
const outdoor = new Float32Array(count);
let drift = 0;
for (let row = 0; row < count; row += 1) {
  time[row] = start + row * 60_000;
  drift = drift * 0.9995 + (Math.random() - 0.5) * 0.1;
  indoor[row] = 21 + Math.sin(row / 230) + (Math.random() - 0.5) * 0.4;
  outdoor[row] = row > 180_000 && row < 230_000 ? NaN : 9 - 9 * Math.cos(row / 80_000) + 4 * Math.sin(row / 230) + drift * 3;
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `minute-${row}`), x: time, y: { indoor, outdoor },
};
const spec = {
  xLabel: 'Days since 1 January',
  plots: [{
    id: 'temperature', label: 'Temperature in °C',
    lines: [{ label: 'Indoor', yKey: 'indoor' }, { label: 'Outdoor', yKey: 'outdoor' }],
  }],
};
const dataDomain = calculateLineDomain(columns, spec);
const plot = await createLinePlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultLineViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes({
  formatTick: ({ axis, value, label }) => axis === 'x' ? String(Math.round((value - start) / 86_400_000)) : label,
}));
```

## Several lines

Each entry of `spec.plots` is a subplot, and all of them share the X axis. Lines
come from your data in one of two ways.

**One column per line.** List the columns in `lines`, as in the example above. A
subplot with a single line can give `yKey` instead.

**One row per value**, as databases often return it. Set `columns.series` to a
number per row. Each number becomes a line, and `spec.series` names them:

```ts
const columns = {
  ids: ['a', 'b', 'c', 'd'],
  x: new Float64Array([0, 0, 1, 1]),
  y: { load: new Float32Array([0.4, 0.7, 0.5, 0.6]) },
  series: new Uint16Array([0, 1, 0, 1]),
};
const spec = {
  xLabel: 'Hour',
  plots: [{ id: 'load', label: 'Load', yKey: 'load' }],
  series: [{ label: 'Machine A' }, { label: 'Machine B', dash: 'dashed' as const }],
};
```

Rows can come in any order. Rows that are sorted by X, also within each series,
start faster.

**Live signals.** To keep adding rows or to show a
[moving time window](STREAMING.md#show-a-moving-time-window), use `createLineStreamingPlot` and
move the view. Replacing all rows with `update` uploads all of them again each time.

## Several Y axes

The blue line shows power in kW on the left. The dashed line shows wind speed in
m/s on the right. At 14:00 the turbine stops even though the wind keeps blowing.
Drag with the right mouse button around the dip, or hold and drag on a touch
screen. The counts below the chart show which readings you picked.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#the-box-while-dragging).

```html
<div style="display: flex; justify-content: center; flex-wrap: wrap; gap: 6px 20px">
  <span><span style="display: inline-block; width: 24px; border-top: 3px solid #257de0; vertical-align: middle"></span> Power (kW)</span>
  <span><span style="display: inline-block; width: 24px; border-top: 3px dashed #e76624; vertical-align: middle"></span> Wind (m/s)</span>
</div>
<div id="chart" style="height: 340px"></div>
<output id="count" style="text-align: center">0 rows · 0 power · 0 wind</output>
```

```ts
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createLinePlot,
  type LinePlotSpec,
} from '@matthiaslettl/m-charts';

// One day at a wind turbine. It stopped for two hours in the afternoon.
const wind = Float32Array.of(5, 6, 8, 7, 5, 4, 6, 7, 9, 10, 11, 12, 14, 13, 14, 15, 13, 12, 10, 9, 8, 9, 7, 6, 4);
const power = wind.map((speed, hour) => hour === 14 || hour === 15 ? 0 : Math.min(3000, speed ** 3 * 2));
const columns = {
  ids: Array.from(wind, (_, hour) => String(hour)),
  x: Float32Array.from(wind, (_, hour) => hour),
  y: { power, wind },
};
const spec: LinePlotSpec = {
  xLabel: 'Hour',
  plots: [{
    id: 'turbine', label: 'Power (kW)',
    yAxes: [{ id: 'power' }, { id: 'wind', label: 'Wind (m/s)', side: 'right' }],
    lines: [{ yKey: 'power', width: 2 }, { yKey: 'wind', yAxisId: 'wind', dash: 'dashed', width: 2 }],
  }],
};

const viewport = {
  x: { min: 0, max: 24 },
  yByPlot: { turbine: { min: 0, max: 3200 } },
  yByAxis: { turbine: { wind: { min: 0, max: 16 } } },
};
const plot = await createLinePlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, viewport, dataDomain: calculateLineDomain(columns, spec),
  navigatorCssPx: 0, mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes({
  formatTick: ({ axis, label, value }) => {
    if (!Number.isInteger(value)) return label;
    return axis === 'x' ? `${value}:00` : String(value);
  },
}));

const count = document.querySelector<HTMLOutputElement>('#count')!;
plot.on('selectionchange', ({ selectedCount, sourceIndicesByYAxis: hits }) => {
  const rows = selectedCount === 1 ? '1 row' : `${selectedCount} rows`;
  count.value = `${rows} · ${hits?.power?.length ?? 0} power · ${hits?.wind?.length ?? 0} wind`;
});
```

Omit `yAxes` for the usual single scale. Each named axis has its own range,
ticks and title. Give each one a unique `id` within its subplot. By default the
first is on the left and the others are on the right. You can set `side` to
`'left'` or `'right'` on any number of axes. On each side the first one in the
list is closest to the data. Use `plot.update({ spec })` to move an axis.

The first axis is primary and supplies the horizontal grid. Set `primaryYAxisId`
to keep that choice when reordering the list. A line uses its `yAxisId`, then
the one of its entry in `spec.series` if the subplot has that axis, and otherwise
the primary axis. For custom tick labels, `formatTick` receives `yAxisId`.

Panning or zooming along Y moves all scales in that subplot by the same fraction.
The primary range stays in `viewport.yByPlot`. The additional ones are in
`viewport.yByAxis`, keyed by subplot and axis. Older views still work. Missing
ranges keep their current values or start at the data range.
`createDefaultLineViewport(calculateLineDomain(columns, spec))` fits all axes
to their data if you prefer automatic ranges. To change only the
wind scale in this example, keep the rest of the viewport.

```ts
const { viewport } = plot.commands.getStateSnapshot();
plot.commands.setViewport({
  ...viewport,
  yByAxis: {
    ...viewport.yByAxis,
    turbine: { ...viewport.yByAxis?.turbine, wind: { min: 0, max: 20 } },
  },
});
```

**Selection and hover.** A box or lasso picks the points inside it on all axes.
`selectionchange.sourceIndices` counts each source row once. The same row can
appear under several ids in `sourceIndicesByYAxis`. The chart highlights the
whole row. When you append selections from different subplots, hits on axes
with the same id share one list. Each filter keeps the subplot id, the axis id
and the shape in that axis's units. If you drag a lasso outside the subplot,
`points` keeps the original outline and `ranges` limits the search to the
visible part. Apply both when replaying the filter. Brush events expose these
projections in `range.yAxes`. Hover values and `getLines()` also carry `yAxisId`.

The selection commands take coordinates of the primary axis. Give a `yAxisId`
to select just one axis in its own units, here wind speeds of 13 to 16 m/s.

```ts
plot.commands.selectRectangle({
  plotId: 'turbine', yAxisId: 'wind',
  bounds: { x: { min: 12, max: 16 }, y: { min: 13, max: 16 } },
});
```

### Style Y-axis titles

Set the title text with `label` on each entry in `yAxes`. By default, titles read
from bottom to top on the left and from top to bottom on the right.

In your app's CSS, use `data-side` to turn the titles on the right so both sides
read from bottom to top. Use `data-y-axis-id` to make the `wind` title bolder
even if you move the axis to the left.

```css
.line-plot-overlay-y-title[data-side="right"] {
  transform-box: fill-box;
  transform-origin: center;
  transform: rotate(-90deg);
}

.line-plot-overlay-y-title[data-y-axis-id="wind"] {
  font-weight: 600;
}
```

To limit the rules to one chart, pass `className: 'wind-chart'` to
`createDefaultLineAxes`. Start both selectors with `.wind-chart .line-plot-overlay-y-title`.

## Colors, widths and dashes

| Setting | Per line (`lines`, `series`) | Per row (`columns`) | For all |
| --- | --- | --- | --- |
| Color | `color: [r, g, b, a]` from 0 to 255 | `color` | `theme.lineColors` |
| Opacity | `opacity` | `opacity` | `opacityScale` |
| Width in CSS pixels | `width`, 1.5 by default | `width` | `lineWidthScale` |
| Dashes | `dash`: `'solid'`, `'dashed'`, `'dotted'`, `'dash-dot'` | | |

A row sets the look of the line from itself to the next row, and wins over the
line. Lines without a color take the next one of `theme.lineColors`. On dark
backgrounds, pass `DEFAULT_LINE_COLORS_DARK`.

A line that moves up and down within every few pixels is drawn solid. Its dashes
return when you zoom in.

For a color by rule, use a [client data view](CLIENT_DATA_VIEW.md#filters-calculated-fields-and-styles). This draws the
line red where the load is high:

```ts
const view = createLineClientDataView({ columns });
const plot = await createLinePlot(host, { ...options, clientView: { view } });
view.addStyle({
  id: 'high-load',
  channels: {
    color: {
      op: 'case',
      branches: [{ when: { op: 'gte', field: 'load', value: 0.9 }, value: { op: 'constant', value: '#dc2626' } }],
    },
  },
});
```

## Areas

```ts
plot.update({ visualizationMode: 'area', areaBaseline: 0, areaOpacity: 0.2 });
```

This fills the space between each line and the baseline, which is a value,
`'bottom'` or `'top'`. To keep the baseline in view, pass it when you compute the
range: `calculateLineDomain(columns, spec, { areaBaseline: 0 })`. Areas overlap.
They are not stacked.

## Gaps

A row with `NaN` interrupts its line, and so does a row that a filter hides. The
gap shows that something is missing, instead of suggesting values that nobody
measured. A single row between two gaps becomes a dot. `connectGaps: true` draws
the line across.

A pause without any rows is not a gap, because the chart cannot know how often you
measure. Add a row with `NaN` to show one.

## Hover shows every line

`hoverchange` reports the line under the pointer in `line`, and the value of every
line at that position in `values`. That is what a tooltip for a time series needs:

```ts
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover
    ? hover.values.map((value) => `${value.label}: ${value.y}`).join(', ')
    : '';
});
```

The chart marks the values and draws a vertical guide. `theme.hoverGuideColor`
changes its color. While a large table that is not sorted by X is still being put in order, a pointer waits
for its answer until that is done. Commands such as `hoverAtPoint` answer at once.

## Legend

Your app draws the legend. `getLines` returns the label and the look of every line:

```ts
for (const { color: [red, green, blue], label } of plot.commands.getLines()) {
  const item = document.createElement('li');
  item.textContent = label;
  item.style.borderLeft = `12px solid rgb(${red} ${green} ${blue})`;
  legend.append(item);
}
```

To hide a line, pass a spec without it. Give the others a `color`, so that they
keep theirs.

## Line width with the wheel

By default the wheel asks for another line width, and your app decides:

```ts
plot.on('linewidthadjustrequest', ({ delta, lineWidthScale }) => {
  plot.update({ lineWidthScale: stepLineWidthScale(lineWidthScale, delta) });
});
```

## Why peaks stay visible

A line can only be as detailed as the screen. Where many rows share a pixel
column, the chart draws the first, lowest, highest and last of them. These are rows
of your data, not averages, so every peak stays visible and hover finds it. The
idea comes from
[M4: A Visualization-Oriented Time Series Data Aggregation](https://doi.org/10.14778/2732951.2732953)
by Jugel, Jerzak, Hackenbroich and Markl (2014). The implementation is our own.

With many lines, the chart draws those in front first and leaves out what they hide.
Lines further behind share four points between neighboring pixels once an image needs
more than about 750,000 points. The peaks stay. While the view moves, the graphics
card moves an image that is a little larger than the window, and the chart prepares
the next one beside it.

## Lines and areas

How to use them is described in [Lines and areas](#lines-and-areas).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `LineColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `spec` (required) | `LinePlotSpec` | What to draw: subplots, axes and layers. |
| `viewport` (required) | `XyViewport` | Visible x range and the y range of each subplot. |
| `mode` (required) | `'zoom' \| 'pan' \| 'select' \| 'lasso' \| 'hover' \| 'measure'` | The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. |
| `axisMode` (required) | `'x' \| 'y' \| 'xy'` | For bindings of your own. The default gestures take their axes from `gestures`. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `LineClientViewBinding` | Creation-only pipeline over resident source rows. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `navigatorCssPx` | `number` | Height reserved below the plots for the navigator, in CSS pixels. Defaults to 36. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `onReferenceLineChange` | `(event: XyReferenceLineChangeEvent) => void` | Called with every `referencelinechange`. |
| `onReferenceLineCreateRequest` | `(event: XyReferenceLineCreateRequestEvent) => void` | Called with every `referencelinecreaterequest`. |
| `onReferenceLineHoverChange` | `(event: XyReferenceLineHoverEvent \| null) => void` | Called with every `referencelinehoverchange`. |
| `referenceLines` | `XyReferenceLine[]` | Vertical lines at an x value. The user can move the draggable ones. |
| `dataDomain` | `XyDataDomain` | Optional prepared domain used to avoid rescanning appended columns. |
| `focusedPlotId` | `string \| null` | Shows only this subplot. |
| `opacityScale` | `number` | Multiplies every opacity. Default 1. |
| `theme` | `LineTheme` | Colors of the background, lines and selection. |
| `visualizationMode` | `'line' \| 'area'` | `'line'` draws lines, `'area'` also fills the space below them. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: XyViewport, reason: XyViewportChangeReason, phase: XyViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(selection: XySelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(hover: LineHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(measurement: XyMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(metrics: XyMetricsEvent) => void` | Called with every `metrics`. |
| `onViewportRender` | `(viewport: XyViewport) => void` | Called with every `viewportrender`. |
| `areaBaseline` | `number \| 'bottom' \| 'top'` | Edge of the filled area: a Y value, or an edge of the plot. Default 0. |
| `areaOpacity` | `number` | Opacity of the filled area relative to its line. Default 0.2. |
| `connectGaps` | `boolean` | Draws lines across missing and filtered rows. Default false. |
| `lineWidthScale` | `number` | Multiplies every line width. Default 1. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `plots` (required) | `LineSubplotSpec[]` | One entry per subplot, stacked from top to bottom. |
| `xLabel` (required) | `string` | Label of the shared x axis. |
| `series` | `LineSeriesSpec[]` | Looks and labels by the codes in `columns.series`. |

A subplot in `plots`:

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Unique id of the subplot. |
| `label` (required) | `string` | Label of its y axis. |
| `yAxes` | `LineYAxisSpec[]` | Independent Y scales, in order from the plot outwards on each side. Omit for a single left axis. |
| `primaryYAxisId` | `string` | Axis of `yByPlot` and of lines without an assignment. Defaults to the first axis. Set this when reordering axes. |
| `lines` | `LineSpec[]` | The lines of this subplot. Not needed for a single line. |
| `yKey` | `string` | Column in `columns.y` to draw as a single line. Required without `lines`. |

An optional scale in `yAxes` has the following fields.

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Stable id, unique in this subplot. |
| `label` | `string` | Axis title. Defaults to the subplot label for the primary axis and the axis id for others. |
| `side` | `'left' \| 'right'` | Defaults to left for the first axis and right for the rest. |

A line in `lines`:

| Name | Type | Meaning |
| --- | --- | --- |
| `yKey` (required) | `string` | Column in `columns.y` to draw. |
| `id` | `string` | Defaults to `yKey`. |
| `label` | `string` | Name in legends and tooltips. |
| `yAxisId` | `string` | Axis of this line in its subplot. Takes precedence over the series. Defaults to the primary axis. |
| `color` | `LineColor` | Defaults to the next color of `theme.lineColors`. |
| `dash` | `'solid' \| 'dashed' \| 'dotted' \| 'dash-dot'` | Solid, dashed or dotted. |
| `opacity` | `number` | From 0 to 1. |
| `width` | `number` | In CSS pixels. Default 1.5. |

Each entry in `spec.series` describes one series.

| Name | Type | Meaning |
| --- | --- | --- |
| `label` | `string` | Name of this series in legends and tooltips. Defaults to `Series` and the series code. |
| `yAxisId` | `string` | Axis for rows of this series in subplots that declare that axis. |
| `color` | `LineColor` | Defaults to the next color of `theme.lineColors`. |
| `dash` | `'solid' \| 'dashed' \| 'dotted' \| 'dash-dot'` | Solid, dashed or dotted. |
| `opacity` | `number` | From 0 to 1. |
| `width` | `number` | In CSS pixels. Default 1.5. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyRange` | Visible x range, shared by all subplots. |
| `yByPlot` (required) | `Readonly<Record<string, XyRange>>` | Visible range of the primary Y axis of each subplot, by subplot id. |
| `yByAxis` | `Readonly<Record<string, Readonly<Record<string, XyRange>>>>` | Additional Y ranges of line subplots, by subplot id and then axis id. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyTypedNumericArray` | The x values, one per row. |
| `y` (required) | `Readonly<Record<string, XyTypedNumericArray>>` | The y columns by key, each with one value per row. |
| `ids` (required) | `string[]` | One stable id per row. |
| `series` | `Uint8Array \| Uint16Array \| Uint32Array` | Series of each row from 0. Rows of one series form a line of their own. |
| `width` | `Float32Array` | Line width per row in CSS pixels. 0 keeps the width of the line. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `xKey` | `string` | Name of the x column, returned with selections and hovers. |
| `xOrder` | `Uint32Array` | Row numbers sorted by x, if you already have them. Saves sorting unsorted data. |
| `color` | `XyColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `opacity` | `Float32Array` | One opacity per row, from 0 to 1. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `getPlotYKeys` | `(plotId: string, yAxisId?: string) => string[]` | Every Y column of a subplot, optionally limited to one named scale. |
| `getLines` | `() => LineLegendItem[]` | Label and looks of every line, for example for a legend. |
| `getStateSnapshot` | `() => LineStateSnapshot` | The current state: viewport, selection, hover and options. |
| `hoverAtPoint` | `(request: Parameters<XyPlotCommands['hoverAtPoint']>[0]) => LineHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `requestLineWidthAdjust` | `(request: Pick<LineWidthAdjustRequestEvent, 'delta'> & Partial<LineWidthAdjustRequestEvent>) => void` | Emits `linewidthadjustrequest`. |
| `clearHover` | `(reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearPointMarkers` | `() => void` | Removes all pinned points. |
| `clearSelection` | `(kind?: XySelectionKind) => XySelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `clearOverlays` | `(kind?: XyOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getOverlays` | `() => XyOverlayDescriptor[]` | All current overlays: boxes while dragging, reference lines and those from `setOverlays`. |
| `getReferenceLineAtPoint` | `(request: { draggableOnly?: boolean; hitToleranceCssPx?: number; pointerCssX: number; pointerCssY: number }) => XyReferenceLineHit \| null` | The reference line under a point, or `null`. |
| `getReferenceLines` | `() => XyReferenceLine[]` | The current reference lines. |
| `getLayout` | `() => XyLayoutSnapshot` | Plot, navigator and axis geometry for the current host size and options. |
| `getPlotRectAtPoint` | `(pointerCssX: number, pointerCssY: number) => XyPlotRect \| null` | The subplot under a point, or `null`. |
| `getPlotXKey` | `() => string \| null` | Name of the x column. |
| `getPlotYKey` | `(plotId: string) => string \| null` | Name of the y column of a subplot. |
| `getNavigatorRect` | `() => XyPlotRect \| null` | Position of the navigator below the chart, or `null` when it is off. |
| `getNavigatorWindowPixels` | `(widthCssPx: number) => { leftCssPx: number; widthCssPx: number }` | Position and width of the visible range inside the navigator. |
| `getRenderSnapshot` | `() => XyRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `emitBrushEvent` | `(event: XyBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `setActivePlot` | `(plotId: string \| null, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the subplot that keyboard and tools act on. |
| `setCursorState` | `(cursor: XyCursorState, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the mouse cursor over the chart. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setOverlays` | `(overlays: XyOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `requestReferenceLineCreate` | `(request: { pointerCssX: number; pointerCssY: number; source?: 'pointer' \| 'programmatic' }) => XyReferenceLineCreateRequestEvent \| null` | Emits `referencelinecreaterequest`. Your app adds the line. |
| `setReferenceLineHover` | `(request: { detailsVisible?: boolean; hit: XyReferenceLineHit; pointerCssX: number; pointerCssY: number } \| null) => XyReferenceLineHoverEvent \| null` | Shows a reference line as hovered. |
| `setReferenceLines` | `(lines: XyReferenceLine[]) => void` | Replaces the reference lines. |
| `setReferenceLineValue` | `(request: { emit?: boolean; id: string; phase?: XyReferenceLineChangePhase; previousValue?: number; source?: XyReferenceLineChangeSource; value: number }) => boolean` | Moves a reference line. |
| `togglePointMarker` | `(request: { sourceIndex: number }) => boolean` | Pins a row, or removes its pin. Returns whether it is pinned now. |
| `setViewport` | `(viewport: XyViewport, reason?: XyViewportChangeReason, phase?: XyViewportChangePhase) => void` | Shows this range and emits `viewportchange`. |
| `panFromDrag` | `(request: { axisMode: XyAxisMode; currentPointerCssX: number; currentPointerCssY: number; plotId: string; startPointerCssX: number; startPointerCssY: number; startViewport: XyViewport; updateCount?: number }) => XyDragPanResult \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `dragNavigator` | `(request: { currentPointerCssX: number; edge: 'max' \| 'min' \| null; startPointerCssX: number; startWindow: XyRange; updateCount?: number; widthCssPx: number }) => XyRange \| null` | Moves or resizes the visible range by a drag in the navigator. |
| `setMeasurement` | `(measurement: XyMeasurementEvent \| null) => void` | Shows a measurement, or removes it with `null`. |
| `selectLasso` | `(request: XyLassoSelectionRequest) => XySelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. |
| `selectLassoAsync` | `(request: XyLassoSelectionRequest & { signal?: AbortSignal }) => Promise<XySelectionEvent \| null>` | Selects the same rows as `selectLasso` without blocking the page. Large scatter plots use the GPU for it with WebGPU. Resolves with null and leaves the current selection alone when `signal` aborts, or when the selection changes in another way or the plot is disposed before the rows are known. |
| `selectRectangle` | `(request: XyRectangleSelectionRequest) => XySelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. |
| `selectRectangleAsync` | `(request: XyRectangleSelectionRequest & { signal?: AbortSignal }) => Promise<XySelectionEvent \| null>` | Like `selectLassoAsync`, for a rectangle in data coordinates. |
| `zoomToRectangle` | `(request: { axisMode: XyAxisMode; axisModeStrategy?: XyRectangleZoomAxisModeStrategy; currentPointerCssX: number; currentPointerCssY: number; plotRect: XyPlotRect; startPointerCssX: number; startPointerCssY: number; startedAt?: number }) => XyRectangleZoomResult \| null` | Zooms to a dragged rectangle. |
| `zoomAtPointer` | `(request: { axisMode: XyAxisMode; deltaMode: number; deltaX?: number; deltaY: number; pointerCssX: number; pointerCssY: number; phase?: XyViewportChangePhase }) => XyWheelZoomResult \| null` | Zooms by a wheel step around a point. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `hoverchange` | `LineHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `linewidthadjustrequest` | `LineWidthAdjustRequestEvent` | The user asked for thicker or thinner lines. |
| `activeplotchange` | `XyActivePlotChangeEvent` | Another subplot became active. |
| `brushcancel` | `XyBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `XyBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `XyBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `XyBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `XyContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `XyContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `XyCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `layoutchange` | `XyLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `measurementchange` | `XyMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `XyMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `XyOverlayChangeEvent` | The overlays changed. |
| `referencelinechange` | `XyReferenceLineChangeEvent` | A reference line was moved. |
| `referencelinecreaterequest` | `XyReferenceLineCreateRequestEvent` | The user asked for a new reference line. |
| `referencelinehoverchange` | `XyReferenceLineHoverEvent \| null` | Another reference line is hovered, or none (`null`). |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `XySelectionEvent` | The selected rows changed. |
| `viewportchange` | `XyViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportrender` | `XyViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `values` | `LineHoverValue[]` | Nearest row of every line of every subplot, in the order of the spec. |
| `line` | `LineHoverValue` | The line under the pointer. |
| `point` | `XyPointRef` | The hovered row with its id, values and subplot. |
| `canvasPoint` | `XyCanvasPoint` | Position in the canvas, in CSS pixels. |
| `candidateCount` | `number` | Number of items that were compared. |
| `distancePx` | `number` | Distance from the pointer in CSS pixels. |
| `durationMs` | `number` | Time the lookup took. |
| `pinned` | `boolean` | Whether the hover stays when the pointer leaves. |
| `source` | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |
| `sourcePointIndex` | `number` | Position of the row in the columns. |

Each entry in `values` gives the original coordinates and the position in the chart.

| Name | Type | Meaning |
| --- | --- | --- |
| `canvasPoint` (required) | `{ canvasX: number; canvasY: number }` | Position in CSS pixels from the top left of the canvas. |
| `sourceIndex` (required) | `number` | Row in the source data. |
| `x` (required) | `number` | Value in the shared X coordinates. |
| `y` (required) | `number` | Value in this line's own Y coordinates. |
| `color` (required) | `LineColor` | Color of this line. |
| `label` (required) | `string` | Name of the line in a tooltip or legend. |
| `lineId` (required) | `string` | `id` of the `LineSpec`, followed by `:` and the code when the columns have series. |
| `plotId` (required) | `string` | Id of the subplot that contains this line. |
| `yKey` (required) | `string` | Column in `columns.y` that supplies the values. |
| `series` | `number` | Code from `columns.series`. |
| `yAxisId` | `string` | Resolved scale of this line when the subplot declares `yAxes`. |

The payload of `selectionchange` is that of [scatter plots](SCATTER.md#events).
For [named Y axes](#several-y-axes), `sourceIndicesByYAxis` groups
the hits by axis. Each filter carries the corresponding `yAxisId`.

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `[number, number, number, number]` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `hoverGuideColor` | `[number, number, number, number]` | Vertical line at the hovered position. Alpha 0 hides it. |
| `lineColors` | `LineColor[]` | Colors of the lines, in order. They repeat when there are more lines. |
| `selectedOverlayColor` | `[number, number, number, number]` | Color of selected rows, as RGBA with channels from 0 to 1. |
| `subplotBackgroundColor` | `[number, number, number, number]` | Background of each subplot, as RGBA with channels from 0 to 1. |

### Gestures and axes

`createDefaultLineBindings` and `createDefaultLineAxes` take the options of a scatter plot, see
[Gestures](SCATTER.md#gestures) and [Axes](SCATTER.md#axes) there. The class names
start with `line-plot-overlay` instead of `scatter-fast-overlay`.

For each named Y axis, the title (`.line-plot-overlay-y-title`), axis line and
group of ticks carry `data-side` (`left` or `right`) and `data-y-axis-id` (the
`id` in `yAxes`). Use them to [style titles by side or axis](#style-y-axis-titles).
To style the wind tick labels, use `[data-y-axis-id="wind"] .line-plot-overlay-y-label`.

### Helpers

| Function | Result |
| --- | --- |
| `calculateLineDomain(columns, spec)` | Smallest and largest values, for `dataDomain` |
| `createDefaultLineViewport(domain)` | A visible range with a small margin |
| `createLineClientDataView(options)` | A [client data view](CLIENT_DATA_VIEW.md#client-data-view) |
| `DEFAULT_LINE_COLORS`, `DEFAULT_LINE_COLORS_DARK` | Colors for light and dark pages |
