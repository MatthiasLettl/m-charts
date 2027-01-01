---
title: Lines and areas
description: Draw time series with millions of rows, several lines per plot, gaps, dashes and filled areas.
---

`createLinePlot` draws lines over a shared X axis. It takes the same columns,
gestures, commands and events as the [scatter plot](/guides/scatter/), so you can
switch between the two or show both.

::example{name="lines"}

## Several lines

Each entry of `spec.plots` is a subplot, and all of them share the X axis. Lines
come from your data in one of two ways.

**One column per line.** List the columns in `lines`, as in the example above. A
subplot with a single line can give `yKey` instead.

**One row per value**, as databases often return it. Set `columns.series` to a
number per row. Each number becomes a line, and `spec.series` names them:

```ts series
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
[moving time window](/guides/streaming/#show-a-moving-time-window), use `createLineStreamingPlot` and
move the view. Replacing all rows with `update` uploads all of them again each time.

## Several Y axes

The blue line shows power in kW on the left. The dashed line shows wind speed in
m/s on the right. At 14:00 the turbine stops even though the wind keeps blowing.
Drag with the right mouse button around the dip, or hold and drag on a touch
screen. The counts below the chart show which readings you picked.

::example{name="line-axes"}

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

```ts wind-range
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

```ts wind-selection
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

```css y-axis-titles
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

For a color by rule, use a [client data view](/guides/filter-and-style/). This draws the
line red where the load is high:

```ts style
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

```ts area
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

```ts hover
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

```ts legend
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

```ts width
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
