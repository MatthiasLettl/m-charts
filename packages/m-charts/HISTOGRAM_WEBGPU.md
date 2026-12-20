# WebGPU Histogram

For automatic WebGPU startup with a WebGL2 fallback, see
[Choosing a renderer](PLOTS.md). The fixed entry below always selects WebGPU.

`@matthiaslettl/m-charts/m-histogram-webgpu` is an export and type superset of
`@matthiaslettl/m-charts/m-histogram`. To migrate an existing integration, keep the options,
bindings, commands, event subscriptions, callbacks, overlays, and update calls,
and change the constructor import:

```ts
import {
  createHistogramPlot,
  type HistogramWebgpuPlotInstance,
} from '@matthiaslettl/m-charts/m-histogram-webgpu';
```

The existing `m-histogram` entry point remains the WebGL2 implementation and
retains its TypeScript aggregation behavior.

## WebGPU additions

The WebGPU plot adds:

- `interactive` and `ready` promises for asynchronous device startup.
- `getWebgpuDiagnostics()` for device, upload, render, and aggregation details.
- Creation-only `aggregationBackend: 'auto' | 'rust-wasm' | 'typescript'`.
- Creation-only `requestTimestampQuery`.

The WebGL2-only `forceWebglUnavailable`, `preserveDrawingBuffer`, and
`rendererFactory` options remain accepted so applications can share an option
object between factories; the WebGPU factory ignores them. Both creation-only
options are excluded from `plot.update(...)`. Recreate the plot to change
either one.

## Live typed streams

Static `columns` and pre-aggregated bars remain unchanged. Raw typed columns
can instead be delivered incrementally:

```ts
import { createHistogramWebgpuStreamingPlot } from '@matthiaslettl/m-charts/m-histogram-webgpu';

const plot = await createHistogramWebgpuStreamingPlot(host, {
  aggregationBackend: 'auto',
  dataSource: {
    batches, // AsyncIterable<{ columns: HistogramColumns }>
    expectedCount,
    spec, // prepared parameter metadata/domains for the complete stream
  },
});

await plot.interactive;
await plot.streaming.done;
```

Typed column storage grows geometrically without recopying every earlier row.
Progress is reported for each accepted batch; exact chart prefixes are
published when the loaded count doubles and once more at completion, avoiding
quadratic full-prefix aggregation while keeping ingestion and interaction
responsive. The existing WebGPU renderer uploads only the resulting bounded
bin/stack buffers. Selection and a user-modified viewport are preserved between
published prefixes. The default `viewportPolicy: 'expand'` follows
growing aggregate bounds until the user changes the viewport; use `preserve`
or provide an initial viewport to keep it fixed from startup. `expectedCount`
and `initialCapacity` are optional hints, and a supplied expected count is
validated. `plot.streaming` exposes `done`, `abort()`, `getColumns()`, and
`getProgress()`. Batch value/color storage types and optional provenance fields
must remain consistent; supplied source indices must be contiguous global row
indices.
The stream owns `aggregation`, `columns`, and `spec`; recreate the streaming
plot instead of passing those fields to `plot.update(...)`.

The repository's `?webgpuData=stream-function` demo maps the same genuinely
chunked Vercel Function response used by scatter into histogram batches and
never materializes the complete HTTP body. See the
[server-function streaming guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/server-function-streaming.md).

The `/m-histogram?renderer=webgpu&webgpuData=stream-local` demo progressively delivers
the generated raw typed columns while all histogram interactions remain live.

`auto` is the default and selects Rust/WASM for typed continuous and unsigned
integer categorical/boolean columns with explicit parameter domains.
Sequentially encoded categories and packed `Uint32Array` rgba32 color stacks
stay on the WASM path.
It falls back to the exact TypeScript implementation for string columns,
inferred domains, non-sequential category encodings, rgba8 colors, unavailable
WASM, or selected custom source indices outside the row-index range.
Diagnostics report the active backend and fallback reason.

