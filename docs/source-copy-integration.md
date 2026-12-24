# Source-Copy Integration Guide

Most applications should install the package with
`npm install @matthiaslettl/m-charts` and import from
`@matthiaslettl/m-charts`. This guide covers the alternative: copying the
source into a host application, for example to patch it locally.

For copy-ready snippets, see [docs/examples](examples/README.md).

## Automatic renderer selection

To copy the complete entry, keep these folders under one
`src/vendor/m-charts` root, with their original relative layout.

- `plots`, `plot-link`, `client-data-view`, `plot-engine`, `plot-engine-webgpu`
  and `xy-plot`
- `core` and `engine` from each of `m-scatter`, `m-line`, `m-map`, `m-histogram`
  and `m-parallel`, and `m-map/adapters`
- `core`, `engine` and `adapters` from `m-table`
- `core`, `engine` and `adapters` from each corresponding `m-*-webgpu` folder

Include `@webgpu/types` before TypeScript 7.1. The embedded Rust
module ships inside `plot-engine/core`. No separate WASM fetch is needed.

```ts
import { createScatterPlot } from './vendor/m-charts/plots/index.js';

const plot = await createScatterPlot(host, { ...options, renderer: 'auto' });
```

See [Choosing a renderer](../packages/m-charts/PLOTS.md) for a standalone
example, startup behavior, supported input and stream cancellation. The
fixed-backend slices below remain available for smaller source copies.
Copy all shared folders together when upgrading.

## Copy The Required Source

Always copy the shared plot engine and client-data-view source with any chart:

```text
packages/m-charts/src/plot-engine -> src/vendor/m-charts/plot-engine
packages/m-charts/src/client-data-view -> src/vendor/m-charts/client-data-view
```

The chart core exports import `client-data-view` even when no view is attached,
including in WebGL2 integrations. Scatter plots, lines, maps and tables also share `xy-plot`:

```text
packages/m-charts/src/xy-plot -> src/vendor/m-charts/xy-plot
```

Copy the whole `client-data-view` folder, including its root
`index.ts` and `core`; activating the pipeline and bundling its worker are optional.

Then copy one or more framework-neutral chart slices. Use `core` and `engine`
as the default required source. Add `adapters`, scatter `workers`, or chart
`react` folders only when the host uses those optional helpers.

