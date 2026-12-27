---
title: Linked plots
description: Every option and method of a link between charts.
---

How to use it is described in [Linked plots](/guides/linked-plots/).

## Create

`createPlotLink(options)`:

::api{name="CreatePlotLinkOptions"}

## Methods

::api{name="PlotLink"}

Options of `connect`:

::api{name="PlotLinkConnectOptions"}

Options of `setSelection`:

::api{name="PlotLinkSelectionOptions"}

## The event `change`

::api{name="PlotLinkChangeEvent"}

## Masks

| Function | Result |
| --- | --- |
| `createRowMask(rows, rowCount)` | One bit per row |
| `countRowMask(mask)` | How many rows are marked |
| `rowMaskToIndices(mask)` | Their row numbers |
| `selectRowMask(mask, rowCount)` | The rows as an option for `plot.update` of any chart |
| `getSelectedRowMask(event, rowCount)` | The rows of a `selectionchange` event of any chart |
