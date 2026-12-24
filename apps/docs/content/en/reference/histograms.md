---
title: Histograms and bars
description: Every option, command and event of a histogram.
---

How to use them is described in [Histograms and bars](/guides/histograms/).

## Options

::api{name="HistogramPlotOptions"}

## Spec

::api{name="HistogramPlotSpec"}

A parameter in `parameters`:

::api{name="HistogramParameterSpec"}

A subplot in `subplots`:

::api{name="HistogramSubplotSpec"}

## Columns

::api{name="HistogramColumns"}

## Bar width

An entry in `binSizes`:

::api{name="HistogramBinSizeState"}

## Viewport

::api{name="HistogramViewport"}

## Commands

::api{name="HistogramPlotCommands"}

## Events

::api{name="HistogramEngineEvents"}

The payload of `selectionchange`:

::api{name="HistogramSelectionEvent"}

The payload of `hoverchange`:

::api{name="HistogramHoverEvent"}

## Theme

::api{name="HistogramRendererTheme"}

## Gestures

Options of `createDefaultHistogramBindings`:

::api{name="DefaultHistogramBindingsOptions"}

## Axes

Options of `createDefaultHistogramAxes`:

::api{name="DefaultHistogramAxesOptions"}

| Class name | Element |
| --- | --- |
| `histogram-fast-overlay` | The `<svg>` with everything |
| `histogram-fast-overlay-plot-frame` | Frame of a subplot |
| `histogram-fast-overlay-grid-line` | Grid lines |
| `histogram-fast-overlay-x-label`, `histogram-fast-overlay-y-label` | Values at the ticks |
| `histogram-fast-overlay-axis-title` | Title of the counts |

## Helpers

| Function | Result |
| --- | --- |
| `normalizeHistogramBarSeries(series)` | An `aggregation` from [bars that you counted](/guides/histograms/#bars-that-you-counted-yourself) |
| `createDefaultHistogramViewport(aggregation)` | A visible range for these bars |
| `createHistogramClientDataView(options)` | A [client data view](/reference/client-data-view/) |
