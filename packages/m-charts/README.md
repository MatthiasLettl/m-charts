# m-charts Package

`packages/m-charts` contains the reusable WebGL2 and WebGPU chart source in this
repository. WebGL2 powers scatter, parallel-coordinate, and histogram engines;
the isolated WebGPU scatter backend supports point, bubble, and heat-map modes,
the isolated WebGPU histogram backend renders exact aggregated bars, and the
isolated WebGPU parallel backend renders pairwise density plus exact-style LOD.
All three plots reuse their public contracts and interaction engines.

The chart engines are framework-neutral rendering islands. A host application
creates a plot in a DOM element, pushes controlled state through
`plot.update(...)`, calls semantic `plot.commands.*`, observes typed events with
`plot.on(...)`, attaches optional input bindings with `plot.use(...)`, and calls
`plot.dispose()` when the host screen unmounts.

## Installation

```sh
npm install @matthiaslettl/m-charts
```

The package is ESM-only and has no runtime dependencies. It works with any
bundler and in plain HTML/JavaScript pages, because the built files use only
relative imports. React is needed only for the optional
`@matthiaslettl/m-charts/m-scatter/react` overlay.

The type declarations need TypeScript 5.7 or later (tested with 5.9, 6.0 and
7.1) and `moduleResolution` set to `bundler`, `node16` or `nodenext`.
TypeScript 6 and later declare WebGPU in their DOM types. On TypeScript 5 the
declarations load `@webgpu/types`, which installs with the package. No other
`tsconfig` change is needed.

Import what you use from `@matthiaslettl/m-charts/plots`:

```ts
import { createScatterPlot } from '@matthiaslettl/m-charts/plots';
```

Bundlers keep only the plots you import. Measured with esbuild (minified,
gzip): scatter about 133 KiB, histogram about 96 KiB, parallel about 104 KiB,
all three about 239 KiB. `pnpm check:package` enforces these budgets.

Prefer `/plots` over the root `@matthiaslettl/m-charts` entry, which re-exports
every module as a namespace for compatibility. The fixed-renderer entries
(`/m-scatter`, `/m-scatter-webgpu`, `/m-histogram`, `/m-histogram-webgpu`,
`/m-parallel`, `/m-parallel-webgpu`, `/plot-engine`, `/plot-engine-webgpu`) are
advanced, lower-level APIs. They keep their existing `Fast*` names for
compatibility; new code should start with `/plots`.

Releases below 1.0 may change public APIs in minor versions. Read the
[changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md)
before upgrading. Copying the source instead of installing the package remains
possible; see the
[source-copy guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/source-copy-integration.md).

## Automatic renderer selection

