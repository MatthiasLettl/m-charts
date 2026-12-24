# Choosing a renderer

The framework-free `@matthiaslettl/m-charts` entry provides asynchronous factories for
scatter plots, lines, maps, histograms, parallel coordinates and tables. Use it when the application can
await startup. Existing imports, including the short paths, `Fast` names and
WebGPU-specific entries, keep their original signatures and renderer choice.
No migration is required. Install with `npm install @matthiaslettl/m-charts`.
For source copies, import from the copied `plots/index.js` as described in the
[source-copy guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/source-copy-integration.md#automatic-renderer-selection).

## Mount a plot

The plots draw only data. Attach the optional default axes binding for each
chart, or draw your own axes from `plot.commands.getLayout()` and the
`layoutchange` and `viewportchange` events. Give the host a nonzero width and
height before awaiting startup, for example
`<div id="chart" style="height: 400px"></div>`. A hidden WebGPU scatter plot
can wait for its first visible frame. Run one example per host.
Call `plot.dispose()` before removing or reusing the element.

### Scatter

Use the column domain to fit the initial viewport. Reuse that domain when
mounting so the engine can skip a second scan.

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings,
  createDefaultScatterViewport, createScatterPlot,
} from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['A', 'B', 'C'],
  x: new Float64Array([1, 2, 3]),
  y: { score: new Float32Array([0.2, 0.8, 0.6]) },
};
const spec = { xLabel: 'Sample', plots: [{ id: 'score', yKey: 'score', label: 'Score' }] };
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(host, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain),
  mode: 'select', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes()); // optional