| Chart | Required source | Optional source |
| --- | --- | --- |
| Scatter | `packages/m-charts/src/xy-plot`, `packages/m-charts/src/m-scatter/core`, `packages/m-charts/src/m-scatter/engine` | Add `workers` for worker-backed aggregation/selection, `adapters` for dataset helpers, and `react` for the framework-free color-rule helpers. |
| Scatter WebGPU | The WebGL2 scatter `core` and `engine` contract above, plus `packages/m-charts/src/plot-engine-webgpu`, `packages/m-charts/src/m-scatter-webgpu/core`, and `packages/m-charts/src/m-scatter-webgpu/engine` | Supports point, bubble, and heat-map modes. Add `m-scatter-webgpu/adapters` for live typed batches or streamed JSON records, and `@webgpu/types` before TypeScript 7.1. |
| Lines | `packages/m-charts/src/xy-plot`, `packages/m-charts/src/m-line/core`, `packages/m-charts/src/m-line/engine` | None. |
| Lines WebGPU | The WebGL2 line folders above, plus `packages/m-charts/src/plot-engine-webgpu`, `packages/m-charts/src/m-line-webgpu/core`, and `packages/m-charts/src/m-line-webgpu/engine` | Add `m-line-webgpu/adapters` for live typed batches and `@webgpu/types` before TypeScript 7.1. |
| Map | `packages/m-charts/src/xy-plot`, `packages/m-charts/src/m-map/core`, `packages/m-charts/src/m-map/engine` | Add `m-map/adapters` for a MapLibre basemap. |
| Map WebGPU | The WebGL2 map folders above, plus `packages/m-charts/src/plot-engine-webgpu`, `packages/m-charts/src/m-map-webgpu/core`, and `packages/m-charts/src/m-map-webgpu/engine` | Add `m-map-webgpu/adapters` for live typed batches and `@webgpu/types` before TypeScript 7.1. |
| Histogram | `packages/m-charts/src/m-histogram/core`, `packages/m-charts/src/m-histogram/engine` | Add `adapters` for dataset helpers and `react` for the framework-free color-rule helpers. |
| Histogram WebGPU | The histogram `core` and `engine` contract above, plus `packages/m-charts/src/plot-engine-webgpu`, `packages/m-charts/src/m-histogram-webgpu/core`, and `packages/m-charts/src/m-histogram-webgpu/engine` | Add `m-histogram-webgpu/adapters` for live typed batches and `@webgpu/types` before TypeScript 7.1. The shared `plot-engine` folder contains the embedded Rust aggregation binary. |
| Parallel | `packages/m-charts/src/m-parallel/core`, `packages/m-charts/src/m-parallel/engine` | Add `adapters` for dataset helpers and `react` for the framework-free color-rule helpers. |
| Parallel WebGPU | The parallel `core` and `engine` contract above, plus `packages/m-charts/src/plot-engine-webgpu`, `packages/m-charts/src/m-parallel-webgpu/core`, and `packages/m-charts/src/m-parallel-webgpu/engine` | Add `m-parallel-webgpu/adapters` for live typed batches and `@webgpu/types` before TypeScript 7.1. Both renderers support `createParallelWebgpuBuffers`. |
| Table | `packages/m-charts/src/xy-plot`, `packages/m-charts/src/m-table/core`, `packages/m-charts/src/m-table/engine` | Add `m-table/adapters` for live typed batches. |

All copied folders are framework-neutral. Despite their name, the `react`
folders hold only color-rule helpers and need neither React nor JSX. Do not copy demo
routes, generated datasets, app state, URL helpers, benchmark scripts, e2e
hooks, or local environment files as library code.

Generated demo data lives under `apps/demo/public/data/`, is ignored by git, and
is not part of the package source.

## Shared Plot-Engine Dependency

Each chart imports shared browser primitives from `plot-engine/core`: disposables,
typed emitters, DOM input normalization, brush metadata, resize lifecycle,
WebGL2 context lifecycle, geometry helpers, metrics, and RAF scheduling. WebGPU
charts additionally import adapter/device lifecycle, profiling, and shared
aggregation-WASM primitives from `plot-engine-webgpu/core`. Keep the relative relationship between the
plot-engine and chart folders intact, or update imports consistently.

A recommended destination layout is:

```text
src/vendor/m-charts/plot-engine
src/vendor/m-charts/client-data-view
src/vendor/m-charts/plot-engine-webgpu
src/vendor/m-charts/xy-plot
src/vendor/m-charts/m-scatter
src/vendor/m-charts/m-scatter-webgpu
src/vendor/m-charts/m-line
src/vendor/m-charts/m-line-webgpu
src/vendor/m-charts/m-map
src/vendor/m-charts/m-map-webgpu
src/vendor/m-charts/m-histogram
src/vendor/m-charts/m-histogram-webgpu
src/vendor/m-charts/m-table
src/vendor/m-charts/m-parallel
src/vendor/m-charts/m-parallel-webgpu
```

With this layout, most internal relative imports remain valid after TypeScript
and bundler resolution are configured for ESM.

Each WebGPU factory returns synchronously but exposes `plot.interactive` and
`plot.ready`. Await `interactive` before treating the first displayed frame as
available, or `ready` before treating adapter/device creation, persistent buffer
upload, and the first complete settled representation as complete. Scatter can
report a style-preserving point LOD at high density; parallel coordinates can
report a bounded exact-style representative layer before complete density;
histogram always renders every resulting bin/stack segment. Both promises
reject on initialization failure. The host
must run in a secure context supported by WebGPU.

### WebGPU types