Import `createScatterPlot`, `createHistogramPlot` or `createParallelPlot`
from `@matthiaslettl/m-charts/plots` and await creation. The same entry exports
`createScatterStreamingPlot`, `createHistogramStreamingPlot` and
`createParallelStreamingPlot`. Each accepts `renderer: 'auto' | 'webgpu' | 'webgl2'`.
The default `auto` retries failed WebGPU startup on WebGL2 before consuming
more batches. Explicit renderer choices are strict. Read `plot.renderer`,
`plot.fallbackReason` and `plot.getDiagnostics()` on the returned instance.
For histogram bar mode, pass `aggregation: normalizeHistogramBarSeries(series)`.
The neutral diagnostics report `aggregationBackend: 'external'` for supplied bars.
The [standalone examples](PLOTS.md#mount-a-plot) show how to fit a scatter
viewport, filter a histogram and brush parallel axes without React.

Both backends support resident `clientView` bindings, scatter reference lines,
compact parallel buffers, axis zoom and overlap inspection. Aggregation is
an independent creation option. Existing fixed imports and `Fast` aliases
stay synchronous for resident plots. See [Choosing a renderer](PLOTS.md)
for the React-free entry, fallback boundaries and fixed WebGL2 defaults.

## Optional Client-Side Data Views

Attach `clientView: { view }` when creating a resident plot to filter, transform, and
style a fully loaded dataset without refetching or replacing its source buffers.
This is useful for low-latency exploration of large resident datasets. Omitting
the option preserves existing data replacement and streaming workflows.

Create the shared controller with `createFastScatterClientDataView({ columns })`,
`createParallelClientDataView({ buffers })`, or
`createHistogramClientDataView({ columns })` from the corresponding chart entry.
Edit it with `addFilter`, `addTransformation`, and `addStyle`; charts subscribe
and redraw automatically. The pipeline applies source filters, ordered
transformations, post-transform filters, then styles. Export/import versioned
JSON state for application-owned persistence and synchronization.

Scatter and parallel reuse GPU source coordinates and update visibility and
changed derived buffers. Raw histograms reuse CPU/WASM columns, reaggregate
affected bins, and upload bar geometry. On fixed WebGL2, pass an explicit
`aggregationBackend` to reuse sorted indexes. Rule evaluation is TypeScript
with an optional module worker, so residency reduces source-transfer costs but
does not remove evaluation, allocation, or derived-upload costs. Source styling
is the default base; scatter renders all five style channels, parallel and
histogram render color/opacity.

The binding requires complete resident rows and excludes streaming append and
pre-aggregated bars. Recreate view and plot for a new dataset; use `updateFields`
for same-row metadata. Dispose plots before the controller.

See the [architecture overview](https://github.com/MatthiasLettl/m-charts/blob/main/README.md#optional-client-side-data-views),
[complete source-copy example](https://github.com/MatthiasLettl/m-charts/blob/main/docs/examples/client-data-view-source-copy.md),
and [client data-view API guide](CLIENT_DATA_VIEW.md) for setup, expressions,
worker evaluation, lifecycle, performance, and diagnostics.

## Source-Copy Setup

For another app, copy the shared plot engine, the entire `client-data-view`
folder, and the framework-neutral chart folders you need. Current chart core
exports depend on `client-data-view` even when its optional pipeline is omitted:

```text
packages/m-charts/src/client-data-view -> src/vendor/m-charts/client-data-view
packages/m-charts/src/plot-engine -> src/vendor/m-charts/plot-engine
packages/m-charts/src/plot-engine-webgpu -> src/vendor/m-charts/plot-engine-webgpu
packages/m-charts/src/m-scatter/core   -> src/vendor/m-charts/m-scatter/core
packages/m-charts/src/m-scatter/engine -> src/vendor/m-charts/m-scatter/engine
packages/m-charts/src/m-scatter-webgpu/core -> src/vendor/m-charts/m-scatter-webgpu/core
packages/m-charts/src/m-scatter-webgpu/engine -> src/vendor/m-charts/m-scatter-webgpu/engine
packages/m-charts/src/m-histogram/core   -> src/vendor/m-charts/m-histogram/core
packages/m-charts/src/m-histogram/engine -> src/vendor/m-charts/m-histogram/engine
packages/m-charts/src/m-histogram-webgpu/core -> src/vendor/m-charts/m-histogram-webgpu/core
packages/m-charts/src/m-histogram-webgpu/engine -> src/vendor/m-charts/m-histogram-webgpu/engine
packages/m-charts/src/m-histogram-webgpu/adapters -> src/vendor/m-charts/m-histogram-webgpu/adapters # live streams only
packages/m-charts/src/m-parallel/core   -> src/vendor/m-charts/m-parallel/core
packages/m-charts/src/m-parallel/engine -> src/vendor/m-charts/m-parallel/engine
packages/m-charts/src/m-parallel-webgpu/core -> src/vendor/m-charts/m-parallel-webgpu/core
packages/m-charts/src/m-parallel-webgpu/engine -> src/vendor/m-charts/m-parallel-webgpu/engine
packages/m-charts/src/m-parallel-webgpu/adapters -> src/vendor/m-charts/m-parallel-webgpu/adapters # live streams only
```

Add chart `adapters`, scatter `workers`, or chart `react` folders only when the
host uses those optional helpers. Full chart-folder copies are possible, but
non-React hosts should exclude/remove `react` folders or replace chart
`index.ts` barrels so copied source does not require React or JSX configuration.

Then rewrite package imports to local copied paths:

```ts
// Local workspace/demo package import:
import { createScatterPlot } from '@matthiaslettl/m-charts/m-scatter';
import { createScatterPlot as createWebgpuScatterPlot } from '@matthiaslettl/m-charts/m-scatter-webgpu';

// Source-copy host import:
import { createScatterPlot } from './vendor/m-charts/m-scatter/engine/index.js';
import { createScatterPlot as createWebgpuScatterPlot } from './vendor/m-charts/m-scatter-webgpu/engine/index.js';
```

For a drop-in renderer switch, keep the factory name and change only the entry
point:

```ts
import { createScatterPlot } from '@matthiaslettl/m-charts/m-scatter-webgpu';
```

That entry point re-exports the complete WebGL2 scatter API surface and adds
WebGPU-specific APIs. Existing columns, options, bindings, commands, overlays,
events, and callback payloads remain compatible. WebGL2-only creation fields
are accepted and ignored; WebGPU-only creation fields require plot recreation
when changed. The WebGPU host/canvas also retain the shared engine CSS classes.
The renderer-owned `playEasterEgg()` command and its default typed `future`
sequence work on both backends.

Scatter also exposes application-owned X reference lines through the shared
engine contract. Lines use arbitrary encoded X-axis coordinates, can span all
or selected subplots, support configurable creation/hover/drag gestures, and
emit typed create/change/hover events. Imperative line-value updates stay in
the overlay layer and do not redraw either WebGL2 or WebGPU point data. The demo
keeps canonical timestamp records across compatible time axes and hides them
without deletion on incompatible axes. See
[SCATTER.md](./SCATTER.md#x-reference-lines).

Package consumers switch the factory import from
`@matthiaslettl/m-charts/m-scatter` to `@matthiaslettl/m-charts/m-scatter-webgpu`,
or use `@matthiaslettl/m-charts/plots` for automatic selection. Source-copy
consumers keep their `m-scatter/core` imports, add the WebGPU folders above,
and change the factory import to `m-scatter-webgpu/engine/index.js`. Await `plot.interactive` or `plot.ready`, and
keep the WebGL2 factory as a host-controlled fallback where WebGPU is not a hard
requirement. The complete copy/fallback recipe is in
[docs/source-copy-integration.md](https://github.com/MatthiasLettl/m-charts/blob/main/docs/source-copy-integration.md#migrating-an-existing-webgl2-scatter).

For live data, import `createFastScatterWebgpuStreamingPlot` from
`@matthiaslettl/m-charts/m-scatter-webgpu` and pass a transport-neutral `AsyncIterable` of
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

The repository also includes a complete, cost-bounded server example: a capped
Vercel Function returns one chunked JSON response, and both renderers in the three demos
adapt `response.body` without materializing it first. See
[docs/server-function-streaming.md](https://github.com/MatthiasLettl/m-charts/blob/main/docs/server-function-streaming.md).

See [docs/source-copy-integration.md](https://github.com/MatthiasLettl/m-charts/blob/main/docs/source-copy-integration.md) for
copy matrices, worker setup, CSS/overlay responsibilities, and validation steps.

## Workspace Import Paths

Advanced entries with a fixed renderer:

```ts
import { createEmitter } from '@matthiaslettl/m-charts/plot-engine';
import { createScatterPlot } from '@matthiaslettl/m-charts/m-scatter';
import { createScatterPlot as createWebgpuScatterPlot } from '@matthiaslettl/m-charts/m-scatter-webgpu';
import { createParallelPlot } from '@matthiaslettl/m-charts/m-parallel';
import { createParallelPlot as createWebgpuParallelPlot } from '@matthiaslettl/m-charts/m-parallel-webgpu';
import { createHistogramPlot } from '@matthiaslettl/m-charts/m-histogram';
import { createHistogramPlot as createWebgpuHistogramPlot } from '@matthiaslettl/m-charts/m-histogram-webgpu';
```

The root package also exposes namespaces:

```ts
import {
  PlotEngine,
  PlotEngineWebgpu,
  MScatter,
  MScatterWebgpu,
  MParallel,
  MParallelWebgpu,
  MHistogram,
  MHistogramWebgpu,
} from '@matthiaslettl/m-charts';
```

Compatibility aliases remain available:

```ts
import { createScatterPlot } from '@matthiaslettl/m-charts/scatter';
import { createParallelPlot } from '@matthiaslettl/m-charts/parallel';
import { createHistogramPlot } from '@matthiaslettl/m-charts/histogram';
```

The React overlay component lives in its own entry so that the other entries
never load React:

```ts
import { FastScatterOverlay } from '@matthiaslettl/m-charts/m-scatter/react';
```

In a source-copy integration, use these package imports only if the host app
has created equivalent path aliases.

## Lifecycle Overview

The shared lifecycle below uses the WebGL2 scatter factory. The WebGPU factory
retains it and adds `interactive`, `ready`, and `getWebgpuDiagnostics()`.

```ts
import {
  createDefaultScatterBindings,
  createScatterPlot,
  type ScatterPlotOptions,
} from './vendor/m-charts/m-scatter/engine/index.js';

const host = document.querySelector<HTMLDivElement>('#chart');
if (!host) throw new Error('Missing #chart');

const options: ScatterPlotOptions = {
  axisMode: 'xy',
  columns,
  mode: 'zoom',
  spec,
  viewport,
};

const plot = createScatterPlot(host, options);

const selectionSubscription = plot.on('selectionchange', (event) => {
  console.log(event.selectedCount);
});

const bindings = plot.use(createDefaultScatterBindings());

plot.update({
  selectedSourceIndices: new Uint32Array([1, 3, 5]),
});

plot.commands.setViewport(viewport, 'programmatic', 'commit');

selectionSubscription();
bindings.dispose();
plot.dispose();
```

- Create: pass a sized DOM host and complete chart options.
- Update: call `plot.update(partialOptions)` for controlled state, data, theme,
  viewport, selection, or renderer changes from the host app.
- Commands: call `plot.commands.*` for semantic user or product actions.
- Events: subscribe with `plot.on(eventName, handler)` and unsubscribe when the
  observer is no longer needed.
- Dispose: call `plot.dispose()` to remove generated canvases/overlay elements,
  listeners, resize observers, and renderer resources. Dispose externally created
  helpers such as scatter aggregation or selection worker controllers separately.

## Framework-Neutral WebGL2 Example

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
  ids: ['row-1', 'row-2', 'row-3'],
  x: new Float32Array([1, 2, 3]),
  y: { metric: new Float32Array([8, 5, 13]) },
};
const spec = {
  xLabel: 'Time',
  plots: [{ id: 'metric', label: 'Metric', yKey: 'metric' }],
};

const plot = createScatterPlot(host, {
  axisMode: 'xy',
  columns,
  mode: 'zoom',
  spec,
  viewport: createDefaultScatterViewport(
    calculateScatterDomain(columns, spec),
  ),
});

plot.use(createDefaultScatterBindings());
plot.on('viewportchange', ({ viewport }) => {
  console.log(viewport.x);
});
```

React is optional. In React, use a `div` ref, create the plot in an effect,
subscribe to events in that effect, push prop/state changes through
`plot.update(...)`, render overlay descriptors in React if desired, and dispose
the plot in the effect cleanup. React helpers live under chart `react` subtrees;
`core` and `engine` modules must stay free of React dependencies.

## Rendering Backends And Workers

`m-scatter`, `m-histogram`, and `m-parallel` require WebGL2 and report WebGL
context loss/restoration through typed events and metrics. `m-scatter-webgpu`,
`m-histogram-webgpu`, and `m-parallel-webgpu` require a secure WebGPU context and report
asynchronous readiness and device loss through their compatible lifecycles.
Every engine adds canvases inside the host element; use a host with explicit
size because a zero-sized host cannot produce a useful render.

Scatter includes optional worker controllers under `m-scatter/workers` for
aggregation and selection. Copy `m-scatter/workers` only when the host uses
worker-backed aggregation or selection, then provide a bundler-specific
`createWorker` callback such as:

```ts
const createAggregationWorker = () =>
  new Worker(
    new URL('./vendor/m-charts/m-scatter/workers/aggregationWorker.ts', import.meta.url),
    { type: 'module' },
  );
```

Without a worker callback, the scatter controllers can run synchronously. If the
host app creates `FastScatterAggregationController` or
`FastScatterSelectionController` directly, dispose those controllers during
route/component cleanup so module workers are terminated. Histogram and parallel
do not require dedicated worker files in the current source tree. If your host
consumes emitted JavaScript instead of copied TypeScript source, point the
worker factory at the emitted `.js` file.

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

The WebGPU parallel renderer computes pairwise adjacent-axis density over every
record, aggregates arbitrary colors, and draws separate selected/preselected
density. Small populations render exact lines; large populations add an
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

## Chart-Specific Docs

- [SCATTER.md](SCATTER.md): scatter plot source layout and exported names.
- [SCATTER_WEBGPU.md](SCATTER_WEBGPU.md): isolated WebGPU point, bubble, and heat-map scatter.
- [HISTOGRAM.md](HISTOGRAM.md): histogram source layout and exported names.
- [HISTOGRAM_WEBGPU.md](HISTOGRAM_WEBGPU.md): compatible WebGPU histogram,
  WASM aggregation, exact-bar, and large-data contracts.
- [PARALLEL.md](PARALLEL.md): parallel-coordinate source layout and exported
  names.
- [PARALLEL_WEBGPU.md](PARALLEL_WEBGPU.md): compatible WebGPU/Wasm density,
  selection, hover, zoom, demo, and validation contracts.
- [CLIENT_DATA_VIEW.md](CLIENT_DATA_VIEW.md): optional resident filtering,
  transformations, styling, worker evaluation, and state persistence.
- [llms.md](llms.md): detailed integration reference for commands, events,
  overlays, provenance, and performance notes.

## License

MIT. See [LICENSE](LICENSE). The embedded WebAssembly module includes
third-party Rust code; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The demo app in `apps/demo` is an integration example, not the package API.
Generated demo data is local to `apps/demo/public/data/` and is not part of this
package. The hosted demo generates large samples in a browser worker and
caches them in IndexedDB when available.

## Package Build Checks

The repository's full `pnpm build` also requires rustup and the pinned Rust
toolchain from `rust-toolchain.toml` (including the WASM target, rustfmt, and
Clippy). It verifies the checked-in aggregation binary before building the
package and demo; see the root README for toolchain upgrade steps.

```sh
pnpm --filter @matthiaslettl/m-charts build
pnpm --filter @matthiaslettl/m-charts typecheck
pnpm check:package
```

`pnpm check:package` packs the package, installs the tarball into a temporary
consumer without React, and checks the published files, runtime imports, strict
TypeScript 5, 6 and 7 resolution (Bundler and NodeNext, without `skipLibCheck`),
React-free bundles and the gzip budgets above. Releases are described in
[RELEASING.md](https://github.com/MatthiasLettl/m-charts/blob/main/RELEASING.md).

### Client pipeline release checks

Client filters remain a generic AST; application query parsing stays outside the
library. Scatter interaction filtering and histogram aggregation consume row masks
without copying source coordinate columns. Histogram client views reuse
unchanged sorted indexes across filter and style edits with `@matthiaslettl/m-charts/plots`
and fixed WebGPU. On fixed WebGL2, set `aggregationBackend` explicitly to
enable reuse. Scatter theme changes retain GPU source buffers.
Difference overflow becomes a missing value. All three demos support
pipeline import/export, rule enable/reorder, and style presets over the selected base.

Before release run `pnpm test:release` on a WebGPU-capable machine. It includes
actual-GPU regression tests, `pnpm benchmark:renderers` and
`pnpm benchmark:client-view` at 1M/10M/25M rows.
In a fresh worktree, run `pnpm run setup` from the workspace root.
Use `pnpm test:e2e:gpu` for browser validation or `pnpm test:e2e:gpu:ui` to control Playwright's
Chromium from [a local browser](http://127.0.0.1:5187/). Opening the browser
fixtures directly requires WebGPU in that browser. See
[Client data views](CLIENT_DATA_VIEW.md#residency-and-release-validation) for URLs, metrics, budgets and limitations.
GPU plots expose `waitForGpuIdle()` for submitted-work fencing. Scatter/parallel
client diagnostics include `totalSourceUploadBytes` and `sourceBufferBuildCount`.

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
