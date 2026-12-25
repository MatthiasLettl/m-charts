---
title: All charts
description: What every chart has in common: creating, updating, the instance, diagnostics and shared graphics memory.
---

Each chart has a function that creates it. All are asynchronous and take an element with a
height and the options of the chart.

| Chart | Create | With live data |
| --- | --- | --- |
| [Scatter](/reference/scatter/) | `createScatterPlot` | `createScatterStreamingPlot` |
| [Lines](/reference/lines/) | `createLinePlot` | `createLineStreamingPlot` |
| [Map](/reference/maps/) | `createMapPlot` | `createMapStreamingPlot` |
| [Histogram](/reference/histograms/) | `createHistogramPlot` | `createHistogramStreamingPlot` |
| [Parallel coordinates](/reference/parallel-coordinates/) | `createParallelPlot` | `createParallelStreamingPlot` |
| [Table](/reference/tables/) | `createTablePlot` | `createTableStreamingPlot` |

## Options of every chart

::api{name="ScatterPlotOptions" only="renderer,signal,sharedGpu,clientView,theme"}

Tables only take `signal`, `clientView` and `theme` of these. Histograms also have
`aggregationBackend`, which picks what counts the bars. Scatter plots and parallel coordinates still
take it, but it changes nothing in the picture.

## The instance

| Member | Meaning |
| --- | --- |
| `update(options)` | Changes options. A selection or range that you pass is not reported as an event, except in [parallel coordinates](/explanation/rows-and-selections/#your-state-wins). |
| `commands` | Actions, listed on the page of each chart. |
| `on(event, listener)` | Listens to an event. Returns a function that stops listening. |
| `use(binding)` | Attaches gestures, axes or a binding of your own. Returns an object with `dispose()`. |
| `hostElement`, `overlayElement` | The element of the chart, and the one above the canvas for your HTML. Parallel coordinates only have `hostElement`. |
| `dispose()` | Removes the chart, its listeners and its graphics memory. |

These belong to every instance as well, except for tables:

::api{name="RendererInfo"}

`getDiagnostics()` returns `renderer`, `aggregationBackend` (`'rust-wasm'`, `'typescript'`, or
`'external'` for counted bars), `fallbackReason`, `gpu` with the name of the graphics card, and
`software`, which is `true` when the processor draws.

Tables draw without the graphics card. Their `renderer` is `'canvas2d'`, and `getDiagnostics()` returns
nothing else.

## A binding of your own

A binding is an object with `attach`. It gets the instance and returns what to clean up:

```ts binding
const logSelection = {
  attach(chart: ScatterPlotInstance) {
    const stop = chart.on('selectionchange', ({ selectedCount }) => console.log(selectedCount));
    return { dispose: stop };
  },
};
plot.use(logSelection);
```

## Shared graphics memory

`createSharedGpu()` returns an object for the option `sharedGpu` of several charts, see
[Share one GPU device](/guides/linked-plots/#share-one-gpu-device).

::api{name="SharedGpu"}