The copied WebGPU source needs `@webgpu/types` before TypeScript 7.1.
TypeScript 6.0 and 7.0 already declare the WebGPU interfaces, but not constants
such as `GPUBufferUsage`. Add the package to the applicable `tsconfig.json`.
From 6.0 on, `skipLibCheck` must stay on while the package is loaded, because
both declare the interfaces:

```json
{
  "compilerOptions": {
    "skipLibCheck": true,
    "types": ["@webgpu/types"]
  }
}
```

Merge this entry with existing `types`; do not replace unrelated host typings.
From 7.1 on, you can remove the package.

## Rewrite Imports

For application code, replace workspace package imports with local copied paths:

```ts
// Before, inside this monorepo:
import { createHistogramPlot } from '@matthiaslettl/m-charts/m-histogram';

// After, inside a source-copy host:
import { createHistogramPlot } from './vendor/m-charts/m-histogram/engine/index.js';
```

For a histogram WebGPU migration, keep the factory name and options and switch
the constructor import:

```ts
import {
  createHistogramPlot,
} from './vendor/m-charts/m-histogram-webgpu/engine/index.js';
```

The WebGPU entry point is a compatibility superset. It supports the creation-only
`aggregationBackend` and `requestTimestampQuery` options plus readiness and
diagnostic APIs. `aggregationBackend` defaults to `auto` (Rust/WASM with an
exact TypeScript compatibility fallback).

If your host app prefers aliases, map a local alias to the copied source and keep
the rewrite explicit:

```json
{
  "compilerOptions": {
    "paths": {
      "@vendor/m-charts/*": ["src/vendor/m-charts/*"]
    }
  }
}
```

Then import from the alias:

```ts
import { createParallelPlot } from '@vendor/m-charts/m-parallel/engine/index.js';
```

The source uses ESM `.js` specifiers in TypeScript files so emitted JavaScript is
valid. Preserve those specifiers unless your build tool has a different explicit
rewrite step.

## Migrating An Existing WebGL2 Scatter

The WebGPU scatter reuses the existing scatter `core` and backend-neutral
`engine` contract. Existing columns, specs, viewport state, options, default or
custom bindings, commands, events, overlays, callback payloads, and shared
`scatter-fast-engine-*` CSS hooks remain valid. Point, bubble, and heat-map
visualization modes are supported by both scatter entry points.

For a local workspace package import, keep the factory name and change the entry
point:

```diff
- import { createScatterPlot } from '@matthiaslettl/m-charts/m-scatter';
+ import { createScatterPlot } from '@matthiaslettl/m-charts/m-scatter-webgpu';
```

For the supported source-copy path, keep utility/data-contract imports from the
existing scatter `core` and change only the engine factory import after copying
the additional WebGPU folders:

```ts
import {
  calculateScatterDomain,
  createDefaultScatterViewport,
} from './vendor/m-charts/m-scatter/core/index.js';
import {
  createDefaultScatterBindings,
  createScatterPlot,
} from './vendor/m-charts/m-scatter-webgpu/engine/index.js';
```

`ScatterPlotOptions` is exported from `m-scatter/engine`, not `core`; when the
host needs that type, import it alongside the WebGL2 factory or use
`FastScatterWebgpuPlotOptions` from the WebGPU engine. Prefer the WebGPU engine
barrel over the copied `m-scatter-webgpu/index.ts`, which re-exports the
complete scatter barrel and so needs every scatter folder.

Creation remains synchronous, but WebGPU startup does not. An unconditional
switch should surface `plot.interactive` or `plot.ready` rejection in the host:

```ts
const plot = createScatterPlot(host, options);
plot.use(createDefaultScatterBindings());

try {
  await plot.interactive;
  await plot.ready;
} catch (error) {
  plot.dispose();
  throw error;
}
```

Applications that still support WebGL2-only clients can keep the original
renderer as a fallback. Capability diagnosis catches missing adapters; the
startup `try`/`catch` also covers dataset-specific device limits, allocation,
and shader failures that basic feature detection cannot predict:

