---
title: Scatter plots
description: Draw millions of points, style each one, and switch to bubbles, a heatmap or a density image.
---

`createScatterPlot` draws one point per row, in one or more subplots that share
the X axis.

::example{name="scatter"}

## Data

A scatter plot needs `columns` with the values and a `spec` that says what to draw:

| Column | Meaning |
| --- | --- |
| `ids` | One stable id per row. |
| `x` | `Float32Array` or `Float64Array`. Use `Float64Array` for times in milliseconds. |
| `y` | One array per key. A subplot draws the key in its `yKey`. |
| `color`, `opacity`, `size`, `shape`, `rotation` | Optional looks of single rows. |

Rows can come in any order. Rows that are already sorted by X start faster. A row
with `NaN` in `x` or `y` is not drawn.

The chart reads your arrays and never changes them. For new data, pass a new
`columns` object, even if it holds the same arrays:

```ts update
plot.update({ columns: { ...columns, y: { ...columns.y, pressure: newPressure } } });
```

For names, categories and times on an axis, see
[Categories and dates](/guides/axes-and-overlays/#categories-and-dates).

## Several subplots

Each entry in `spec.plots` is a subplot. They are stacked and share the X axis,
so zooming into X changes all of them. `focusedPlotId` shows a single
one:

```ts focus
plot.update({ focusedPlotId: 'temperature' }); // null shows all again
```

## Color, size and shape

There are three ways to style points, from simple to flexible:

1. **All points:** `theme.defaultPointColor`, `pointSizeScale` and `opacityScale`.
2. **Single rows:** the style columns, as in the example above. `color` takes four
   bytes per row with `colorFormat: 'rgba8'`, or one packed `Uint32` per row with
   `'rgba32'`. `size` is in CSS pixels, `opacity` goes from 0 to 1, `rotation` is
   in radians.
3. **Rules:** a [client data view](/guides/filter-and-style/) computes the looks
   from your fields, such as "red where the fare is above 50". Changing a rule does
   not touch the source data.

## Bubbles, heatmap and density

A plot shows every point in view, also with hundreds of millions of them. Points that others cover
completely are left out while drawing, which changes nothing in the picture
([how it works](/explanation/how-it-works/#nothing-that-others-cover)).

With many points per pixel, single points still say little, because you only see the
topmost ones. `visualizationMode` counts them instead:

```ts modes
plot.update({ visualizationMode: 'heatmap', heatmapBinSizePx: 12, heatmapPalette: 'viridis' });
plot.update({ visualizationMode: 'bubble' });
plot.update({ visualizationMode: 'points', overviewMode: 'density' });
```

- `heatmap` colors cells by the number of points in them.
- `bubble` draws a circle per group of points, sized by their number.
- `overviewMode: 'density'` stays with points, but shows a density image while more
  than about a million of them are visible. It keeps the colors of the points, and points
  without neighbors stay as large as before. After zooming in, you see single points again.

The count changes as you zoom. `plot.commands.getAggregation()` returns it.

## Zoom and pan

The visible range is the `viewport`: one X range, and one Y range per subplot.
Set it with a command, and listen to `viewportchange` to store it:

```ts viewport
plot.commands.setViewport({
  x: { min: 0, max: 50 }, yByPlot: { pressure: { min: 4, max: 8 }, temperature: { min: 50, max: 70 } },
});
plot.on('viewportchange', ({ viewport, phase }) => {
  if (phase === 'commit') saveRange(viewport);
});
```

`phase` is `'preview'` while someone drags and `'commit'` at the end. In animations
of your own, pass `'preview'` until the last step. The chart then draws faster
intermediate images.

The gesture for "back" emits `viewportundorequest`. Your app keeps the history,
because it may cover more than this chart.

## Hover and selection

```ts events
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover ? `${hover.point.id}: ${hover.point.y}` : '';
});
plot.on('selectionchange', ({ selectedCount, sourceIndices }) => {
  console.log(selectedCount, sourceIndices);
});
```

In bubbles and heatmaps, `hover.aggregate` describes the group under the pointer.
To select from your own code, use `plot.commands.selectRectangle`, `selectLasso` or
the option `selectedSourceIndices`. `selectRectangleAsync` and `selectLassoAsync`
do the same without blocking the page, see
[Rows and selections](/explanation/rows-and-selections/).

With `mode: 'lasso'`, the right button draws a free shape instead of a rectangle.
Holding the space bar does the same for one drag.

## Point size with the wheel

By default the wheel asks for another point size, and your app decides:

```ts wheel
plot.on('pointsizeadjustrequest', ({ delta, pointSizeScale = 1 }) => {
  plot.update({ pointSizeScale: Math.min(4, Math.max(0.5, pointSizeScale + delta * 0.1)) });
});
```

To zoom with the wheel instead, [change the gesture](/guides/gestures/).

## What to expect with many points

- Every point in view shows, in both renderers and however many rows there are.
- Later rows lie on top of earlier ones. There is one exception: if more than a million
  rows are sorted by X and have their own colors, only an even sample of them keeps this
  order and lies on top. The others lie below in a fixed mixed order. Otherwise the points on the right would
  cover those on the left.
- While many new rows are on their way to the graphics card, you see an even sample of them. The exact picture
  follows a moment later.
- While a slider changes the size, the opacity or a filter faster than the plot can draw, you see some of the pictures on
  the way. The last one is always exact.
- Selections and counts always cover all rows.
- While the view moves, a plot with many points moves the last image until the next one is
  complete. This goes for gestures and for your own animations.

[How it works](/explanation/how-it-works/) explains the reasons, and
[Speed](/guides/speed/) what you can do on slow computers.
