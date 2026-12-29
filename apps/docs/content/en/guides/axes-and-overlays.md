---
title: Axes, tooltips and lines
description: Use the default axes, format their values, show dates and categories, and draw tooltips and lines on top.
---

The library draws the data, and offers axes that you can replace. Tooltips, legends and
the box while dragging belong to your app, because they carry your design. This page
shows how little that takes.

::example{name="overlays" height="460"}

## Default axes

```ts axes
const axes = createDefaultScatterAxes({
  xTitle: 'Duration',
  xTickCount: 6,
  formatTick: ({ axis, value, label }) => axis === 'x' ? `${value} s` : label,
});
plot.use(axes);
axes.update({ yTickCount: 4 }); // changes them later
```

`createDefaultLineAxes`, `createDefaultHistogramAxes` and `createDefaultParallelAxes` work
the same way. The reference lists the options for [scatter plots and lines](/reference/scatter/#axes),
[histograms](/reference/histograms/#axes) and
[parallel coordinates](/reference/parallel-coordinates/#axes). A map and a table need no axes.

The axes take the text color of the page. To change parts, use the class names in your CSS,
such as `scatter-fast-overlay-grid-line` or `line-plot-overlay-x-label`. The reference lists them.
Any rule of yours wins over the defaults. The line chart example shows how to
[rotate the titles on one side and style a single Y axis](/guides/lines/#style-y-axis-titles).

For axes of your own, leave out the default ones. `plot.commands.getLayout()` returns where
each subplot lies. Draw again on `layoutchange`, and when the visible range changes:

| Chart | Event |
| --- | --- |
| Scatter, lines | `viewportrender`, once for every frame |
| Histogram | `viewportchange` |
| Parallel coordinates | `axisviewportpreview` during a gesture, and `axisviewportchange` at its end |

## Categories and dates

A chart calculates with numbers. For a category or a time on an axis, describe what the
numbers mean with `axisByColumn`. If your data comes as objects, one function does it all:

```ts schema
import { encodeScatterSchemaRows } from '@matthiaslettl/m-charts';

const { columns, spec } = encodeScatterSchemaRows(
  [
    { id: 'a', time: '1780300800000000000', machine: 'Press', state: 'ok' },
    { id: 'b', time: '1780300860000000000', machine: 'Mill', state: 'failed' },
  ],
  {
    version: 1,
    columns: [
      { key: 'id', role: 'id' },
      { key: 'time', axisType: 'datetime-ns', title: 'Time' },
      {
        key: 'machine', axisType: 'categorical', title: 'Machine',
        categories: [{ value: 'Mill', order: 0 }, { value: 'Press', order: 1 }],
      },
    ],
    x: { column: 'time' },
    plots: [{ id: 'machine', label: 'Machine', y: { column: 'machine' } }],
  },
);
```

Times are whole nanoseconds since 1970, as text or as a safe integer. Multiply milliseconds
by a million: `` `${BigInt(Date.now()) * 1_000_000n}` ``. The axis shows them in UTC.

For columns that you built yourself, there are three ways:

- **Times:** put milliseconds in a `Float64Array` and format them with `formatTick`, as in
  the example above. This also gives you any time zone.
- **Times to the nanosecond:** a `Float64Array` holds times since 1970 only in steps of about 250
  nanoseconds. Pass a `BigInt64Array` to a [client data view](/guides/filter-and-style/) instead, and name it
  with `xKey`:

```ts nanoseconds
// `times` is a BigInt64Array with nanoseconds since 1970. The view puts it in the place of `x`.
const timeColumns = { ...columns, x: new Float64Array(times.length), xKey: 'time' };
const view = createScatterClientDataView({
  columns: timeColumns, fields: { time: { kind: 'datetime-ns', values: times } },
});
const range = { min: 0, max: Number(times.at(-1)! - times[0]!) / 1e6 }; // milliseconds since the first row
const plot = await createScatterPlot(host, {
  ...options, clientView: { view }, columns: timeColumns,
  dataDomain: { ...options.dataDomain!, x: range }, viewport: { ...options.viewport, x: range },
});
```

  The axis shows them in UTC with all their digits. The chart itself counts milliseconds since the first
  row. That is exact to the nanosecond for up to 49 days, and to 2 nanoseconds for a year. The time of a
  point under the pointer is `times[hover.point.sourceIndex]`. For lines, use `createLineClientDataView`.
- **Categories:** put codes in the column and pass their names in `axisByColumn`:

```ts categories
const machines = ['Mill', 'Press', 'Saw'];
const axisByColumn = {
  machine: {
    kind: 'categorical' as const, columnKey: 'machine', parameterName: 'machine', title: 'Machine',
    domain: { min: 0, max: machines.length - 1 },
    categories: machines.map((label, encoded) => ({ encoded, label, value: label })),
  },
};
const categoryColumns = { ...columns, axisByColumn };
```

Histograms and parallel coordinates have their own fields for this, `parameters` and
`axes`. A histogram counts times in milliseconds since the `datetimeOriginNs` of the parameter, or since
1970 without it. Parallel coordinates take nanoseconds as `bigint` or text.

## Tooltip

`hoverchange` tells which row is under the pointer, and `null` when none is. Put your element
into `plot.overlayElement`, which lies exactly over the chart:

```ts tooltip
const box = document.createElement('div');
box.className = 'tooltip';
plot.overlayElement.append(box);
plot.on('hoverchange', (hover) => {
  box.hidden = !hover;
  if (!hover) return;
  box.textContent = `${hover.point.id}: ${hover.point.y}`;
  box.style.translate = `${hover.canvasPoint.canvasX}px ${hover.canvasPoint.canvasY}px`;
});
```

By default people hold `Shift` to inspect points, because a tooltip can be in the way.
`gestures: { move: 'inspect' }` shows it always. Near the right edge, put it on the left of
the pointer, as the example above does.

## The box while dragging

A chart reports what it would like to have drawn: boxes, lassos, guides and lines. The event
`overlaychange` brings all of them with their pixels. This function draws them for scatter
plots, lines and histograms, and you can copy it:

::source{name="drawOverlays"}

The `<style>` of the example at the top gives each class a color.

For maps, `createDefaultMapOverlays` does this. Parallel coordinates and tables draw their
own.

## Vertical lines at an X value

Scatter plots and lines can show vertical lines, for example for a limit or a point in time.
People can move them if you allow it:

```ts lines
plot.commands.setReferenceLines([
  { id: 'limit', axis: 'x', value: 42, label: 'Limit', draggable: true },
]);
plot.on('referencelinechange', ({ id, value, phase }) => {
  if (phase === 'commit') save({ id, value });
});
plot.commands.setReferenceLineValue({ id: 'limit', value: 45 });
```

Moving needs `referenceLineGestures: { drag: { button: 0 } }` in the default gestures. With
`create`, a double click asks for a new line with `referencelinecreaterequest`, and your app
adds it. Moving a line redraws no data, so it stays smooth at any size, for example as the
playhead of a video.

## Legend

A legend is a list in your page. For lines, `plot.commands.getLines()` returns names and
colors, see [Lines](/guides/lines/#legend).