Raw aggregation remains exact over every source row. Setup creates a persistent
sorted row-order index for each continuous parameter. Repeated viewport and
bin-size builds binary-search that index and visit only visible candidates;
unchanged subplot results are reused. Categorical/boolean subplots retain their
exact full-column build and are reused while their inputs remain unchanged.
The renderer draws every normalized bin and color-stack segment; there is no
bar sampling or histogram LOD.
Pre-aggregated `mode: 'bar'` input bypasses raw aggregation and uses the same
rendering and interaction contract.

The `/m-histogram?renderer=webgpu&points=1000000` demo reuses the
browser-generated, IndexedDB-backed WebGPU scatter dataset and its 250,000-row pages. Its process-phase,
acceptance, signal-value, and per-record palette columns become three stacked
histogram subplots. It supports 1M, 10M, and 25M records, the same fixed
1,000-record secondary table in multiple-table mode, raw and pre-aggregated
input, and all three aggregation choices. Heavy changes use a full page refresh
so the previous large dataset and GPU resources can be released.

## Architecture and compatibility

The backend-neutral engine remains in `m-histogram/engine`. The WebGL2 factory
supplies the existing renderer and TypeScript aggregation provider; the WebGPU
factory supplies `HistogramWebgpuRenderer` and
`HistogramWebgpuAggregationProvider`. Neither renderer is imported into the
shared engine.

The generated host/canvas preserve `histogram-fast-engine-host` and
`histogram-fast-engine-canvas` alongside the WebGPU-specific
`histogram-fast-webgpu-host` and `histogram-fast-webgpu-canvas` classes.
Existing host-rendered axes, brushes, committed selection, hover, measurement,
tooltips, and custom overlays therefore stay backend-neutral.

The WebGPU entry point re-exports the complete `m-histogram` public surface and
keeps `createHistogramPlot` as an alias of `createHistogramWebgpuPlot`.
Compatibility tests compare both TypeScript and runtime exports. Raw and bar
mode keep the same:

- `HistogramColumns`, `HistogramPlotSpec`, aggregation, viewport, bin-size,
  theme, mode, focus, hover, and selected-source inputs.
- default/custom bindings and `plot.use(...)`;
- commands, events, callbacks, render snapshots, and overlay descriptors;
- selection filters, provenance, source-index materialization, and controlled
  updates.

The renderer- and aggregation-neutral engine extraction is also used by the
existing WebGL2 factory. Its public constructor, renderer factory field,
context lifecycle, and TypeScript aggregation behavior remain compatible.

## Source-copy migration

Keep the existing `plot-engine`, `m-histogram/core`, and
`m-histogram/engine` copies. Add:

```text
packages/m-charts/src/plot-engine-webgpu
packages/m-charts/src/m-histogram-webgpu/core
packages/m-charts/src/m-histogram-webgpu/engine
packages/m-charts/src/m-histogram-webgpu/adapters # live streams only
```

The shared WebGPU folder contains adapter/device helpers, timestamp profiling,
and the generated aggregation binary used by scatter and histogram. Keep its
relative relationship to both chart folders. Add `@webgpu/types` when the
host's DOM declarations do not include WebGPU.

Then change only the constructor import:

```diff
- import { createHistogramPlot } from './vendor/m-charts/m-histogram/engine/index.js';
+ import { createHistogramPlot } from './vendor/m-charts/m-histogram-webgpu/engine/index.js';
```