```ts
import { diagnoseWebgpuSupport } from './vendor/m-charts/plot-engine-webgpu/core/index.js';
import {
  createScatterPlot as createWebglScatterPlot,
  type ScatterPlotOptions,
} from './vendor/m-charts/m-scatter/engine/index.js';
import {
  createScatterPlot as createWebgpuScatterPlot,
} from './vendor/m-charts/m-scatter-webgpu/engine/index.js';

async function createSupportedScatter(
  host: HTMLElement,
  options: ScatterPlotOptions,
) {
  const support = await diagnoseWebgpuSupport();
  if (support.adapterAvailable) {
    let webgpuPlot: ReturnType<typeof createWebgpuScatterPlot> | undefined;
    try {
      webgpuPlot = createWebgpuScatterPlot(host, options);
      await webgpuPlot.interactive;
      await webgpuPlot.ready;
      return webgpuPlot;
    } catch (error) {
      webgpuPlot?.dispose();
      console.warn('WebGPU scatter startup failed; using WebGL2.', error);
    }
  }

  return createWebglScatterPlot(host, options);
}
```

Attach bindings and subscriptions to the returned instance so they survive the
backend choice. This conservative fallback waits for the first complete settled
WebGPU frame; a host may expose UI after `interactive` resolves, but it must
still decide how to handle a later `ready` rejection. Whether an initialization
error should fall back or block is host product policy; always dispose the
failed WebGPU instance before creating WebGL2 in the same host.

The WebGL2-only creation fields `forceWebglUnavailable`,
`preserveDrawingBuffer`, and `rendererFactory` are accepted and ignored by the
WebGPU factory. The creation-only settings include `aggregationBackend`,
`indexedStyle`, `packedStyles`, and `requestTimestampQuery` fields; recreate the
plot to change them. Both renderers support `aggregationBackend` for
bubble and heat-map aggregation. `auto` and `rust-wasm` prefer
Rust/WebAssembly with exact TypeScript fallback, while `typescript` bypasses
WebAssembly. Continue using `plot.update(...)` for shared mutable state.
The WebGPU instance also adds `getWebgpuDiagnostics()`. The command surface is
compatible, including renderer-owned `playEasterEgg()` playback and the default
typed `future` sequence.

To change an existing all-at-once WebGPU integration to live loading, keep the
plot options and replace `columns`/`spec` with the streaming adapter source:

```ts
import {
  createFastScatterJsonRecordBatchSource,
  createFastScatterWebgpuStreamingPlot,
  createFastScatterWebgpuStreamSourceFromRecordBatches,
} from './vendor/m-charts/m-scatter-webgpu/adapters/index.js';

const response = await fetch('/api/points');
if (response.body === null) throw new Error('Missing response body');
const records = createFastScatterJsonRecordBatchSource(response.body, {
  schema,
});
const { columns: _columns, spec: _spec, ...streamOptions } = options;
const plot = await createFastScatterWebgpuStreamingPlot(host, {
  ...streamOptions,
  dataSource: createFastScatterWebgpuStreamSourceFromRecordBatches(records),
});
await plot.streaming.done;
```

Add `count` when the server declares it to preallocate and validate the final
total; it is optional for the live bridge. The plot is returned after the first
non-empty batch, so bindings and interactions can start while later batches
arrive. Typed-batch sources do not need a final count; `expectedCount` and
`initialCapacity` are allocation hints.
`plot.streaming.abort()`, `plot.dispose()`, and an optional `signal` cancel the
load. A transport failure or abort rejects `plot.streaming.done` but leaves the
loaded prefix in the normal settled render mode while the plot remains mounted.

For a deployable example of that exact HTTP boundary—including a capped Vercel
Function, protocol/count validation, cancellation, and mappings to all three
WebGPU chart types—see the
[server-function streaming demonstration](server-function-streaming.md).

