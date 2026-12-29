---
title: Parallel coordinates
description: Compare many columns at once. Each row is a line across all axes, and brushes narrow the rows down.
---

`createParallelPlot` draws one vertical axis per column, and one line per row. It shows
which values go together across many columns. The idea goes back to
[Alfred Inselberg](https://doi.org/10.1007/BF01898350) (1985).

::example{name="parallel" height="460"}

Drag with the right button on an axis to keep only a part of it. Several parts of one
axis add up, and several axes narrow each other down.

## Data

This chart takes `buffers`. Create them once from your columns:

```ts data
import { createParallelPlotBuffers } from '@matthiaslettl/m-charts';

const buffers = createParallelPlotBuffers({
  ids: ['row-1', 'row-2'],
  axisOrder: ['latency', 'throughput', 'healthy'],
  axes: [
    { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
    { key: 'throughput', kind: 'numeric', label: 'Throughput' },
    { key: 'healthy', kind: 'boolean', label: 'Healthy' },
  ],
  valuesByAxis: {
    latency: new Float32Array([12, 20]), throughput: new Float32Array([900, 840]), healthy: [true, false],
  },
});
```

An axis is `numeric`, `categorical`, `boolean` or `datetime-ns`. `axisOrder` decides
which axes to show and in which order. A row with a missing value runs through a
separate lane below the axes. For new data, create new buffers and pass them to
`plot.update({ buffers })`. With a [client data view](/guides/filter-and-style/), only the order of the axes can
change that way: `plot.update({ buffers: { ...buffers, axisOrder } })` moves them and keeps filters, colors and
brushes. For new data, create the view and the chart again.

## Axes and brushes

The brushes need axes that can be grabbed. The default axes draw them, and the hit test
finds them:

```ts axes
plot.use(createDefaultParallelAxes());
plot.use(createDefaultParallelBindings({ brushHitTest: createParallelDomBrushHitTest() }));
```

The names of the axes are below the chart. Leave about 2 rem of space there, or hide
them with `title: false`. For axes of your own, pass your own `brushHitTest`.

## Selection

```ts selection
plot.on('selectionchange', ({ selectedCount, sourceIndices, filters }) => {
  console.log(selectedCount, sourceIndices, filters);
});
plot.commands.commitBrushIntervals({ latency: { min: 0, max: 15 }, healthy: { min: 0.5, max: 1.5 } });
```

Intervals use the values of the axis. `filters` describes the same choice as conditions
for a server. During a drag of your own, call `previewBrushIntervals` and commit at the
end.

Unlike in the other charts, `plot.update({ brushIntervals })` reports events, as if
someone had brushed.

## Zoom one axis

Dragging along an axis zooms only this axis, and the rows outside continue in lanes above
and below. The small buttons there bring one end back. From your code:

```ts zoom
plot.commands.setAxisViewports({ latency: { min: 0, max: 50 } });
plot.commands.undoAxisViewport();
plot.commands.resetAxisViewports();
```

A zoom does not change which rows are selected.

## Many lines

Up to two million line segments, about 500,000 rows with five axes, the chart draws every
line. Above that, single lines would only fill the space. It then counts for each pair of
neighboring axes how many rows go from each pixel to each other pixel, and draws these
counts. Every row is in the picture, and lines with a large share of the rows stay sharp.

While someone drags an axis or zooms, the chart draws from the same counts, so it stays
fluid with 100 million rows as well. After a filter or a new color, the first picture can come from a
sample, and the exact one replaces it a moment later. If a slider changes a filter or a color, the picture
follows it from such samples, and is exact when it rests.
[All processor cores](/guides/speed/#use-all-processor-cores) and
[small types](/guides/speed/#prepare-the-data) help this chart most.

Counting rows per pair of axes and drawing these counts is also how
[Stumpfegger and others](https://doi.org/10.1016/j.cag.2022.10.008) (2022) show billions of rows. They
build on the binned plots of Matej Novotny and Helwig Hauser (2006).

These options change that, and can only be set at creation:

| Option | Default | Meaning |
| --- | --- | --- |
| `renderMode` | `'auto'` | `'direct'` always draws every line, `'density'` only the counts. |
| `directSegmentLimit` | 2,000,000 | Where `auto` switches. |
| `binResolution` | One per row of pixels | Steps per axis when counting. |
| `representativeRecordLimit` | 120,000 | Lines that stand for all rows if WebGL2 cannot count on this device. |

Selections and hover always cover all rows. `Shift` and moving the mouse highlights every
line near the pointer, also those hidden in the density.

## Line opacity

The keys `+`, `-` and `0` ask for another opacity, and your app decides:

```ts opacity
plot.on('lineopacityadjustrequest', ({ adjustment, currentScale }) => {
  const scale = adjustment === 'reset' ? 1 : currentScale * (adjustment === 'increase' ? 1.25 : 0.8);
  plot.commands.updateLineOpacityScale(scale);
});
```
