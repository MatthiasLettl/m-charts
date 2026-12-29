---
title: Lines and areas
description: Every option, command and event of a line chart.
---

How to use them is described in [Lines and areas](/guides/lines/).

## Options

::api{name="LinePlotOptions"}

## Spec

::api{name="LinePlotSpec"}

A subplot in `plots`:

::api{name="LineSubplotSpec"}

An optional scale in `yAxes` has the following fields.

::api{name="LineYAxisSpec"}

A line in `lines`:

::api{name="LineSpec"}

Each entry in `spec.series` describes one series.

::api{name="LineSeriesSpec"}

## Viewport

::api{name="LineViewport"}

## Columns

::api{name="LineColumns"}

## Commands

::api{name="LinePlotCommands"}

## Events

::api{name="LineEngineEvents"}

The payload of `hoverchange`:

::api{name="LineHoverEvent"}

Each entry in `values` gives the original coordinates and the position in the chart.

::api{name="LineHoverValue"}

The payload of `selectionchange` is that of [scatter plots](/reference/scatter/#events).
For [named Y axes](/guides/lines/#several-y-axes), `sourceIndicesByYAxis` groups
the hits by axis. Each filter carries the corresponding `yAxisId`.

## Theme

::api{name="LineTheme"}

## Gestures and axes

`createDefaultLineBindings` and `createDefaultLineAxes` take the options of a scatter plot, see
[Gestures](/reference/scatter/#gestures) and [Axes](/reference/scatter/#axes) there. The class names
start with `line-plot-overlay` instead of `scatter-fast-overlay`.

For each named Y axis, the title (`.line-plot-overlay-y-title`), axis line and
group of ticks carry `data-side` (`left` or `right`) and `data-y-axis-id` (the
`id` in `yAxes`). Use them to [style titles by side or axis](/guides/lines/#style-y-axis-titles).
To style the wind tick labels, use `[data-y-axis-id="wind"] .line-plot-overlay-y-label`.

## Helpers

| Function | Result |
| --- | --- |
| `calculateLineDomain(columns, spec)` | Smallest and largest values, for `dataDomain` |
| `createDefaultLineViewport(domain)` | A visible range with a small margin |
| `createLineClientDataView(options)` | A [client data view](/reference/client-data-view/) |
| `DEFAULT_LINE_COLORS`, `DEFAULT_LINE_COLORS_DARK` | Colors for light and dark pages |
