---
title: Scatter plots
description: Every option, command and event of a scatter plot.
---

How to use them is described in [Scatter plots](/guides/scatter/).

## Options

::api{name="ScatterPlotOptions"}

## Spec

::api{name="ScatterPlotSpec"}

A subplot in `plots`:

::api{name="FastScatterSubplotSpec"}

## Columns

::api{name="FastScatterPointColumns"}

## Viewport

::api{name="ScatterViewport"}

## Commands

::api{name="ScatterPlotCommands"}

## Events

::api{name="ScatterEngineEvents"}

The payload of `selectionchange`:

::api{name="FastScatterSelectionEvent"}

The payload of `hoverchange`:

::api{name="FastScatterHoverEvent"}

## Theme

::api{name="FastScatterTheme"}

## Gestures

Options of `createDefaultScatterBindings`. The gestures themselves are listed under
[Gestures](/reference/gestures/).

::api{name="DefaultScatterBindingsOptions"}

## Axes

Options of `createDefaultScatterAxes`:

::api{name="DefaultScatterAxesOptions"}

| Class name | Element |
| --- | --- |
| `scatter-fast-overlay` | The `<svg>` with everything |
| `scatter-fast-overlay-plot-frame` | Frame of a subplot |
| `scatter-fast-overlay-grid-line` | Grid lines |
| `scatter-fast-overlay-axis-line`, `scatter-fast-overlay-axis-tick` | Axis and its ticks |
| `scatter-fast-overlay-x-label`, `scatter-fast-overlay-y-label` | Values at the ticks |
| `scatter-fast-overlay-x-title`, `scatter-fast-overlay-y-title` | Titles |

## Reference lines

Lines for `setReferenceLines`:

::api{name="FastScatterReferenceLine"}

## Helpers

| Function | Result |
| --- | --- |
| `calculateScatterDomain(columns, spec)` | Smallest and largest values, for `dataDomain` |
| `createDefaultScatterViewport(domain)` | A visible range with a small margin |
| `encodeScatterSchemaRows(rows, schema)` | [Columns and spec](/guides/axes-and-overlays/#categories-and-dates) from objects |
| `createScatterClientDataView(options)` | A [client data view](/reference/client-data-view/) |