See [the copy-ready migration example](examples/scatter-webgpu-migration.md) and
[the WebGPU scatter guide](../packages/m-charts/SCATTER_WEBGPU.md) for lifecycle,
rendering, aggregation, diagnostics, streaming, demo, and benchmark details.

## Migrating An Existing WebGL2 Histogram

The WebGPU histogram reuses the existing histogram `core`, backend-neutral
`engine`, and default bindings. Existing raw columns, pre-aggregated bars,
specs, viewport/bin-size state, options, commands, events, overlays, callback
payloads, and shared `histogram-fast-engine-*` CSS hooks remain valid.

For a workspace package consumer, retain the factory name and change only the
entry point:

```diff
- import { createHistogramPlot } from '@matthiaslettl/m-charts/m-histogram';
+ import { createHistogramPlot } from '@matthiaslettl/m-charts/m-histogram-webgpu';
```

For source-copy integration, keep utility and data-contract imports from
`m-histogram/core`, add the WebGPU folders listed above, and import the factory
from `m-histogram-webgpu/engine/index.js`. Creation remains synchronous but
device startup and the first exact frame do not:

```ts
const plot = createHistogramPlot(host, options);
plot.use(createDefaultHistogramBindings());

try {
  await plot.ready;
} catch (error) {
  plot.dispose();
  throw error;
}
```

The WebGL2-only `forceWebglUnavailable`, `preserveDrawingBuffer`, and
`rendererFactory` fields are accepted and ignored by the WebGPU factory.
WebGPU accepts the creation-only `aggregationBackend` and
`requestTimestampQuery`; recreate the plot to change them.
`aggregationBackend: 'auto' | 'rust-wasm' | 'typescript'` selects the exact raw
aggregation implementation. `auto` and `rust-wasm` prefer the embedded
Rust/WASM implementation for supported typed columns and fall back to the
TypeScript builder for unsupported shapes. Supported inputs materialize exact
source membership in Rust/WASM. Pre-aggregated bar mode bypasses raw
aggregation.

To migrate an all-at-once raw histogram, keep the normal plot options and
replace `columns`/`spec` with a typed batch source:

```ts
import {
  createHistogramWebgpuStreamingPlot,
} from './vendor/m-charts/m-histogram-webgpu/adapters/index.js';

const { aggregation: _aggregation, columns: _columns, spec, ...streamOptions } = options;
const plot = await createHistogramWebgpuStreamingPlot(host, {
  ...streamOptions,
  dataSource: {
    batches, // AsyncIterable<{ columns: HistogramColumns }>
    expectedCount,
    spec,
  },
});
plot.use(createDefaultHistogramBindings());
await plot.streaming.done;
```

The constructor resolves after the first non-empty batch. Typed storage grows
geometrically, progress is reported for every accepted batch, and exact chart
prefixes are published at geometric thresholds and at completion so ingestion
does not repeatedly rebuild every intermediate full prefix. A supplied
`expectedCount` is validated at completion. Batch storage types and optional
metadata must remain consistent; supplied `sourceIndex` values must be
contiguous global row indices. A user-modified viewport and selection survive
later prefix publications.

Applications retaining WebGL2 support should diagnose WebGPU, attempt startup,
dispose a failed WebGPU instance, and then create the original WebGL2 plot in
the same host. See
[the copy-ready histogram migration example](examples/histogram-webgpu-migration.md)
and [the WebGPU histogram guide](../packages/m-charts/HISTOGRAM_WEBGPU.md) for
fallback code, lifecycle, aggregation, diagnostics, and validation details.

## Migrating Existing WebGL2 Parallel Coordinates

The WebGPU parallel renderer uses the existing parallel `core`, backend-neutral
`engine`, and default bindings. Existing buffers, brush intervals, selected and
preselected indices, options, commands, events, overlays, selection and
inspection payloads, themes, keyboard shortcuts, and controlled updates remain
valid.

For a workspace package consumer, retain the factory name and change only the
entry point:

```diff
- import { createParallelPlot } from '@matthiaslettl/m-charts/m-parallel';
+ import { createParallelPlot } from '@matthiaslettl/m-charts/m-parallel-webgpu';
```