```

### Lines

Several lines can share a subplot. A missing value interrupts its line, and
`visualizationMode: 'area'` fills the space below.

```ts
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
} from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['A', 'B', 'C', 'D'],
  x: new Float64Array([0, 1, 2, 3]),
  y: { indoor: new Float32Array([20.5, 21, 21.4, 21.2]), outdoor: new Float32Array([4, NaN, 9, 7.5]) },
};
const spec = {
  xLabel: 'Hour',
  plots: [{ id: 'temperature', label: 'Temperature', lines: [{ yKey: 'indoor' }, { yKey: 'outdoor' }] }],
};
const dataDomain = calculateLineDomain(columns, spec);
const plot = await createLinePlot(host, {
  columns, spec, dataDomain, viewport: createDefaultLineViewport(dataDomain),
  mode: 'select', axisMode: 'xy',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes()); // optional
```

### Map

Rows need a longitude and a latitude. Layers draw them as points, paths, rays or
segments. A map from MapLibre GL JS can show below, see [Maps](MAP.md).

```ts
import { createDefaultMapBindings, createDefaultMapOverlays, createMapPlot } from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['A', 'B', 'C'],
  x: new Float64Array([8.54, 7.44, 6.14]), // longitude
  y: { latitude: new Float64Array([47.38, 46.95, 46.2]) },
};
const plot = await createMapPlot(host, {
  columns,
  spec: { layers: [{ type: 'line' as const, yKey: 'latitude' }, { type: 'point' as const, yKey: 'latitude' }] },
});
plot.use(createDefaultMapBindings());
plot.use(createDefaultMapOverlays()); // optional: drag boxes, distances and pins
```

### Histogram with a client filter

```ts
import {
  createHistogramPlot, createDefaultHistogramAxes, createDefaultHistogramBindings,
  createHistogramClientDataView,
} from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['A', 'B', 'C'],
  valuesByParameter: { score: new Float32Array([0.2, 0.6, 0.8]) },
  parameters: [{ key: 'score', label: 'Score', kind: 'numeric' as const, domain: { min: 0, max: 1 } }],
};
const view = createHistogramClientDataView({ columns });
const plot = await createHistogramPlot(host, {
  renderer: 'auto',
  aggregationBackend: 'auto',
  columns,
  spec: {
    mode: 'histogram', parameters: columns.parameters,
    subplots: [{ id: 'score', label: 'Score', parameterKey: 'score' }],
  },
  clientView: { view },
});
plot.use(createDefaultHistogramBindings());
plot.use(createDefaultHistogramAxes()); // optional
plot.on('selectionchange', ({ sourceIndices }) => console.log(sourceIndices));
view.addFilter({ id: 'upper-half', predicate: { field: 'score', op: 'gte', value: 0.5 } });
console.log(plot.renderer, plot.fallbackReason, plot.getDiagnostics());
```

### Parallel coordinates

Brush results can arrive asynchronously. Subscribe to `selectionchange`
before issuing the command to handle both immediate and deferred results.

```ts
import {
  createDefaultParallelAxes, createDefaultParallelBindings, createParallelDomBrushHitTest,
  createParallelPlot, createParallelPlotBuffers,
} from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const buffers = createParallelPlotBuffers({
  ids: ['A', 'B', 'C'],
  axisOrder: ['speed', 'score'],
  valuesByAxis: {
    speed: new Float32Array([12, 19, 16]),
    score: new Float32Array([0.2, 0.8, 0.6]),
  },
});
const plot = await createParallelPlot(host, { buffers });
// Pointer brushing reads the guides and brushes the default axes draw.
plot.use(createDefaultParallelBindings({ brushHitTest: createParallelDomBrushHitTest() }));
plot.use(createDefaultParallelAxes()); // optional; without it, pass your own brushHitTest
plot.on('selectionchange', ({ sourceIndices }) => console.log(sourceIndices));
plot.commands.commitBrushIntervals({ speed: { min: 14, max: 20 } });
```

### Table

Rows and columns with the values of the other charts. See [Tables](TABLE.md).

```ts
import { createDefaultTableBindings, createTablePlot } from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['A', 'B', 'C'],
  values: {
    zone: ['Airport', 'Harbor', 'Airport'],
    fare: new Float32Array([42.5, 12.8, 38]),
  },
};
const plot = await createTablePlot(host, {
  columns,
  spec: { columns: [{ key: 'zone', label: 'Zone', pinned: true }, { key: 'fare', label: 'Fare', unit: '$', bar: true }] },
});
plot.use(createDefaultTableBindings());
plot.on('selectionchange', ({ sourceIndices }) => console.log(sourceIndices));
```

## Startup behavior

| Creation option | Startup behavior |
| --- | --- |
| `renderer: 'auto'` or omitted | Prefer WebGPU. If unavailable or initialization fails, dispose the partial plot before trying WebGL2 in the same host. If WebGPU only runs in software while WebGL2 uses a GPU, start with WebGL2. |
| `renderer: 'webgpu'` | Require WebGPU and propagate startup failure. |
| `renderer: 'webgl2'` | Create WebGL2 directly without requesting a WebGPU adapter. |

The result exposes the selected `renderer`, an optional `fallbackReason`, and
the usual commands, bindings, events, `update` and `dispose`. Attach listeners
after awaiting the factory. WebGPU startup waits for both `interactive` and
`ready`. When both backends fail to initialize, inspect the two errors on
`AggregateError.errors`. Invalid inputs and cancellation can reject directly.
An optional `signal` cancels pending startup. After startup, device or context
loss follows the selected engine's lifecycle. A plot never changes renderer
during interaction. Use a fixed entry for custom renderer factories, early
WebGPU readiness, GPU fences or detailed device diagnostics.

`plot.getDiagnostics()` tells what draws the plot:

- `gpu` is the name the browser reports. Browsers shorten or generalize it, and
  Firefox reports none for WebGPU. Use it for support and diagnostics, not to
  decide what a plot does.
- `software` is `true` when the CPU draws, for example in a virtual machine,
  over remote desktop or with a blocked driver. Large datasets are slow then,
  so an application can tell its users or show fewer rows.

Both are missing while a plot has no working GPU context, and with a renderer
factory of your own.

| Plot | Resident factory | Input | Streaming factory |
| --- | --- | --- | --- |
| Scatter | `createScatterPlot` | `columns`, `spec`, `viewport`, `mode`, `axisMode` | `createScatterStreamingPlot` |
| Lines | `createLinePlot` | As for scatter | `createLineStreamingPlot` |
| Map | `createMapPlot` | `columns`, `spec` | `createMapStreamingPlot` |
| Histogram | `createHistogramPlot` | `columns` and `spec`, or pre-aggregated bars | `createHistogramStreamingPlot` |
| Parallel | `createParallelPlot` | `buffers: createParallelPlotBuffers(columns)` | `createParallelStreamingPlot` |
| Table | `createTablePlot` | `columns` | `createTableStreamingPlot` |

A table draws text, which browsers do best on a normal canvas. It takes no
`renderer`, `plot.renderer` is `'canvas2d'`, and it runs without WebGPU and WebGL2.

Both renderers accept the same compact parallel buffers and switch to the same
pairwise density for large inputs. `renderMode`, `binResolution`,
`directSegmentLimit` and `representativeRecordLimit` tune both; timestamp
queries are WebGPU only. A parallel plot's `getDiagnostics()` also reports
`renderMode`, `densityVisible` and `binCount`.
Visual sampling and antialiasing can differ. The shared interaction contract
covers brush payloads, per-axis viewports, undo, reset and hover matches within
3 CSS pixels. A fixed WebGL2 plot with original expanded buffers keeps the
single-record lookup at full extent in direct mode. Scatter reference lines and their
callbacks work on both renderers, also in line plots. For WebGL2 scatter and parallel, each
row occupies a texel in the selection mask. The maximum row count is
`MAX_TEXTURE_SIZE ** 2`, subject to available memory.

## Resident data or streaming

- Create a resident view with `createScatterClientDataView({ columns })`,
  `createLineClientDataView({ columns })`,
  `createMapClientDataView({ columns })`,
  `createHistogramClientDataView({ columns })`,
  `createParallelClientDataView({ buffers })` or
  `createTableClientDataView({ columns })`. Attach it during creation.
  Mutate filters, transformations and styles on the view. Original row
  identities survive these edits. Recreate plot and view to change the source.
  See [Client Data Views](CLIENT_DATA_VIEW.md).
- For a stream pass `dataSource` with typed batches and matching metadata.
  Reuse the shapes from the [scatter](SCATTER_WEBGPU.md), [line](LINE.md#live-data),
  [map](MAP.md#live-data),
  [histogram](HISTOGRAM_WEBGPU.md), [parallel](PARALLEL_WEBGPU.md) and
  [table](TABLE.md#live-data) guides.
  Parallel requires full-stream domains. Histogram streams require raw rows.
  A stream owns its growing source, so it cannot attach a resident view.
- The first nonempty batch is retained during renderer selection. Fallback
  uses the same iterator and the same prefix. Await `plot.streaming.done` for
  completion. Use `streaming.abort()` to stop loading and keep the partial plot
  or `plot.dispose()` to release it. A supplied signal also stops loading.
  With `createScatterJsonRecordBatchSource`, cancellation reaches the
  underlying reader even when it is waiting for the first record.
  WebGL2 scatter appends new rows into reserved buffers and repopulates
  earlier rows only on growth. Live previews continue during steady input.
  Both renderers wait for finite coordinates before treating a scatter
  axis as observed. Single-record batches contribute their coordinates
  without adding their temporary display margins to the accumulated bounds.
  `createScatterStreamSourceFromRecordBatches` maintains one category
  dictionary and one time origin per axis. Missing IDs default to the
  global row index as a string. A delayed or stopped stream still displays
  its last available points. Parallel preserves selection and per-axis
  zoom history across batches.
  [Viewport following](https://github.com/MatthiasLettl/m-charts/blob/main/docs/streaming-viewport.md) works on both backends.
  Packed scatter style pages supplied separately from resident columns must
  be reproducible by `createPages()` for a retry.

## Mouse, keyboard and touch

The default bindings work with a mouse, a keyboard and fingers. `gestures`
assigns every gesture to an action, to an event for your application, or to
nothing, in the same way for all plots. See [GESTURES.md](GESTURES.md).

## Several plots

Pass one `sharedGpu: createSharedGpu()` to several plots to use one GPU device,
and `createPlotLink` to let their selections filter each other. See
[LINKED_PLOTS.md](LINKED_PLOTS.md).

## Computation

`aggregationBackend` is independent of the renderer and fixed at creation.
`auto` and `rust-wasm` prefer the shared embedded Rust/WebAssembly module.
Each chart owns its session. Unsupported data or unavailable WebAssembly
use TypeScript. `typescript` skips WASM. Read
`plot.getDiagnostics().aggregationBackend` after the operation of interest.

The neutral entry defaults to `auto`. All three original WebGL2 factories
keep their TypeScript computation when the option is omitted. Pass `auto`
to opt into the shared computation rules there.

- Raw histograms index compatible typed columns for binning. For supplied
  bars, use `spec.mode: 'bar'` with `aggregation: normalizeHistogramBarSeries(series)`.
  This skips binning and reports `aggregationBackend: 'external'` in diagnostics.
  For scatter and histogram membership, selected
  source IDs outside the dense row range trigger exact TypeScript lookup.
  `selectBins` resolves raw rows by index or bin descriptor immediately.
  Rectangle and lasso results can defer row lookup. Zoom, rebinning and
  incoming rows preserve the original [selection](HISTOGRAM.md#performance-and-workers)
  and highlight only matching rows in the new bins.
  Bin sizes are scoped by subplot and parameter. An empty subplot ID sets
  a parameter-wide default. Changing it refits the affected Y axes and
  preserves X zoom. A viewport supplied in the same update takes precedence.
  When reusing raw arrays without a client view, finish any pending row
  lookup before refilling them. Pass a new `columns` object to `update`
  so the plot rebuilds its index.
  The original WebGL2 helper also inherits the last size set for that
  parameter when no matching subplot size exists.
- Scatter bubble and heat-map requests use the same builders on both
  renderers. The bubble display budget is one million aggregates per subplot.
  WASM arrays can be views into resident storage. Copy retained results
  before the next build. Omitting `aggregationBackend` on the original fixed
  WebGL2 scatter factory preserves its owned, uncapped TypeScript aggregates
  and representative colors.
- Parallel brush selection can use WASM for compatible columns up to two
  million rows. Larger inputs retain exact selection through the existing
  TypeScript or WebGPU-assisted paths. Client-view expressions run in TypeScript.
