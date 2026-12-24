---
title: Parallel coordinates
description: Every option, command and event of parallel coordinates.
---

How to use them is described in [Parallel coordinates](/guides/parallel-coordinates/).

## Options

::api{name="ParallelPlotOptions"}

## Columns

What `createParallelPlotBuffers` takes:

::api{name="ParallelFastColumns"}

An axis in `axes`:

::api{name="ParallelFastAxisSpec"}

## Commands

::api{name="ParallelPlotCommands"}

## Events

::api{name="ParallelFastEngineEvents"}

## Theme

::api{name="ParallelFastTheme"}

## Gestures

Options of `createDefaultParallelBindings`:

::api{name="DefaultParallelBindingsOptions"}

## Axes

Options of `createDefaultParallelAxes`:

::api{name="DefaultParallelAxesOptions"}

| Class name | Element |
| --- | --- |
| `parallel-fast-axis-overlay` | The element with everything |
| `parallel-fast-axis-guide` | One axis, with its key in `data-axis` |
| `parallel-fast-axis-line`, `parallel-fast-axis-tick`, `parallel-fast-axis-tick-label` | Line, ticks and values |
| `parallel-fast-axis-value-min`, `parallel-fast-axis-value-max` | Values at the ends |
| `parallel-fast-axis-label` | Name of the axis |
| `parallel-fast-axis-special-rail` | Lanes for missing values and values outside of the zoom |
| `parallel-fast-axis-range-reset` | Buttons that bring one end of the axis back |
| `parallel-fast-axis-brush`, `parallel-fast-axis-brush-band` | A selected part of the axis |
| `parallel-fast-axis-brush-handle-min`, `parallel-fast-axis-brush-handle-max` | Its ends |

`createParallelDomBrushHitTest()` finds axes and brushes by these names. For axes of your own, use
the same names, or pass your own `brushHitTest`.
