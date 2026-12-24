# m-charts

<!-- shared:intro -->
**Explore millions of rows without giving up control.**

`m-charts` is a charting library that does the heavy work in the browser:
drawing, binning, zooming, selecting and filtering. You style individual rows,
assign gestures and decide how your app responds to events. It works with any
framework or none, and draws scatter plots, lines, maps, histograms and
parallel coordinates on WebGPU or WebGL2, and tables of the same rows.

**[Live demo](https://m-charts.matthiaslettl.com)** · [GitHub](https://github.com/MatthiasLettl/m-charts) ·
[npm](https://www.npmjs.com/package/@matthiaslettl/m-charts) ·
[Release notes](https://github.com/MatthiasLettl/m-charts/releases) ·
[Changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md)

`m-charts` gives you fast building blocks, not a ready-made dashboard. It creates
and manages its canvas, reports what people do as typed events, and brings
default gestures and axes that you can replace. Your app owns data loading,
layout, tooltips, legends, menus, URL state, exports and persistence. Your
coding agent can build the rest: the package includes
[an integration guide](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/llms.md)
written for agents and people.

The live demo shows every chart with up to 25 million rows,
and links them in an explorer for a million rows or your own CSV and Parquet
files.
<!-- /shared:intro -->

## Installation

<!-- shared:installation -->
```sh
npm install @matthiaslettl/m-charts
```

The package is ESM-only and works with any bundler or in plain HTML/JavaScript
pages. It needs no UI framework. Its only dependency, `@webgpu/types`, provides
type declarations and adds no runtime code. Import everything from the package
root; bundlers drop what you do not import:

```ts
import { createScatterPlot, createDefaultScatterAxes } from '@matthiaslettl/m-charts';
```

The type declarations need TypeScript 5.7 or later and `moduleResolution` set to
`bundler`, `node16` or `nodenext`. The public API is stable: 1.x releases add to
it and do not remove or rename anything. Interfaces that you implement or mock
and classes that you extend can gain members, and rendering details and defaults
can improve; the
[changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md) names them.
<!-- /shared:installation -->

TypeScript is tested with 5.9, 6.0 and 7.1. TypeScript 6 and later declare
WebGPU in their DOM types; on TypeScript 5 the declarations load
`@webgpu/types`. No other `tsconfig` change is needed.

Measured with esbuild (minified, gzip), each chart with its factory, default
bindings and default axes: scatter about 165 KiB, lines about 53 KiB, histogram
about 112 KiB, parallel about 128 KiB, all four about 277 KiB.

The root exports the renderer-neutral factories, default bindings and axes,
data helpers, client data views and all public types. Where two modules use the
same name, the root keeps the renderer-neutral one, for example the async
`createScatterPlot`. Renderer-specific factories stay available through the
root namespaces; see [Fixed renderers](#fixed-renderers).

## Quick Start

<!-- shared:quick-start -->
The plots draw only data. Attach the optional default axes binding for each
chart, or draw your own axes from `plot.commands.getLayout()` and the
`layoutchange` and `viewportchange` events. Give the host a nonzero width and
height before awaiting startup, for example
`<div id="chart" style="height: 400px"></div>`, and call `plot.dispose()`
before removing or reusing the element. Run one example per host.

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
segments. A map from MapLibre GL JS can show below, see [Maps](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/MAP.md).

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

Rows and columns with the values of the other charts. See [Tables](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/TABLE.md).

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
<!-- /shared:quick-start -->

## Choose a renderer

<!-- shared:choose-renderer -->
The factories select WebGPU by default and retry with WebGL2 if WebGPU startup
fails. They also take WebGL2 if WebGPU only runs in software while WebGL2 uses
the GPU. Pass `renderer: 'webgpu'` or `renderer: 'webgl2'` to require a specific
backend; explicit choices do not fall back. Read `plot.renderer`,
`plot.fallbackReason` and `plot.getDiagnostics()` on the returned plot. The
diagnostics name the GPU (`gpu`) and tell whether the CPU draws (`software`).
`createScatterStreamingPlot`, `createLineStreamingPlot`,
`createHistogramStreamingPlot` and `createParallelStreamingPlot` take the same
option for live data. For
pre-aggregated histogram bars, pass
`aggregation: normalizeHistogramBarSeries(series)`. See
[Choosing a renderer](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/PLOTS.md) for startup,
cancellation, data views and computation options.
<!-- /shared:choose-renderer -->

Both backends support resident `clientView` bindings, scatter reference lines,
compact parallel buffers, axis zoom and overlap inspection. Aggregation is an
independent creation option.

## Features

<!-- shared:features -->
- [Lines and areas](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/LINE.md) for millions of rows on both renderers.
  Where many rows share a pixel, the plot draws the first, lowest, highest and
  last of them, so peaks stay visible. Lines come from several columns or from a
  series column, with color, opacity and width per line or per row, dashes per
  line, and gaps for missing values.
- [Maps](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/MAP.md) with millions of positions and paths, flat or as a globe, turned and
  tilted, with altitudes. Points, paths, rays and segments combine over the same
  rows. Below them lies a map of MapLibre GL JS, of another library, or none. The
  gestures are those of the other charts or those of usual maps.
- [Tables](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/TABLE.md) that scroll and sort up to 25 million rows, with the
  gestures, selection, filters and links of the charts. Zoom out until all rows fit,
  and the text turns into bars and colors. Columns move, resize and stay in place,
  and cells can hold elements of your own.
- WebGL2 scatter, histogram, and parallel-coordinate engines. Above
  `directSegmentLimit`, WebGL2 parallel coordinates switch to the same
  pairwise density and exact-style representatives as WebGPU, so a renderer
  switch keeps the picture of large datasets.
- An isolated WebGPU point, bubble, and heat-map scatter renderer over the same
  public scatter contract, designed for million- to twenty-five-million-point
  workloads. Settled point views render every visible point through one million
  points per subplot and otherwise use a deterministic, source-ordered sample
  capped at one million representatives. High-density overviews retain
  categorical values, numeric extrema, and maximum-size style representatives.
  Rectangle/lasso selection payloads remain exact over the complete CPU data;
  hover and selected GPU overlays follow the rendered sample and refine on zoom.
  Bubble mode uses an exact-count bounded aggregate LOD and heat-map mode uses a
  compact populated-cell pass with typed interaction membership. Sorted-X
  aggregate modes prefer resident Rust/WebAssembly with an exact TypeScript
  fallback, selectable at WebGPU plot creation. Known-count record streams can
  be encoded into preallocated typed columns in bounded batches before the plot
  is created.
- An isolated WebGPU histogram renderer over the same public histogram
  contract. It renders every normalized bin/stack segment (histograms do not
  sample bars), accepts raw or pre-aggregated bar inputs, and uses exact
  Rust/WebAssembly aggregation by default for typed continuous,
  unsigned-integer categorical/boolean, and packed-rgba32 color columns with
  explicit domains.
  `aggregationBackend: 'auto' | 'rust-wasm' | 'typescript'` enables direct
  comparison; unsupported raw shapes use the exact TypeScript compatibility
  path.
- An isolated WebGPU parallel-coordinate backend over the same public parallel
  contract. Compute shaders bin every adjacent-axis segment, mix arbitrary
  record colors into continuous density, and render selected/preselected
  populations separately. Small datasets draw exact lines; large datasets add
  deterministic exact-style representatives. Single-axis zoom/pan uses
  lightweight drag feedback and recomputes only the affected adjacent-axis
  density pairs on release. Zoom preserves the same representative records
  across all axes, including overflow and missing values; untouched axis pairs
  remain stable. Raw-derived, viewport-relative Float32 representative
  coordinates preserve deep-zoom precision. Once density is visible, hover
  searches the full population and highlights all paths within 3 CSS pixels,
  including overlap hidden underneath representative lines. Hover keeps one pointer lookup in
  flight and retains the latest pending pointer, so slow GPU readbacks cannot
  starve highlighting during movement. Workgroup reductions and reusable GPU
  scratch buffers reduce zoomed lookup costs without changing hit rules.
  Parallel demos show keyboard-accessible ↑ Reset / ↓ Reset pills connected to overflow rails;
  each restores only that axis's maximum/minimum, preserving the opposite
  bound, other axes, and brushes. The separate ∅ Missing rail stays inert.
- Optional [client-side filtering, transformations, and styling](#optional-client-side-data-views)
  over resident datasets, avoiding repeated source loads/uploads during exploration.
- [Linked plots](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/LINKED_PLOTS.md): selections in one plot filter the
  others, with live previews, background selection and one shared GPU device.
- Mouse, keyboard and touch gestures in every plot. Each one can run another
  action, only report an event, or be off:
  [gestures](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/GESTURES.md).
- Scatter overviews can show the density of every point instead of glyphs
  (`overviewMode: 'density'`), on both renderers.
- Typed-array data contracts for high-volume rendering and selection flows.
- Framework-neutral `core` and `engine` modules, with optional default axes.
- Imperative lifecycle: create a plot in a DOM host, call `update(...)`, invoke
  `commands.*`, observe `plot.on(...)`, attach optional bindings with `use(...)`,
  and release resources with `dispose()`.
- Host-rendered overlay descriptors for brushes, hover guides, measurement
  guides, navigator state, point markers, application-owned draggable X
  reference lines, and inspection UI. Reference-line interaction is
  overlay-only and independent of scatter point count.
<!-- /shared:features -->

## Rendering Backends And Browser Support

<!-- shared:browser-support -->
- `m-scatter`, `m-line`, `m-map`, `m-histogram`, and `m-parallel` use WebGL2. They require a
  WebGL2-capable browser and do not support WebGL1-only environments.
  Scatter and parallel coordinates need one texture pixel per record. The
  demo checks large datasets against the device limit before generation.
  Available memory can impose a smaller practical limit.
- `m-scatter-webgpu`, `m-line-webgpu`, `m-map-webgpu`, `m-histogram-webgpu`, and
  `m-parallel-webgpu` use WebGPU. They
  require a secure context and a browser/device that can return a WebGPU
  adapter. WebGPU availability and device limits can differ from WebGL2 even in
  the same browser.
- `m-table` draws on a normal canvas and needs neither of them.
- All engines also depend on modern browser APIs such as typed arrays,
  `ResizeObserver`, and pointer events.
<!-- /shared:browser-support -->

Every engine adds canvases inside the host element; use a host with an explicit
size, because a zero-sized host cannot produce a useful render. WebGL2 plots
report context loss and restoration, and WebGPU plots report asynchronous
readiness and device loss, through typed lifecycle events.

## Optional Client-Side Data Views

<!-- shared:client-data-views -->
Use a client data view when users repeatedly filter, transform, or restyle the
same loaded dataset. It is especially useful for large datasets: retaining the
source avoids a server round trip, decoding a replacement result, and rebuilding
source buffers on every interaction, helping keep exploration latency low.
The API is optional; omit `clientView` to keep the existing chart workflow.

![Optional client pipeline: the host loads a resident dataset, edits source filters, ordered transforms, result filters and styles, and charts reuse source storage while updating visibility and derived rendering data.](https://raw.githubusercontent.com/MatthiasLettl/m-charts/main/docs/client-data-view-architecture.svg)

The shared controller supports typed JSON predicates, affine/difference and
calculated fields, conditional styles, and versioned state for persistence or
synchronization. Source filters run before ordered transformations, followed by
post-transform filters and styles. Source styles are preserved by default;
selection becomes a filter only when the host explicitly applies that action.

| Chart | Create the controller | Rendered style channels |
| --- | --- | --- |
| Scatter | `createScatterClientDataView({ columns })` | Color, opacity, size, shape, rotation |
| Lines | `createLineClientDataView({ columns })` | Color, opacity, width |
| Map | `createMapClientDataView({ columns })` | Color, opacity, size, width, shape, rotation |
| Parallel coordinates | `createParallelClientDataView({ buffers })` | Color, opacity |
| Raw histogram | `createHistogramClientDataView({ columns })` | Color, opacity |
| Table | `createTableClientDataView({ columns })` | Color, opacity |

Pass the controller as `clientView: { view }` when creating the plot, then edit
it through `view.addFilter(...)`, `view.addTransformation(...)`, and
`view.addStyle(...)`. Attached charts redraw automatically; do not rebuild
filtered source arrays or replace the plot for each rule edit. Dispose plots
before the controller.

Scatter and parallel keep GPU source coordinates resident and update visibility
and changed derived coordinates/styles. Lines and maps keep their sorted rows and look up
the visible ones again. Histograms reuse CPU/WASM source columns,
reaggregate affected bins, and upload resulting bar geometry. The fixed WebGL2
histogram rebuilds sorted indexes on each edit if `aggregationBackend` is omitted.
The shared rule evaluator runs in TypeScript, with an optional module worker;
GPU buffer reuse does not eliminate CPU evaluation or derived uploads. Measure
representative pipelines on your target devices.

A view operates only on fully loaded resident rows. Streaming append and
pre-aggregated histogram bars do not support this binding. To change source
row identities/order, recreate both view and plot; same-row metadata can be
replaced with `view.updateFields(...)`. Your app owns loading, server-only query
clauses, UI, and persistence.

See the [API guide](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/CLIENT_DATA_VIEW.md) for worker setup,
field mappings, selection-to-filter actions, and diagnostics, or the
[agent integration guide](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/llms.md#client-data-view-integration-checklist).
The [live demo](https://m-charts.matthiaslettl.com) has editable pipelines with JSON import/export on every
resident scatter, line, map, parallel and raw histogram view.
<!-- /shared:client-data-views -->

## Linked plots

<!-- shared:linked-plots -->
Link plots of the same rows, and a selection in one filters the others:

```ts
import { createPlotLink, type HistogramPlotInstance, type ScatterPlotInstance } from '@matthiaslettl/m-charts';

declare const scatter: ScatterPlotInstance; // both created with their own `clientView`
declare const histogram: HistogramPlotInstance;

const link = createPlotLink({ rowCount: 1_000_000 }); // resolve: 'crossfilter' by default
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.setSelection('search', [3, 5, 8], { keepEmpty: true }); // a selection of your application, without a plot
link.on('change', () => console.log(link.getCount()));
```

The link combines selections and filters the plots. Loading data, tables,
search fields, export and storage stay in your application. See
[LINKED_PLOTS.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/LINKED_PLOTS.md) for previews, background selection and
shared GPU data, and the [live demo](https://m-charts.matthiaslettl.com/explorer).
<!-- /shared:linked-plots -->

## Architecture

<!-- shared:architecture -->
The custom plot architecture uses a small stateful engine around
framework-neutral core logic. The engine exposes semantic commands, emits typed
events, and reconciles controlled host state through `plot.update(...)`.
Bindings, demo routes, and host applications decide how user input, URL state,
panels, keyboard shortcuts, exports, overlays, and persistence connect to those
commands, updates, and events.

![Backend-neutral custom plot architecture with WebGL2 and WebGPU renderers](https://raw.githubusercontent.com/MatthiasLettl/m-charts/main/docs/custom-plot-architecture.svg)
<!-- /shared:architecture -->

## Engine Contract

<!-- shared:engine-contract -->
Every chart engine should follow the same public shape:

- `plot.update(partialOptions)` reconciles controlled host state. It is the
  right path for React props, URL-restored state, theme/style changes,
  externally owned selections, and renderer options. It should be silent unless
  a field explicitly documents event emission.
- `plot.commands.*` is the semantic action API. Commands used by bindings,
  route handlers, or programmatic tools mutate engine-owned interactive state
  and emit matching typed events when observers need to react.
- `plot.on(event, handler)` is the observation API. Events should carry compact
  typed arrays, viewport ranges, source indices, brush ranges, filters, and
  action metadata such as `reason`, `phase`, or `source`; hosts materialize
  records, IDs, exports, and backend filters lazily.
- `plot.use(binding)` attaches optional input or integration bindings. Default
  bindings are reusable interaction policy, not hard-coded product shortcuts.
- Overlay state should be described with plain descriptors. Host applications
  choose whether to render overlays in DOM, SVG, canvas, React, or another UI
  layer.

Default interactions can vary by chart family, but the contract should stay
consistent: navigation, selection, hover/inspection, measurement, overlays, and
keyboard shortcuts flow through commands, updates, and events instead of moving
product policy into renderer code. Chart-specific interaction details live in
the package notes:

- [SCATTER.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/SCATTER.md)
- [SCATTER_WEBGPU.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/SCATTER_WEBGPU.md)
- [LINE.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/LINE.md)
- [MAP.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/MAP.md)
- [HISTOGRAM.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/HISTOGRAM.md)
- [HISTOGRAM_WEBGPU.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/HISTOGRAM_WEBGPU.md)
- [PARALLEL.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/PARALLEL.md)
- [PARALLEL_WEBGPU.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/PARALLEL_WEBGPU.md)
- [TABLE.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/TABLE.md)

For the detailed integration reference, see
[llms.md](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/llms.md).
<!-- /shared:engine-contract -->

## Lifecycle

```ts
import {
  calculateScatterDomain, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot, type ScatterPlotOptions,
} from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['row-1', 'row-2', 'row-3'],
  x: new Float32Array([1, 2, 3]),
  y: { metric: new Float32Array([8, 5, 13]) },
};
const spec = { xLabel: 'Time', plots: [{ id: 'metric', label: 'Metric', yKey: 'metric' }] };
const viewport = createDefaultScatterViewport(calculateScatterDomain(columns, spec));
const options: ScatterPlotOptions = { axisMode: 'xy', columns, mode: 'zoom', spec, viewport };

const plot = await createScatterPlot(host, options);
const unsubscribe = plot.on('selectionchange', (event) => {
  console.log(event.selectedCount);
});
const bindings = plot.use(createDefaultScatterBindings());

plot.update({ selectedSourceIndices: new Uint32Array([0, 2]) });
plot.commands.setViewport(viewport, 'programmatic', 'commit');

unsubscribe();
bindings.dispose();
plot.dispose();
```

- Create: pass a sized DOM host and complete chart options.
- Update: call `plot.update(partialOptions)` for controlled state, data, theme,
  viewport, or selection changes from the host app. The renderer is fixed at
  creation; to switch backends, dispose the plot and create a new one.
- Commands: call `plot.commands.*` for semantic user or product actions.
- Events: subscribe with `plot.on(eventName, handler)` and unsubscribe when the
  observer is no longer needed.
- Dispose: call `plot.dispose()` to remove generated canvases/overlay elements,
  listeners, resize observers, and renderer resources. Dispose externally created
  helpers such as scatter aggregation or selection worker controllers separately.

React is optional. In React, use a `div` ref, create the plot in an effect,
subscribe to events in that effect, push prop/state changes through
`plot.update(...)`, render overlay descriptors in React if desired, and dispose
the plot in the effect cleanup. The package itself contains no React code.

Scatter also exposes application-owned X reference lines through the shared
engine contract. Lines use arbitrary encoded X-axis coordinates, can span all
or selected subplots, support configurable creation/hover/drag gestures, and
emit typed create/change/hover events. Imperative line-value updates stay in
the overlay layer and do not redraw either WebGL2 or WebGPU point data. The demo
keeps canonical timestamp records across compatible time axes and hides them
without deletion on incompatible axes. See
[SCATTER.md](SCATTER.md#x-reference-lines).

## Streaming Data

For live data, use `createScatterStreamingPlot` from `@matthiaslettl/m-charts`
(or `MScatterWebgpu.createFastScatterWebgpuStreamingPlot` for a fixed WebGPU
plot) and pass a transport-neutral `AsyncIterable` of
typed-column batches. The first batch creates the plot; subsequent batches are
appended to persistent GPU buffers. Final count is optional, while
`expectedCount` and `initialCapacity` are allocation hints. Completion and
cancellation are exposed through `plot.streaming`; `getColumns()` exposes the
currently loaded prefix for application overlays. High-volume producers may
supply one compact `packedStyles` word per point and a source-level `idAt`
resolver to avoid retaining expanded style arrays and ID strings. During
ingestion the renderer uses bounded previews; it schedules the static-equivalent
exact/LOD frame after the source signals completion. The default growing
viewport stops following when the user pans or zooms. A failed or aborted stream
rejects `plot.streaming.done` and settles the already loaded prefix.

`createLineStreamingPlot` takes the same batches as a scatter plot and draws them
as lines. See [LINE.md](LINE.md#live-data).

Parallel coordinates and histograms expose matching opt-in constructors:
`createParallelWebgpuStreamingPlot` and
`createHistogramWebgpuStreamingPlot`. Both accept transport-neutral typed
`AsyncIterable` batches, create an interactive plot from the first non-empty
batch, retain static creation, and expose progress/completion/cancellation on
`plot.streaming`. Parallel streams require prepared full-stream axis domains;
histogram streams carry the stable plot spec and preserve a user-modified
viewport while exact aggregation is rebuilt at geometrically growing prefixes
and completion. The
parallel adapter appends optional decoder-prepared `packedPage` payloads to
resident GPU storage and aggregates only the incoming page while capacity is
available; unknown streams rebuild only when geometric capacity grows. CPU
columns remain segmented rather than being recopied for every prefix. Streams
without packed pages retain a geometrically growing replacement fallback.

A capped server example that streams one chunked JSON response into both
renderers is described in
[docs/server-function-streaming.md](https://github.com/MatthiasLettl/m-charts/blob/main/docs/server-function-streaming.md).

Finite JSON or server streams can use
`createFastScatterJsonRecordBatchSource` and
`createFastScatterWebgpuPlotFromDataSource`. The source declares its count and
supplies bounded batches, so the adapter allocates typed columns once instead
of retaining the complete JSON object graph. Existing `columns` creation is
unchanged.

For very large interactive datasets, build a reusable typed-array hover index
with `createFastScatterHoverIndex(columns, { yKeys })` and pass it as the
plot's `hoverIndex` option. Lookup stays synchronous, the index remains valid
across viewport changes, and callers that omit it retain the sorted-X fallback.
When one 32-bit point-index array per subplot is too large, await
`createFastScatterCompactHoverIndex(columns, { yKeys })`; its byte-sized Y
filter preserves exact nearest-point results with lower resident memory.

## Streaming viewport policy

Streaming plots expose `streaming.getBounds()`, `getViewportFollowing()`,
`fitViewport()`, `setViewportFollowing(boolean)`, and `on('boundschange' |
'followingchange', handler)`. Automatic growth pauses on viewport interaction;
fit-once stays paused and explicit resume fits the latest bounds immediately.
Use `pauseViewportFollowingOnInteraction: false` for application-owned policy.
Viewport events identify automatic updates with `reason: 'stream'` and explicit
fitting with `reason: 'fit'`. Prepared full-stream domains stay stable; parallel
continues to require them. Histogram `commands.getDataViewport()` calculates
full-data fit bounds independently of the current zoom. See
[the viewport policy guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/streaming-viewport.md) for defaults, events, and demo verification.

## Fixed renderers

The root exposes the fixed-renderer modules as namespaces, for example
`MScatter.createScatterPlot` (WebGL2) and `MScatterWebgpu.createScatterPlot`
(WebGPU). These factories are synchronous and keep the existing `Fast` aliases:

```ts
import {
  PlotEngine,
  PlotEngineWebgpu,
  MScatter,
  MScatterWebgpu,
  MLine,
  MLineWebgpu,
  MParallel,
  MParallelWebgpu,
  MHistogram,
  MHistogramWebgpu,
} from '@matthiaslettl/m-charts';
```

Each WebGPU namespace re-exports the complete WebGL2 API of its chart and adds
WebGPU-specific APIs, so switching from `MScatter.createScatterPlot` to
`MScatterWebgpu.createScatterPlot` keeps columns, options, bindings, commands,
overlays, events, and callback payloads. WebGL2-only creation fields are
accepted and ignored; WebGPU-only creation fields require plot recreation when
changed. Await `plot.interactive` or `plot.ready` and keep the WebGL2 factory
as a host-controlled fallback where WebGPU is not a hard requirement, or use
the root factories with `renderer: 'auto'`.

For compatibility, the same modules also stay reachable as subpaths:
`/plot-engine`, `/plot-engine-webgpu`, `/m-scatter`, `/m-scatter-webgpu`, `/m-line`,
`/m-line-webgpu`, `/m-parallel`, `/m-parallel-webgpu`, `/m-histogram`,
`/m-histogram-webgpu`, `/plots`, and the aliases `/scatter`, `/line`, `/parallel`
and `/histogram`. New code should import from
the root.

## Renderer details

The WebGPU scatter supports `points`, `bubble`, and `heatmap` visualization
modes and exposes `plot.interactive` for the first
canvas frame plus `plot.ready` for first settled-frame completion. Settled
views render every visible point through one million points per subplot and a
deterministic sample capped at one million above that threshold. Continuous
viewport previews reuse a 1.5x overscanned last-complete cache. Hover and the
selected overlay use the same sample, which refines automatically on zoom;
selection payloads remain exact.
WebGPU readiness, initialization errors, device loss, and recovery are exposed
through the shared render-state/context lifecycle events. `interactive` and
`ready` remain available for callers that need promise-based startup gates.
Bubble output uses an exact-count, one-million-aggregate LOD per subplot, and
heat-map output is bounded by its pixel-derived populated-cell grid. Both modes
retain the WebGL2 aggregate hover, measurement, selection, palette/bin-size,
theme, and wheel interaction contracts.
Sorted-X bubble and heat-map aggregation use a Rust/WASM resident-memory
session by default: columns copy once when aggregate mode is first entered,
while subsequent builds and their exact membership results remain zero-copy.
Set the shared `aggregationBackend` option to `auto`, `rust-wasm`, or
`typescript` to select the implementation explicitly for profiling.
`getWebgpuDiagnostics()` exposes both the requested and active aggregation
backend plus WASM setup/build/memory metrics. Rust/WASM requests still use the
exact TypeScript implementation as a safe fallback when unavailable.
Its optional
`indexedStyle` mode derives deterministic point styles in WGSL when style
columns are absent, avoiding per-point style storage. Large-data adapters may
instead pass prepacked style records through `packedStyles`; 4-byte records
upload directly and existing 8/12-byte records convert in bounded chunks. See
[SCATTER_WEBGPU.md](SCATTER_WEBGPU.md) for its precision, packed-buffer,
selection, profiling, demo, and benchmark contracts.

The WebGPU histogram renders every normalized bin and color-stack segment; it
does not sample bars. Raw typed columns with explicit domains prefer the shared
Rust/WASM aggregation binary, while unsupported column/category/color shapes
use the exact TypeScript builder. Continuous parameters receive persistent
sorted row-order indexes, so viewport/bin-size rebuilds visit visible candidates
and reuse unchanged subplot results. Exact source membership remains on the
Rust/WASM path. Pre-aggregated bar mode bypasses raw aggregation. The shared
`aggregationBackend` option selects `auto`, `rust-wasm`, or `typescript`, and
`getWebgpuDiagnostics()` reports the requested and active backend, fallback
reason, setup/build timing, upload bytes, render timing, and device limits.
`interactive` and `ready` both gate the first exact submitted frame. Existing
histogram bindings, commands, events, overlays, callbacks, and updates remain
compatible after switching the factory import. See
[HISTOGRAM_WEBGPU.md](HISTOGRAM_WEBGPU.md) for migration, fallback,
aggregation, diagnostics, demo, and validation details.

Both parallel renderers compute pairwise adjacent-axis density over every
record, aggregate arbitrary colors, and draw separate selected/preselected
density. WebGL2 aggregates in float textures and draws lines directly when the
context lacks float blending; see [PARALLEL.md](PARALLEL.md). The rest of this
section describes the WebGPU renderer. Small populations render exact lines; large populations add an
exact-style representative overlay. For large hybrid plots, `interactive`
resolves for that overlay and `ready` resolves when the exact full-population
density is complete. Worker-produced packed pages can stream through the
additive `createParallelWebgpuBuffers` options without changing quantization or
aggregation semantics. Left-drag zoom locks to one axis and
middle-drag pans one axis. Both gestures use lightweight drag feedback and
recompute only the affected adjacent-axis density pairs on release. Zoom keeps
all records in the density and preserves the same representative source rows
across every axis. Untouched pairs remain visible and stable; values outside
zoomed ranges use the above/below rails. Representatives use raw-derived,
viewport-relative Float32 coordinates during preview and after commit. Hybrid
hover uses the same geometry and falls back to a coalesced full-population GPU
lookup for density or overflow segments outside the detail population. Default
bindings run one hover lookup at a time and retain the latest pending pointer;
completed results remain visible during movement. GPU picking reduces candidates
within workgroups, scans source coordinates once, and reuses scratch buffers.
The hit tolerance and deterministic source-index tie break are unchanged. Exact
selection uses Rust/Wasm
when its retained typed copy is memory-safe and the source-column implementation
for larger inputs. See
[PARALLEL_WEBGPU.md](PARALLEL_WEBGPU.md).

Scatter has optional worker controllers for aggregation and selection; see
[SCATTER.md](SCATTER.md#performance-and-workers).

## Documentation

- [PLOTS.md](PLOTS.md): renderer selection, startup, streaming and computation.
- [SCATTER.md](SCATTER.md): scatter data contract, interactions and exported names.
- [SCATTER_WEBGPU.md](SCATTER_WEBGPU.md): WebGPU point, bubble, and heat-map scatter.
- [LINE.md](LINE.md): lines and areas, series, gaps, looks and live data.
- [MAP.md](MAP.md): maps with points, paths, rays and segments, basemaps and globes.
- [TABLE.md](TABLE.md): tables, their columns, sorting, overview and live data.
- [HISTOGRAM.md](HISTOGRAM.md): histogram data contract and exported names.
- [HISTOGRAM_WEBGPU.md](HISTOGRAM_WEBGPU.md): WebGPU histogram, WASM aggregation,
  exact bars, and large-data contracts.
- [PARALLEL.md](PARALLEL.md): parallel-coordinate data contract and exported names.
- [PARALLEL_WEBGPU.md](PARALLEL_WEBGPU.md): WebGPU/Wasm density, selection,
  hover, and zoom contracts.
- [CLIENT_DATA_VIEW.md](CLIENT_DATA_VIEW.md): resident filtering,
  transformations, styling, worker evaluation, and state persistence.
- [GESTURES.md](GESTURES.md): mouse, keyboard and touch gestures, and how to
  assign them.
- [LINKED_PLOTS.md](LINKED_PLOTS.md): linked selections and filters, background
  selection and one GPU device for several plots.
- [llms.md](llms.md): detailed integration reference for commands, events,
  overlays, and performance notes.
- [Source-copy guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/source-copy-integration.md): use the TypeScript
  source without installing the package.

## Issues And Security

Open an [issue](https://github.com/MatthiasLettl/m-charts/issues) for bugs,
documentation gaps, integration questions, and focused feature requests. Report
vulnerabilities privately as described in
[SECURITY.md](https://github.com/MatthiasLettl/m-charts/blob/main/SECURITY.md), not in a public issue.

## License

MIT. See [LICENSE](LICENSE). The embedded WebAssembly module includes
third-party Rust code; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