See
[the copy-ready migration and fallback example](https://github.com/MatthiasLettl/m-charts/blob/main/docs/examples/histogram-webgpu-migration.md)
for a complete host lifecycle.

## Readiness and device lifecycle

Creation is synchronous; WebGPU startup is asynchronous. Both `interactive`
and `ready` resolve after adapter/device setup, exact instance upload, first
frame submission, and queue completion. Both reject when initialization fails.
Applications should handle rejection and dispose the failed instance.

Device loss emits the compatible `contextlost` lifecycle and changes render
state to `rendering`. Nonintentional loss attempts a fresh adapter/device
initialization, rebuilds GPU resources from the retained normalized
aggregation, and emits `contextrestored` after the recovered exact frame.
Recovery failure reports through the shared error/render-state lifecycle.

WebGPU requires a secure context and a browser/device that can return a WebGPU
adapter. `diagnoseWebgpuSupport()` can screen for basic support, but a startup
`try`/`catch` is still required because feature exposure does not guarantee
device creation, shader setup, or successful submission. A host that supports
WebGL2 fallback must dispose the partial WebGPU plot before constructing the
WebGL2 plot in the same element.

## Aggregation contract

Rust/WASM is used only when exact equivalence can be preserved. Compatible raw
input has:

- a typed `Float32Array`, `Float64Array`, `Uint8Array`, `Uint16Array`, or
  `Uint32Array` continuous value column, and an unsigned integer typed column
  for every categorical/boolean parameter;
- an explicit domain for every parameter;
- categorical/boolean values encoded sequentially in display order;
- either no color column or one packed `Uint32Array` rgba32 value per row.

The Rust result preserves TypeScript bin descriptors, continuous resolution,
populated domains, invalid/out-of-domain metrics, stack insertion order,
selected counts, hover state, and exact source-index membership. Unsupported
input falls back as a whole to the TypeScript provider. In particular, strings,
inferred domains, non-sequential categories, rgba8 colors, and out-of-row-range
custom selected source indices do not produce an approximate WASM result.
When different requested widths produce the same grid at the visible bin
limit, WASM reuses the bins and reports the current request and status.
Both backends refit only the count axes affected by a shared width change.
For raw data without a client view, pass a new `columns` object after
refilling arrays. The plot rebuilds the index and refreshes row IDs, masks
and colors. Even a color-only replacement rebuilds the raw index. Use a
client view for frequent style changes. See [histogram updates](HISTOGRAM.md#required-options-and-updates)
for hover behavior when the data changes.

WebGPU defers raw source membership during normal viewport and bin-size
rebuilds. Rectangle and lasso gestures report bin counts and query-ready
filters immediately. A `pending` selection keeps its original window and
bin sizes. If the visible bins change, the renderer can use cached row
indices to keep the highlights exact without emitting a selection event.
Use `materializeSelectionSourceIndices()` for those rows and
`materializeVisibleMembership()` for the currently visible bins. Programmatic
`selectBins` requests resolve raw rows immediately and include earlier
gestures when appending. Rows that arrive after a gesture stay unselected.
The `render` metrics include `selectedBinCount` and `selectedSourceCount`
for the visible bars, as on WebGL2. The latter counts each appearance
across subplots. Use the materialized selection for a unique row count.

The renderer consumes the shared normalized histogram buffers. It uses one
instanced draw when visible instances exist, and renders background, grid,
bars/stacks, selection/hover overlays, separators, and out-of-range markers
without bar reduction.

## Diagnostics and metrics

`plot.getWebgpuDiagnostics()` reports:

- `initialized`, `canvasFormat`, device buffer limits, and timestamp-query
  support;
- upload bytes and last CPU render-submission time;
- requested and active aggregation backends, build count, last build time, and
  fallback reason; and
- nested aggregation setup bytes/time, indexed-row count, rows visited by the
  latest build, reused-subplot count, and build metrics.

The existing `metrics` event continues to report init, aggregation,
buffer-upload, render, selection, and disposal phases. GPU duration is
included when `requestTimestampQuery: true` and the adapter supports the
optional feature.

## Demo and validation

- `/m-histogram?renderer=webgpu&points=1000000`, `points=10000000`, and `points=25000000` load the
  shared browser-generated paged dataset.
- `?tables=multi` adds the fixed secondary table.
- `?histMode=bar` exercises pre-aggregated stacked bars.
- `?aggregationBackend=auto|rust-wasm|typescript` recreates the plot with the
  requested backend while preserving URL-owned state.
- `/m-histogram-fixture?renderer=webgpu` is the small direct-package fixture.

Run the publication checks:

```sh
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm test:e2e
pnpm build
pnpm lint:rust
pnpm check:aggregation-wasm
```

The normal end-to-end suite verifies routing and the unavailable-WebGPU state.
Run the hardware-backed exact-frame smoke test on a WebGPU-capable Linux host:

```sh
M_CHARTS_ENABLE_WEBGPU_E2E=1 pnpm test:e2e
```

The checked-in WASM payload is reproducible from Rust source:

```sh
pnpm build:aggregation-wasm
pnpm check:aggregation-wasm
pnpm benchmark:histogram:webgpu
```

The compatibility and aggregation unit tests verify export parity, shared
engine separation, WASM/TypeScript descriptors and metrics, categorical
invalid values, colors, hover, selected counts, domains, indexed visible-row
visits, exact WASM membership, subplot reuse, and custom source-index fallback.

## Optional resident client pipeline

Create `createHistogramClientDataView({ columns })` and pass `clientView: { view }`
to the WebGPU factory to enable source filters → ordered transforms →
post-transform filters → styles.
It preserves source record identities and source colors by default; color and
opacity are the applicable computed channels. Source data is creation-bound
only while this option is attached. Existing callers, streaming integrations,
and WebGL2 APIs need no change. Read [CLIENT_DATA_VIEW.md](CLIENT_DATA_VIEW.md)
for examples, mapping options, lifecycle, selection behavior and diagnostics.
The resident demo includes controls and state export/import for this pipeline.

Use this optional API for repeated exploration of large loaded datasets without
refetching and rebuilding source buffers on every edit. Start with the
[complete source-copy example](https://github.com/MatthiasLettl/m-charts/blob/main/docs/examples/client-data-view-source-copy.md)
for controller updates, persistence, worker setup, and disposal, and the
[README diagram](https://github.com/MatthiasLettl/m-charts/blob/main/README.md#optional-client-side-data-views) for the architecture.
Histogram filtering reuses resident CPU/WASM columns and sorted indexes,
reaggregates affected bins, and uploads bar geometry. This raw-row binding does
not apply to pre-aggregated bars or streaming append. Rule evaluation remains
TypeScript even when bin aggregation uses WASM.

Client views decode source category/boolean/datetime metadata and regenerate
transformed domains and kinds. Shared expressions support arithmetic, text,
conditions, field comparisons and post-transform filtering. Optional module-worker
batches, same-row `updateFields`, mapped-field validation, and content fingerprints
are described in [Client data views](CLIENT_DATA_VIEW.md). Existing synchronous
APIs remain available; streaming/new row identities require a new resident view.
Histogram specs can relabel/reorder resident parameters/subplots. Style-only
edits preserve selection and the original unstyled stack colors.


Client-view updates are covered by the `pnpm test:release` GPU/latency gate.
`waitForGpuIdle()` fences submitted GPU work after the requested view settles.
See [CLIENT_DATA_VIEW.md](./CLIENT_DATA_VIEW.md#residency-and-release-validation)
for mask residency, source-upload counters, predicate semantics, demo controls and
the in-app 1M/10M/25M performance fixtures. Histogram masks reuse resident CPU/WASM
indexes; scatter/parallel masks retain GPU source coordinates.

## Shared demo pipeline panel

The resident WebGL2 and WebGPU demos use the same panel header, summary, rule lists,
diagnostics, and state download/import controls. Reset all clears rules and
selection, restores dataset styles, and resets the viewport. Keep-inside/outside
buttons and Alt+I / Alt+O capture source identities and clear the selection.

Numeric-field range bounds follow the selected source/result stage. Transform edits
fit the complete resident domain before fitting the bin counts.

Pipeline selection actions use the selected row count to enable controls and resolve
deferred source membership on demand before freezing row identities in a filter.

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
