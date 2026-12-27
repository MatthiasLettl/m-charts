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