For source-copy integration, keep utility/data-contract imports from
`m-parallel/core`, add the WebGPU folders listed above, and import the factory
from `m-parallel-webgpu/engine/index.js`. Creation remains synchronous, but the
representative and settled density frames do not:

```ts
const plot = createParallelPlot(host, options);
plot.use(createDefaultParallelBindings());

try {
  await plot.interactive;
  await plot.ready;
} catch (error) {
  plot.dispose();
  throw error;
}
```

Both renderers accept the creation-only `aggregationBackend`, `binResolution`,
`directSegmentLimit`, `renderMode`, and `representativeRecordLimit` options;
WebGPU also accepts `requestTimestampQuery`. The WebGL2-only `forceWebglUnavailable` and
`rendererFactory` fields are accepted and ignored. A custom
`hoverRendererFactory` remains active, and `preserveDrawingBuffer` is forwarded
to it without configuring the WebGPU surface. Recreate the plot to change
creation-only options; continue using `plot.update(...)` for shared mutable
state.

To migrate an all-at-once WebGPU parallel plot, replace `buffers` with typed
batches and prepared full-stream domains:

```ts
import {
  createParallelWebgpuStreamingPlot,
} from './vendor/m-charts/m-parallel-webgpu/adapters/index.js';

const { buffers: _buffers, ...streamOptions } = options;
const plot = await createParallelWebgpuStreamingPlot(host, {
  ...streamOptions,
  dataSource: {
    batches, // AsyncIterable<{ columns: ParallelFastColumns, packedPage? }>
    domainsByAxis,
    expectedCount,
  },
});
plot.use(createDefaultParallelBindings());
await plot.streaming.done;
```

All batches must use the same axis order and either every batch supplies a
decoder-prepared `packedPage` or none do. Packed pages append directly while
capacity is available; an unknown stream grows capacity geometrically and
rebuilds resident resources only when that capacity boundary is crossed.
Non-packed sources publish geometrically growing replacement prefixes. Axis
viewports, brushes, exact brush membership, selection, and preselection remain
attached as rows arrive. Prepared domains are required because moving a domain
would otherwise move every previously displayed polyline.

For either streaming chart, creation/startup errors reject the async
constructor; transport, validation, abort, and final-count errors reject
`plot.streaming.done`. `signal`, `plot.streaming.abort()`, and `plot.dispose()`
cancel ingestion. The loaded prefix stays usable after a post-startup failure.
WebGL2 fallback after a stream failure requires a restartable source or retained
columns because an arbitrary `AsyncIterable` may already have been consumed.

The compact `createParallelWebgpuBuffers` output also works with WebGL2.
When choosing a backend manually, dispose a failed WebGPU instance before
starting WebGL2 in the same host. See
[the copy-ready parallel migration example](examples/parallel-webgpu-migration.md)
and [the WebGPU parallel guide](../packages/m-charts/PARALLEL_WEBGPU.md) for
fallback code, lifecycle, rendering, exact selection, diagnostics, and
validation details.

## Optional Client Data Views

For repeated local exploration of a fully loaded dataset, attach a client view
at plot creation on either backend. Filters, calculations and styles update the
resident view without refetching the source. Scatter/parallel keep GPU source
coordinates. Raw histograms reuse CPU/WASM columns and rebuild the resulting
bins. Filter and style edits reuse unchanged sorted indexes with the shared
`plots` entry and fixed WebGPU. On fixed WebGL2, pass `aggregationBackend`
explicitly to enable reuse. The shared evaluator runs in TypeScript with an
optional worker.
Omit `clientView` to keep your existing update/streaming workflow.

Import the chart-specific controller factory from the copied shared chart
`core/index.js` and its plot factory from the chosen `engine/index.js`.
These examples use the fixed WebGPU entry.

