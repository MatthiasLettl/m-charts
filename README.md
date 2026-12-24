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

See the [package README](packages/m-charts/README.md#installation) for entry
points and bundle sizes, and [RELEASING.md](RELEASING.md) for the release
process. Copying the source remains possible; see
[docs/source-copy-integration.md](docs/source-copy-integration.md).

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

Existing synchronous factories, aliases and fixed
renderer imports keep working. The fixed WebGL2 factories keep TypeScript
by default. The neutral entry prefers Rust/WASM with a TypeScript fallback.
Both renderers keep the same histogram rows selected and highlighted across
zoom and rebinning. Changing a shared bin width refits the affected count
axes and preserves zoom on subplots with an unchanged width.
For raw histograms without a client view, pass a fresh `columns` object
after refilling arrays. Both backends rebuild their indexes and clear
stale hover data. To reuse the index across color changes, use a client
view and set `aggregationBackend` explicitly on fixed WebGL2.
Removing a parallel visibility mask restores all brush matches.
On numeric parallel axes, tick labels gain precision if zooming would
otherwise give adjacent ticks the same label.
The scatter record adapter keeps category codes, time origins and fallback
row IDs consistent across batches. Aborting a built-in JSON source releases
its reader even while the next record is still pending.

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

Existing WebGL2 scatter integrations can keep WebGL2 as a compatibility
fallback while adopting WebGPU. See
[Migrating An Existing WebGL2 Scatter](docs/source-copy-integration.md#migrating-an-existing-webgl2-scatter)
for source-copy and workspace-package examples.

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

The mental model:

- `packages/m-charts/src/plot-engine/core` provides chart-agnostic browser
  primitives: typed emitters, disposables, normalized DOM input, brush metadata,
  resize lifecycle, WebGL2 context helpers, geometry, metrics, and RAF scheduling.
- `packages/m-charts/src/plot-engine-webgpu/core` provides WebGPU adapter/device
  setup, capability diagnostics, device-limit snapshots, and timestamp profiling.
- `packages/m-charts/src/<viz>/core` is pure visualization logic: typed data
  contracts, buffer builders, domains, transforms, hit testing, selection math,
  aggregation, formatting, and backend-specific renderer helpers.
- `packages/m-charts/src/<viz>/engine` is the reusable plot API. It takes a
  host element, creates its canvas or canvases, owns a backend-neutral renderer
  lifecycle, exposes
  `plot.commands`, emits typed events through `plot.on(...)`, accepts
  `plot.update(...)`, and supports attachable bindings with `plot.use(...)`.
- `packages/m-charts/src/<viz>/engine/default...Bindings.ts` translates
  normalized pointer, wheel, and keyboard input into engine commands. These
  bindings are optional; another product can replace or extend them without
  changing the renderer.
- Demo routes in `apps/demo` are app glue. They load datasets, adapt data, store
  URL/search state, render sidebars and overlays, materialize selected IDs,
  handle export policy, and subscribe to engine events.

Maps have a camera instead of axes, so `m-map` has an engine of its own. It shares
selection, client data views and streams with them through `xy-plot`. A table has
neither, so `m-table` has its own engine as well. It draws on a normal canvas, and
there is no WebGPU or WebGL2 version of it.

Scatter plots and lines share one engine, `packages/m-charts/src/xy-plot`: axes,
viewport, gestures, selection, reference lines, client data views and streams of
any chart with an X and a Y axis. The charts add what they draw and hover, and do
not import each other.

The shared engine accepts a backend adapter for renderer construction and
context/device lifecycle. The existing `m-scatter` factory supplies WebGL2;
`m-scatter-webgpu` supplies WebGPU without importing either renderer into the
shared engine. Lines and maps follow the same split with `m-line` and
`m-line-webgpu`, and `m-map` and `m-map-webgpu`.
Renderer implementations remain in their respective `core` packages.

The WebGPU entry point re-exports the WebGL2 scatter contract and keeps the same
factory aliases, shared option shape, bindings, overlays, commands, events,
callback payloads, and shared CSS hooks. Existing integrations can switch the
import from `@matthiaslettl/m-charts/m-scatter` to `@matthiaslettl/m-charts/m-scatter-webgpu`; WebGPU startup
and device recovery then report through the shared lifecycle events. Its
creation-only renderer options, asynchronous startup gates, and representative
high-density point rendering are the documented backend-specific additions.
The histogram engine follows the same separation: `m-histogram` remains the
unchanged WebGL2-compatible entry point, while `m-histogram-webgpu` is its
export/type superset and swaps in the asynchronous WebGPU renderer.
Both support the creation-only aggregation backend selector.
Parallel follows the same compatibility model: `m-parallel` retains WebGL2
with pairwise density aggregated in float textures, while `m-parallel-webgpu`
injects asynchronous compute-shader density, exact selection finalization,
rendered-line hover, and axis viewport rendering. Both share the density bins,
colors, automatic mode choice and creation options.
Parallel Shift-hover through `@matthiaslettl/m-charts` highlights every active record within 3 CSS pixels
of the pointer (or a caller's tighter tolerance), including overlapping paths
that diverge on other axes. The demo shows the full match count and reserves
individual axis labels for a single match. Inspection adds optional
`sourceIndices` and `hitRadiusPx`; existing nearest-record fields remain compatible.
Dense hover groups combine GPU picking and segment projection in one pass with
screen-bounded geometry storage. Hover draws reuse this GPU result without
re-uploading membership or scanning the dataset again. Parallel client controls retain worker-packed upload pages and
lazy semantic columns to avoid blocking large-dataset startup.

Keep reusable `core` and `engine` modules independent of React, React Router,
demo routes, generated fixtures, app state, theme modules, local environment
setup, and app-only code. This is the boundary that makes every chart copyable.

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

## Quick Source-Copy Shape

Copy `packages/m-charts/src/plot-engine` and `packages/m-charts/src/client-data-view`
plus the chart `core` and `engine` folders you need into a host application,
for example `src/vendor/m-charts`.
The entire `client-data-view` folder is a source dependency even when the
pipeline is omitted. Scatter plots, lines, maps and tables also need `xy-plot`. Add `adapters`, scatter `workers`, or chart `react` folders
only when the host uses those optional helpers. Then rewrite package imports
to local imports:

```ts
import { createScatterPlot } from './vendor/m-charts/m-scatter/engine/index.js';
```

For WebGPU point, bubble, or heat-map scatter, keep the existing `m-scatter`
contract modules and add `plot-engine-webgpu`, `m-scatter-webgpu/core`, and
`m-scatter-webgpu/engine`. Include `m-scatter-webgpu/adapters` only when using
live typed batches, streamed JSON records, or the legacy preloading adapter.
Existing source-copy integrations keep their core imports and change the factory
import:

```diff
- import { createScatterPlot } from './vendor/m-charts/m-scatter/engine/index.js';
+ import { createScatterPlot } from './vendor/m-charts/m-scatter-webgpu/engine/index.js';
```

The same columns, options, bindings, commands, events, overlays, and shared CSS
hooks remain valid. WebGPU initialization is asynchronous, so await
`plot.interactive` for the first displayed frame or `plot.ready` for the first
complete settled frame. Large sorted datasets can use the lower-memory
`createFastScatterCompactHoverIndex` helper from `m-scatter`; WebGPU hover uses
that index to find the nearest rendered representative.
WebGPU bubble/heat-map aggregation can be profiled with
`aggregationBackend: 'auto' | 'rust-wasm' | 'typescript'`; the WebGPU demo
persists the same choice in its `aggregationBackend` query parameter.

For WebGPU histogram, keep `m-histogram/core` and `m-histogram/engine`, then add
`plot-engine-webgpu`, `m-histogram-webgpu/core`, and
`m-histogram-webgpu/engine`. Change only the factory import:

```diff
- import { createHistogramPlot } from './vendor/m-charts/m-histogram/engine/index.js';
+ import { createHistogramPlot } from './vendor/m-charts/m-histogram-webgpu/engine/index.js';
```

Raw columns, pre-aggregated bars, bindings, commands, events, overlays, and
shared CSS hooks remain compatible. Await `plot.ready`, handle startup
rejection, and keep the WebGL2 factory as a host-controlled fallback when
needed. The shared `aggregationBackend` option selects exact Rust/WASM or
TypeScript aggregation; unsupported input shapes fall back to TypeScript.
The Rust/WASM path indexes continuous columns once, limits repeated aggregation
to visible candidates, reuses unchanged subplots, and materializes exact
source membership without switching backends.

The renderer-neutral and fixed WebGPU entries provide live typed-batch constructors.
Each creates an interactive plot after the first non-empty batch and exposes
progress, completion, cancellation, and the current loaded prefix through
`plot.streaming`; existing all-at-once constructors remain unchanged. See each
package WebGPU guide for its source shape and prepared-domain requirements.

The WebGPU demo generates its 1M, 10M, or 25M deterministic paged dataset in a
Web Worker on first use and stores it in IndexedDB for later visits. This is the
default in development and production; `?webgpuData=http` keeps the generated
HTTP artifact loader available for diagnostics. The overview's `Streaming`
variants on both sides of each chart card use
`?webgpuData=stream-local`, read the same stored pages incrementally, and feed
them directly to the matching streaming constructor. If that size has
not been stored yet, the identical seeded browser worker supplies the batches
without involving a server. The current
`tables=single|multi` choice is retained, so streaming changes delivery rather
than selecting a different dataset. No large demo dataset is uploaded to or
proxied through Vercel.
Dataset-size changes reload the document so the previous large CPU and GPU
allocations are released first.

For a real server-response integration example, all six main demo routes
support `?webgpuData=stream-function`. This opt-in mode fetches a fixed
5,000-record JSON `ReadableStream` from `/api/webgpu-stream`, validates its
protocol/count headers, and incrementally maps `response.body` to typed chart
batches. Query parameters cannot increase the function payload. See the
[server-function streaming guide](docs/server-function-streaming.md) for the
protocol, cost boundary, local development, Vercel configuration, and
post-deployment checks.

Each plot needs a sized host element:

```html
<div id="chart" style="height: 420px; position: relative"></div>
```

Dispose plots when the screen or component unmounts:

```ts
const plot = createScatterPlot(host, options);

window.addEventListener('beforeunload', () => {
  plot.dispose();
});
```

## Source-Copy Examples

These examples assume you copied the source into `src/vendor/m-charts` and rewrote
imports to local module paths. They show the engine boundary only; real apps
usually build typed arrays from backend results or application data models.

### Scatter (WebGL2)

```ts
import {
  calculateScatterDomain,
  createDefaultScatterViewport,
} from './vendor/m-charts/m-scatter/core/index.js';
import {
  createDefaultScatterBindings,
  createScatterPlot,
} from './vendor/m-charts/m-scatter/engine/index.js';

const host = document.querySelector<HTMLDivElement>('#chart');
if (!host) throw new Error('Missing #chart');

const columns = {
  ids: ['a', 'b', 'c'],
  x: new Float32Array([0, 1, 2]),
  y: { value: new Float32Array([3, 1, 4]) },
};

const spec = {
  xLabel: 'X',
  plots: [{ id: 'value', label: 'Value', yKey: 'value' }],
};

const viewport = createDefaultScatterViewport(
  calculateScatterDomain(columns, spec),
);
const plot = createScatterPlot(host, {
  axisMode: 'xy',
  columns,
  mode: 'zoom',
  spec,
  viewport,
});

plot.use(createDefaultScatterBindings());
plot.on('selectionchange', (event) => {
  console.log(event.selectedCount);
});
```

To use the WebGPU renderer with the same scatter contract, add the WebGPU source
folders, change the engine import to
`./vendor/m-charts/m-scatter-webgpu/engine/index.js`, and await startup. The
copy-ready migration and fallback example is
[docs/examples/scatter-webgpu-migration.md](docs/examples/scatter-webgpu-migration.md).

### Histogram

Histogram hover and measurement anchors use the center of the visible bar
portion, keeping them inside their subplot after zooming or panning.

```ts
import {
  createDefaultHistogramBindings,
  createHistogramPlot,
} from './vendor/m-charts/m-histogram/engine/index.js';
import {
  buildHistogramAggregation,
  createDefaultHistogramViewport,
} from './vendor/m-charts/m-histogram/core/index.js';

const host = document.querySelector<HTMLDivElement>('#chart');
if (!host) throw new Error('Missing #chart');

const parameter = {
  key: 'latency',
  kind: 'numeric' as const,
  label: 'Latency',
};
const spec = {
  mode: 'histogram' as const,
  parameters: [parameter],
  subplots: [{ id: 'latency', label: 'Latency', parameterKey: 'latency' }],
};
const columns = {
  ids: ['a', 'b', 'c', 'd'],
  valuesByParameter: { latency: new Float32Array([12, 18, 21, 35]) },
};
const aggregation = buildHistogramAggregation(columns, { plotSpec: spec });
const viewport = createDefaultHistogramViewport(aggregation);

const plot = createHistogramPlot(host, {
  aggregation,
  columns,
  spec,
  viewport,
});

plot.use(createDefaultHistogramBindings());
```

To use WebGPU with the same histogram contract, add the WebGPU source folders,
change the engine import to
`./vendor/m-charts/m-histogram-webgpu/engine/index.js`, and await startup. The
copy-ready migration and fallback example is
[docs/examples/histogram-webgpu-migration.md](docs/examples/histogram-webgpu-migration.md).

### Parallel Coordinates

```ts
import {
  createDefaultParallelBindings,
  createParallelPlot,
} from './vendor/m-charts/m-parallel/engine/index.js';
import {
  createParallelFastBuffersFromDataset,
} from './vendor/m-charts/m-parallel/adapters/index.js';

const host = document.querySelector<HTMLDivElement>('#chart');
if (!host) throw new Error('Missing #chart');

const buffers = createParallelFastBuffersFromDataset(
  {
    metadata: { attributes: { parameters: ['speed', 'power', 'risk'] } },
    records: [
      { id: 'a', speed: 10, power: 0.8, risk: 3 },
      { id: 'b', speed: 12, power: 0.5, risk: 5 },
    ],
  },
  { includeWebglSegmentBuffers: true },
);

const plot = createParallelPlot(host, { buffers });
plot.use(createDefaultParallelBindings());
plot.on('selectionchange', (event) => {
  console.log(event.selectedCount);
});
```

The WebGPU parallel entry keeps this contract and adds exact packed-page
streaming for large inputs. In hybrid mode, await `plot.interactive` for the
representative frame and `plot.ready` for the completed full-population density
frame; every record still contributes to the settled aggregation.

## Demo App

In each fresh checkout or worktree, use the pnpm version pinned in
`package.json`. Run these commands from the repository root. The setup script
installs the locked dependencies and regenerates the local demo samples in
`apps/demo/public/data`. Use `pnpm run setup` with the explicit `run` because
`pnpm setup` configures pnpm itself.

```sh
pnpm run setup
pnpm dev
```

Run `pnpm build:vercel` to build the hosted demo. It skips local public data
and limits the complete static output to 20 MB. A Web Worker generates the
large built-in samples on first use and caches them in IndexedDB when available.
The first open takes extra CPU time and the cache uses browser storage. Clearing
site data removes the samples. Small schema, histogram, secondary-table and
HTTP streaming files ship with the demo. Custom dataset URLs still use HTTP.
The build also writes one HTML file per page with its title, description,
canonical link and link preview from `apps/demo/src/pageMeta.ts`, plus
`sitemap.xml`, `robots.txt` and `404.html`. A new demo route needs an entry there,
and unknown URLs return status 404. `scripts/capture-start-page.ts` takes the
pictures of the link previews. Run it when the charts look different, and add new
charts to it.

The demo routes are:

- `/`: what m-charts does and what it leaves to the application, a way
  into the explorer, a first example, and one card per chart. One switch picks
  WebGPU or WebGL2 for all cards and starts with WebGPU when the browser supports
  it. `scripts/capture-start-page.ts` takes the pictures of the page in both
  languages. The links to
  the 1M WebGPU scatter and parallel views add `?generate=auto`, which
  generates a missing 1M dataset right away (one-shot; removed from the URL
  once used) instead of showing the Generate step
- `/explorer`: a scatter plot or lines, histograms and parallel
  coordinates of the same rows, linked with `createPlotLink`. It starts with a
  million made-up taxi rides, or 200,000 on phones and computers with up to four
  cores or without a GPU. `?points=` sets the number of rows, up to 5,000,000,
  `?sample=wind` opens made-up readings of three wind turbines as lines, and
  `?sample=flights` made-up flights on a map.
  The last panel shows the rows as lines between axes, or as a table.
  Zooming changes one chart, a selection marks the same rows in all of them, and
  filters hide rows everywhere. For that the page keeps the selection itself,
  draws it with `selectedSourceIndices`, and gives only filters to the link. The
  first chart draws points, bubbles, a heat map or lines, and a map if the table
  has longitudes and latitudes. Files whose values follow each other in time start
  with lines. Files with places start with points, because the pictures of a map
  come from a service that learns the area in view.
  "Open your file" or dropping a file reads CSV and Parquet in a worker, without
  uploading it.
  It shows the first 5 million rows and 50 million values of a file, or 1 and 10
  million on those smaller devices, and leaves out columns that are neither
  numbers, dates nor a few repeated values. Every chart can show any column.
  Old `/linked` URLs redirect here
- `/m-scatter`, `/m-line`, `/m-map`, `/m-histogram`, `/m-parallel` and `/m-table`, one route per chart, plus
  `/m-scatter-fixture`, `/m-histogram-fixture` and `/m-parallel-fixture`.
  `?renderer=auto|webgpu|webgl2` (Auto by default) and the switch in the top
  bar pick the renderer; switching recreates the plot with the same data
  without a page reload. All charts draw their axes with the package's default
  axes bindings. Old `-webgpu`, `-webgpu-fixture` and
  `/m-scatter-webgpu-streaming` URLs redirect with `renderer=webgpu` and keep
  the 1M dataset those routes opened by default
- Data parameters work the same on both renderers:
  - Without data parameters each route shows its sample dataset.
  - `?points=1000000|10000000|25000000` opens the generated dataset of that
    size; dataset-size and table-mode switches use a full page refresh to
    release the previous large CPU/GPU resources.
  - `?tables=multi` adds the secondary tables; `/m-histogram?histMode=bar`
    shows pre-aggregated bars.
  - `/m-line` makes its data in a worker and stores nothing. `?turbines=50`
    draws 50 lines from a series column, and `?viz=area` fills them.
  - `/m-map` makes its flights in a worker as well.
    `?basemap=versatiles|satellite|openfreemap|none`, `?projection=globe`,
    `?terrain=true`, `?heights=ground|real|raised` and `?gestures=charts|maps` set the
    look, and `?map=` holds longitude, latitude, zoom, bearing and pitch. With
    `basemap=none` the page asks no map service for anything.
  - `/m-table` makes its taxi rides in a worker and has histograms above the table
    that filter it with a left drag and select rows with a right drag. `?sort=`,
    `?columns=`, `?gestures=charts|tables`, `?rowColor=mark|background|text`,
    `?checkboxes=off` and `?view=overview` set its look, and `?webgpuData=stream-local`
    appends rows live.
  - `?webgpuData=stream-local` streams the selected IndexedDB dataset and keeps
    `tables=multi`; `?webgpuData=stream-http` fetches a small paged binary
    sample with unknown-count buffer growth; `?webgpuData=stream-function`
    consumes the capped Vercel Function response.
- Scatter also demonstrates multiple draggable X reference lines:
  `Alt`/`Option` + double-click creates one through a host-owned naming flow,
  `Escape` cancels naming or renaming, `Shift` + hover inspects it, and the
  sidebar supports rename, individual deletion, and clear-all. Canonical
  timestamp references survive compatible time-axis changes and remain stored
  but hidden on incompatible X axes.
- Parallel committed axis ranges use `pf.<axis>.min`/`pf.<axis>.max` and
  survive reload.
- `?theme=light|dark` works on demo routes. Without it, the demo follows the
  light or dark mode of the device
- `?lang=de` shows the demo in German. Without it, the demo is English

Each single-chart route shows the plot beside an inspector: dataset and viewport
controls and a short "How to interact" guide come first. The client data
pipeline, advanced gestures, and diagnostics stay collapsed until opened. A top
bar holds the renderer switch and links back to the overview, the
repository, the language, and the theme choice (system, light or dark). On
`/m-table` the switch is in the inspector and selects the renderer of the histograms.

The English text in the code is also the key of its translation. The German texts
are in `apps/demo/src/intl/texts`, one file per page, and `t('English text')` shows
them with [`@ccssmnn/intl`](https://github.com/carlassmann/intl). TypeScript reports
a text that has no translation.

Generated demo data lives under `apps/demo/public/data/`, is ignored by git, and
is not part of the reusable package source.

## Repository Structure

```text
packages/m-charts/src/plot-engine
packages/m-charts/src/client-data-view
packages/m-charts/src/plot-link
packages/m-charts/src/plot-engine-webgpu
packages/m-charts/src/xy-plot
packages/m-charts/src/m-scatter
packages/m-charts/src/m-scatter-webgpu
packages/m-charts/src/m-line
packages/m-charts/src/m-line-webgpu
packages/m-charts/src/m-map
packages/m-charts/src/m-map-webgpu
packages/m-charts/src/m-parallel
packages/m-charts/src/m-parallel-webgpu
packages/m-charts/src/m-histogram
packages/m-charts/src/m-histogram-webgpu
packages/m-charts/src/m-table
apps/demo/src
tests/unit
tests/e2e
docs
```

Core and engine modules are framework-neutral. Demo routes, generated data,
local data loaders, URL state, theme state, panels, and e2e hooks live in
`apps/demo`.

Package notes:

- [packages/m-charts/README.md](packages/m-charts/README.md)
- [packages/m-charts/SCATTER.md](packages/m-charts/SCATTER.md)
- [packages/m-charts/SCATTER_WEBGPU.md](packages/m-charts/SCATTER_WEBGPU.md)
- [packages/m-charts/LINE.md](packages/m-charts/LINE.md)
- [packages/m-charts/MAP.md](packages/m-charts/MAP.md)
- [packages/m-charts/HISTOGRAM.md](packages/m-charts/HISTOGRAM.md)
- [packages/m-charts/HISTOGRAM_WEBGPU.md](packages/m-charts/HISTOGRAM_WEBGPU.md)
- [packages/m-charts/PARALLEL.md](packages/m-charts/PARALLEL.md)
- [packages/m-charts/PARALLEL_WEBGPU.md](packages/m-charts/PARALLEL_WEBGPU.md)
- [packages/m-charts/TABLE.md](packages/m-charts/TABLE.md)
- [packages/m-charts/CLIENT_DATA_VIEW.md](packages/m-charts/CLIENT_DATA_VIEW.md)
- [packages/m-charts/LINKED_PLOTS.md](packages/m-charts/LINKED_PLOTS.md)
- [packages/m-charts/GESTURES.md](packages/m-charts/GESTURES.md)
- [packages/m-charts/llms.md](packages/m-charts/llms.md)
- [docs/adding-visualization-type.md](docs/adding-visualization-type.md)

## Benchmarks

Benchmark helpers are separate from normal validation:

```sh
pnpm benchmark:scatter:custom
pnpm benchmark:scatter:webgpu
pnpm benchmark:histogram:custom
pnpm benchmark:histogram:webgpu
pnpm benchmark:parallel:custom
pnpm benchmark:parallel:webgpu
pnpm benchmark:renderers
pnpm benchmark:data-core
pnpm benchmark:interaction
```

`pnpm benchmark:data-core` measures linked plots, background selection and the
density overview at 1M and 10M rows. [docs/benchmarks.md](docs/benchmarks.md)
has results and explains them.

`pnpm benchmark:interaction` measures frames per second while a view moves, in
Chromium, Firefox and WebKit. [docs/benchmarks.md](docs/benchmarks.md) covers
its options and results as well.

`pnpm benchmark:renderers` runs one Chromium worker on a real GPU, with
100,000 rows per renderer and chart, at normal speed and with 4× CPU
throttling. It measures setup through a settled frame, the 95th percentile
of 20 viewport changes and sampled V8 plus backing-store growth. Each
interaction includes two animation frames and a GPU fence. The regression
limits are 8 s, 500 ms and 256 MiB. CPU throttling does not emulate a slower
GPU. CDP heap samples exclude GPU memory and can miss short-lived peaks.

Use benchmark results as evidence for renderer or interaction changes, but keep
detailed run notes out of this README unless they change the project direction.

## Validation

Install Rust with [rustup](https://rust-lang.org/tools/install/). The repository's
`rust-toolchain.toml` selects Rust 1.98.1, the `wasm32-unknown-unknown` target,
rustfmt, and Clippy automatically. Restart your terminal after installation, or
run `. "$HOME/.cargo/env"` in the current shell.

The exact compiler version matters because `pnpm build` compares the compiled
WASM binary with the checked-in artifact. The build maps Cargo registry source
paths to `/cargo/registry/src` so dependency panic messages are independent of
the developer's home directory. When intentionally upgrading Rust,
update the toolchain pin, run `pnpm build:aggregation-wasm`, and validate the
regenerated binary with `pnpm test:unit` and the WebGPU browser checks.

Use the narrowest useful check while iterating, then run broader validation for
shared behavior:

```sh
pnpm typecheck
pnpm lint
pnpm lint:rust
pnpm check:aggregation-wasm
pnpm test:unit
pnpm test:e2e
pnpm build
```

Task-specific documentation changes should at least pass:

```sh
pnpm typecheck
pnpm lint
```

### Browser tests

After `pnpm run setup`, install Chromium with `pnpm exec playwright install chromium`
if the matching Playwright browser is missing. Linked worktrees normally share
the browser cache. GPU validation requires a working graphics driver and a
hardware WebGPU adapter.

```sh
pnpm test:e2e:gpu tests/e2e/gpuAdapter.spec.ts
pnpm test:e2e:gpu
```

The first command reports the WebGL2 renderer and WebGPU adapter. The second
runs the full browser suite. Both start their own demo server and run headless.
On macOS, GPU tests use full Chromium in headless mode for WebGPU canvas
screenshots. Install the full browser with the command above even if you
already have the headless shell. To see the browser while debugging, run
`pnpm test:e2e:gpu --headed`. Set
`M_CHARTS_E2E_PORT` when another worktree is using port 5176.

Playwright chooses the worker count by default. To limit GPU memory use per
clone, set `git config --local mcharts.gpuWorkers <count>` to a positive integer.
Linked worktrees share this setting. Pass `--workers=N` to override it for one
run or use `git config --local --unset mcharts.gpuWorkers` to restore the default.

To exercise both scatter renderers through the last batch of a 10M-point stream
and include the 10M-row parallel memory test, run the following on a GPU host
with enough memory. The parallel fixture is generated locally on first use.

```sh
M_CHARTS_ENABLE_PARALLEL_10M_E2E=1 M_CHARTS_STREAM_E2E_POINTS=10000000 M_CHARTS_STREAM_E2E_FULL=1 pnpm test:e2e:gpu --workers=1
```

For interactive testing, run `pnpm test:e2e:gpu:ui` and open
[Playwright UI](http://127.0.0.1:5187/). Playwright's Chromium renders the
charts even if the browser displaying the controls lacks WebGPU.
For a second UI, use a separate UI port as well as a separate demo server
port, for example `M_CHARTS_E2E_PORT=5177 pnpm test:e2e:gpu:ui --ui-port=5188`.

### Client pipeline release checks

Client filters remain a generic AST; application query parsing stays outside the
library. Scatter interaction filtering and histogram aggregation consume row masks
without copying source coordinate columns. Histogram client views reuse
unchanged sorted indexes across filter and style edits with `@matthiaslettl/m-charts`
and fixed WebGPU. On fixed WebGL2, set `aggregationBackend` explicitly to
enable reuse. Scatter theme changes retain GPU source buffers.
Difference overflow becomes a missing value. All three demos support
pipeline import/export, rule enable/reorder, and style presets over the selected base.

Before release run `pnpm test:release` on a WebGPU-capable machine. It includes
actual-GPU regression tests, `pnpm benchmark:renderers` and
`pnpm benchmark:client-view` at 1M/10M/25M rows.
Opening the same fixtures directly requires WebGPU in the in-app browser. See
[Client data views](packages/m-charts/CLIENT_DATA_VIEW.md#residency-and-release-validation) for URLs, metrics, budgets and limitations.
GPU plots expose `waitForGpuIdle()` for submitted-work fencing. Scatter/parallel
client diagnostics include `totalSourceUploadBytes` and `sourceBufferBuildCount`.

## Issues

Issues can be opened at any time for bugs, documentation gaps, integration
questions, and focused feature requests. Pull requests are not a primary project
workflow right now, so open an issue first before spending time on
implementation work.

## Security

Do not include exploitable vulnerability details in a public issue. See
[SECURITY.md](SECURITY.md) for supported versions and private reporting
instructions.

## License

MIT. See [LICENSE](LICENSE).

## Demo pipeline controls

The resident WebGL2 and WebGPU demos share the pipeline
panel, row/rule summary, rule controls, diagnostics, and state download/import.
Range/category/boolean/text presets and affine/difference transforms update their
existing rule; calculations and style presets append rules. Histogram and
parallel keep separate numeric-field controls, including source/result range
bounds and difference ordering. Scatter retains its glyph channels and selection
menu; histogram and parallel expose color and opacity.

Keep-inside/outside actions (Alt+I / Alt+O outside editable controls) freeze source
row identities and clear the selection after applying. Histograms resolve the
selected bins to exact source rows on demand, even for large categories.
Reset all clears pipeline rules and selection, restores dataset styling, and
resets the chart viewport.
Transform edits and successful imports fit the chart's projected values; histogram
fits the complete resident domain before calculating the visible bins.

Run the UI regression checks with:

```sh
M_CHARTS_ENABLE_WEBGPU_E2E=1 pnpm test:e2e tests/e2e/clientPipelineControls.spec.ts --workers=1
```

Set `M_CHARTS_E2E_PORT` to use a different test-server port when 5176 is occupied.

## Streaming viewport policy

Streaming plots expose `streaming.getBounds()`, `getViewportFollowing()`,
`fitViewport()`, `setViewportFollowing(boolean)`, and `on('boundschange' |
'followingchange', handler)`. Automatic growth pauses on viewport interaction;
fit-once stays paused and explicit resume fits the latest bounds immediately.
Use `pauseViewportFollowingOnInteraction: false` for application-owned policy.
For scatter streams with `viewportPolicy: 'expand'`, each axis keeps its
supplied bounds until finite values on that axis extend the range.
With an unknown domain, both renderers combine the observed extrema before
adding display margins, even for one-record batches.
Viewport events identify automatic updates with `reason: 'stream'` and explicit
fitting with `reason: 'fit'`. Prepared full-stream domains stay stable; parallel
continues to require them. Histogram `commands.getDataViewport()` calculates
full-data fit bounds independently of the current zoom. See
[the viewport policy guide](docs/streaming-viewport.md) for defaults, events, and demo verification.
