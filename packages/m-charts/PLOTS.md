<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Renderers and shared options

Browsers offer two ways to use the graphics card.
[**WebGL2**](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext) has worked in
every current browser for years.
[**WebGPU**](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) is newer, can also calculate on the graphics card, and is not available
everywhere. The library has both, and all functions work with both.

## The automatic choice

`renderer: 'auto'` is the default. It takes WebGPU, and changes to WebGL2 in these cases:

- The browser has no WebGPU, or it does not start.
- WebGPU would only run on the processor, while WebGL2 runs on the graphics card.

You find out what was chosen:

```ts
console.log(plot.renderer, plot.fallbackReason, plot.getDiagnostics());
```

The choice is made once, when the chart is created. To change it, create a new chart.

## Choose yourself

```ts
const plot = await createScatterPlot(host, { ...options, renderer: 'webgl2' });
```

`'webgpu'` and `'webgl2'` are strict: if it does not work, creating the chart fails. That is
useful for tests, or if you have measured that one of them is faster for your users. If neither
works with `'auto'`, the promise rejects with an `AggregateError` that holds both reasons.

A table draws text on a normal canvas. It needs neither, takes no `renderer`, and
`plot.renderer` is `'canvas2d'`.

## Differences

| | WebGPU | WebGL2 |
| --- | --- | --- |
| Browsers | Current Chrome and Edge, Safari from macOS 26 and iOS 26, Firefox depending on the system ([list](https://caniuse.com/webgpu)) | All current ones ([list](https://caniuse.com/webgl2)) |
| Page | Only [over HTTPS and on `localhost`](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts) | Any |
| Several charts | Can [share one device](LINKED_PLOTS.md#share-one-gpu-device) and their columns | Each has its own |
| Rectangles and lassos in the background | On the graphics card in scatter plots from 100,000 rows on | In slices on the processor |

All charts look the same with both. Smoothed edges can differ slightly, and so can colors by a rule, by one of 256
steps. With more than a million rows that are sorted by X and have their own colors, the points
[on top](SCATTER.md#what-to-expect-with-many-points) are the same, but others can show between them.

## Who does what

The graphics card draws every chart except tables, and does what it can do with rows that it already has. The
processor does everything whose result the page needs at once. It works in WebAssembly, with
[all cores](https://m-charts.matthiaslettl.com/docs/guides/speed/#use-all-processor-cores) from about a million rows on.

| Chart | Graphics card | Processor |
| --- | --- | --- |
| Scatter | Leaves out points that others cover, and mixes colors, sizes and shapes from rules. With WebGPU, also rectangles and lassos in the background, from 100,000 rows on | Hover, blocking selections |
| Density view of a scatter plot | With WebGPU, counts the points of each pixel. With WebGL2, only if not all cores can read the rows | Counts otherwise, and always without a graphics card |
| Heatmap, bubbles | With WebGPU, counts from about a million rows on | Counts otherwise |
| Lines | Only draws | Finds the lowest and highest value per pixel column, what other lines cover, and the styles of what shows |
| Map | Only draws | Finds what is in view and what others cover, and the styles of what shows |
| Histogram | With WebGPU, counts from about 4 million rows on | Counts otherwise. Also with bars in many colors, or if the column has one or two bytes per value and all cores can read it |
| Parallel coordinates | With WebGPU, counts lines and their colors from 200,000 rows on, finds the line under the pointer from 100,000 and the rows of a brush from a million | All of that otherwise |
| Table | Nothing | Everything, on a normal canvas |

These are the reasons:

- **Filters, formulas and sorting** are always on the processor. Hover, selections, tables and your own code need the
  visible rows at once, and an answer from the graphics card only comes with one of the next pictures. Shaders also
  calculate with [32-bit numbers](https://www.w3.org/TR/WGSL/#floating-point-types) at most, while formulas use 64 bits,
  as JavaScript does. Colors from rules are the exception. They only have 256 steps, so the graphics card works them
  out itself where that is exact enough.
- **Counting** pays off on the graphics card when the rows are there already and only a few numbers come back. With
  fewer rows, the processor is done before the answer would arrive.
- **Lines and maps** need only a few of the rows for a picture. Summaries and a spatial order lead the processor to
  them in a few milliseconds, while a graphics card would have to read all rows each time.

If something is missing, the numbers stay the same, and only the speed changes:

| Without | What happens |
| --- | --- |
| WebGPU | WebGL2 draws the same, and the processor counts and selects |
| A graphics card | The browser draws with the processor. The charts notice that and draw less at a time, see [speed](https://m-charts.matthiaslettl.com/docs/guides/speed/#is-the-graphics-card-used-at-all) |
| Shared memory | One core does the work of the processor, in slices between two pictures |
| WebAssembly | JavaScript does it |

## Who counts

Independent of the renderer, `aggregationBackend` decides who counts the bars of a histogram:

- `'auto'`, the default, takes [WebAssembly](https://developer.mozilla.org/en-US/docs/WebAssembly)
  and otherwise JavaScript. With WebGPU, the graphics card counts from about 4 million rows on.
- `'rust-wasm'` always stays on the processor, with WebAssembly.
- `'typescript'` always takes JavaScript, for example if your security rules forbid WebAssembly.

All give the same numbers. `plot.getDiagnostics().aggregationBackend` tells whether WebAssembly works
in this browser.

## Lost graphics card

A driver update, a sleeping laptop or too little memory can take the graphics card away. The
charts report that with `contextlost`, and draw again after `contextrestored`:

```ts
plot.on('contextlost', () => { element.textContent = 'The graphics card is busy. One moment, please.'; });
plot.on('contextrestored', () => { element.textContent = ''; });
```

If the graphics card goes away again before the chart has a picture, the chart tries it three times in a row. Then
`renderstatechange` reports `error`.

## What it needs

- WebGPU or WebGL2, except for tables. Browsers without both, from before about 2021, are not
  supported.
- An element with a height. Without one there is nothing to draw on.
- If your site sets a content security policy, WebAssembly needs
  [`'wasm-unsafe-eval'`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)
  in `script-src`. Without it, counting falls back to JavaScript.

## All charts

Each chart has a function that creates it. All are asynchronous and take an element with a
height and the options of the chart.

| Chart | Create | With live data |
| --- | --- | --- |
| [Scatter](SCATTER.md#scatter-plots-1) | `createScatterPlot` | `createScatterStreamingPlot` |
| [Lines](LINE.md#lines-and-areas-1) | `createLinePlot` | `createLineStreamingPlot` |
| [Map](MAP.md#maps-1) | `createMapPlot` | `createMapStreamingPlot` |
| [Histogram](HISTOGRAM.md#histograms-and-bars-1) | `createHistogramPlot` | `createHistogramStreamingPlot` |
| [Parallel coordinates](PARALLEL.md#parallel-coordinates-1) | `createParallelPlot` | `createParallelStreamingPlot` |
| [Table](TABLE.md#tables-1) | `createTablePlot` | `createTableStreamingPlot` |

### Options of every chart

| Name | Type | Meaning |
| --- | --- | --- |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `sharedGpu` | `SharedGpu` | Share one GPU device and equal columns with other plots. Creation-only. |
| `clientView` | `FastScatterClientViewBinding` | Optional additive resident client-side data view. Creation-only. |
| `theme` | `FastScatterTheme` | Colors of the background, points and selection. |

Tables only take `signal`, `clientView` and `theme` of these. Histograms also have
`aggregationBackend`, which picks what counts the bars. Scatter plots and parallel coordinates still
take it, but it changes nothing in the picture.

### The instance

| Member | Meaning |
| --- | --- |
| `update(options)` | Changes options. A selection or range that you pass is not reported as an event, except in [parallel coordinates](https://m-charts.matthiaslettl.com/docs/explanation/rows-and-selections/#your-state-wins). |
| `commands` | Actions, listed on the page of each chart. |
| `on(event, listener)` | Listens to an event. Returns a function that stops listening. |
| `use(binding)` | Attaches gestures, axes or a binding of your own. Returns an object with `dispose()`. |
| `hostElement`, `overlayElement` | The element of the chart, and the one above the canvas for your HTML. Parallel coordinates only have `hostElement`. |
| `dispose()` | Removes the chart, its listeners and its graphics memory. |

These belong to every instance as well, except for tables:

| Name | Type | Meaning |
| --- | --- | --- |
| `renderer` (required) | `'webgpu' \| 'webgl2'` | The renderer in use. |
| `interactive` (required) | `Promise<void>` | Resolves once the chart shows data and reacts to input. |
| `ready` (required) | `Promise<void>` | Resolves once the final renderer has drawn. |
| `getDiagnostics` (required) | `() => { renderer: ResolvedPlotRenderer; aggregationBackend?: Computation; fallbackReason?: string } & GpuInfo` | Read after a computation, since the backend may depend on the input. `gpu` names the GPU and `software` tells whether the CPU draws instead. |
| `fallbackReason` | `string` | Why WebGL2 is used although WebGPU was preferred. |

`getDiagnostics()` returns `renderer`, `aggregationBackend` (`'rust-wasm'`, `'typescript'`, or
`'external'` for counted bars), `fallbackReason`, `gpu` with the name of the graphics card, and
`software`, which is `true` when the processor draws.

Tables draw without the graphics card. Their `renderer` is `'canvas2d'`, and `getDiagnostics()` returns
nothing else.

### A binding of your own

A binding is an object with `attach`. It gets the instance and returns what to clean up:

```ts
const logSelection = {
  attach(chart: ScatterPlotInstance) {
    const stop = chart.on('selectionchange', ({ selectedCount }) => console.log(selectedCount));
    return { dispose: stop };
  },
};
plot.use(logSelection);
```

### Shared graphics memory

`createSharedGpu()` returns an object for the option `sharedGpu` of several charts, see
[Share one GPU device](LINKED_PLOTS.md#share-one-gpu-device).

| Name | Type | Meaning |
| --- | --- | --- |
| `getDiagnostics` | `() => SharedGpuDiagnostics` | Graphics card, memory in use and connected charts. |