| Chart | Controller factory | Plot factory |
| --- | --- | --- |
| Scatter | `createFastScatterClientDataView` from `m-scatter/core` | `createScatterPlot` from `m-scatter-webgpu/engine` |
| Lines | `createLineClientDataView` from `m-line/core` | `createLinePlot` from `m-line-webgpu/engine` |
| Map | `createMapClientDataView` from `m-map/core` | `createMapPlot` from `m-map-webgpu/engine` |
| Parallel | `createParallelClientDataView` from `m-parallel/core` | `createParallelWebgpuPlot` from `m-parallel-webgpu/engine` |
| Histogram | `createHistogramClientDataView` from `m-histogram/core` | `createHistogramWebgpuPlot` from `m-histogram-webgpu/engine` |
| Table | `createTableClientDataView` from `m-table/core` | `createTablePlot` from `m-table/engine` |

Import shared controller types and `createClientDataViewWorkerEvaluator` from
`client-data-view/index.js`. Bundle `client-data-view/core/worker.ts` as a module
worker only if using asynchronous evaluation. The worker never needs a demo
route or React hook. The existing scatter aggregation/selection workers are
separate from this pipeline worker.

See the [complete source-copy example](examples/client-data-view-source-copy.md)
for lifecycle, filters, a calculated field, styles, updates, JSON persistence,
and worker setup. The [API reference](../packages/m-charts/CLIENT_DATA_VIEW.md)
covers mappings, supported expressions, source style preservation, and
performance diagnostics. Source data is creation-bound while a view is attached:
new rows/order require a new view and plot; `updateFields` supports same-row
metadata changes. Streaming append and pre-aggregated bars cannot use the binding.

## Scatter Worker Files

Scatter workers are optional. Synchronous aggregation and selection are available
without workers, but large datasets may benefit from copying or keeping:

```text
packages/m-charts/src/m-scatter/workers
```

Provide worker factories from the host app, using the path after your copy:

```ts
import { FastScatterAggregationController } from './vendor/m-charts/m-scatter/workers/aggregationController.js';

const aggregationController = new FastScatterAggregationController({
  columns,
  createWorker: () =>
    new Worker(
      new URL('./vendor/m-charts/m-scatter/workers/aggregationWorker.ts', import.meta.url),
      { type: 'module' },
    ),
  preference: 'auto',
});
```

Use the same pattern for `selectionWorker.ts` if you instantiate
`FastScatterSelectionController`, imported from
`m-scatter/workers/selectionController.js`. Dispose externally created
aggregation or selection controllers during route/component cleanup so module
workers are terminated. Confirm your bundler supports module workers with
`new URL(..., import.meta.url)`, or adapt the factory to the host bundler's
worker convention. If your host consumes emitted JavaScript instead of copied
TypeScript source, point the factory at the emitted `.js` worker file.

## Host DOM, CSS, And Overlays

The engines create canvas elements inside the host element. The host application
must provide layout and size:

```html
<div id="chart" class="chart-host"></div>
```

```css
.chart-host {
  height: 420px;
  min-width: 0;
  position: relative;
  width: 100%;
}
```

Scatter, lines, map and histogram also create an overlay element for descriptors. Parallel
creates base and hover canvases. The library can emit overlay descriptors for
brushes, hover guides, measurements, navigator windows, and inspection state, but
the product shell decides how to render surrounding labels, tooltips, panels,
exports, popovers, keyboard help, and diagnostics.

Keep CSS for app chrome, panels, route layout, themes, and generated-data UI in
the host app. The copied library should stay focused on rendering and interaction
state.

## Minimal WebGL2 Lifecycle

This baseline uses the WebGL2 scatter engine. The migration section above shows
the corresponding WebGPU import, startup, and fallback lifecycle.

```ts
import {
  createDefaultScatterBindings,
  createScatterPlot,
} from './vendor/m-charts/m-scatter/engine/index.js';

const host = document.querySelector<HTMLDivElement>('#chart');
if (!host) throw new Error('Missing #chart');

const plot = createScatterPlot(host, {
  axisMode: 'xy',
  columns,
  mode: 'zoom',
  spec,
  viewport,
});

const unsubscribe = plot.on('selectionchange', (event) => {
  console.log(event.sourceIndices);
});

const bindings = plot.use(createDefaultScatterBindings());

plot.update({ selectedSourceIndices: new Uint32Array([0, 2]) });
plot.commands.setViewport(viewport, 'programmatic', 'commit');

unsubscribe();
bindings.dispose();
plot.dispose();
```

Create the plot after the host element is mounted and sized. Call `update(...)`
for controlled host state changes, use `commands.*` for semantic actions, and
always dispose the plot when the page, route, or component unmounts.

## Data And Adapter Strategy

You can pass chart contracts directly or copy optional adapters:

- Scatter: pass scatter column contracts with `ScatterPlotSpec` and
  `ScatterViewport`, or copy `m-scatter/adapters` for supported dataset/table
  helpers.
- Scatter WebGPU: pass the same scatter columns directly, or copy
  `m-scatter-webgpu/adapters` for unknown- or known-count live typed batches.
  Streamed JSON records can optionally declare a count for preallocation and
  final-total validation; the legacy materializing loader requires it when
  rendering should wait for all records.
- Lines: pass `LineColumns`, `LinePlotSpec` and `LineViewport`. Scatter columns
  work as they are.
- Map: pass `MapColumns` and `MapPlotSpec`, and optionally a `MapBasemap`.
- Table: pass `TableColumns`, and optionally a `TablePlotSpec`. `createTableColumns`
  turns the columns of a scatter plot, a line plot or a map into `TableColumns`.
- Histogram: pass `HistogramColumns`, `HistogramPlotSpec`, optional
  `HistogramAggregationSet`, and `HistogramViewport`, or copy
  `m-histogram/adapters`.
- Histogram WebGPU: pass the same histogram contract and include the shared
  `plot-engine-webgpu` folder. The embedded binary lives in `plot-engine/core`.
  Typed raw columns with explicit domains can use Rust/WASM; pre-aggregated bar
  input and TypeScript fallback require no different data contract.
- Parallel: pass `ParallelBuffers`, usually built with
  `createParallelFastBuffersFromDataset(...)` from `m-parallel/adapters` or with
  lower-level buffer helpers from `m-parallel/core`.
- Parallel WebGPU accepts the same `ParallelBuffers` contract. Compact
  `createParallelWebgpuBuffers` inputs avoid line and segment expansion and
  also work on WebGL2.

Demo route loaders and generated fixtures are examples, not reusable API.

## Validate After Copying

In the host app:

```sh
pnpm typecheck
pnpm lint
pnpm build
```

Then verify the backends that the host intends to support:

- The host element has nonzero width and height.
- WebGL2 charts render without WebGL context errors.
- WebGPU charts run in a secure context,
  `diagnoseWebgpuSupport()` reports an adapter, and
  `plot.interactive`/`plot.ready` resolve for representative data.
- If WebGL2 fallback is supported, an unavailable or failed WebGPU startup
  disposes its partial instance and creates WebGL2 in the same host.
- Pointer, wheel, and keyboard bindings work where enabled.
- `plot.on(...)` subscriptions receive expected viewport, selection, hover, or
  brush events.
- Point, bubble, and heat-map scatter retain expected commands, events,
  selections, overlays, styling, and controlled updates after a backend switch.
- Raw and pre-aggregated WebGPU histogram modes retain expected commands,
  events, selections, overlays, stacked colors, and controlled updates after a
  backend switch.
- WebGPU parallel coordinates retain exact brush payloads, inspection,
  preselection, styling, shortcuts, axis viewport state, device lifecycle
  events, renderer metrics, and controlled updates after a backend switch.
- Source-copy import paths resolve without depending on this monorepo.
- Scatter worker factories load the copied worker files, if workers are enabled.

For changes inside this repository, Task 2 documentation should pass:

```sh
pnpm typecheck
pnpm lint
```
