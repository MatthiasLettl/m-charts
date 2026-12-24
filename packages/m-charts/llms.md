# m-charts Integration Guide

This file is the detailed integration reference for agents and humans using the
`m-charts` package in another application. It documents the reusable WebGL2 and
WebGPU plot library in this repository. WebGL2 powers scatter, line, map, histogram,
and parallel-coordinate engines; WebGPU is an alternative point, bubble, and
heat-map scatter renderer, line renderer, map renderer, histogram renderer, and
pairwise-density parallel renderer over the same respective public contracts.

Install the package with `npm install @matthiaslettl/m-charts`. It is ESM-only,
has no runtime dependencies and needs no UI framework. Import everything from
the root `@matthiaslettl/m-charts`; bundlers keep only what you use. Where
modules share a name, the root keeps the renderer-neutral API (for example the
async `createScatterPlot`); fixed-renderer factories stay reachable through the
root namespaces (`MScatter`, `MScatterWebgpu`, …) and the subpaths below. Copying
`packages/m-charts/src` into a host application remains an alternative.

Start here:

```ts
import {
  calculateScatterDomain,
  createDefaultScatterAxes,
  createDefaultScatterBindings,
  createDefaultScatterViewport,
  createScatterPlot,
} from '@matthiaslettl/m-charts';

const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(host, {
  axisMode: 'xy',
  columns,
  dataDomain,
  mode: 'select',
  renderer: 'auto',
  spec,
  viewport: createDefaultScatterViewport(dataDomain),
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes()); // optional; omit it to draw your own axes
```

Lines, histogram and parallel follow the same pattern; see the
[Line Reference](#line-reference) for lines. Maps have a camera instead of axes, see
the [Map Reference](#map-reference). Fixed-renderer factories are
advanced, synchronous APIs with `Fast*` names kept for compatibility. Reach them
through the root namespaces, for example `MScatter.createScatterPlot` (WebGL2)
and `MScatterWebgpu.createScatterPlot` (WebGPU). The older subpaths
(`/plots`, `/m-scatter`, `/m-scatter-webgpu`, `/m-line`, `/m-map`, `/m-histogram`, `/m-parallel`, `/m-table`,
`/plot-engine`, …) export the same modules and remain supported.

The demo routes in `apps/demo` are integration examples, not the library API.
Routes own React state, URL state, side panels, exports, popovers, diagnostics,
generated data loading, and host-specific product policy.

## Automatic renderer selection

Import `createScatterPlot`, `createLinePlot`, `createMapPlot`, `createHistogramPlot` or
`createParallelPlot` from `@matthiaslettl/m-charts` and await creation. The same
entry exports `createScatterStreamingPlot`, `createLineStreamingPlot`,
`createMapStreamingPlot`, `createHistogramStreamingPlot` and
`createParallelStreamingPlot`. Each accepts `renderer: 'auto' | 'webgpu' | 'webgl2'`.
`createTablePlot` and `createTableStreamingPlot` take no `renderer`: a table draws on a
normal canvas.
The default `auto` retries failed WebGPU startup on WebGL2 before consuming
more batches. It also skips a software WebGPU adapter when WebGL2 runs on a GPU.
Explicit renderer choices are strict. Read `plot.renderer`,
`plot.fallbackReason` and `plot.getDiagnostics()` on the returned instance.
The diagnostics also hold `gpu?: string` (the name the browser reports) and
`software?: boolean` (`true` when the CPU draws instead of a GPU). Fixed WebGL2
plots offer the same two fields through `plot.getGpuInfo?.()`, fixed WebGPU
plots in `plot.getWebgpuDiagnostics()`.
For histogram bar mode, pass `aggregation: normalizeHistogramBarSeries(series)`.
The neutral diagnostics report `aggregationBackend: 'external'` for supplied bars.

Both backends support resident `clientView` bindings, scatter reference lines,
compact parallel buffers, axis zoom and overlap inspection. Aggregation is
an independent creation option. The neutral entry defaults to `auto`.
Omit `aggregationBackend` on fixed WebGL2 imports to keep TypeScript and
the original bin-size inheritance for repeated histogram parameters.
Existing fixed imports and `Fast` aliases stay synchronous for resident plots. See [Choosing a renderer](PLOTS.md)
for the React-free entry, fallback boundaries and fixed WebGL2 defaults.

WebGL2 scatter fills the reserved stream buffers incrementally. On both
renderers, scatter hover, selection and aggregation share the X ordering
without reordering source rows. Use `Float64Array` for absolute millisecond
timestamps. GPU uploads can shift the origin before conversion to `f32`,
but cannot recover precision already lost in a `Float32Array`. See the
[standalone examples](PLOTS.md#mount-a-plot) for every plot type.
For ordinary resident scatter plots, pass a new columns object and refresh
any caller-provided indexes when replacing data. The plot rebuilds its
derived indexes even if the new object reuses the typed arrays or includes
an `activeMask` bitset. Keep source data immutable while a client view is
attached. Unknown-domain streams merge actual batch extrema before padding
and retain millisecond spacing after a single initial timestamp.
The scatter record adapter shares category codes across batches, starts
each datetime axis at its first valid timestamp and uses global row
indices for missing IDs. Missing timestamps have `NaN` coordinates and
empty `epochNsValues` entries.
Parallel inspection accepts an optional
`query.isCurrent()` predicate to discard cancelled lookups.

### Default scatter axes

`createDefaultScatterAxes(options?)` returns a binding with `attach(plot)`,
`update(options)` and `redraw()`. It draws framework-free SVG axes on either
renderer; `plot.use(axes)` attaches them and returns a disposable that removes
them. `update` merges options and redraws every attached plot:

```ts
const axes = createDefaultScatterAxes();
plot.use(axes);
axes.update({ yTickCount: 4 });
```

They follow resize, focus, spec, columns and streamed batches through
`layoutchange` (`reason: 'resize' | 'update' | 'data'`), commits through
`viewportchange`, and drag previews through `viewportrender`, which fires when
the renderer actually drew a frame, so axes and points stay in step on WebGPU. `plot.commands.getLayout()` returns the same
geometry for custom axes. Options: `xTickCount`,
`yTickCount`, `formatTick`, `xTitle` / `yTitle` (string or `false`),
`hitRegions` and `className`. Restyle the `scatter-fast-overlay-*` classes
with CSS. See [Default Axes](SCATTER.md#default-axes). Use either these axes
or your own, never both.

## Client Data View Integration Checklist

Use the optional client API for repeated filtering, transformations, and styling
of a fully loaded dataset, especially when large source uploads or server round
trips would dominate interaction latency. Discover it through the
[README overview and diagram](https://github.com/MatthiasLettl/m-charts/blob/main/README.md#optional-client-side-data-views),
[complete source-copy example](https://github.com/MatthiasLettl/m-charts/blob/main/docs/examples/client-data-view-source-copy.md),
and [Client Data Views reference](CLIENT_DATA_VIEW.md).

1. Copy `src/client-data-view` alongside the shared plot-engine and chart slices.
   Current core exports need it even without a binding. For workspace imports,
   shared APIs/types live in `@matthiaslettl/m-charts/client-data-view`; the worker has its own
   `@matthiaslettl/m-charts/client-data-view/worker` entry.
2. Use `createFastScatterClientDataView({ columns })`,
   `createLineClientDataView({ columns })`,
   `createParallelClientDataView({ buffers })`, or
   `createHistogramClientDataView({ columns })` from either fixed chart entry.
   Attach `clientView: { view }` at creation; mutate the view to redraw. Avoid
   rebuilding filtered source arrays or calling `plot.update({ columns })` on
   every rule edit. Omitting the binding preserves existing chart workflows.
3. Use the actual field names: scatter and line `xKey ?? 'x'` and Y keys, line `series`, parallel axis
   keys, histogram `valuesByParameter` keys. Supply extra metadata in `fields`,
   aligned to source rows. Create derived fields before binding chart mappings.
   Source filters run before ordered transforms; `stage: 'transformed'` filters
   run afterward, then ordered styles. Later rules override assigned channels.
4. Use complete items for `updateFilter`, `updateTransformation`, and
   `updateStyle` (including ID and filter stage), not partial patches. Disable
   via `{ ...item, enabled: false }`. Reorder with every stage ID exactly once.
   Restore a saved `exportState()` with `replaceState` to reset. There is no
   `view.reset()`. Change `sourceStyleMode` through initial state or replacement
   state. Default `preserve` keeps source styles; `ignore` uses theme defaults.
5. The evaluator is TypeScript, not GPU/WASM filter execution. Scatter/parallel
   retain GPU source coordinates and upload masks/changed derived buffers;
   histogram retains CPU/WASM columns/indexes, reaggregates bins, and uploads
   bar geometry. Source filters can change difference neighbors and invalidate
   transforms. Zero source-upload bytes does not imply zero work or zero uploads.
6. For expensive edits, configure a dedicated module-worker evaluator and await
   `batchAsync`/`replaceStateAsync`. Ordinary setters still run synchronously;
   the batch callback must be synchronous. A `false` result means superseded.
   Worker copies add memory; initial decoding and projection/upload preparation
   still involve the main thread. Committed state is not a settled GPU frame;
   use chart diagnostics before capture or timing.
7. Keep row identities/order immutable. For new data, dispose/recreate both plot
   and view. Use `updateFields` only for same-row fields. Give persisted state a
   content/order-aware `datasetVersion` or opt into `fingerprint: true`.
   Both renderers accept the same resident `clientView`. Streaming append
   and pre-aggregated histogram bars require a different data lifecycle.
8. Subscribe to `view.on('change', ...)` for all commits, including batch/import
   events; stage-specific events only cover individual-stage mutations. Host
   apps own persistence/transports and selection-to-filter actions. After
   transforms, prefer exact source-row membership over source-space geometry.
   Dispose attached plots before `view.dispose()` (which releases its worker).

## Linked Plots Checklist

- Read [LINKED_PLOTS.md](LINKED_PLOTS.md) for the full contract.
- Use one `createPlotLink({ rowCount })` per table. Row `i` is the same record
  in every plot. Create one client view per plot, never a shared one.
- Do not rebuild filters from `selectionchange` events yourself. Connect the
  plots and read `link.getCount()`, `getSelection(id)` and `getRowMask(id)`.
- `link.connect(id, plot, { filters: false })` for a table whose selection only marks
  rows. The other plots still filter it.
- Feed search fields, server results and lists of your own in with `setSelection(id, rows,
  { kind })`. The id does not need a plot. Pass `keepEmpty: true` for searches and
  filters, or a search without hits shows every row. `null` removes the selection.
- Do not call `view.setRowMask` on a linked view, since the link owns its mask.
  Without a link it shows only the rows of `createRowMask(rows, rowCount)`.
- With `resolve: 'single'` a selection that replaces another one emits `change`
  with `id: null`.
- Pass one `createSharedGpu()` as `sharedGpu` to all WebGPU plots of a page. Do
  not change shared typed arrays in place.
- Use `asyncSelection: true` or `selectLassoAsync` from about a million rows on,
  and `overviewMode: 'density'` when an overview must show every point.
- New bindings pass `kind` explicitly, call `link.prepare(id)` at the start of a
  gesture or earlier, and cancel with `cancelPreview()`, `cancelBrushPreview()`
  or an `AbortSignal`. None of these APIs needs a mouse, hover or a modifier key.

## Source Layout

Reusable package source lives under:

```text
packages/m-charts/src/plot-engine/core
packages/m-charts/src/client-data-view
packages/m-charts/src/plot-engine-webgpu/core
packages/m-charts/src/xy-plot
packages/m-charts/src/m-scatter/core
packages/m-charts/src/m-scatter/engine
packages/m-charts/src/m-scatter-webgpu/core
packages/m-charts/src/m-scatter-webgpu/engine
packages/m-charts/src/m-line/core
packages/m-charts/src/m-line/engine
packages/m-charts/src/m-line-webgpu/core
packages/m-charts/src/m-line-webgpu/engine
packages/m-charts/src/m-map/core
packages/m-charts/src/m-map/engine
packages/m-charts/src/m-map/adapters
packages/m-charts/src/m-map-webgpu/core
packages/m-charts/src/m-map-webgpu/engine
packages/m-charts/src/m-histogram/core
packages/m-charts/src/m-histogram/engine
packages/m-charts/src/m-histogram-webgpu/core
packages/m-charts/src/m-histogram-webgpu/engine
packages/m-charts/src/m-parallel/core
packages/m-charts/src/m-parallel/engine
packages/m-charts/src/m-parallel-webgpu/core
packages/m-charts/src/m-parallel-webgpu/engine
packages/m-charts/src/m-table/core
packages/m-charts/src/m-table/engine
```

Optional package helpers live under visualization `adapters`, `react`,
`testing`, and scatter `workers` subtrees. Keep demo routes, generated data,
benchmark scripts, and e2e hooks outside reusable library code.

## Migration From Direct Source Imports

The package preserves the public custom-plot API as far as possible. Existing
users of the previous direct-source layout should mainly replace import paths:

```text
src/plot-engine/... -> packages/m-charts/src/plot-engine/...
src/scatter/...     -> packages/m-charts/src/m-scatter/...
src/parallel/...    -> packages/m-charts/src/m-parallel/...
src/histogram/...   -> packages/m-charts/src/m-histogram/...
```

Inside this monorepo, prefer the root import `@matthiaslettl/m-charts`. For external
source-copy integrations, rewrite those imports to the copied local module
paths. Compatibility aliases are also available for `@matthiaslettl/m-charts/scatter`,
`@matthiaslettl/m-charts/parallel`, and `@matthiaslettl/m-charts/histogram`.

## Migrating Existing WebGL2 Scatter To WebGPU

With the root import, nothing changes but the option: pass `renderer: 'webgpu'`
(or keep `'auto'`) to the async `createScatterPlot`. The rest of this section
covers integrations that import a fixed-renderer path.

Treat WebGPU as a renderer switch, not a new chart contract. Keep the existing
scatter columns, spec, viewport, options, bindings, commands, events, overlays,
callback payloads, controlled updates, and shared CSS hooks.

For a workspace package consumer, retain the factory name and change only the
entry point:

```diff
- import { createScatterPlot } from '@matthiaslettl/m-charts/m-scatter';
+ import { createScatterPlot } from '@matthiaslettl/m-charts/m-scatter-webgpu';
```

For the supported external source-copy path:

1. Keep `plot-engine`, `client-data-view`, `xy-plot`, `m-scatter/core`, and `m-scatter/engine`.
2. Add `plot-engine-webgpu`, `m-scatter-webgpu/core`, and
  `m-scatter-webgpu/engine`; add `m-scatter-webgpu/adapters` for known-count
  record streams or unknown-count live typed-batch streams.
3. Keep data/core imports from `m-scatter/core` and change the factory import
   from `m-scatter/engine/index.js` to
   `m-scatter-webgpu/engine/index.js`.
4. Add `@webgpu/types` and `skipLibCheck: true` before TypeScript 7.1; 6.0 and
   7.0 lack constants such as `GPUBufferUsage`.
5. Await `plot.interactive` for the first displayed frame or `plot.ready` for
   the first complete settled frame, and handle rejection.
6. If WebGL2 fallback is product policy, call `diagnoseWebgpuSupport()`, attempt
   WebGPU, dispose a failed partial WebGPU instance, then create the original
   WebGL2 scatter in the same host. Feature detection alone does not cover
   dataset-specific device limits, allocation, or shader failures.

The WebGL2-only creation fields `forceWebglUnavailable`,
`preserveDrawingBuffer`, and `rendererFactory` are accepted and ignored by the
WebGPU factory. The creation-only settings include `aggregationBackend`, `clientView`,
`indexedStyle`, `packedStyles`, and `requestTimestampQuery` options; recreate
the plot to change them. The command surface is retained, including
renderer-owned `playEasterEgg()` playback on both backends. The full human guide
and copy-ready fallback example are in
`docs/source-copy-integration.md` and
`docs/examples/scatter-webgpu-migration.md`.

## Migrating Existing WebGL2 Histogram To WebGPU

Treat WebGPU histogram as a renderer and raw-aggregation backend switch. Keep
the histogram columns or bar aggregation, spec, viewport/bin-size state,
options, bindings, commands, events, overlays, callbacks, controlled updates,
and shared CSS hooks.

For a workspace package consumer:

```diff
- import { createHistogramPlot } from '@matthiaslettl/m-charts/m-histogram';
+ import { createHistogramPlot } from '@matthiaslettl/m-charts/m-histogram-webgpu';
```

For source-copy integrations:

1. Keep `plot-engine`, `client-data-view`, `m-histogram/core`, and `m-histogram/engine`.
2. Add `plot-engine-webgpu`, `m-histogram-webgpu/core`, and
   `m-histogram-webgpu/engine`.
3. Keep utility/data imports from `m-histogram/core` and change the factory
   import to `m-histogram-webgpu/engine/index.js`.
4. Add `@webgpu/types` and `skipLibCheck: true` before TypeScript 7.1; 6.0 and
   7.0 lack constants such as `GPUBufferUsage`.
5. Await `plot.ready`, handle rejection, and dispose failed instances.
6. If WebGL2 fallback is product policy, diagnose WebGPU, attempt startup, then
   create the original WebGL2 histogram only after failed WebGPU cleanup.

The WebGL2-only `forceWebglUnavailable`, `preserveDrawingBuffer`, and
`rendererFactory` fields are accepted and ignored. WebGPU adds the
creation-only `aggregationBackend` and `requestTimestampQuery` options.
`aggregationBackend` accepts `auto`, `rust-wasm`, or `typescript`; the first
two prefer exact Rust/WASM aggregation for supported typed columns and use the
exact TypeScript builder for unsupported shapes. Exact membership
materialization stays in Rust/WASM for supported inputs. Pre-aggregated bar
mode does not run raw aggregation.

For a live typed source, use `createHistogramWebgpuStreamingPlot` and replace
`columns`/`spec` with `dataSource: { batches, spec }`. Async batches contain
`{ columns: HistogramColumns }`. The first non-empty batch creates the plot;
later geometrically growing prefixes and the final prefix are aggregated
exactly while interaction stays attached.
Optional `expectedCount`/`initialCapacity`, `viewportPolicy`, progress,
cancellation, `streaming.done`, and `streaming.getColumns()` match the WebGPU
scatter lifecycle.

The full human guide and copy-ready fallback example are in
`packages/m-charts/HISTOGRAM_WEBGPU.md`,
`docs/source-copy-integration.md`, and
`docs/examples/histogram-webgpu-migration.md`.

## Migrating Existing WebGL2 Parallel Coordinates To WebGPU

Keep `ParallelBuffers`, bindings, commands, brush/selection events, overlays,
themes, inspection payloads, and controlled updates. Change the factory entry:

```diff
- import { createParallelPlot } from '@matthiaslettl/m-charts/m-parallel';
+ import { createParallelPlot } from '@matthiaslettl/m-charts/m-parallel-webgpu';
```

For source-copy integrations, retain `plot-engine`, `client-data-view`, `m-parallel/core`, and
`m-parallel/engine`; add `plot-engine-webgpu`, `m-parallel-webgpu/core`, and
`m-parallel-webgpu/engine`. Await `plot.interactive` or `plot.ready`, handle
rejection, and dispose before creating a WebGL2 fallback.
Compact `createParallelWebgpuBuffers` output works on both backends.
WebGL2 stores one float texture per axis and draws each adjacent axis pair in
one call per layer; above `directSegmentLimit` it counts records into the same
pairwise density bins as WebGPU, in float textures with additive blending. The copy-ready example is
`docs/examples/parallel-webgpu-migration.md`.

The WebGPU entry is an export/type superset. Its creation-only options are
`aggregationBackend`, `binResolution`, `directSegmentLimit`, `renderMode`,
`representativeRecordLimit`, and `requestTimestampQuery`. The WebGL2 entry
accepts all of them except `requestTimestampQuery`, with the same meaning.
`createParallelWebgpuBuffers` omits line-series/WebGL expansion for large
datasets, reuses compact raw/style views, and derives normalized CPU
values on demand. Its optional second argument accepts exact prepared domains,
missing counts, trusted encoded typed columns, and an asynchronous packed-page
source. Demo page decoding uses that source to fuse and stream work from a
worker. Large inputs store two
16-bit normalized values per GPU word and keep compact RGBA4444 density styles
resident. Viewport aggregation therefore avoids repeated CPU repacking and GPU
uploads while retaining RGBA8 for the bounded representative styles. The
full-population density path remains 16-bit. Hybrid representatives use
raw-derived, viewport-relative Float32 coordinates at all zoom levels. Zoom
reprojects only this bounded, stable source-row set without a full-column CPU
scan, source-index readback, or viewport-based resampling. Direct lines and GPU
hover share the same geometry at deep zoom.
For hybrid rendering, `interactive` resolves after the exact-style
representative frame and `ready` after the full-population density frame.
Device loss/restoration and renderer metrics retain the shared typed engine
event and option-callback paths.

For live data, use `createParallelWebgpuStreamingPlot` and replace `buffers`
with `dataSource: { batches, domainsByAxis }`; batches contain
`{ columns: ParallelFastColumns, packedPage? }`. `packedPage` carries optional
GPU-ready `{ start, count, values, densityStyles }` arrays. Prepared full-stream domains keep all
previously visible lines stable. The adapter preserves brushes and axis
viewports, retains CPU columns as segmented views, appends packed pages to
resident GPU storage, and increments only the incoming page's density
contribution while capacity is available. Unknown capacity grows geometrically;
non-packed sources use geometrically growing replacement prefixes. Progress,
abort, `streaming.done`, and
`streaming.getBuffers()` follow the scatter streaming shape.

Every source row contributes to pairwise adjacent-axis screen bins. Density
stores count and quantized premultiplied color statistics; selected and
preselected bins are independent uniform-color overlays. Direct mode draws all
lines for small data, while large data combines density with deterministic
exact-style representatives. Representatives prioritize per-axis extrema and
categorical coverage, retain local category/extrema coverage across
source-order blocks, and use pseudo-randomized bucket sampling for the
remaining bounded capacity. WebGPU hover returns every active record within
`min(3, maxDistancePx)` CSS pixels, with no match-count cap. It searches the full
resident population once density is visible, otherwise only drawn representatives.
A one-bit-per-source mask deduplicates matches across adjacent pairs; the GPU
also reduces nearest candidates in two passes for compatibility fields.
Inspection adds optional `sourceIndices: Uint32Array` (source order) and
`hitRadiusPx`; `recordIndex`, `id`, projection and values identify the nearest
member, with source-index tie breaking. Show individual values only when the
group has one member. The demo displays the count and radius, highlights all
matching paths, and dims the background through composition without a density
redraw. Groups of at least 4,096 matches project and deduplicate screen segments
in the picking compute pass and draw the resident result indirectly; every
matched row contributes. Match counts are reduced on the GPU, uniforms upload
once per lookup, and bind groups are cached. ID decoding reads mapped memory
directly; stale/concurrent results reconstruct their membership mask on demand. Geometry is
bounded to 64 MiB, with normally one-device-pixel endpoint bins (maximum 2,048
bins, further limited by axis count/device limits). Small groups use Canvas;
the public Canvas 2D overlay is preserved through canvas-to-canvas composition.
No-op client views preserve worker-packed pages and original coordinate identity;
semantic columns decode lazily. Coordinate/style edits invalidate packed pages,
while filters append visibility masks. The demo hashes deterministic manifest
metadata instead of visiting every lazy row and uses prepared filter domains.
Custom hover renderers can implement `setHoverSourceIndices`; legacy
renderers continue receiving `setHoverSourceIndex` for the nearest member.
Scratch buffers use exclusive leases. Bindings serialize pointer lookups and
coalesce movement; leave, Shift release, viewport changes and disposal invalidate
pending results. Fixed WebGL2 plots with expanded buffers retain their single-record lookup at full extent in direct mode.
Hybrid zoom and pan preserve the representative source indices, exact styles,
and population across every axis, including missing and out-of-range values.
Only segments adjacent to adjusted axes change geometry; untouched pairs keep
their density visible while affected pairs recompute. Narrow zooms do not
promote new records into the representative set. Use explicit client-view
filters to restrict the population and brushes to select records. Legacy
`refinedRecordCount` and `refinementQualifiedRecordCount` diagnostics remain
available as zero; `refinementStride` remains one.

Axis viewports are independent of brushes. Left-drag a brush-like vertical box
to zoom the nearest axis only; middle-drag pans that one axis, middle-click
undoes, and `resetAxisViewports()` restores domains. Pointer drags update only
the lightweight overlay and commit the viewport once on release, avoiding live
line/density recomputation. A commit recomputes only density pairs adjacent to
axes whose viewport changed. Programmatic previews can still emit
`axisviewportpreview`; committed gestures emit `axisviewportchange`.
`createParallelFastAxisTicks` uses the numeric step to distinguish adjacent
labels that round to the same value. Standalone `formatParallelFastAxisValue`
retains its original rounding.
Out-of-viewport values route to fixed above/below rails, distinct from the
neutral missing-value rail. Hosts can use
`ParallelBuffers.missingValueCountByAxis` to show missing-value affordances
only where they apply; keeping all rail coordinates reserved avoids layout
movement when zoom state changes.
The parallel demos place keyboard-accessible ↑ Reset / ↓ Reset pills connected to overflow
rails only on clipped sides. Clicking ↑ restores the full maximum and clicking
↓ restores the full minimum through `setAxisViewports`, preserving the other
bound, other axes, and brushes. The ∅ Missing rail remains separate and
noninteractive. This is host overlay UI shared by the WebGL2 and WebGPU demos;
the package API and renderer rail coordinates are unchanged.
The demo persists committed parallel viewports as
`pf.<axis>.min`/`pf.<axis>.max` and restores them through the existing
`axisViewports` option; previews do not write the URL. Hover projection uses
display-space interpolation so rail-to-axis markers stay on rendered lines.

The GPU pass provides immediate membership/density. Exact public source-index
selection uses Rust/Wasm through two million rows when its retained typed copy
is bounded, then uses the source-column implementation for larger data rather
than duplicating a large dataset in Wasm. See
`packages/m-charts/PARALLEL_WEBGPU.md`.

## Architecture Mental Model

The isolated `m-scatter-webgpu` package imports the public scatter contract and
engine, supplies a WebGPU renderer factory, and adds `interactive` and `ready`
promises plus
WebGPU diagnostics. It supports point, bubble, and heat-map modes. Commands, events, overlays,
bindings, selection payloads, hover, measurement, and marker behavior remain
the scatter contract (markers remain point-only). Bubble mode retains exact
duplicate counts in a bounded one-million-aggregate LOD per subplot. Heat-map
mode uploads populated cells only and uses packed typed membership for complete
cell hover and selection. Sorted-X aggregate modes default to an embedded
Rust/WASM resident-memory session: source columns copy once, repeated builds
and result views are zero-copy, and `aggregationBackend`/`aggregationWasm`
diagnostics expose setup, build, binary, and resident-memory details. The exact
TypeScript builders are the automatic compatibility fallback. The WebGPU plot
option `aggregationBackend?: 'auto' | 'rust-wasm' | 'typescript'` permits
explicit profiling; diagnostics expose the requested value as
`aggregationBackendPreference` and the implementation that ran as
`aggregationBackend`.
`indexedStyle: true` procedurally derives styles from
point indices when style columns are absent, without per-point style storage;
GPU resources and lifecycle live under
`plot-engine-webgpu` and `m-scatter-webgpu`.
`packedStyles` accepts 4-byte style records directly. Existing 8-byte and legacy
12-byte pages declare their stride for bounded conversion. 4-byte records draw
sizes 1 to 8 px; size columns and 8/12-byte records draw their exact sizes on
both renderers (WebGPU adds a 4-byte per-point size buffer only for datasets
with more than eight distinct sizes; styles split over two storage bindings
round those to the nearest of eight table sizes). The paged demo uses
this path with byte-sized categorical/boolean Y columns, scaled 16-bit signals,
and generated X storage. Its 1M/10M/25M pages are generated in a Web Worker and
persisted in versioned IndexedDB storage by default in development and
production; size changes reload the document to release the previous large
allocations, and `?webgpuData=http` enables the diagnostic HTTP page loader.
The demo overview links add a one-shot `?generate=auto` that generates a
missing 1M dataset behind a progress screen; 10M/25M stay explicit.
Immutable coordinate and packed-style buffers are
filled while mapped and unmapped once, avoiding expanded CPU style arrays,
repeated `writeBuffer` staging copies, and queue fences during large-dataset
initialization.
The 25M path uses viewport-relative integer X origins, a 1.5x native-resolution
interaction cache, immediate cached viewport previews, and a settled LOD capped
at one million rendered points per subplot. The LOD renders all visible points
through that threshold and otherwise chooses one deterministic,
source-ordered real point from each contiguous source bucket, preserves that
point's packed style, and reconstructs the skipped bucket's alpha coverage.
Sampling is globally bucket-aligned so nearby settled viewports do not reshuffle
unchanged buckets. When the sorted-X visible range fits the point budget the
stride becomes one and the settled view is exact. Hover considers only the
rendered representatives, and selected overlays intersect the exact selection
with the same sample so both refine with the base points on zoom. Selection
payloads and filters remain exact. High-density views additionally draw
source-ordered must-keep indices produced during compact-hover indexing: all
values for byte-categorical blocks with at most 16 values, numeric Y minima and
maxima, and the largest styled point in each 4,096-point block. This guarantees
the strongest defined categorical, numeric-extrema, and size outliers while the
base sample preserves distribution texture. `settledExact`,
`settledPointCoverage`, `lodPointCount`, `lodPointBudget`, `lodStride`, and
`overviewRepresentativeCount` expose the active tradeoff.

`@matthiaslettl/m-charts/m-scatter-webgpu` is an export/type superset of
`@matthiaslettl/m-charts/m-scatter`: an existing integration can retain
`createFastScatterPlot` or `createScatterPlot` and change only the import path.
The same option object is accepted, including ignored WebGL2 creation fields.
The `aggregationBackend`, `indexedStyle`, `packedStyles`, and
`requestTimestampQuery` fields are creation-only and are intentionally excluded
from the WebGPU instance's `update` type. Shared host/canvas CSS classes remain
present alongside WebGPU-specific classes. WebGPU initialization, device loss,
recovery, and recovery failure feed the shared render-state, context, and
metrics events; the promise fields remain the more precise startup gates.

Compact hover visits the eligible block nearest the pointer first and expands
outward in sorted-X order. It stops only when the closest possible X distance
of every unvisited eligible block is greater than the exact best 2D distance,
so categorical hover remains exact without scanning the full pixel-radius
window. Point-size changes bypass cached image morphology and render the bounded
settled pass directly; route URL writes are idle-debounced.
The optional `m-scatter-webgpu/adapters` layer provides live append through
`createFastScatterWebgpuStreamingPlot`. It creates the plot after the first
typed-column batch, writes later ranges into persistent GPU buffers, and grows
CPU and GPU capacity geometrically when the final count is unknown. Known
`expectedCount` streams preallocate both stores unless `initialCapacity`
explicitly requests a smaller GPU allocation. `expectedCount` is an optional
allocation hint, not a correctness requirement.
The automatic growing-domain viewport stops following after the first user
viewport interaction. Completion settles the full loaded population; abort or
transport failure rejects `streaming.done` and also settles the retained prefix.
`createFastScatterWebgpuStreamSourceFromRecordBatches`
bridges existing incremental JSON/application record sources; the older
known-count materializing loader remains compatible. Cancelling either
loader releases the built-in JSON reader even during a stalled read.
Direct `return()` and `throw()` interrupt a pending JSON read. Completion
and parse errors settle independently of the transport's cleanup promise.
Custom sources should stop their transport in the iterator's `return()`.
The demo's `?webgpuData=stream-function` path exercises the same bridge against
the real `/api/webgpu-stream` Vercel Function. The response is fixed at 5,000
records, uses protocol/count headers and `no-store`, and is mapped to scatter,
histogram, and parallel typed streams without calling `response.json()`. Large
demo datasets never use the Function. Full protocol and deployment details are
in `docs/server-function-streaming.md`.

The WebGPU demo route accepts the same `tables=multi` URL mode as the WebGL2
scatter route. Its `points` parameter changes only the primary table; a fixed
build-generated 1,000-record secondary-table sidecar supplies the shared and
secondary-only columns without loading the full mixed-table fixture.
The route exposes dataset-size and single-/multiple-table controls, with
sampling and table-composition notes in a collapsed **Dataset details**
disclosure.
Dataset-size, table-mode, X-axis-column, and X-value/index changes use
full-document navigation to avoid retaining both old and new large WebGPU
resource sets. X-axis changes reset stale viewport URL ranges.

The custom plot packages use three layers.

1. `packages/m-charts/src/plot-engine/core`
   Shared, chart-agnostic browser primitives: disposables, typed event emitters,
   normalized DOM pointer/wheel/key input, brush metadata, resize and WebGL2
   lifecycle helpers, geometry, metrics, and RAF scheduling.

   `packages/m-charts/src/plot-engine-webgpu/core` adds WebGPU adapter/device
   lifecycle, support diagnostics, limit snapshots, and timestamp profiling.

   `packages/m-charts/src/xy-plot` is the engine of charts with an X and a Y
   axis. Scatter plots and lines add their own drawing and hover to it. Maps have
   an engine of their own and take selection, client views and streams from it.

2. `packages/m-charts/src/<viz>/core`
   Framework-free visualization logic: typed input contracts, typed-array buffer
   builders, domains, transforms, layout, formatting, hover/inspection lookup,
   selection math, aggregation, and backend-specific renderer helpers.

3. `packages/m-charts/src/<viz>/engine`
   The reusable plot API: creates canvas elements inside a host DOM element,
   owns backend-neutral renderer lifecycle, exposes `plot.commands`, emits typed events through
   `plot.on(...)`, reconciles controlled host state through `plot.update(...)`,
   stores serializable overlay descriptors, supports optional bindings through
   `plot.use(...)`, and disposes DOM/renderer resources. Scatter's WebGL2 and
   WebGPU factories inject separate backend adapters into this shared engine;
   neither renderer is imported by the common engine implementation.

Host applications should treat the engine as an imperative rendering island.
React or another host framework owns data loading, app state, URL/search params,
panel rows, exports, popovers, keyboard policy, overlay rendering, persistence,
and backend query translation.

General contract:

- `plot.update(partialOptions)` is controlled host-state reconciliation. It is
  silent by default and is the right path for React props, restored URL state,
  external selections, style/theme changes, and renderer options.
- `plot.commands.*` is the semantic action API. Default bindings and custom host
  interactions call commands; commands emit events when observers need to react.
- `plot.on(event, handler)` is the typed observation API. Events carry compact
  typed arrays, source indices, brush ranges, filters, viewport phases, reasons,
  and provenance. Materialize records or export text lazily in the host.
- `plot.use(binding)` attaches optional input or integration bindings. The
  default bindings are examples of reusable policy, not hard-coded global input.
- Overlay events carry plain descriptors. Render them in React/SVG/DOM/canvas or
  replace them entirely in another product.

## Package Source Boundaries

The reusable library surface is the package export map plus the framework-neutral
`core` and `engine` source trees. Demo routes are useful examples, but they
are not part of the package API.

Required reusable source groups:

```text
packages/m-charts/src/plot-engine/core
packages/m-charts/src/client-data-view
packages/m-charts/src/xy-plot (scatter, lines, maps and tables)
packages/m-charts/src/m-scatter/core
packages/m-charts/src/m-scatter/engine
packages/m-charts/src/m-line/core
packages/m-charts/src/m-line/engine
packages/m-charts/src/m-map/core
packages/m-charts/src/m-map/engine
packages/m-charts/src/m-map/adapters (only for MapLibre)
packages/m-charts/src/m-histogram/core
packages/m-charts/src/m-histogram/engine
packages/m-charts/src/m-parallel/core
packages/m-charts/src/m-parallel/engine
packages/m-charts/src/m-table/core
packages/m-charts/src/m-table/engine
```

WebGPU scatter additionally requires:

```text
packages/m-charts/src/plot-engine-webgpu/core
packages/m-charts/src/m-scatter-webgpu/core
packages/m-charts/src/m-scatter-webgpu/engine
```

Optional helpers:

```text
packages/m-charts/src/m-scatter-webgpu/adapters
packages/m-charts/src/<viz>/react/colorRules.ts
packages/m-charts/src/m-scatter/workers
packages/m-charts/src/<viz>/adapters
packages/m-charts/src/<viz>/testing
```

Do not treat demo routes, overview pages, app data loaders, generated datasets,
benchmark scripts, e2e hooks, or local environment files as reusable library
code.

## API Documentation Status

This guide is intended to be usable as the integration reference
for another app. It documents the reusable engine boundary, option shapes,
callbacks, command signatures, event payloads, binding options, selection/filter
handoffs, overlays, and visualization-specific setup examples. The exported
TypeScript types in the package remain the exact compile-time source of
truth; when a type changes, update this guide in the same change.

The most important source files for API verification are:

```text
packages/m-charts/src/<viz>/engine/types.ts
packages/m-charts/src/<viz>/engine/*Commands.ts
packages/m-charts/src/<viz>/engine/*Events.ts
packages/m-charts/src/<viz>/engine/default*Bindings.ts
packages/m-charts/src/<viz>/engine/*Overlays.ts
packages/m-charts/src/<viz>/core/types.ts
packages/m-charts/src/<viz>/core/index.ts
```

## Common Engine API

Each visualization exposes the same host-facing shape:

```ts
interface PlotInstance extends Disposable {
  readonly commands: PlotCommands;
  readonly hostElement: HTMLElement;
  dispose(): void;
  on<K extends EventName>(
    event: K,
    handler: (payload: Events[K]) => void,
  ): Unsubscribe;
  update(options: Partial<PlotOptions>): void;
  use(binding: Binding): Disposable;
}

type Binding =
  | ((plot: PlotInstance) => Disposable | (() => void) | void)
  | { attach(plot: PlotInstance): Disposable | (() => void) | void };
```

Scatter, line and histogram instances also expose `canvas` and `overlayElement`.
Parallel exposes canvases through commands because it owns a base canvas and a
hover canvas. `update(...)` is for controlled state from the host and should not
be treated as a user intent callback. Commands are semantic actions; they return
computed results where useful and emit typed events when observers need to
react. `on(...)` returns an unsubscribe function. `use(...)` normalizes a
function binding or object binding and returns a disposable.

Callbacks such as `onViewportChange` and `onSelectionChange` are convenience
bridges into the renderer/controller. Prefer `plot.on(...)` in a product shell
when several concerns need to observe the same event. If both callback props and
event subscriptions are used, keep callback work idempotent because both paths
can observe the same semantic transition.

Brush events share this base shape:

```ts
type BrushPhase = 'start' | 'preview' | 'commit' | 'cancel';
type BrushShape = 'rectangle' | 'lasso' | 'axis-range';
type BrushInteractionSource = 'pointer' | 'keyboard' | 'command' | 'route' | 'test-hook';
type BrushDefaultAction = 'zoom' | 'select' | 'none';

interface InputModifiers {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

interface BrushEventBase<TTarget, TRange, TDefaultAction extends string> {
  cssGeometry?:
    | { shape: 'rectangle'; rect: { xCssPx: number; yCssPx: number; widthCssPx: number; heightCssPx: number } }
    | { shape: 'lasso'; points: readonly { xCssPx: number; yCssPx: number }[] }
    | { shape: 'axis-range'; axisCssPx?: number; rangeCssPx?: { min: number; max: number } };
  defaultAction: TDefaultAction;
  modifiers: InputModifiers;
  phase: BrushPhase;
  range?: TRange;
  resolveSourceIndices?: () => Uint32Array | null;
  selectionKind?: 'append' | 'replace';
  shape: BrushShape;
  source: BrushInteractionSource;
  target: TTarget;
}
```

Use `defaultAction: 'none'` for host-owned observation flows such as draft
popovers.
Those events describe an observed gesture; they must not implicitly mutate plot
selection. Use `resolveSourceIndices` only when a host explicitly needs
materialized records for export or panel state.

## React Host Pattern

Use a host `div` ref, create the engine in an effect, subscribe to events, attach
bindings, push state back through `update`, and dispose on unmount.
For large datasets, mount the chart when the columns are ready and keep
typed arrays out of changing sidebar props. In development the React profiler
can enumerate every element while comparing props. Pass counts and formatted
labels to status panels, or render them directly from the parent.
The example below uses the root import. `createScatterPlot` is async: it picks
WebGPU or WebGL2 (`renderer: 'auto'`) and resolves once the plot is mounted.

```tsx
import { useEffect, useRef, useState } from 'react';
import {
  createDefaultScatterAxes,
  createDefaultScatterBindings,
  createScatterPlot,
  type FastScatterPlotSpec,
  type FastScatterViewport,
  type ScatterDisplayColumns,
  type ScatterOverlayDescriptor,
  type ScatterPlotInstance,
} from '@matthiaslettl/m-charts';

export function ScatterHost({
  columns,
  spec,
  viewport,
}: {
  columns: ScatterDisplayColumns;
  spec: FastScatterPlotSpec;
  viewport: FastScatterViewport;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<ScatterPlotInstance | null>(null);
  const [selectedSourceIndices, setSelectedSourceIndices] = useState(
    () => new Uint32Array(0),
  );
  const [overlays, setOverlays] = useState<readonly ScatterOverlayDescriptor[]>([]);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) {
      return;
    }
    const controller = new AbortController();
    let plot: ScatterPlotInstance | null = null;

    void createScatterPlot(host, {
      axisMode: 'xy',
      columns,
      mode: 'pan',
      renderer: 'auto',
      selectedSourceIndices,
      signal: controller.signal,
      spec,
      viewport,
    }).then((created) => {
      if (controller.signal.aborted) {
        created.dispose();
        return;
      }
      plot = created;
      created.use(createDefaultScatterBindings({
        easterEgg: { sequence: 'future' },
        inputElement: host.parentElement ?? host,
        suppressContextMenu: true,
      }));
      created.use(createDefaultScatterAxes()); // optional
      created.on('selectionchange', (event) => {
        setSelectedSourceIndices(event.sourceIndices);
      });
      created.on('viewportchange', (event) => {
        if (event.phase === 'commit') {
          // Store URL/history state in the app here, then feed it back by update.
        }
      });
      created.on('overlaychange', (event) => {
        setOverlays(event.overlays);
      });
      plotRef.current = created;
    }, (error: unknown) => {
      if (!controller.signal.aborted) console.error(error);
    });

    return () => {
      controller.abort();
      plotRef.current = null;
      plot?.dispose(); // also disposes attached bindings and listeners
    };
  }, []);

  useEffect(() => {
    plotRef.current?.update({ columns, selectedSourceIndices, spec, viewport });
  }, [columns, selectedSourceIndices, spec, viewport]);

  return (
    <div style={{ height: 720, minWidth: 0, position: 'relative' }}>
      <div ref={hostRef} style={{ height: '100%', position: 'relative' }} />
      <MyScatterOverlay descriptors={overlays} />
    </div>
  );
}
```

The host element must have stable nonzero dimensions. Engines use
`ResizeObserver`; call `plot.commands.resize()` only for layout changes the
observer cannot detect.
`MyScatterOverlay` stands for any host-owned overlay renderer that draws the
descriptors into SVG, DOM, or canvas. For axes, either attach the framework-free
`createDefaultScatterAxes()` binding or draw your own.
The example feeds `columns` and `spec` through `update` because those props are
controlled by the host. If a product treats data/spec changes as a new plot
identity instead, dispose and recreate the engine on those identity changes.
Abort the signal on unmount so a plot that finishes mounting after cleanup is
disposed. Check `plot.renderer` and `plot.fallbackReason` to see which renderer
was chosen. The Easter-egg binding works unchanged with either renderer.

## Default Interaction Summary

This is the reference checklist for reimplementing or replacing the reusable
default bindings in another app. These interactions are owned by
`createDefaultScatterBindings`, `createDefaultLineBindings`,
`createDefaultHistogramBindings`, and
`createDefaultParallelBindings`; renderers do not listen to DOM input directly.

Binding scope:

- Scatter and histogram listen on `inputElement` when supplied, otherwise on
  the plot host's parent element or host element. They also use window listeners
  to finish active drags after the pointer leaves the element and to track held
  `Shift`/`Space`.
- Parallel listens on `inputElement` when supplied, otherwise on the host. It
  can also listen on a separate `keyboardTarget`; use `ignoreKeyboardTarget`
  and `shortcutGate` to keep shortcuts out of text inputs, popovers, or inactive
  route panels.
- Touch, in every plot: one finger drag zooms, two fingers zoom and pan, a tap
  inspects, hold and drag selects, a double tap undoes. Handles of the
  navigator, reference lines and parallel brushes react at once.
- `gestures` assigns every mouse, keyboard and touch gesture to an action, to
  `'event'` (emits `gesture` only) or to `false`. The lists below are its
  defaults. Read [GESTURES.md](GESTURES.md) for names, actions and
  `pageScroll`.
- `Space` lasso mode in scatter/histogram is ignored for editable targets
  (`input`, `select`, `textarea`, or `contenteditable`). `Q`, `Escape`, and the
  parallel opacity keys are not ignored by the binding itself, so host apps that
  need focus policy should attach the binding to a scoped input surface or add a
  custom gate/wrapper.

Scatter:

- Left drag in a subplot without `Shift`: rectangle zoom. The default axis mode
  is direction-inferred, so horizontal boxes zoom X and vertical boxes zoom Y.
- `Alt` + `Shift` + left drag in a subplot: force combined X/Y rectangle zoom.
- Left drag in the X navigator: pan the shared X viewport window; dragging near
  a navigator edge resizes that window.
- Wheel with no `Alt`/`Shift`/`Ctrl`: request point-size adjustment, or heatmap
  bin-size adjustment in heatmap mode. The host persists the requested value.
- `Alt` + wheel zooms X, `Shift` + wheel zooms Y, and `Ctrl` + wheel zooms X/Y.
  Shift-wheel can use horizontal wheel delta when vertical delta is zero. Zoom
  deltas are accumulated once per animation frame; viewport events use
  `phase: 'preview'` during the burst and emit one `phase: 'commit'` after idle.
- Middle drag pans X/Y. Middle click with no meaningful movement emits
  `viewportundorequest` with source `pointer`.
- `Q` emits the same `viewportundorequest` with source `keyboard`.
- Right drag without `Shift`: rectangle selection.
- `Space` + right drag, or route state `mode: 'lasso'`: lasso selection.
- `Ctrl` with rectangle or lasso selection appends; otherwise selection
  replaces. Subtract selection is not part of the reusable API.
- A right-click without a real rectangle cancels without changing selection.
- Holding `Shift` while moving the pointer performs temporary point/aggregate
  inspection. Releasing `Shift`, blur, or moving without `Shift` clears the
  transient hover.
- `Shift` + right drag starts a measurement guide from the hovered point or
  aggregate and clears it on release/cancel.
- Point mode left double-click on a point: toggle source-index anchored vertical
  marker. Aggregate hits do not toggle markers. Markers survive pan, zoom,
  focused subplot changes, and X value/index changes; non-finite subplots are
  skipped.
- Configured X reference-line gestures are independent of point markers. The
  WebGPU demo uses `Alt`/`Option` + double-click to emit a create request,
  unmodified left drag near a draggable line to move it, and `Shift` + hover
  for details. Creation does not invent an application ID: the host accepts the
  request, optionally runs a naming/database flow, then supplies the line.
- A reference-line drag takes priority only when it starts inside its hit
  corridor. Rectangle zoom/selection gestures started elsewhere may cross the
  line without interruption. `Escape` does not remove application-owned lines.
- When `easterEgg` is configured on the binding, typing the sequence, default
  `future`, calls `playEasterEgg`. Repeated, prevented, modified, or editable
  target key events are ignored by that sequence handler.
- `Escape` clears committed selection and point markers.

Lines: as scatter, except that the plain wheel emits `linewidthadjustrequest` and
the inspection reports every line at the pointer.

Map: as scatter, except that zooming always keeps one scale, the plain wheel emits
`sizeadjustrequest`, `Ctrl` + drag turns and tilts, and `N` turns north to the top.
`preset: 'maps'` gives a drag that moves and a wheel that zooms.

Histogram:

- Left drag in a subplot without `Shift`: rectangle zoom. The default axis mode
  is direction-inferred, so horizontal boxes zoom X and vertical boxes zoom Y.
- `Alt` + `Shift` + left drag in a subplot: force combined X/Y rectangle zoom.
- Wheel with no axis modifier in raw continuous histogram mode: emit
  `binsizeadjustrequest` for the hovered subplot. The host persists/debounces
  the requested bin size and calls `plot.commands.setBinSizes(...)`.
- `Alt` + wheel zooms X, `Shift` + wheel zooms Y, and `Ctrl` + wheel zooms X/Y.
  Shift-wheel can use horizontal wheel delta when vertical delta is zero.
- Middle drag pans X/Y. Middle click with no meaningful movement emits
  `viewportundorequest` with source `pointer`.
- `Q` emits the same `viewportundorequest` with source `keyboard`.
- Right drag without `Shift`: rectangle bin selection.
- `Space` + right drag, or route state `mode: 'lasso'`: lasso bin selection.
- `Ctrl` with rectangle or lasso selection appends; otherwise selection
  replaces. Subtract selection is not part of the reusable API.
- A right-click without a real rectangle cancels without changing selection.
- Holding `Shift` while moving the pointer performs temporary bin inspection.
  Releasing `Shift`, blur, or moving without `Shift` clears the transient hover.
  Hover and measurement `canvasPoint` anchors use the center of the bar clipped
  to its subplot, so zooming/panning cannot move an anchor into another subplot.
- `Shift` + right drag starts a measurement guide from the hovered bin and
  clears it on release/cancel.
- `Escape` clears committed selection and committed-selection overlays.

Parallel coordinates:

- Right drag on an axis: create or replace a brush interval on that axis.
- `Ctrl` + right drag: append another interval on that axis.
- Drag an existing brush band with right button: move it.
- Drag brush min/max handles with right button: resize it.
- Right double-click an existing brush: remove it.
- Pointer brush previews update the brush overlay without recalculating line
  membership; selection is evaluated when the pointer is released and the
  brush commits. This keeps WebGPU density rendering aligned with the WebGL2
  interaction timing.
- WebGPU brush commits reuse existing background density and run a dedicated
  selected-bin/membership pass. Exact public source indices validate the
  compact GPU candidate mask against raw values instead of rescanning every
  record. Selected-only bins render without the original series color beneath
  the stronger committed-selection overlay. While selection is active,
  remaining density retains 62% opacity with mild desaturation, exact-color
  representatives retain 42%, and selected paths draw as clean bright-yellow
  lines above every unselected line, without an outline, as in WebGL2.
- Holding `Shift` while moving the pointer inspects the nearest source line
  in WebGL2. WebGPU highlights all records within 3 CSS pixels and dims the
  background without redrawing it. Use `inspection.sourceIndices` for the group;
  single-record fields identify its nearest member. Inspection clears on
  `Shift` release or pointer leave unless
  `inspection.explicitHoverModeActive()` says hover mode is active.
- `Escape` clears active brushes only when brushes exist; repeated Escape is
  ignored.
- `,` or `-`: request line opacity decrease. `.` or `+`: request increase.
  `0`: request reset.
- Parallel shortcut handling ignores events that are already prevented, gated
  off, rejected by `ignoreKeyboardTarget`, or modified with `Alt`, `Ctrl`, or
  `Meta`.
- Parallel brushing and brush removal require `brushHitTest` in
  `createDefaultParallelBindings`. `createParallelDomBrushHitTest()` works with
  the DOM of `createDefaultParallelAxes()`; custom hosts can inject their own
  SVG/canvas hit test. Without a hit test, inspection and keyboard shortcuts still work.

Selection kinds are currently `replace` and `append`. Subtract selection is not
part of the reusable API.

## Example Route Parity Checklist

Default bindings only translate normalized input into commands and events. To
make another app behave like the demo routes, wire the route-owned
pieces around the engine:

- Attach default bindings with a scoped `inputElement` and context-menu
  suppression where right-drag selection is used.
- Subscribe to `overlaychange` and render descriptors in a host overlay layer;
  do not scrape overlay DOM to recover interaction state.
- Subscribe to `selectionchange`, store compact selected source indices or bin
  descriptors, and materialize IDs/rows/export text lazily outside pointer
  handlers.
- Subscribe to `hoverchange`/`measurementchange` for scatter and histogram, and
  `inspectionchange` for parallel. Render host-owned panels/labels from event
  payloads plus the original buffers/metadata.
- Subscribe to adjustment request events and persist the result in host state:
  scatter `pointsizeadjustrequest`/`heatmapbinsizeadjustrequest`, histogram
  `binsizeadjustrequest`, and parallel `lineopacityadjustrequest`.
- Subscribe to `viewportundorequest` for scatter and histogram if the product
  wants the demo app's middle-click/`Q` URL or viewport undo behavior.
- Keep mode, axis mode, focused subplot, viewport, bin sizes, line opacity,
  color/style buffers, selected indices, hover/inspection, measurement, and
  overlays as host state when those features are product-visible; reconcile
  controlled changes back with `plot.update(...)`.
- For parallel, render or otherwise own the axis guides/brush handles and pass
  a matching `brushHitTest`; without it, pointer brushing and brush-handle
  removal cannot work even though inspection and keyboard shortcuts still can.

## Breaking Out Of Defaults

Change single gestures first. This works the same in all three plots:

```ts
plot.use(createDefaultScatterBindings({
  gestures: { drag: 'pan', wheel: { action: 'zoom' }, click: 'event', 'key:q': false },
  pageScroll: true, // vertical swipes scroll the page
}));
plot.on('gesture', ({ gesture, phase, plotId, point, modifiers }) => {
  // Only gestures mapped to 'event'. The application decides what they do.
});
```

You can skip default bindings entirely and call commands from your own input
system:

```ts
plot.commands.selectRectangle({
  bounds: { x: { min: 0, max: 10 }, y: { min: 5, max: 20 }, yKey: 'temperature' },
  kind: 'replace',
  plotId: 'temperature',
});

plot.commands.requestViewportUndo('keyboard');
plot.commands.clearSelection();
plot.update({ mode: 'lasso' });
```

You can also supplement defaults with custom bindings:

```ts
import type { ScatterBinding, ScatterPlotInstance } from '@matthiaslettl/m-charts';

export function createKeyboardBinding(): ScatterBinding {
  return (plot: ScatterPlotInstance) => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        plot.update({ viewport: createFullDatasetViewport() });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  };
}

plot.use(createDefaultScatterBindings());
plot.use(createKeyboardBinding());
```

Scatter and histogram defaults accept `rectangleBrushGestures`; parallel accepts
`axisBrushGestures`. These map specific gestures to observation-only
`defaultAction: 'none'` events, which is the extension point for product-owned
draft flows. Observation brushes must not implicitly move
records into selection state.

Gesture override modifier matching is exact. Omitted modifier keys are treated
as `false`, so `{ modifiers: { ctrlKey: true } }` matches Ctrl-only and not
Ctrl+Shift, Ctrl+Alt, or Meta-modified drags. Add separate override entries for
every supported modifier combination.

An override wins over the default of the same input: `button: 2` brushes with
the right button instead of its default action, and with `{ shiftKey: true }`
instead of measuring.

For scatter and histogram rectangle gestures, `axisMode: 'auto'` or an omitted
`axisMode` keeps the default direction-inferred rectangle projection. Internally
that starts from `xy` and then projects thin horizontal drags to X-only and thin
vertical drags to Y-only. Set an explicit axis mode when the host policy needs a
stable shape:

- `axisMode: 'x'`: full-height X/value band.
- `axisMode: 'y'`: full-width Y/count band.
- `axisMode: 'xy'`: fixed drawn X/Y rectangle with both axes preserved.

Observation gestures are host policy. When a host configures a gesture with
`defaultAction: 'none'`, listen for `brushcommit`, read the brush payload, and
decide in host code whether to open a draft UI, update data, or ignore it.
Observation brushes should not implicitly mutate selection state.

## Event Payload Handoff

Use brush events for interaction observation and draft UI. Use
`selectionchange.filters` for durable backend/query filter rules after a
selection action commits. Do not infer query predicates by scraping overlay DOM
or by reverse-engineering selected IDs.

Common brush payload fields:

```ts
{
  phase: 'start' | 'preview' | 'commit' | 'cancel',
  shape: 'rectangle' | 'lasso' | 'axis-range',
  defaultAction: 'zoom' | 'select' | 'none',
  modifiers: { altKey: boolean, ctrlKey: boolean, metaKey: boolean, shiftKey: boolean },
  source: 'pointer' | 'keyboard' | 'command' | 'route' | 'test-hook',
  target: object,
  range?: object,
  cssGeometry?: object,
  resolveSourceIndices?: () => Uint32Array | null,
}
```

Scatter brush targets include `plotId`, `yKey`, `parameterKey`, `xParameterKey?`,
and the configured rectangle `axisMode`. Scatter brush ranges may include `x`,
`y`, and projected `parameter`; `parameter` is the X range for `axisMode: 'x'`
and the active Y range for `axisMode: 'y'` or `'xy'`.

Histogram brush targets include `subplotId` and `parameterKey`. Histogram brush
ranges may include rendered `x`, count-axis `y`, value-axis `value`, and
`bins` for intersected bin descriptors. Observation brushes with
`defaultAction: 'none'` are the host-owned handoff when the app needs
bin-aligned ranges.

Parallel brush events use `shape: 'axis-range'` and include `activeBrushes`,
`brushIntervals`, `reason`, `target.parameterKey`, `target.axisRangeIndex`, and
`range.intervals`. The primary interval is also exposed as `range.value` when
available.

Selection filter payloads are the query-builder handoff:

```ts
type Range = { max: number, min: number };
type Source = { datasetKey?: string, tableKey?: string, fieldKey?: string };

// Scatter selectionchange.filters[]
{
  shape: 'rectangle' | 'lasso',
  plotId: string,
  yKey: string,
  parameterKey: string,
  ranges: { x: Range, y: Range, parameter: Range },
  dimensions: [
    { axis: 'x', parameterKey: string, range: Range, valueType: string, source?: Source, values?: readonly unknown[] },
    { axis: 'y', parameterKey: string, range: Range, valueType: string, source?: Source, values?: readonly unknown[] },
  ],
  points?: readonly { x: number, y: number }[],
  source?: Source,
}

// Histogram selectionchange.filters[]
{
  shape: 'rectangle' | 'lasso' | 'programmatic',
  subplotId: string,
  parameterKey: string,
  ranges: { value: Range, x: Range, y?: Range },
  binDescriptors: readonly HistogramBinDescriptor[],
  dimensions: [
    { axis: 'value', parameterKey: string, range: Range, valueType: string, source?: Source, values?: readonly unknown[] },
  ],
  points?: readonly { x: number, y: number }[],
  source?: Source,
}

// Parallel selectionchange.filters[]
{
  axisRangeIndex: number,
  parameterKey: string,
  range: Range,
  valueType: string,
  values?: readonly { encoded: number, label: string, value: boolean | number | string }[],
  source?: Source,
}
```

Categorical and boolean filters expand encoded ranges into `values` so hosts can
build semantic include/exclude rules. Lasso filters also carry polygon points
plus bounding ranges so products can choose exact polygon semantics or cheaper
range predicates.

## Provenance Setup And Lookup

Optional provenance has the same shape across plot families:

```ts
type Source = { datasetKey?: string; tableKey?: string; fieldKey?: string };
```

Configure it on the plotted parameter metadata, not in route sidebars:

```ts
// Scatter through schema encoding:
const schemaColumn = {
  key: 'latency',
  axisType: 'numeric',
  source: { datasetKey: 'run-42', tableKey: 'requests', fieldKey: 'latency_ms' },
};

// Scatter without schema encoding:
const columnsWithProvenance = {
  ...columns,
  axisByColumn: {
    ...columns.axisByColumn,
    latency: {
      columnKey: 'latency',
      domain: { min: 0, max: 500 },
      kind: 'numeric',
      parameterName: 'latency',
      source: { datasetKey: 'run-42', tableKey: 'requests', fieldKey: 'latency_ms' },
      title: 'Latency',
      unit: 'ms',
    },
  },
};

// Histogram:
const parameter = {
  key: 'latency',
  kind: 'numeric',
  label: 'Latency',
  source: { datasetKey: 'run-42', tableKey: 'requests', fieldKey: 'latency_ms' },
};

// Parallel:
const axis = {
  key: 'latency',
  kind: 'numeric',
  label: 'Latency',
  source: { datasetKey: 'run-42', tableKey: 'requests', fieldKey: 'latency_ms' },
};
```

Retrieval rules:

- Subplot-to-parameter mapping is configured by `spec.plots[].id`/`yKey` for
  scatter, `spec.subplots[].id`/`parameterKey` for histogram, and axis `key` for
  parallel.
- Selection filters echo configured provenance on `filter.source` and on each
  `filter.dimensions[].source` where applicable.
- Scatter brush events carry `target.plotId`, `target.yKey`, and
  `target.parameterKey`; map those keys back to `spec.plots` and
  `columns.axisByColumn` when host UI needs source-aware labels or backend field
  keys.
- Histogram brush events carry `target.subplotId` and `target.parameterKey`;
  map `subplotId` through `spec.subplots[]` and then read the matching
  `spec.parameters[].source`.
- Parallel brush events carry `target.parameterKey`; map that key back to
  `buffers.axisMetadataByAxis` or the original axis spec for provenance.
- Scatter hover and measurement events identify the active source record and
  plotted field through `point.plotId`, `point.yKey`, `point.record?`, and the
  display fields derived from `columns.axisByColumn`. Use that metadata for
  custom hover UI instead of guessing from subplot labels.
- Histogram hover and measurement refs include `bin.source` when known, either
  from `HistogramParameterSpec.source` or from a single known bin table.
- Parallel inspection/hover identifies records; use the hovered axis or
  inspection context plus axis metadata for source-aware labels.

## Scatter Reference

Entry point (root import; `createScatterPlot` is async and picks the renderer):

```ts
import {
  calculateScatterDomain,
  createDefaultScatterAxes,
  createDefaultScatterBindings,
  createDefaultScatterViewport,
  createScatterBuffers,
  createScatterPlot,
  encodeScatterSchemaRows,
  FAST_SCATTER_SHAPE_CODES,
  type ScatterPlotInstance,
} from '@matthiaslettl/m-charts';
```

Fixed-renderer paths: `@matthiaslettl/m-charts/m-scatter` (WebGL2, synchronous
`createScatterPlot`) and `@matthiaslettl/m-charts/m-scatter-webgpu`
(`FastScatterWebgpuPlotOptions`, `FastScatterWebgpuPlotInstance`).
The WebGPU entry point is an export/type superset of the WebGL2 scatter entry
point. Both use the shared contracts below; WebGPU adds asynchronous startup and
diagnostics rather than a separate interaction API.

For resident filtering, transformations, and styling, create a view with
`createFastScatterClientDataView({ columns, fields, datasetKey,
datasetVersion })` and pass `clientView: { view }` at plot creation. Pipeline
order is source filters, ordered transformations, transformed filters, then styles.
Filter `stage` defaults to `source`; `transformed` filters do not feed back into
difference neighbors. `calculate` supports typed field/literal arithmetic, unary
math, text, coalesce, and case expressions. `compare` supports field/expression
comparisons; contains/startsWith/endsWith support optional case-insensitive text.
`getFilters/getTransformations/getStyles/getState/exportState` inspect it;
`add/update/remove/reorder` methods and `replaceState` mutate it; and
`change/filterchange/transformationchange/stylechange` callbacks let the host
persist or synchronize the versioned JSON state. Snapshots contain only
configuration, never the dataset. Arbitrary application metadata such as saved
selection membership must be joined into a declared boolean/categorical column
by source-row order; no business fields are hardcoded.
Source columns are immutable while the view is attached; recreate the plot and
view together for a new dataset. Imported snapshots reject unknown operators,
channels, invalid typed operands, and mismatched dataset identity without
publishing a partial state.

Configuration getters return frozen snapshots; `exportState()` returns a detached,
editable copy. Supply `onListenerError(error, event)` at view creation to handle
subscriber failures (default: console.error). Errors never stop other subscribers
or roll back committed state; reentrant notifications preserve revision order.
The synchronous evaluator caches unchanged stages. Style-only edits reuse
visibility masks and transformed coordinate arrays; GPU updates reuse those
buffers and coalesce rapid revisions. Use one `replaceState` to batch related
edits, or configure `asyncEvaluator: createClientDataViewWorkerEvaluator(worker)`
and await `batchAsync(() => { /* ordinary setters */ })` / `replaceStateAsync`.
Bundle the `@matthiaslettl/m-charts/client-data-view/worker` entry as a dedicated module worker.
It clones source data once, preserves unchanged result references, bounds requests
to one running plus latest queued, and discards stale results. Worker methods
return false if superseded; failures preserve committed state. Dispose charts,
then the view. Dataset decoding/fingerprinting and chart projection still have
main-thread costs; the optional worker uses additional memory.
Unsorted X and invalid coordinates retain stable source IDs. Source hover indexes
are bypassed while coordinates are transformed and restored on reset.

The filter contract is a typed JSON AST (`and/or/not`, comparisons, `between`,
`in/notIn`, null/valid checks, and `pointInPolygon`). Hosts own translations
from Elasticsearch, SQL, or application schemas and must keep unsupported
clauses server-side rather than dropping them. Scatter selection stays
ephemeral; a host may translate one or many rectangle/lasso regions into an
inside OR predicate or its outside negation when coordinates are original.
After transforms, filter stable source-row IDs from `sourceIndices` instead;
the demo uses a declared numeric row field with `in/notIn` and adds a new filter
per action. Its selection popup, Alt+I/Alt+O actions, configurable linear and
grouped difference controls, and independent style channels demonstrate this
flow. The style preset includes all five glyphs and gradient/category colors.
Existing embedded styles are the
base by default, `sourceStyleMode: 'ignore'` opts out, and style-free datasets
are valid. Paged packed styles remain an immutable GPU base and client rules
compose per channel without expanded CPU source copies. Client-view diagnostics
report `styleSource` as `source`, `client-composed`, or `client-only`.
`revision` is requested state; `appliedRevision` identifies the installed GPU
projection. Wait for `pending === false` and `cacheReady === true` before
inspecting a newly requested frame (then allow browser presentation). Hashed
category color depends only on the category value. See
[CLIENT_DATA_VIEW.md](CLIENT_DATA_VIEW.md) for exact types, examples, ordering, packed-style
composition, performance, diagnostics, and demo behavior.

Core capabilities:

- Multiple stacked XY subplots sharing one X column.
- Numeric, categorical, boolean, and nanosecond datetime axis metadata.
- Point, bubble, and heatmap visualization modes.
- Per-record color, opacity, size, rotation, and shape in point mode.
- Shape codes from `FAST_SCATTER_SHAPE_CODES`: circle, rectangle/square,
  triangle, pin, and arrow.
- Selection by rectangle or lasso with source indices and query-ready filters.
- Optional WebGPU scatter `clientView` with typed JSON filter predicates,
  filter-before-transform affine/difference calculations, computed color,
  opacity, rotation, shape, and size, and versioned state/callback APIs.
- Hover, measurement, point markers, navigator, focused subplot, out-of-range
  markers, point-size adjustment requests, heatmap bin-size requests, metrics,
  render-state events, and WebGL2 context or WebGPU device lifecycle events.

All WebGL2 engines emit `contextlost`, then `contextrestored` when the browser
gives the context back. Safari does not restore a context it dropped because the
page used more than 16. It counts contexts of disposed plots until garbage
collection. Create the plot again when `contextrestored` does not follow within
about a second. Parallel plots report only their main canvas. Listen for the
DOM event `webglcontextlost` on the host with `capture: true` to notice both.

Minimal data shape:

```ts
const columns: ScatterDisplayColumns = {
  ids: ['row-0', 'row-1'],
  x: new Float32Array([0, 1]),
  xKey: 'time',
  y: {
    temperature: new Float32Array([18.5, 19.2]),
    pressure: new Float32Array([1002, 1005]),
  },
  color: new Uint8Array([
    37, 99, 235, 255,
    220, 38, 38, 255,
  ]),
  colorFormat: 'rgba8',
  opacity: new Float32Array([1, 0.75]),
  size: new Float32Array([4, 6]),
  rotation: new Float32Array([0, Math.PI / 4]),
  shape: new Uint8Array([0, 2]),
  sourceIndex: new Uint32Array([0, 1]),
};

const spec = {
  xLabel: 'Time',
  plots: [
    { id: 'temperature', label: 'Temperature', yKey: 'temperature' },
    { id: 'pressure', label: 'Pressure', yKey: 'pressure' },
  ],
};

const viewport = {
  x: { min: 0, max: 1 },
  yByPlot: {
    temperature: { min: 15, max: 25 },
    pressure: { min: 990, max: 1010 },
  },
};
```

Full reusable scatter input contract:

```ts
type FastScatterTypedNumericArray =
  Float32Array | Float64Array | Uint8Array | Uint16Array | Uint32Array;
type FastScatterColorArray = Uint8Array | Uint32Array;
type FastScatterVisualizationMode = 'points' | 'bubble' | 'heatmap';
type FastScatterInteractionMode = 'zoom' | 'pan' | 'select' | 'lasso' | 'hover' | 'measure';
type FastScatterAxisMode = 'x' | 'y' | 'xy';
type FastScatterShapeCode = 0 | 1 | 2 | 3 | 4;

interface FastScatterRange {
  min: number;
  max: number;
}

interface FastScatterViewport {
  x: FastScatterRange;
  yByPlot: Readonly<Record<string, FastScatterRange>>;
}

interface FastScatterPointColumns {
  ids: readonly string[];
  x: FastScatterTypedNumericArray;
  xKey?: string;
  xOrder?: Uint32Array;
  y: Readonly<Record<string, FastScatterTypedNumericArray>>;
  color?: FastScatterColorArray;
  colorFormat?: 'rgba8' | 'rgba32';
  opacity?: Float32Array;
  size?: Float32Array;
  rotation?: Float32Array;
  rotationDegrees?: Float32Array;
  rotationRadians?: Float32Array;
  shape?: Uint8Array;
  recordIdentityBySourceIndex?: readonly FastScatterRecordIdentity[];
  sourceIndex?: Uint32Array;
  tableBySourceIndex?: readonly string[];
}

interface FastScatterRecordIdentity {
  datasetKey?: string;
  id: string;
  sourceIndex: number;
  table: string;
  tableKey?: string;
}

interface FastScatterPlotSpec {
  xLabel: string;
  plots: readonly { id: string; label: string; yKey: string }[];
}
```

`ids.length`, `x.length`, every `y[key].length`, and all optional style arrays
must describe the same source-order record set. `sourceIndex` maps display rows
back to host data; omit it only when source order and display order are
identical. `xOrder` is an optional sorted order helper. Keep records sorted by
nondecreasing X where possible because hover, selection, and aggregation paths
can take advantage of sorted data.

Important `createScatterPlot` options:

- Required: `columns`, `spec`, `viewport`, `mode`, `axisMode`.
- Interaction/config: `mode: 'zoom' | 'pan' | 'select' | 'lasso' | 'hover' |
  'measure'`, `axisMode: 'x' | 'y' | 'xy'`, `focusedPlotId` (`null` or
  `undefined` in `update()` clears the focus).
- Rendering: `visualizationMode: 'points' | 'bubble' | 'heatmap'`,
  `renderingMode`, `opacityScale`, `pointSizeScale`, `heatmapBinSizePx`,
  `heatmapPalette`, `theme`, `aggregation`.
- State: `selectedSourceIndices`, `hoverSourceIndex`.
- Lifecycle/classes: `canvasClassName`, `canvasLabel`, `hostClassName`,
  `overlayClassName`, `navigatorCssPx` (height reserved below the plots,
  default 36; both renderers use it), `preserveDrawingBuffer`,
  `rendererFactory`, `forceWebglUnavailable`.
- Callbacks: `onViewportChange`, `onSelectionChange`, `onHoverChange`,
  `onMeasurementChange`, `onMetrics`.

Those are the shared/WebGL2 options. The WebGPU factory accepts the same object,
ignores WebGL2-only creation fields, and adds:

```ts
interface FastScatterWebgpuPlotOptions extends FastScatterPlotOptions {
  aggregationBackend?: 'auto' | 'rust-wasm' | 'typescript';
  indexedStyle?: boolean;
  packedStyles?: FastScatterWebgpuPackedStyles;
  requestTimestampQuery?: boolean;
}

interface FastScatterWebgpuPlotInstance extends FastScatterPlotInstance {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  getWebgpuDiagnostics(): FastScatterWebgpuDiagnostics;
}
```

All four options are creation-only and excluded from the WebGPU
instance's `update` type. `interactive` resolves after the first displayed
frame; `ready` resolves after the first complete settled frame. Both reject on
WebGPU startup failure. `getWebgpuDiagnostics()` reports readiness, active and
requested aggregation backends, device/timestamp support, resident/cache
memory, LOD exactness/coverage, and submitted/coalesced work.

Full option and callback shape:

```ts
interface FastScatterPlotOptions {
  columns: FastScatterPointColumns;
  focusedPlotId?: string | null;
  spec: FastScatterPlotSpec;
  viewport: FastScatterViewport;
  clientView?: FastScatterClientViewBinding;
  dataDomain?: FastScatterDataDomain;
  mode: FastScatterInteractionMode;
  axisMode: FastScatterAxisMode;
  renderingMode?: FastScatterRenderingMode;
  overviewMode?: 'density' | 'points';
  opacityScale?: number;
  pointSizeScale?: number;
  theme?: FastScatterTheme;
  visualizationMode?: 'points' | 'bubble' | 'heatmap';
  heatmapBinSizePx?: number;
  heatmapPalette?: 'mono' | 'viridis' | 'magma' | 'turbo';
  aggregation?: FastScatterAggregationSet | null;
  selectedSourceIndices?: Uint32Array;
  hoverSourceIndex?: number | null;
  referenceLines?: readonly FastScatterReferenceLine[];
  onViewportChange?: (
    viewport: FastScatterViewport,
    reason: FastScatterViewportChangeReason,
    phase: 'preview' | 'commit',
  ) => void;
  onSelectionChange?: (selection: FastScatterSelectionEvent) => void;
  onHoverChange?: (hover: FastScatterHoverEvent | null) => void;
  onMeasurementChange?: (measurement: FastScatterMeasurementEvent | null) => void;
  onReferenceLineChange?: (event: FastScatterReferenceLineChangeEvent) => void;
  onReferenceLineCreateRequest?: (event: FastScatterReferenceLineCreateRequestEvent) => void;
  onReferenceLineHoverChange?: (event: FastScatterReferenceLineHoverEvent | null) => void;
  onMetrics?: (metrics: FastScatterMetricsEvent) => void;
  canvasClassName?: string;
  canvasLabel?: string;
  forceWebglUnavailable?: boolean;
  hostClassName?: string;
  navigatorCssPx?: number;
  overlayClassName?: string;
  preserveDrawingBuffer?: boolean;
  rendererFactory?: FastScatterRendererFactory;
}
```

Reference-line semantic shape:

```ts
interface FastScatterReferenceLine {
  axis: 'x';
  draggable?: boolean;
  id: string;
  label?: string;
  plotIds?: readonly string[];
  style?: {
    color?: string;
    dash?: readonly number[];
    opacity?: number;
    widthCssPx?: number;
  };
  value: number;
}
```

`value` is a finite value in the same encoded coordinate space as `columns.x`
and `viewport.x`. For `datetime-ns`, this is the schema encoder's millisecond
offset from `datetimeOriginNs`, not an ambiguous raw epoch number. Numeric,
categorical, and boolean axes retain their existing encoded coordinates. Use
`formatFastScatterAxisValue` for display. `setReferenceLineValue` is the hot
path for video playheads and other frequent programmatic updates; unless
`emit: true` is requested it changes only overlay state and emits no user
change callback.

For database-backed references that can appear on more than one X column,
persist a canonical typed value and an application semantic-dimension ID. At
render time, project compatible records into the active encoded coordinate
space and omit incompatible records without deleting them. A canonical
`datetime-ns` instant must be re-encoded using the active axis's
`datetimeOriginNs` and `encodedScaleMs`; a stored encoded offset is not an
absolute timestamp. Do not assume either a matching physical column name or a
shared timestamp kind alone proves semantic compatibility.

Style ranges:

- Opacity values are `0..1`.
- Size values are `0..24`.
- Rotation values can be supplied as degrees or radians.
- Color can be `rgba8` (`Uint8Array`, 4 bytes per point) or `rgba32`
  (`Uint32Array`).
- Bubble mode intentionally ignores per-record point styling and uses
  `theme.bubbleColor` as a uniform fill.
- Marks of selected points are larger than the points. With many selected rows,
  `theme.selectedPointGrowth` below its default `1` keeps the shape of the data
  visible; `0` gives them the size of the points.

Scatter symbol and point styling config:

```ts
import { FAST_SCATTER_SHAPE_CODES, createScatterBuffers } from '@matthiaslettl/m-charts';

FAST_SCATTER_SHAPE_CODES;
// { circle: 0, rectangle: 1, triangle: 2, pin: 3, arrow: 4 }

const columns = createScatterBuffers(records, {
  yAccessors: {
    temperature: (record) => record.temperature,
    pressure: (record) => record.pressure,
  },
  styleLimits: {
    opacity: { min: 0, max: 1 },
    rotationDegrees: { min: 0, max: 360 },
    size: { min: 0, max: 24 },
  },
});
```

`createScatterBuffers(...)` accepts source records with `id`, `x`, optional
`color` as a hex string, optional `opacity`, optional `size`, optional
`rotation` in degrees, and optional `shape` as either a shape name or numeric
code. It returns typed columns ready for the engine, including `color:
Uint8Array`, `colorFormat: 'rgba8'`, `opacity`, `size`, `rotationDegrees`,
`rotationRadians`, `rotation` as the radians alias, `shape`, `sourceIndex`, and
build metrics.

When building columns yourself:

```ts
const pointCount = columns.x.length;
columns.shape = new Uint8Array([
  FAST_SCATTER_SHAPE_CODES.circle,
  FAST_SCATTER_SHAPE_CODES.rectangle,
  FAST_SCATTER_SHAPE_CODES.triangle,
  FAST_SCATTER_SHAPE_CODES.pin,
  FAST_SCATTER_SHAPE_CODES.arrow,
]);
columns.size = new Float32Array(pointCount); // CSS px before pointSizeScale.
columns.rotationDegrees = new Float32Array(pointCount); // host-readable.
columns.rotationRadians = new Float32Array(pointCount); // renderer-readable.
columns.rotation = columns.rotationRadians;
columns.opacity = new Float32Array(pointCount); // 0..1.
```

If `shape` is omitted, all points render as circles. If `size` is omitted, the
renderer uses `4` CSS px. If `rotation` is omitted, glyphs use `0` degrees. Pin
and triangle markers have a visual center different from their bounding-box
center; the engine accounts for that when drawing point-mode marker guides.
Point styling applies only to `visualizationMode: 'points'`. In bubble and
heatmap modes, pass aggregation data and use theme/palette options instead.

Scatter bubble and heatmap aggregation config:

```ts
import {
  buildFastScatterAggregation,
  buildFastScatterBubbleAggregation,
  buildFastScatterHeatmapAggregation,
} from '@matthiaslettl/m-charts';

const subplots = spec.plots.map((plot) => ({
  plotHeightPx: 220,
  plotId: plot.id,
  plotWidthPx: 960,
  yKey: plot.yKey,
  yRange: viewport.yByPlot[plot.id],
}));

const bubbleAggregation = buildFastScatterBubbleAggregation(columns, {
  mode: 'bubble',
  xRange: viewport.x,
  subplots,
  selectedSourceIndices,
  hoverSourceIndex,
});

const heatmapAggregation = buildFastScatterHeatmapAggregation(columns, {
  mode: 'heatmap',
  heatBinPx: 18,
  xRange: viewport.x,
  subplots,
  selectedSourceIndices,
  hoverSourceIndex,
});

plot.update({
  aggregation: heatmapAggregation,
  heatmapBinSizePx: 18,
  heatmapPalette: 'viridis',
  visualizationMode: 'heatmap',
});
```

Aggregation request and result shape:

```ts
interface FastScatterAggregationSubplotRequest {
  plotHeightPx: number;
  plotId: string;
  plotWidthPx: number;
  yKey: string;
  yRange: FastScatterRange;
}

type FastScatterAggregationRequest =
  | {
      mode: 'bubble';
      hoverSourceIndex?: number | null;
      selectedSourceIndices?: Uint32Array;
      subplots: readonly FastScatterAggregationSubplotRequest[];
      xRange: FastScatterRange;
    }
  | {
      mode: 'heatmap';
      heatBinPx: number;
      hoverSourceIndex?: number | null;
      selectedSourceIndices?: Uint32Array;
      subplots: readonly FastScatterAggregationSubplotRequest[];
      xRange: FastScatterRange;
    };

type FastScatterAggregationSet =
  | {
      kind: 'bubble';
      metrics: { aggregateBuildMs: number; resultBytes: number };
      pointCount: number;
      subplots: readonly FastScatterBubbleSubplotAggregation[];
      totalAggregateCount: number;
    }
  | {
      kind: 'heatmap';
      metrics: { aggregateBuildMs: number; resultBytes: number };
      pointCount: number;
      subplots: readonly FastScatterHeatmapSubplotAggregation[];
      totalCellCount: number;
      totalPopulatedCellCount: number;
    };
```

Bubble aggregation keeps one aggregate per occupied pixel-space bucket and
stores `centerX`, `centerY`, `counts`, representative color, selected/hover
flags, and membership offsets/counts per subplot. Heatmap aggregation stores a
regular cell grid with `xBinCount`, `yBinCount`, axis ranges, populated-cell
counts, selected/hover flags, and membership offsets/counts. Use
`materializeFastScatterBubbleSourceIndices(...)` or
`materializeFastScatterHeatmapCellSourceIndices(...)` only when the host needs
records for a panel/export. Rebuild aggregation when viewport, subplot pixel
size, selected indices, hover source, heat bin size, or plotted columns change.

Important commands:

- Lifecycle/snapshots: `render`, `resize`, `getCanvas`, `getHostElement`,
  `getOverlayElement`, `getRenderSnapshot`, `getStateSnapshot`.
- Geometry: `getPlotRectAtPoint`, `getPlotXKey`, `getPlotYKey`,
  `getNavigatorRect`, `getNavigatorWindowPixels`.
- Viewport: `setViewport`, `zoomAtPointer`, `zoomToRectangle`, `panFromDrag`,
  `dragNavigator`, `requestViewportUndo`.
- Selection: `selectRectangle`, `selectLasso`, `clearSelection`, and the
  non-blocking `selectRectangleAsync` and `selectLassoAsync`.
- Hover/measurement/markers: `hoverAtPoint`, `clearHover`,
  `setHoverSourceIndex`, `setMeasurement`, `togglePointMarker`,
  `clearPointMarkers`.
- Reference lines: `getReferenceLines`, `setReferenceLines`,
  `setReferenceLineValue`, `getReferenceLineAtPoint`,
  `requestReferenceLineCreate`, and `setReferenceLineHover`.
- Overlays/cursor: `setOverlays`, `clearOverlays`, `getOverlays`,
  `setCursorState`, `setActivePlot`.
- Adjustment requests: `requestPointSizeAdjust`,
  `requestHeatmapBinSizeAdjust`.
- Aggregation: `getAggregation`.
- Easter egg: `playEasterEgg`.

Scatter command signatures:

```ts
interface FastScatterPlotCommands {
  clearHover(reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  clearPointMarkers(): void;
  clearSelection(kind?: 'replace' | 'append'): FastScatterSelectionEvent | null;
  clearOverlays(kind?: FastScatterOverlayKind): void;
  getAggregation(): FastScatterAggregationSet | null;
  getCanvas(): HTMLCanvasElement;
  getHostElement(): HTMLElement;
  getLayout(): FastScatterLayoutSnapshot;
  getOverlayElement(): HTMLDivElement;
  getOverlays(): readonly FastScatterOverlayDescriptor[];
  getReferenceLineAtPoint(request: {
    draggableOnly?: boolean;
    hitToleranceCssPx?: number;
    pointerCssX: number;
    pointerCssY: number;
  }): FastScatterReferenceLineHit | null;
  getReferenceLines(): readonly FastScatterReferenceLine[];
  getPlotRectAtPoint(pointerCssX: number, pointerCssY: number): FastScatterPlotRect | null;
  getPlotXKey(): string | null;
  getPlotYKey(plotId: string): string | null;
  getNavigatorRect(): FastScatterPlotRect | null;
  getNavigatorWindowPixels(widthCssPx: number): { leftCssPx: number; widthCssPx: number };
  getRenderSnapshot(): FastScatterRenderSnapshot;
  getStateSnapshot(): FastScatterStateSnapshot;
  emitBrushEvent(event: FastScatterBrushEvent): void;
  emitGesture(event: PlotGestureEvent): void;
  playEasterEgg(options?: FastScatterEasterEggPlaybackOptions): boolean;
  render(): void;
  requestHeatmapBinSizeAdjust(request: {
    delta: number;
    heatmapBinSizePx?: number;
    palette?: FastScatterHeatmapPalette;
    source?: 'command' | 'keyboard' | 'wheel';
  }): void;
  requestPointSizeAdjust(request: {
    delta: number;
    mode?: FastScatterVisualizationMode;
    pointSizeScale?: number;
    source?: 'command' | 'keyboard' | 'wheel';
  }): void;
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  requestReferenceLineCreate(request: {
    pointerCssX: number;
    pointerCssY: number;
    source?: 'pointer' | 'programmatic';
  }): FastScatterReferenceLineCreateRequestEvent | null;
  resize(): void;
  setActivePlot(plotId: string | null, reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  setCursorState(cursor: FastScatterCursorState, reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  setHoverSourceIndex(sourceIndex: number | null): void;
  setOverlays(overlays: readonly FastScatterOverlayDescriptor[], reason?: 'replace' | 'set'): void;
  setReferenceLines(lines: readonly FastScatterReferenceLine[]): void;
  setReferenceLineHover(request: {
    detailsVisible?: boolean;
    hit: FastScatterReferenceLineHit;
    pointerCssX: number;
    pointerCssY: number;
  } | null): FastScatterReferenceLineHoverEvent | null;
  setReferenceLineValue(request: {
    emit?: boolean;
    id: string;
    phase?: 'start' | 'preview' | 'commit' | 'cancel';
    previousValue?: number;
    source?: 'pointer' | 'programmatic';
    value: number;
  }): boolean;
  togglePointMarker(request: { sourceIndex: number }): boolean;
  setViewport(
    viewport: FastScatterViewport,
    reason?: FastScatterViewportChangeReason,
    phase?: 'preview' | 'commit',
  ): void;
  panFromDrag(request: {
    axisMode: FastScatterAxisMode;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotId: string;
    startPointerCssX: number;
    startPointerCssY: number;
    startViewport: FastScatterViewport;
    updateCount?: number;
  }): FastScatterDragPanResult | null;
  hoverAtPoint(request: {
    pointerCssX: number;
    pointerCssY: number;
    source: 'measure' | 'shift-hover';
  }): FastScatterHoverEvent | null;
  dragNavigator(request: {
    currentPointerCssX: number;
    edge: 'max' | 'min' | null;
    startPointerCssX: number;
    startWindow: FastScatterRange;
    updateCount?: number;
    widthCssPx: number;
  }): FastScatterRange | null;
  setMeasurement(measurement: FastScatterMeasurementEvent | null): void;
  selectLasso(request: {
    kind?: 'replace' | 'append';
    pixelPoints?: readonly { xCssPx: number; yCssPx: number }[];
    plotId: string;
    points: readonly FastScatterSelectionPoint[];
    yKey: string;
  }): FastScatterSelectionEvent | null;
  selectRectangle(request: {
    bounds: {
      x: { max: number; min: number };
      y: { max: number; min: number; yKey: string };
    };
    kind?: 'replace' | 'append';
    plotId: string;
  }): FastScatterSelectionEvent | null;
  // Like the two above plus `signal`. Null when aborted or replaced by a newer selection.
  selectLassoAsync(request: FastScatterLassoSelectionRequest & { signal?: AbortSignal }): Promise<FastScatterSelectionEvent | null>;
  selectRectangleAsync(request: FastScatterRectangleSelectionRequest & { signal?: AbortSignal }): Promise<FastScatterSelectionEvent | null>;
  zoomToRectangle(request: {
    axisMode: FastScatterAxisMode;
    axisModeStrategy?: FastScatterRectangleZoomAxisModeStrategy;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotRect: FastScatterPlotRect;
    startPointerCssX: number;
    startPointerCssY: number;
    startedAt?: number;
  }): FastScatterRectangleZoomResult | null;
  zoomAtPointer(request: {
    axisMode: FastScatterAxisMode;
    deltaMode: number;
    deltaX?: number;
    deltaY: number;
    pointerCssX: number;
    pointerCssY: number;
  }): FastScatterWheelZoomResult | null;
}
```

Scatter default binding option shape:

```ts
interface DefaultScatterBindingsOptions {
  asyncSelection?: boolean; // select in the background, see selectLassoAsync
  easterEgg?: false | (FastScatterEasterEggPlaybackOptions & { sequence?: string });
  gestures?: ScatterGestureMap;
  inputElement?: HTMLElement;
  pageScroll?: boolean;
  rectangleBrushGestures?: readonly {
    axisMode?: 'x' | 'y' | 'xy' | 'auto';
    button: 0 | 2;
    defaultAction: 'none' | 'zoom';
    modifiers?: Partial<InputModifiers>;
  }[];
  referenceLineGestures?: false | {
    create?: false | { button: 0 | 1 | 2; modifiers?: Partial<InputModifiers> };
    drag?: false | {
      button: 0 | 1 | 2;
      hitToleranceCssPx?: number;
      modifiers?: Partial<InputModifiers>;
    };
    hover?: false | {
      hitToleranceCssPx?: number;
      modifiers?: Partial<InputModifiers>;
    };
  };
  suppressContextMenu?: boolean;
}
```

`inputElement` scopes pointer, wheel, and keyboard listeners. If omitted, the
binding uses the plot host's parent element or the host itself. Use
`rectangleBrushGestures` to add product-specific left/right rectangle gestures
without changing renderer code. A gesture with `defaultAction: 'none'` emits
brush events and overlays but does not select or zoom.

Reference-line gestures are opt-in. When enabled, drag defaults to an
unmodified left drag and hover defaults to direct details; both can be disabled
or given exact modifier requirements. Proximity still highlights a draggable
line and reports `col-resize` even when the detail gesture requires `Shift`.

### Scatter Easter Egg Setup

To match the demo app's m-scatter route, enable the default typed sequence when
attaching scatter bindings:

```ts
plot.use(
  createDefaultScatterBindings({
    easterEgg: { sequence: 'future' },
    inputElement: host.parentElement ?? host,
    suppressContextMenu: true,
  }),
);
```

With either the WebGL2 `m-scatter` renderer or the WebGPU
`m-scatter-webgpu` renderer, `sequence` is the typed keyboard trigger:
typing `future` while
the plot interaction surface or configured `inputElement` is focused calls
`plot.commands.playEasterEgg()`. The built-in renderer-owned playback
temporarily replaces only the first rendered subplot, draws GPU points that
form `Future`, uses per-character rainbow colors by default, draws the word in
normalized subplot coordinates so it remains visible after zooming, panning, or
selecting records, then restores normal rendering automatically. It does not
mutate loaded columns, viewport, selection, hover, measurement, or overlays.

The default binding ignores easter-egg keys for repeated keydown events,
already-prevented events, `Ctrl`/`Alt`/`Meta` modified events, and editable
targets such as inputs, textareas, selects, and contenteditable nodes. Choose a
sequence that does not overlap host-owned plain-key shortcuts; if custom
bindings use letters from the sequence, those handlers should prevent default
first or the host should pick a different easter-egg sequence.

Default playback settings are renderer-owned defaults: word `Future`, sequence
`future`, point size `5`, enter `720ms`, hold `3000ms`, exit `720ms`, and
character stagger `130ms`. Disable the shortcut with `easterEgg: false`, or pass
playback overrides through the binding:

```ts
plot.use(
  createDefaultScatterBindings({
    easterEgg: {
      sequence: 'future',
      holdDurationMs: 1500,
      pointSizePx: 6,
      color: [255, 255, 255, 235],
    },
  }),
);
```

Hosts can also bypass keyboard bindings and start playback directly with
`plot.commands.playEasterEgg(options)`. Passing `color` makes all characters
uniform; omit it to keep the default rainbow palette.

Events:

- `renderstate`, `renderstatechange`, `metrics`
- `viewportchange`
- `selectionchange`
- `hoverchange`, `measurementchange`
- `referencelinecreaterequest`, `referencelinechange`,
  `referencelinehoverchange`
- `brushstart`, `brushpreview`, `brushcommit`, `brushcancel`
- `overlaychange`, `activeplotchange`, `cursorchange`
- `pointsizeadjustrequest`, `heatmapbinsizeadjustrequest`
- `viewportundorequest`
- `gesture`
- `contextlost`, `contextrestored`

Scatter `selectionchange` emits `sourceIndices`, `selectedCount`, `sampleIds`,
`kind`, `tool`, `viewport`, and `filters`. Filters describe plotted X/Y
dimensions, selected ranges, optional lasso points, categorical/boolean values,
and optional provenance `source: { datasetKey?, tableKey?, fieldKey? }`.
Translate filters into backend queries in the host; do not scrape overlay DOM.

Scatter event payload details:

- `referencelinecreaterequest` reports the proposed encoded/formatted X value,
  X key, subplot, canvas point, and source. It does not invent an ID or mutate
  persistent host state.
- `referencelinechange` reports `start`, RAF-coalesced `preview`, `commit`, or
  `cancel`, previous/current values, semantic line, and source. Persist pointer
  edits on `commit`, not each preview.
- `referencelinehoverchange` reports the semantic line, encoded/formatted
  value, subplot, anchor, and `detailsVisible`, or `null` on leave.
  Replacing `referenceLines` through commands or `plot.update(...)` republishes
  changed hovered-line values/labels and clears hover when that line is removed,
  outside the viewport, or no longer scoped to the hovered subplot.

```ts
interface FastScatterViewportChangeEvent {
  phase: 'preview' | 'commit';
  reason: 'initial' | 'reset' | 'wheel' | 'drag' | 'rectangle-zoom' | 'navigator' | 'programmatic';
  viewport: FastScatterViewport;
}

interface FastScatterSelectionEvent {
  filters: readonly FastScatterSelectionFilter[];
  sourceIndices: Uint32Array;
  selectedCount: number;
  kind: 'replace' | 'append';
  tool: 'rectangle' | 'lasso' | 'programmatic';
  durationMs?: number;
  plotId?: string;
  sampleIds?: readonly string[];
  viewport: FastScatterViewport;
}

interface FastScatterSelectionFilter {
  dimensions: readonly {
    axis: 'x' | 'y';
    parameterKey: string;
    range: FastScatterRange;
    source?: { datasetKey?: string; tableKey?: string; fieldKey?: string };
    valueType: 'numeric' | 'categorical' | 'boolean' | 'datetime-ns' | 'unknown';
    values?: readonly { encoded: number; label: string; value: boolean | number | string }[];
  }[];
  parameterKey: string;
  plotId: string;
  ranges: { parameter: FastScatterRange; x: FastScatterRange; y: FastScatterRange };
  shape: 'lasso' | 'rectangle';
  points?: readonly { x: number; y: number }[];
  source?: { datasetKey?: string; tableKey?: string; fieldKey?: string };
  yKey: string;
}

interface FastScatterHoverEvent {
  aggregate?: {
    count: number;
    kind: 'bubble' | 'heatmap';
    membership?: FastScatterAggregationMembershipSpan;
    sampleIds?: readonly string[];
    xLabel: string;
    yLabel: string;
  };
  point: { sourceIndex: number; id: string; x: number; y: number; plotId: string; yKey: string };
  canvasPoint: { canvasX: number; canvasY: number };
  candidateCount: number;
  distancePx: number;
  durationMs: number;
  pinned: boolean;
  source: 'measure' | 'programmatic' | 'shift-hover';
  sourcePointIndex: number;
}

interface FastScatterMeasurementEvent {
  current: FastScatterMeasurementReference | null;
  reference: FastScatterMeasurementReference;
}

interface FastScatterBrushEvent extends BrushEventBase<
  { axisMode: 'x' | 'y' | 'xy'; xParameterKey?: string; parameterKey: string; plotId: string; yKey: string },
  { parameter?: FastScatterRange; x?: FastScatterRange; y?: FastScatterRange },
  'none' | 'select' | 'zoom'
> {}
```

Adjustment request events are host handoffs, not automatic state changes.
`pointsizeadjustrequest` carries `{ delta, mode, pointSizeScale?, source }`.
`heatmapbinsizeadjustrequest` carries
`{ delta, heatmapBinSizePx?, palette?, source }`. Apply the app's step policy,
persist the result if needed, then call `plot.update(...)`.

## Line Reference

Lines and filled areas share the engine of the scatter plot. Everything in the
[Scatter Reference](#scatter-reference) about viewport, selection, measurement,
overlays, reference lines, axes and streams applies, with the names below. Read
[LINE.md](LINE.md) for the behavior.

```ts
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport,
  createLinePlot, stepLineWidthScale, type LineColumns, type LinePlotSpec,
} from '@matthiaslettl/m-charts';

const columns: LineColumns = {
  ids, x, // Float64Array for timestamps
  y: { power, pulse }, // NaN interrupts a line
  // series: Uint16Array, one line per code; color, opacity, width per row
};
const spec: LinePlotSpec = {
  xLabel: 'Time',
  plots: [
    { id: 'power', label: 'Power', lines: [{ yKey: 'power', label: 'Power', width: 2 }] },
    { id: 'pulse', label: 'Pulse', yKey: 'pulse' }, // short form for one line
  ],
};
const dataDomain = calculateLineDomain(columns, spec); // pass { areaBaseline: 0 } for areas
const plot = await createLinePlot(host, {
  axisMode: 'xy', columns, dataDomain, mode: 'select', spec, viewport: createDefaultLineViewport(dataDomain),
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes());
plot.on('linewidthadjustrequest', ({ delta, lineWidthScale }) =>
  plot.update({ lineWidthScale: stepLineWidthScale(lineWidthScale, delta) }));
plot.on('hoverchange', (hover) => render(hover?.values ?? []));
```

- Options besides the shared ones: `visualizationMode: 'line' | 'area'`,
  `areaBaseline: number | 'bottom' | 'top'` (0), `areaOpacity` (0.2),
  `connectGaps` (false), `lineWidthScale` (1), `opacityScale` (1), and `theme`
  with `backgroundColor`, `subplotBackgroundColor`, `selectedOverlayColor`,
  `hoverGuideColor` (0 to 1) and `lineColors` (0 to 255).
- Line looks: `color`, `opacity`, `width`, `dash: 'solid' | 'dashed' | 'dotted' |
  'dash-dot'` on `lines[]`, or on `spec.series[code]`, which wins. Row columns
  `color`, `opacity` and `width` win over both. Alpha 0 or width 0 in a row keeps
  the look of the line.
- Line IDs: `line.id ?? line.yKey`, followed by `:` and the code with `series`.
  IDs must be unique within a subplot.
- Commands besides the shared ones: `getLines()` for a legend and
  `requestLineWidthAdjust({ delta })`.
- `hoverchange` payload: the scatter fields plus `line` (below the pointer) and
  `values` (every line of every subplot near that X). Each value has `lineId`,
  `label`, `color`, `plotId`, `yKey`, `series?`, `x`, `y`, `sourceIndex` and
  `canvasPoint`.
- Do not sample or average rows before you pass them. The plot draws the first,
  lowest, highest and last row of each pixel column.
- Rows without a value or hidden by a filter leave a gap. A pause without rows
  does not. Insert a `NaN` row, or set `connectGaps: true` for the opposite.
- `createLineClientDataView({ columns })` for filters and styles, where the
  `size` channel is the line width. `series` is a field.
- `createLineStreamingPlot(host, { dataSource: { batches, spec, expectedCount? } })`
  for live data. It takes scatter sources too.
- There are no bubbles, heat maps, density overviews, shapes or stacked areas.
- Fixed renderers: `MLine.createLinePlot` (WebGL2, synchronous) and
  `MLineWebgpu.createLinePlot`.

## Map Reference

Points, paths, rays and segments over longitude and latitude. Columns, IDs,
selection events, client views and streams are those of the scatter plot. Read
[MAP.md](MAP.md) for the behavior.

```ts
import {
  createDefaultMapBindings, createDefaultMapOverlays, createMapLibreBasemap, createMapPlot, stepMapSizeScale,
  type MapColumns, type MapPlotSpec,
} from '@matthiaslettl/m-charts';
import { Map } from 'maplibre-gl'; // a dependency of the application, only with a basemap

const columns: MapColumns = {
  ids, x: longitude, // degrees, Float64Array
  y: { latitude, altitude, heading },
  // series: Uint16Array, one path per code; color, opacity, size, shape, width per row
};
const spec: MapPlotSpec = {
  layers: [ // from back to front
    { type: 'line', yKey: 'latitude', altitudeKey: 'altitude', width: 1.5 },
    { type: 'point', yKey: 'latitude', altitudeKey: 'altitude', angleKey: 'heading', shape: 'arrow' },
  ],
};
const map = new Map({ container: host, interactive: false, style, center: [8, 47], zoom: 6 });
const plot = await createMapPlot(host, { basemap: createMapLibreBasemap(map), columns, spec });
plot.use(createDefaultMapBindings({ preset: 'charts' })); // or 'maps'
plot.use(createDefaultMapOverlays());
plot.on('sizeadjustrequest', ({ delta, sizeScale }) => plot.update({ sizeScale: stepMapSizeScale(sizeScale, delta) }));
plot.on('hoverchange', (hover) => render(hover?.point, hover?.stackCount));
plot.on('selectionchange', ({ sourceIndices }) => use(sourceIndices));
// Cleanup: plot.dispose(), then map.remove().
```

- Layers: `point` (`size`, `shape`, `angleKey`), `line` (`connectGaps`), `ray`
  (`angleKey`, `length` or `lengthKey` in meters), `segment` (`endXKey`, `endYKey`,
  `endAltitudeKey`). All take `xKey`, `yKey`, `altitudeKey`, `color`, `opacity`,
  `rowStyles`, `visible`, `id`, `label`, and strokes also `width` and `dash`.
  Layers of the same type need an `id`.
- Do not sort rows by position, and do not sample or simplify them. A `line` layer
  connects the rows of a series in table order. A row without a finite position,
  or hidden by a filter, leaves a gap.
- Viewport: `{ center: { x, y }, zoom, bearing?, pitch? }` with the zoom of MapLibre
  (512 px tiles), or bounds `{ x: { min, max }, y: { min, max } }` where `x.max` is above
  180 across the 180th meridian. There is no `axisMode` and no default axes.
- Options besides the shared ones: `basemap` (creation only), `projection:
  'mercator' | 'globe'` (without a basemap), `markers`, `minZoom`, `maxZoom`,
  `sizeScale`, `opacityScale`, and `theme` with `layerColors` (0 to 255),
  `backgroundColor`, `hoverColor`, `selectedOverlayColor` (0 to 1).
- Commands besides the shared ones: `fitBounds(bounds?, { padding, maxZoom, durationMs })`
  (`bounds.altitude` in meters keeps the view above high marks, and `getDataBounds()` has it),
  `getDataBounds()`, `getVisibleBounds()`, `project(position, altitude?)`,
  `unproject(x, y)`, `moveViewport(...)`, `centerRow({ sourceIndex })`, `getLegend()`,
  `setMarkers(...)`, `requestSizeAdjust({ delta })`. `setMeasurement(measurement, pointer?)`
  takes the CSS pixel of the pointer, for a view with several copies of the world.
- Events besides the shared ones: `viewportrender` (once per drawn frame, for HTML
  above the map), `markerchange`, `sizeadjustrequest`.
- `viewportundorequest` is a request. The application keeps the earlier views and
  answers with `setViewport`.
- The plot draws above the whole basemap. Terrain and buildings never hide it. With
  terrain, pass altitudes above sea level.
- The library loads no tiles. The application chooses the service, shows its
  attribution, and tells visitors if their data gives away a private area.
- `createMapClientDataView({ columns })`, `createMapStreamingPlot(host, { dataSource })`
  and `createPlotLink` work as for the other charts.
- There are no heat maps, clusters, filled areas or great circles.
- Fixed renderers: `MMap.createMapPlot` (WebGL2, synchronous) and
  `MMapWebgpu.createMapPlot`.

## Table Reference

Rows and columns with the values of the other charts. IDs, selection events, client
views, links and streams are those of the scatter plot. Read [TABLE.md](TABLE.md) for
the behavior.

```ts
import { createDefaultTableBindings, createTablePlot, type TableColumns, type TablePlotSpec } from '@matthiaslettl/m-charts';

const columns: TableColumns = {
  ids,
  values: { zone, fare, pickup }, // typed arrays, or arrays of strings, numbers, booleans and null
  axisByColumn, // what encoded numbers mean, the same as for a scatter plot
  // color with colorFormat, opacity: one entry per row
};
const spec: TablePlotSpec = {
  columns: [
    { key: 'zone', label: 'Zone', pinned: true },
    { key: 'fare', label: 'Fare', unit: '$', bar: true, format: (value) => Number(value).toFixed(2) },
    { key: 'pickup', label: 'Pickup' },
    { id: 'info', label: '', render: (element, { sourceIndex }) => fillInfoButton(element, sourceIndex) },
  ],
};
const plot = await createTablePlot(host, { columns, spec, checkboxes: true, columnLayout: storedLayout, sort: storedSort });
plot.use(createDefaultTableBindings({ preset: 'charts' })); // or 'tables', where a left drag selects
plot.on('selectionchange', ({ sourceIndices }) => use(sourceIndices));
plot.on('sortchange', ({ sort }) => store(sort));
plot.on('columnlayoutchange', ({ layout, phase }) => { if (phase === 'commit') store(layout); });
// Cleanup: plot.dispose().
```

- The host needs a height. There is no `renderer` option and no axes binding.
- Columns: `key`, `id`, `label`, `unit`, `kind`, `align`, `format(value, row)`, `width`,
  `minWidth`, `maxWidth`, `pinned`, `bar`, `domain`, `sortable`, `font`,
  `cellStyle(value, row)`, `render(element, cell)`. `sourceIndex` is the row number
  in `columns`, `position` the place in the table at the moment.
- `render` recycles elements. Replace the content on every call, or return a cleanup.
- Do not sort or filter `columns` in the application. Use `sort`, `setSort` and a client
  view, so that row numbers stay the same in all charts.
- Options besides the shared ones: `sort`, `columnLayout`, `rowHeight` (28),
  `headerHeight` (36, `0` hides it), `checkboxes`, `rowColor: 'mark' | 'background' |
  'text'`, `font`, `numberFont`, `locale`, `label`, `selectAllLabel`, `scrollbars`,
  `defaultStyles`, and `theme` with CSS colors.
- Viewport: `{ top, left, rowHeight, rows }`. `top` is a row position, `rows` the rows of a
  zoom or `null`. Below a `rowHeight` of 14 the table shows bars and colors.
- Commands besides the shared ones: `setSort`, `toggleSort`, `scrollToRow({ sourceIndex })`,
  `scrollBy`, `selectRows({ from, to } | { sourceIndices } | { rows })`, `selectAll`,
  `toggleRow`, `copySelection`, `getSelectionText`, `zoomToRows`, `zoomRows`, `showOverview`,
  `fitRows`, `fitColumn`, `moveColumn`, `setColumnWidth`, `setColumnPinned`,
  `setColumnHidden`, `setColumnLayout`, `getHeaderSlot(columnId)`, `getCellAtPoint(point)`,
  `getRowPosition(sourceIndex)`, `getSourceIndex(position)`.
- Events besides the shared ones: `sortchange`, `columnlayoutchange`, `rowschange`, `copy`,
  `viewportrender` (once per drawn frame, for elements that follow rows or columns).
- `viewportundorequest` is a request. The application keeps the earlier views and
  answers with `setViewport`.
- Context menus, column menus, quick filters, storage and export belong to the
  application. Assign `'right-click': 'event'` and use `getCellAtPoint`.
- There is no editing, grouping, pivot or loading of rows from a server.
- `createTableColumns(columns)` turns scatter, line or map columns into those of a table.
- Fixed factory: `MTable.createTablePlot`, which is synchronous.

## Histogram Reference

Entry point (root import; `createHistogramPlot` is async and picks the renderer):

```ts
import {
  buildHistogramAggregation,
  createDefaultHistogramAxes,
  createDefaultHistogramBindings,
  createDefaultHistogramViewport,
  createHistogramPlot,
  normalizeHistogramBarSeries,
  type HistogramPlotInstance,
} from '@matthiaslettl/m-charts';
```

Fixed-renderer paths: `@matthiaslettl/m-charts/m-histogram` (WebGL2, synchronous
`createHistogramPlot`) and `@matthiaslettl/m-charts/m-histogram-webgpu`
(`HistogramWebgpuPlotInstance`).

`m-histogram-webgpu` is an export/type superset of `m-histogram`. Existing
integrations retain the same options, bindings, commands, events, callbacks,
overlays, and update behavior after changing the import. The WebGPU instance
adds `interactive`, `ready`, and `getWebgpuDiagnostics()`. Its creation-only
options are:

```ts
aggregationBackend?: 'auto' | 'rust-wasm' | 'typescript';
requestTimestampQuery?: boolean;
```

`auto` is the default. Rust/WASM handles exact raw aggregation for typed
continuous columns, sequentially encoded unsigned-integer categorical/boolean
columns, and packed `Uint32Array` rgba32 colors with explicit domains. It builds
persistent sorted row-order indexes for continuous parameters, binary-searches
visible candidates during viewport/bin-size changes, reuses unchanged subplot
results, and materializes exact source membership without changing backend.
String columns, inferred domains, non-sequential categories, and rgba8 colors
use the exact TypeScript compatibility builder. Pre-aggregated `bar` mode
bypasses raw aggregation. WebGPU renders every normalized bin and stack segment;
unlike dense scatter points, histogram bars are never sampled or reduced.

Core capabilities:

- Multiple stacked histogram subplots.
- Raw per-record histogram mode and pre-aggregated bar mode.
- Numeric, datetime-ns, categorical, and boolean parameters.
- Continuous visible-range aggregation with requested vs effective bin-size
  diagnostics and visible-bin guardrails.
- Color-stacked bars through raw `columns.color` or bar `colorStack`.
- Rectangle/lasso bin selection, hover, measurement, focused subplot,
  out-of-range indicators, bin-size adjustment requests, and deferred source
  index materialization.

Raw data shape:

```ts
const columns: HistogramColumns = {
  ids: ['row-0', 'row-1', 'row-2'],
  sourceIndex: new Uint32Array([0, 1, 2]),
  valuesByParameter: {
    latency: new Float32Array([12, 20, 35]),
    status: ['ok', 'warn', 'ok'],
  },
};

const spec: HistogramPlotSpec = {
  mode: 'histogram',
  parameters: [
    { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
    {
      key: 'status',
      kind: 'categorical',
      label: 'Status',
      categories: [
        { encoded: 0, label: 'ok', value: 'ok' },
        { encoded: 1, label: 'warn', value: 'warn' },
      ],
    },
  ],
  subplots: [
    { id: 'latency', label: 'Latency', parameterKey: 'latency' },
    { id: 'status', label: 'Status', parameterKey: 'status' },
  ],
};
```

Bar-mode data shape:

```ts
const aggregation = normalizeHistogramBarSeries({
  parameterKey: 'latency',
  subplotId: 'latency',
  bins: [
    {
      min: 0,
      max: 50,
      colorStack: [
        { color: 0x2563ebff, count: 12 },
        { color: 0xdc2626ff, count: 3 },
      ],
      sourceIndices: new Uint32Array([0, 2, 4]),
      totalCount: 15,
    },
  ],
});
```

Full reusable histogram input contract:

```ts
type HistogramParameterKind = 'numeric' | 'datetime-ns' | 'categorical' | 'boolean';
type HistogramDataMode = 'histogram' | 'bar';
type HistogramBinSizeMode = 'continuous' | 'fixed-category';

interface HistogramRange {
  max: number;
  min: number;
}

interface HistogramParameterSpec {
  categories?: readonly { encoded: number; label: string; order?: number; value: boolean | number | string }[];
  datetimeOriginNs?: string;
  domain?: HistogramRange;
  key: string;
  kind: HistogramParameterKind;
  label: string;
  source?: { datasetKey?: string; tableKey?: string; fieldKey?: string };
  sourceTables?: readonly string[];
  unit?: string;
}

interface HistogramPlotSpec {
  mode: HistogramDataMode;
  parameters: readonly HistogramParameterSpec[];
  subplots: readonly { id: string; label: string; parameterKey: string }[];
}

interface HistogramColumns {
  color?: Uint8Array | Uint32Array;
  colorFormat?: 'rgba8' | 'rgba32';
  displayFields?: readonly { key: string; label: string }[];
  ids: readonly string[];
  parameters?: readonly HistogramParameterSpec[];
  recordIdentityBySourceIndex?: readonly { id: string; sourceIndex: number; table?: string }[];
  sourceIndex?: Uint32Array;
  tableBySourceIndex?: readonly string[];
  valuesByParameter: Readonly<
    Record<string, Float32Array | Float64Array | readonly (bigint | boolean | number | string | null | undefined)[]>
  >;
}

interface HistogramViewport {
  subplotById: Readonly<Record<string, { x: HistogramRange; y: HistogramRange }>>;
}

interface HistogramBinSizeState {
  adjustment?: 'none' | 'increase' | 'decrease' | 'set';
  binSize: number;
  mode: HistogramBinSizeMode;
  parameterKey: string;
  subplotId: string;
}
```

Raw histogram mode uses `columns` and computes visible bins from the current
viewport and `binSizes`. Bar mode uses `aggregation` directly, usually from
`normalizeHistogramBarSeries(...)`; source-index membership is optional in bar
mode and may be unavailable for query-only aggregate bins.

Important `createHistogramPlot` options:

- Required: `spec`.
- Data: `columns`, `aggregation`, `binSizes`.
- Interaction/config: `mode: 'zoom' | 'pan' | 'select' | 'lasso' | 'hover' |
  'measure'`, `axisMode: 'x' | 'y' | 'xy'`, `focusedSubplotId`.
- State/rendering: `viewport`, `selectedSourceIndices`, `hoverSourceIndex`,
  `theme`.
- Lifecycle/classes: `canvasClassName`, `canvasLabel`, `hostClassName`,
  `overlayClassName`, `preserveDrawingBuffer`, `rendererFactory`,
  `forceWebglUnavailable`.
- Callbacks: `onViewportChange`, `onSelectionChange`, `onHoverChange`,
  `onMeasurementChange`, `onMetrics`.

Full option and callback shape:

```ts
interface HistogramPlotOptions {
  spec: HistogramPlotSpec;
  clientView?: HistogramClientViewBinding;
  columns?: HistogramColumns;
  aggregation?: HistogramAggregationSet;
  binSizes?: readonly HistogramBinSizeState[];
  viewport?: HistogramViewport;
  mode?: 'zoom' | 'pan' | 'select' | 'lasso' | 'hover' | 'measure';
  axisMode?: 'x' | 'xy' | 'y';
  focusedSubplotId?: string | null;
  selectedSourceIndices?: Uint32Array | readonly number[];
  hoverSourceIndex?: number | null;
  theme?: HistogramRendererTheme;
  onViewportChange?: (
    viewport: HistogramViewport,
    reason: 'initial' | 'reset' | 'wheel' | 'drag' | 'rectangle-zoom' | 'programmatic',
    phase: 'preview' | 'commit',
  ) => void;
  onSelectionChange?: (event: HistogramSelectionEvent) => void;
  onHoverChange?: (event: HistogramHoverEvent | null) => void;
  onMeasurementChange?: (event: HistogramMeasurementEvent | null) => void;
  onMetrics?: (event: HistogramMetricsEvent) => void;
  canvasClassName?: string;
  canvasLabel?: string;
  forceWebglUnavailable?: boolean;
  hostClassName?: string;
  overlayClassName?: string;
  preserveDrawingBuffer?: boolean;
  rendererFactory?: HistogramRendererFactory;
}
```

Important commands:

- Lifecycle/snapshots: `render`, `resize`, `getCanvas`, `getHostElement`,
  `getOverlayElement`, `getRenderSnapshot`, `getStateSnapshot`.
- Geometry/queries: `getPlotRectAtPoint`, `getBinAtPoint`,
  `queryBinsInRectangle`, `queryBinsInLasso`.
- Viewport: `setViewport`, `zoomAtPointer`, `zoomToRectangle`, `panFromDrag`,
  `requestViewportUndo`.
- Selection/materialization: `selectRectangle`, `selectLasso`, `selectBins`,
  `clearSelection`, `materializeSelectionSourceIndices`,
  `materializeVisibleMembership`.
- Bin sizing: `requestBinSizeAdjust`, `setBinSizes`.
- Hover/measurement: `hoverAtPoint`, `clearHover`, `setMeasurement`.
- Overlays/cursor: `setOverlays`, `clearOverlays`, `getOverlays`,
  `setCursorState`, `setActivePlot`.

Histogram command signatures:

```ts
interface HistogramPlotCommands {
  clearHover(reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  clearOverlays(kind?: HistogramOverlayKind): void;
  clearSelection(kind?: 'replace' | 'append'): HistogramSelectionEvent | null;
  getBinAtPoint(pointerCssX: number, pointerCssY: number): HistogramBinHit | null;
  getCanvas(): HTMLCanvasElement;
  getHostElement(): HTMLElement;
  getDataViewport(): HistogramViewport;
  getLayout(): HistogramLayout;
  getSpec(): HistogramPlotSpec;
  getOverlayElement(): HTMLDivElement;
  getOverlays(): readonly HistogramOverlayDescriptor[];
  getPlotRectAtPoint(pointerCssX: number, pointerCssY: number): HistogramPlotRect | null;
  getRenderSnapshot(): HistogramRenderSnapshot;
  getStateSnapshot(): HistogramStateSnapshot;
  emitBrushEvent(event: HistogramBrushEvent): void;
  emitGesture(event: PlotGestureEvent): void;
  hoverAtPoint(request: {
    pinned?: boolean;
    pointerCssX: number;
    pointerCssY: number;
    source: 'measure' | 'shift-hover';
  }): HistogramHoverEvent | null;
  panFromDrag(request: {
    axisMode?: 'x' | 'xy' | 'y';
    currentPointerCssX: number;
    currentPointerCssY: number;
    startPointerCssX: number;
    startPointerCssY: number;
    startViewport: HistogramViewport;
    subplotId: string;
    updateCount?: number;
  }): HistogramDragPanResult | null;
  materializeSelectionSourceIndices(): HistogramSelectionEvent | null;
  materializeVisibleMembership(): HistogramAggregationSet | null;
  queryBinsInLasso(request: {
    points: readonly { x: number; y: number }[];
    subplotId?: string;
  }): HistogramSelectionResult | null;
  queryBinsInRectangle(request: {
    bounds: HistogramPixelBounds;
    subplotId?: string;
  }): HistogramSelectionResult | null;
  render(): HistogramRendererRenderMetrics | null;
  requestBinSizeAdjust(request: {
    binSize?: HistogramBinSizeState;
    delta: number;
    source?: 'command' | 'keyboard' | 'wheel';
    subplotId?: string;
  }): void;
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  resize(): void;
  selectBins(request: {
    binDescriptors?: readonly HistogramBinDescriptor[];
    binIndices?: readonly number[];
    kind?: 'replace' | 'append';
    sourceIndices?: Uint32Array | readonly number[];
    subplotId?: string;
  }): HistogramSelectionEvent | null;
  selectLasso(request: {
    kind?: 'replace' | 'append';
    points: readonly { x: number; y: number }[];
    subplotId?: string;
  }): HistogramSelectionEvent | null;
  selectRectangle(request: {
    bounds: HistogramPixelBounds;
    kind?: 'replace' | 'append';
    subplotId?: string;
  }): HistogramSelectionEvent | null;
  setBinSizes(request: {
    binSizes: readonly HistogramBinSizeState[];
    materializeMembership?: boolean;
  }): HistogramAggregationSet | null;
  setActivePlot(plotId: string | null, reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  setCursorState(cursor: HistogramCursorState, reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  setMeasurement(measurement: HistogramMeasurementEvent | null): void;
  setOverlays(overlays: readonly HistogramOverlayDescriptor[], reason?: 'replace' | 'set'): void;
  setViewport(
    viewport: HistogramViewport,
    reason?: HistogramViewportChangeReason,
    phase?: 'preview' | 'commit',
  ): void;
  zoomAtPointer(request: {
    axisMode?: 'x' | 'xy' | 'y';
    deltaMode: number;
    deltaY: number;
    pointerCssX: number;
    pointerCssY: number;
  }): HistogramWheelZoomResult | null;
  zoomToRectangle(request: {
    axisMode?: 'x' | 'xy' | 'y';
    axisModeStrategy?: HistogramRectangleZoomAxisModeStrategy;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotRect: HistogramPlotRect;
    startPointerCssX: number;
    startPointerCssY: number;
    startedAt?: number;
  }): HistogramRectangleZoomResult | null;
}
```

Events:

- `renderstate`, `renderstatechange`, `metrics`
- `viewportchange`
- `selectionchange`
- `hoverchange`, `measurementchange`
- `brushstart`, `brushpreview`, `brushcommit`, `brushcancel`
- `overlaychange`, `activeplotchange`, `cursorchange`
- `binsizeadjustrequest`
- `viewportundorequest`
- `gesture`
- `contextlost`, `contextrestored`

In continuous `binSizes`, `subplotId: ''` is the parameter default. A named
width overrides it. A width change refits only the affected Y axes unless
the host supplies a viewport. Wheel requests identify the target subplot.
Both wheel and command requests use the last continuous setting for the
target subplot and parameter, then the parameter default.
Custom aggregation providers need no changes. Their optional `binSizeScope`
can declare `'subplot'` or legacy `'parameter'` inheritance to avoid a row
lookup when unrelated widths change. If `continuousBinResolution` is absent,
the engine compares requested settings to refit count axes.
Histogram sample IDs use source order first, then the local row mapped by
`columns.sourceIndex` for sparse external indices.
For raw plots without a client view, materialize pending rows before
refilling arrays and pass a fresh `columns` object to `plot.update` afterwards.
This refreshes indexes, source IDs, colors and masks on both compute backends.
Even color-only replacements rebuild raw indexes. Use a client view for
frequent recoloring and keep its source immutable. On fixed WebGL2, pass
`aggregationBackend` explicitly to reuse the index, even for `'typescript'`.
Omitting it keeps the original bin-size inheritance and sorts again on each
edit. Replacement or stream growth silently clears the cached hover. The
next `hoverAtPoint` reports current counts and samples, even in the same bin.
The same applies when a filter, transform or committed X range changes
the hovered bin's rows. A subsequent miss or `clearHover()` dismisses the
previous tooltip once, even if the same update also resets `hoverSourceIndex`.
A source-only reset stays silent. Style edits alone preserve hover.

Histogram `selectionchange` emits selected bin descriptors, `sourceIndices`,
`sourceIndicesAvailable`, `sourceIndicesStatus`, `selectedBinCount`,
`selectedSourceCount`, and query-ready `filters`. Source indices may be
`pending` after large rectangle/lasso selection; call
`plot.commands.materializeSelectionSourceIndices()` for export or panel
materialization. The original rows and their visible highlights survive zoom,
changed bin sizes and stream growth. An internal lookup for rendering
does not emit another event. `selectBins` resolves raw bin indices and descriptors
immediately. An append includes previous gestures and explicit row indices,
with one event and samples from the union. Check `sourceIndicesAvailable`
for pre-aggregated bars. When explicit rows are appended to a brush over
count-only bars, `selectedSourceCount` is an upper bound because those
rows may overlap. The separate `render` metric counts highlights across
visible bars, so a row can contribute once per subplot.

Histogram default binding option shape:

```ts
interface DefaultHistogramBindingsOptions {
  inputElement?: HTMLElement;
  gestures?: HistogramGestureMap;
  pageScroll?: boolean;
  rectangleBrushGestures?: readonly {
    axisMode?: 'x' | 'y' | 'xy' | 'auto';
    button: 0 | 2;
    defaultAction: 'none' | 'zoom';
    modifiers?: Partial<InputModifiers>;
  }[];
  suppressContextMenu?: boolean;
}
```

Histogram event payload details:

```ts
interface HistogramSelectionEvent {
  binDescriptors: readonly HistogramBinDescriptor[];
  durationMs?: number;
  filters: readonly HistogramSelectionFilter[];
  kind: 'replace' | 'append';
  sampleIds?: readonly string[];
  selectedBinCount: number;
  selectedSourceCount: number;
  sourceIndices: Uint32Array;
  sourceIndicesAvailable: boolean;
  sourceIndicesStatus?: 'available' | 'pending' | 'unavailable';
  subplotId?: string;
  tool: 'rectangle' | 'lasso' | 'programmatic';
  viewport: HistogramViewport;
}

interface HistogramBinDescriptor {
  category?: { encoded: number; label: string; order?: number; value: boolean | number | string };
  center: number;
  index: number;
  metadata?: Readonly<Record<string, unknown>>;
  max: number;
  min: number;
  parameterKey: string;
  source?: string;
  subplotId: string;
  table?: string;
}

interface HistogramSelectionFilter {
  binDescriptors: readonly HistogramBinDescriptor[];
  dimensions: readonly {
    axis: 'value';
    parameterKey: string;
    range: HistogramRange;
    source?: { datasetKey?: string; tableKey?: string; fieldKey?: string };
    valueType: HistogramParameterKind | 'unknown';
    values?: readonly { encoded: number; label: string; value: boolean | number | string }[];
  }[];
  parameterKey: string;
  points?: readonly { x: number; y: number }[];
  ranges: { value: HistogramRange; x: HistogramRange; y?: HistogramRange };
  shape: 'lasso' | 'programmatic' | 'rectangle';
  source?: { datasetKey?: string; tableKey?: string; fieldKey?: string };
  subplotId: string;
}

interface HistogramBrushEvent extends BrushEventBase<
  { parameterKey: string; subplotId: string },
  {
    bins?: readonly HistogramBinDescriptor[];
    value?: HistogramRange;
    x?: HistogramRange;
    y?: HistogramRange;
  },
  'none' | 'select' | 'zoom'
> {}
```

Recommended raw bin-size flow:

```ts
plot.on('binsizeadjustrequest', (event) => {
  if (event.subplotId === undefined || event.binSize?.mode !== 'continuous') {
    return;
  }
  queueDebouncedBinSizeUpdate(event.subplotId, event.delta);
});

function applyQueuedBinSize(binSizes: readonly HistogramBinSizeState[]) {
  plot.commands.setBinSizes({ binSizes, materializeMembership: false });
  // After the wheel burst settles:
  plot.commands.materializeVisibleMembership();
}
```

Continuous histograms should preserve the user-requested bin size in app/URL
state and read `continuousBinResolution` from aggregation output to understand
effective bin size, visible bin count, warning, and clamping status.

### Histogram default axes

`const axes = createDefaultHistogramAxes(); plot.use(axes); axes.update({...})`
draws subplot frames, grid lines, x and count tick labels and the
`# <label> (<unit>)` count title as a framework-free SVG inside
`plot.overlayElement`. It works on both renderers. The binding has `attach`,
`update` (merges options, redraws every attached plot) and `redraw`; dispose
what `plot.use()` returns, or the plot, to remove the SVG. Options: `xTickCount`,
`yTickCount`, `formatTick`, `title` (string, `false` or function) and
`className`. CSS hooks: `histogram-fast-overlay` (root `<svg>`),
`-plot-frame` (`<rect data-plot-id>`), `-grid-line`, `-x-label`, `-y-label`
and `-axis-title`, each prefixed with `histogram-fast-overlay`. Defaults use
`currentColor`; strokes use `color-mix()` alpha, not `stroke-opacity`. The axes follow `viewportchange` and the new `layoutchange`
event; custom axes can use `plot.commands.getLayout()`, `getSpec()` and
`createHistogramCountTicks()`. Pick these axes or your own, not both.

## Parallel Coordinates Reference

Entry point (root import; `createParallelPlot` is async and picks the renderer):

```ts
import {
  createDefaultParallelAxes,
  createDefaultParallelBindings,
  createParallelDomBrushHitTest,
  createParallelHoverIndex,
  createParallelPlot,
  createParallelPlotBuffers,
  formatParallelFastRecordAxisValue,
} from '@matthiaslettl/m-charts';
```

Fixed-renderer paths: `@matthiaslettl/m-charts/m-parallel` (WebGL2, synchronous
`createParallelPlot`) and `@matthiaslettl/m-charts/m-parallel-webgpu`.

Core capabilities:

- WebGL2 segment rendering for parallel-coordinate records, and pairwise
  density with exact-style representatives for large datasets.
- Numeric, categorical, boolean, and datetime-ns axes.
- Per-record line color and opacity.
- Selected and preselected overlays.
- Axis brush intervals with OR semantics within one axis and AND semantics
  across brushed axes.
- Hover/inspection through an optional hover index.
- Missing-axis routing below the normal plot band for multi-table data.
- Host-rendered axis brush and inspection overlays.

Density rendering (same on both renderers; all options are creation-only):

- `renderMode: 'auto' | 'direct' | 'density'` (default `'auto'`). `auto` draws
  every line while records × adjacent axis pairs fit `directSegmentLimit`
  (default 2,000,000), and uses hybrid above it: density over every record
  plus up to `representativeRecordLimit` (default 120,000) exact-style records.
- `binResolution` (default 256, clamped to 32–1024) value bins per axis, plus
  missing, below-viewport and above-viewport bins. Every bin pair draws one
  line with the mean record color and opacity `1 - (1 - alpha)^count`.
- `plot.getDiagnostics()` on the root factory reports `renderMode`
  (`'direct' | 'density' | 'hybrid'`), `densityVisible` and `binCount` for both
  renderers. The fixed WebGL2 plot reports the same fields plus
  `binResolution`, `directRecordCount`, `representativeRecordCount`,
  `lastAggregationMs`, `lastAggregationPairCount` and an optional
  `densityFallbackReason` through `plot.getDensityDiagnostics()`.
- WebGL2 needs `EXT_color_buffer_float` and `EXT_float_blend`; without them it
  draws directly and sets `densityFallbackReason`. Zoom re-aggregates only the
  pairs next to a changed axis; a selection re-aggregates only selected and
  preselected counts. WebGL2 metrics report
  `densityMode: 'webgl2-pairwise-screen-bin-continuous-color'` in density
  modes and keep `'adaptive-alpha-source-over'` for direct drawing.

Data shape:

```ts
const buffers = createParallelPlotBuffers({
  axisOrder: ['latency', 'throughput', 'healthy'],
  axes: [
    { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
    { key: 'throughput', kind: 'numeric', label: 'Throughput' },
    { key: 'healthy', kind: 'boolean', label: 'Healthy' },
  ],
  ids: ['row-0', 'row-1'],
  color: ['#2563eb', '#dc2626'],
  colorFormat: 'hex',
  opacity: new Float32Array([1, 0.7]),
  valuesByAxis: {
    latency: new Float32Array([12, 20]),
    throughput: new Float32Array([900, 840]),
    healthy: [true, false],
  },
}, {
  includeWebglSegmentBuffers: true,
});
```

Full reusable parallel input contract:

```ts
type ParallelFastAxisKind = 'numeric' | 'categorical' | 'boolean' | 'datetime-ns';
type ParallelFastAxisKey = string;
type ParallelParameter = string;

interface ParallelFastAxisSpec {
  categories?: readonly { label?: string; order?: number; value: boolean | number | string }[];
  kind?: ParallelFastAxisKind;
  key: ParallelFastAxisKey;
  label?: string;
  source?: { datasetKey?: string; tableKey?: string; fieldKey?: string };
  unit?: string;
}

interface ParallelFastColumns {
  axisOrder: readonly ParallelFastAxisKey[];
  axes?: readonly ParallelFastAxisSpec[];
  color?: Uint8Array | readonly (`#${string}` | string | null | undefined)[];
  colorFormat?: 'rgba8' | 'hex';
  ids: readonly string[];
  opacity?: Float32Array | Float64Array | readonly (number | null | undefined)[];
  preselectedSourceIndices?: Uint32Array;
  recordIdentityBySourceIndex?: readonly { id: string; sourceIndex: number; table: string }[];
  tableBySourceIndex?: readonly string[];
  valuesByAxis: Readonly<
    Record<ParallelFastAxisKey, Float32Array | Float64Array | readonly (bigint | boolean | number | string | null | undefined)[]>
  >;
}

interface ParallelBuffers {
  axisCount: number;
  axisMetadataByAxis?: Readonly<Record<ParallelParameter, ParallelFastAxisMetadata>>;
  axisOrder: readonly ParallelParameter[];
  domainsByAxis: Record<ParallelParameter, { max: number; min: number; span: number }>;
  ids: readonly string[];
  normalizedValuesByAxis: Record<ParallelParameter, Float32Array>;
  preselectedCount: number;
  preselectedSourceIndices: Uint32Array;
  rawValuesByAxis: Record<ParallelParameter, Float64Array>;
  recordIdentityBySourceIndex?: readonly { id: string; sourceIndex: number; table: string }[];
  recordCount: number;
  styleBuffers?: { color: Uint8Array; colorFormat: 'rgba8'; opacity: Float32Array; styledRecordCount: number };
  webglSegmentBuffers?: ParallelWebglSegmentBuffers;
}

type ParallelBrushIntervals = Partial<
  Record<ParallelParameter, { min: number; max: number } | readonly { min: number; max: number }[] | null | undefined>
>;
```

`createParallelPlotBuffers(...)` encodes numeric, categorical, boolean, and
datetime axes into raw and normalized typed arrays. Pass
`includeWebglSegmentBuffers: true` for active WebGL rendering in copied apps.
Brush intervals use raw display values in each axis domain. Multiple intervals
on one axis are ORed; intervals across axes are ANDed.

Important `createParallelPlot` options:

- Required: `buffers`.
- State/rendering: `brushIntervals`, `inspection`, `selectedSourceIndices`,
  `preselectedSourceIndices`, `preselectedOverlayEnabled`, `lineOpacityScale`,
  `theme`.
- Lifecycle/classes: `baseCanvasClassName`, `baseCanvasLabel`,
  `hoverCanvasClassName`, `hostClassName`, `preserveDrawingBuffer`,
  `rendererFactory`, `hoverRendererFactory`, `forceWebglUnavailable`.
- Behavior: `selectedVisualUpdateDelayMs`.
- Density (creation-only): `renderMode`, `binResolution`,
  `directSegmentLimit`, `representativeRecordLimit`.
- Callback: `onMetrics`.

Full option shape:

```ts
interface ParallelFastPlotOptions {
  buffers: ParallelBuffers;
  axisViewports?: ParallelAxisViewports;
  clientView?: ParallelClientViewBinding;
  brushIntervals?: ParallelBrushIntervals;
  inspection?: ParallelFastInspectionState | null;
  selectedSourceIndices?: Uint32Array;
  preselectedSourceIndices?: Uint32Array;
  preselectedOverlayEnabled?: boolean;
  lineOpacityScale?: number;
  theme?: ParallelFastTheme;
  selectedVisualUpdateDelayMs?: number;
  onMetrics?: (event: ParallelFastRendererMetricsEvent) => void;
  baseCanvasClassName?: string;
  baseCanvasLabel?: string;
  forceWebglUnavailable?: boolean;
  hostClassName?: string;
  hoverCanvasClassName?: string;
  hoverRendererFactory?: ParallelFastHoverRendererFactory;
  preserveDrawingBuffer?: boolean;
  rendererFactory?: ParallelFastRendererFactory;
  // Creation-only; plot.update(...) does not accept them.
  renderMode?: 'auto' | 'density' | 'direct';
  binResolution?: number;
  directSegmentLimit?: number;
  representativeRecordLimit?: number;
}
```

Important commands:

- Lifecycle/snapshots: `render`, `resize`, `getCanvas`, `getHoverCanvas`,
  `getHostElement`, `getRenderSnapshot`, `getStateSnapshot`.
- Brush/selection: `previewBrushIntervals`, `cancelBrushPreview`, `commitBrushIntervals`,
  `removeBrushInterval`, `clearBrushes`, `setSelectedSourceIndices`,
  `setPreselectedSourceIndices`.
- Inspection/hover: `setInspection`, `clearInspection`, `setHoverSourceIndex`,
  `setHoverState`, `drawHover`.
- Style/theme: `requestLineOpacityAdjustment`, `updateLineOpacityScale`,
  `updateTheme`.
- Overlays: `setOverlays`, `clearOverlays`, `getOverlays`.
- Low-level: `emitBrushEvent`, `emitGesture`.

Parallel command signatures:

```ts
interface ParallelFastPlotCommands {
  getCanvas(): HTMLCanvasElement;
  getHoverCanvas(): HTMLCanvasElement;
  getHostElement(): HTMLElement;
  getLayout(): ParallelFastLayout;
  getOverlays(): readonly ParallelFastOverlayDescriptor[];
  getRenderSnapshot(): ParallelFastRenderSnapshot;
  getStateSnapshot(): ParallelFastStateSnapshot;
  cancelBrushPreview(options?: ParallelFastBrushCommandOptions): void;
  clearBrushes(options?: ParallelFastBrushCommandOptions): void;
  clearInspection(options?: ParallelFastInspectionCommandOptions): void;
  clearOverlays(kind?: ParallelFastOverlayKind): void;
  commitBrushIntervals(
    brushIntervals: ParallelBrushIntervals,
    options?: ParallelFastBrushCommandOptions,
  ): void;
  drawHover(): ParallelWebgl2HoverDrawMetrics | null;
  emitBrushEvent(event: ParallelFastBrushEvent | ParallelFastBrushCancelEvent): void;
  emitGesture(event: PlotGestureEvent): void;
  previewBrushIntervals(
    brushIntervals: ParallelBrushIntervals,
    options?: ParallelFastBrushCommandOptions,
  ): void;
  render(): void;
  resetAxisViewports(options?: ParallelFastAxisViewportCommandOptions): void;
  undoAxisViewport(options?: ParallelFastAxisViewportCommandOptions): void;
  setAxisViewports(axisViewports: ParallelAxisViewports, options?: ParallelFastAxisViewportCommandOptions): void;
  resolveInspectionAtPoint(query: ParallelInspectionQuery): Promise<ParallelNearestRecordResult | null> | null;
  requestLineOpacityAdjustment(
    adjustment: 'decrease' | 'increase' | 'reset',
    options?: { source?: BrushInteractionSource },
  ): void;
  removeBrushInterval(
    axis: ParallelParameter,
    axisRangeIndex: number,
    options?: ParallelFastBrushCommandOptions,
  ): void;
  resize(): void;
  setHoverSourceIndex(sourceIndex: number | null): ParallelWebgl2HoverUpdateMetrics | null;
  setHoverState(state: { dimBackground: boolean; sourceIndex: number | null }): ParallelWebgl2HoverUpdateMetrics | null;
  setInspection(
    inspection: ParallelFastInspectionState | null,
    options?: ParallelFastInspectionCommandOptions,
  ): void;
  setOverlays(overlays: readonly ParallelFastOverlayDescriptor[], reason?: 'replace' | 'set'): void;
  setPreselectedSourceIndices(sourceIndices: Uint32Array): void;
  setSelectedSourceIndices(sourceIndices: Uint32Array, options?: { source?: BrushInteractionSource }): void;
  updateLineOpacityScale(lineOpacityScale: number): ParallelWebgl2RendererDrawMetrics | null;
  updateTheme(theme: ParallelFastTheme | undefined): {
    base: ParallelWebgl2RendererDrawMetrics | null;
    hover: ParallelWebgl2HoverDrawMetrics | null;
  };
}

interface ParallelFastBrushCommandOptions {
  modifiers?: InputModifiers;
  reason?: 'clear' | 'create' | 'move' | 'remove' | 'resize-max' | 'resize-min' | 'set';
  source?: BrushInteractionSource;
}

interface ParallelFastInspectionCommandOptions {
  lookupSource?: 'fallback' | 'index' | 'none';
  resolveMs?: number | null;
  source?: BrushInteractionSource;
}
```

Events:

- `renderstate`, `renderstatechange`, `metrics`
- `brushpreview`, `brushcommit`, `brushcancel`, `brushchange`
- `selectionchange`
- `inspectionchange`, `hovervisualchange`
- `overlaychange`
- `lineopacityadjustrequest`
- `gesture`
- `contextlost`, `contextrestored`, `dispose`

Parallel default binding option shape:

```ts
type ParallelFastBrushDragKind = 'create' | 'max' | 'min' | 'move';

interface ParallelFastBrushHit {
  axis: ParallelParameter;
  axisBounds: { height: number; top: number };
  axisRangeIndex?: number;
  kind: ParallelFastBrushDragKind;
}

type ParallelFastBrushHitTest = (
  event: NormalizedPointerEvent,
  plot: ParallelFastPlotInstance,
) => ParallelFastBrushHit | null;

interface DefaultParallelBindingsOptions {
  axisHitTest?: ParallelFastBrushHitTest | null; // deprecated alias.
  brushHitTest?: ParallelFastBrushHitTest | null;
  axisBrushGestures?: readonly {
    button: 0 | 2;
    defaultAction: 'none';
    modifiers?: Partial<InputModifiers>;
  }[];
  coordinateTarget?: HTMLElement;
  gestures?: ParallelGestureMap;
  ignoreKeyboardTarget?: (target: EventTarget | null) => boolean;
  inputAdapter?: DomInputAdapter;
  inputElement?: HTMLElement;
  inspection?: {
    explicitHoverModeActive?: () => boolean;
    getHoverIndex?: () => ParallelHoverIndex | null;
    maxDistancePx?: number;
    smallDatasetFallbackRecordLimit?: number;
  };
  keyboardTarget?: EventTarget;
  pageScroll?: boolean;
  shortcutGate?: () => boolean;
}
```

Parallel default bindings need a `brushHitTest` when the host wants pointer
brushing because axis guides and brush handles are host-rendered DOM/SVG. Use
`createParallelDomBrushHitTest(...)` only if the host uses the same data
attributes and class names as the demo app's axis overlay. `inspection.getHoverIndex`
should return a cached `createParallelHoverIndex(buffers)` result for large
datasets; without it the binding uses a small-dataset fallback up to
`smallDatasetFallbackRecordLimit`.

Parallel event payload details:

```ts
interface ParallelFastBrushEvent extends BrushEventBase<
  { axis: ParallelParameter | null; axisRangeIndex: number | null; parameterKey: ParallelParameter | null },
  {
    intervals: readonly { axis: ParallelParameter; axisRangeIndex: number; parameterKey: ParallelParameter; min: number; max: number }[];
    value?: { min: number; max: number };
  },
  'none' | 'select'
> {
  activeBrushes: readonly { axisRangeIndex: number; parameter: ParallelParameter; min: number; max: number }[];
  brushIntervals: ParallelBrushIntervals;
  phase: 'preview' | 'commit';
  reason: 'clear' | 'create' | 'move' | 'remove' | 'resize-max' | 'resize-min' | 'set';
  modifiers: InputModifiers;
  source: BrushInteractionSource;
}

// Payload of `brushcancel`.
interface ParallelFastBrushCancelEvent extends Omit<ParallelFastBrushEvent, 'phase'> {
  phase: 'cancel';
}

interface ParallelFastSelectionChangeEvent {
  activeBrushes: readonly { axisRangeIndex: number; parameter: ParallelParameter; min: number; max: number }[];
  brushIntervals: ParallelBrushIntervals;
  computeMs: number;
  filters: readonly ParallelFastSelectionFilter[];
  reason: 'clear' | 'create' | 'move' | 'remove' | 'resize-max' | 'resize-min' | 'set';
  selectedCount: number;
  source: BrushInteractionSource;
  sourceIndexCreationMs: number | null;
  sourceIndices: Uint32Array;
}

interface ParallelFastSelectionFilter {
  axisRangeIndex: number;
  parameterKey: ParallelParameter;
  range: { max: number; min: number };
  source?: { datasetKey?: string; tableKey?: string; fieldKey?: string };
  valueType: ParallelFastAxisKind | 'unknown';
  values?: readonly { encoded: number; label: string; value: boolean | number | string }[];
}

interface ParallelFastInspectionChangeEvent {
  inspection: ParallelFastInspectionState | null;
  lookupSource: 'fallback' | 'index' | 'none';
  resolveMs: number | null;
  source: BrushInteractionSource;
}

interface ParallelFastInspectionState {
  activeAxis: ParallelParameter;
  activeAxisValue: number;
  distancePx: number;
  id: string;
  normalizedAxisValue: number;
  projectedAxisPosition: number;
  projectedNormalizedValue: number;
  record?: { id: string; sourceIndex: number; table: string };
  recordIndex: number;
  segmentEndAxis: ParallelParameter;
  segmentStartAxis: ParallelParameter;
  source: 'e2e-inspect-record' | 'local-nearest-segment';
}
```

Important update semantics:

- `plot.update({ inspection })` is silent controlled inspection state. Use
  `plot.commands.setInspection(...)` when observers should receive
  `inspectionchange`.
- `plot.update({ brushIntervals })` is the parallel exception: it is treated as
  a committed brush update and emits brush/selection events.
- `commands.previewBrushIntervals(...)` is the lightweight path for drag
  previews and avoids full selection computation.

Parallel `selectionchange` emits `sourceIndices`, `selectedCount`,
`activeBrushes`, `brushIntervals`, `reason`, compute timings, and `filters`.
Each filter contains `parameterKey`, `axisRangeIndex`, `range`, `valueType`,
optional categorical/boolean `values`, and optional provenance `source`.

Parallel default binding setup usually needs a host-owned axis overlay:

```ts
const hoverIndex = createParallelHoverIndex(buffers);

plot.use(createDefaultParallelBindings({
  brushHitTest: createParallelDomBrushHitTest(),
  coordinateTarget: host,
  inputElement: shell.parentElement ?? shell,
  keyboardTarget: window,
  inspection: {
    getHoverIndex: () => hoverIndex,
    maxDistancePx: 28,
    smallDatasetFallbackRecordLimit: 20_000,
  },
}));
```

Rendering hovered/inspected line values for every parallel axis:

```ts
plot.on('inspectionchange', ({ inspection }) => {
  if (inspection === null) {
    setInspectionLabels([]);
    return;
  }

  const labels = buffers.axisOrder.flatMap((axis, axisIndex) => {
    const normalizedValue =
      buffers.normalizedValuesByAxis[axis]?.[inspection.recordIndex] ?? Number.NaN;

    // Missing axes in multi-table data route below the plot band; do not render
    // a normal crossing label for those non-finite axis values.
    if (!Number.isFinite(normalizedValue)) {
      return [];
    }

    const metadata = buffers.axisMetadataByAxis?.[axis];
    return [{
      axis,
      axisIndex,
      axisLabel: metadata?.label ?? axis,
      isActive: axis === inspection.activeAxis,
      recordId: inspection.id,
      table: inspection.record?.table,
      valueText: formatParallelFastRecordAxisValue(
        buffers,
        axis,
        inspection.recordIndex,
      ),
      xPercent:
        buffers.axisCount <= 1 ? 50 : (axisIndex / (buffers.axisCount - 1)) * 100,
      yPercent: (1 - normalizedValue) * 100,
    }];
  });

  setInspectionLabels(labels);
});
```

`inspection.activeAxisValue` is the raw value for the axis that produced the
nearest-line hit. For display text, prefer
`formatParallelFastRecordAxisValue(buffers, axis, inspection.recordIndex)`
because it handles numeric units, categorical labels, booleans, datetime-ns
per-record values, and missing values consistently with the route. Use
`buffers.normalizedValuesByAxis[axis][recordIndex]` only for rendered crossing
positions.

## Overlay Descriptor Reference

Scatter overlay kinds:

- `rectangle-zoom`
- `color-rule-brush`
- `rectangle-selection`
- `lasso`
- `committed-selection`
- `hover-guide`
- `measurement-guide`
- `cursor-tooltip`
- `navigator`
- `out-of-range-markers`
- `point-marker`
- `reference-line`

Histogram overlay kinds:

- `rectangle-zoom`
- `color-rule-brush`
- `rectangle-selection`
- `lasso`
- `committed-selection`
- `hover-guide`
- `measurement-guide`
- `cursor-tooltip`
- `custom`

Parallel overlay kinds:

- `axis-brush`
- `color-rule-brush`
- `inspection`

Listen to `overlaychange`, store descriptors in host state, and render them in
an overlay layer. Selection persistence should come from renderer styling driven
by selected source indices or selected bin/brush state, not from leaving
rectangle/lasso geometry on screen after commit.

All overlay descriptors have at least `id` and `kind`. Common descriptor shapes:

- Scatter and histogram rectangle overlays (`rectangle-zoom`,
  `rectangle-selection`, `color-rule-brush`) carry `rect` in CSS pixels.
  Histogram rectangle overlays may also carry `subplotId` and `binDescriptors`.
- Scatter and histogram `lasso` overlays carry CSS `points`.
- Scatter and histogram `committed-selection` overlays carry committed
  rectangle/lasso `shapes`; hosts normally clear or ignore those after styling
  reflects selection state.
- Scatter `hover-guide`, `cursor-tooltip`, and `point-marker` overlays carry
  CSS anchors/line positions. `navigator` carries `domain`, `window`,
  `windowLabel`, `rect`, and `viewportRect`. `out-of-range-markers` carries
  precomputed marker descriptors.
- Scatter `reference-line` overlays carry the semantic line, encoded/formatted
  value, hover/drag flags, style, and one projected segment per visible scoped
  subplot. They are overlay-only: updating them does not scan points, rebuild
  aggregation, upload buffers, or schedule a renderer draw.
- Histogram `hover-guide` and `cursor-tooltip` carry a `bin` descriptor when a
  bin is known. `measurement-guide` carries current/reference canvas points.
  `custom` is reserved for host-specific descriptors.
- Parallel `axis-brush` and `color-rule-brush` carry `activeBrushes` and
  `brushIntervals`; `inspection` carries the current inspection payload.

### Parallel default axes

`const axes = createDefaultParallelAxes(options?); plot.use(axes);
axes.update({...})` draws framework-free axes on both renderers: guides, ticks,
boundary values, titles, missing/overflow rails, brush ranges and per-end zoom
reset buttons, appended to the plot host as `.parallel-fast-axis-overlay`. Its
guides and brushes are the DOM that `createParallelDomBrushHitTest()` reads, so
`createDefaultParallelBindings` brushes on them. Use either the default axes or
your own, not both. Options: `tickCount`, `formatTick(value, axis, metadata)`,
`title` (function or `false`), `restoreButtons`, `className`, `defaultStyles`
(`false` skips the zero-specificity `:where()` defaults, including the root's
position, when your CSS styles every class). The binding has
`update(partialOptions)` (merges, then redraws every attached plot) and
`redraw()`; disposing the `use()` result removes the DOM. Custom axes align with
`commands.getLayout()` (host size and axis positions as 0-1 fractions) and the
`layoutchange` event (`reason: 'resize' | 'data'`; `commands.resize()` also
emits `'resize'`). Class names and test IDs are listed in `PARALLEL.md`.

`createParallelDomBrushHitTest()` is optional and tied to the default axes DOM
class contract. It looks for `.parallel-fast-axis-guide`,
`.parallel-fast-axis-brush`, `.parallel-fast-axis-brush-handle-min`,
`.parallel-fast-axis-brush-handle-max`, and `.parallel-fast-axis-brush-band`.
The axis guide must expose `data-axis`, and existing brush wrappers should
expose `data-axis-range-index` so move, resize, and right double-click removal
resolve the intended interval. Hosts that render axes in canvas, SVG, or
different DOM classes should provide their own `brushHitTest` instead of using
those class names blindly.

## Query And Provenance Handoff

Selection events are the backend-query handoff. Do not rebuild query ranges from
DOM overlays. Use `event.filters`.

Scatter filters describe the plotted X/Y dimensions for rectangle/lasso
selection. Histogram filters describe value/bin predicates. Parallel filters
describe active axis intervals. Categorical and boolean dimensions include
expanded `values` terms. Lasso filters include polygon points plus bounding
ranges.

All plots can echo optional provenance as `source: { datasetKey?, tableKey?,
fieldKey? }`. See "Provenance Setup And Lookup" for configuration and callback
lookup rules. The plot library carries provenance through events but does not
interpret it.

## Performance Guidance

- Keep hot-path data in typed arrays.
- Pass source indices through events; materialize row objects, IDs, panel data,
  and export text lazily in the app.
- Avoid recreating engines for viewport, selection, hover, style-scale, or
  overlay changes; use commands and `update`.
- Keep the host element at a stable size to avoid repeated canvas resizes.
- Coalesce pointer-preview work through default bindings or equivalent RAF
  scheduling.
- Scatter records should be sorted by nondecreasing X where possible; hover,
  selection, summary, and visible calculations use that ordering.
- For multi-million-point hover, create a reusable two-dimensional typed-array
  index with `createFastScatterHoverIndex(columns, { yKeys })` and pass it as
  `hoverIndex`. It remains valid across zoom/pan and preserves synchronous
  `hoverAtPoint` results; omitting it uses the sorted-X fallback.
- Maps need no preparation either. Rows of one path that follow each other in the
  table start faster.
- Lines need no preparation at any size. Rows sorted by X, also within each
  series, start faster.
- Histogram raw continuous bin-size changes should be debounced and can defer
  source-index membership materialization until export or settled UI state.
  The WebGPU Rust/WASM provider indexes continuous values once, visits only the
  visible candidate window on repeated builds, and reuses unchanged subplots.
- Parallel should build `webglSegmentBuffers` once with
  `includeWebglSegmentBuffers: true` and reuse buffers during interaction.
- Worker code is optional for scatter. Use `FastScatterAggregationController`
  or `FastScatterSelectionController` only when profiling shows main-thread
  aggregation or selection blocks interaction, provide host-owned module worker
  factories, dispose externally instantiated controllers, and keep the same
  command/event API.

## Validation In This Repo

Install Rust using rustup; `rust-toolchain.toml` pins Rust 1.98.1 and installs
the WASM target, rustfmt, and Clippy. Full builds verify the embedded WASM
artifact byte-for-byte. After an intentional toolchain upgrade, regenerate it
with `pnpm build:aggregation-wasm`, then run unit and WebGPU browser validation.

Useful focused checks after changing reusable code or this guide:

```sh
pnpm typecheck
pnpm lint
pnpm lint:rust
pnpm check:aggregation-wasm
pnpm exec tsx tests/unit/scatterFastCoreBoundary.test.ts
pnpm exec tsx tests/unit/scatterFastEngine.test.ts
pnpm exec tsx tests/unit/scatterFastEngineBindings.test.ts
pnpm exec tsx tests/unit/histogramFastBoundary.test.ts
pnpm exec tsx tests/unit/histogramFastEngine.test.ts
pnpm exec tsx tests/unit/histogramFastEngineBindings.test.ts
pnpm exec tsx tests/unit/parallelFastBoundary.test.ts
pnpm exec tsx tests/unit/parallelFastColorRules.test.ts
pnpm test:unit
```

Boundary tests protect reusable `core` and `engine` layers from imports of React
routes, route state, app data modules, and demo-only fixtures.


## Optional parallel and histogram client views

- Import `createParallelClientDataView({ buffers, fields?, datasetKey?, datasetVersion?, state?, onListenerError? })`
  from `@matthiaslettl/m-charts`, or `createHistogramClientDataView({ columns, ... })`
  from `@matthiaslettl/m-charts`. Pass `clientView: { view }` at creation.
- Shared controller semantics match scatter: source filters → transforms → result filters → styles; typed
  predicates, generic calculations, affine and grouped/ordered differences; transactional JSON state
  mutations, read-only snapshots and isolated listener errors.
- Lines: `createLineClientDataView({ columns, ... })` with the binding of scatter
  plots, `xField` and `yFieldByKey`. Maps: `createMapClientDataView({ columns, ... })`
  with the same binding. Tables: `createTableClientDataView({ columns, ... })` with
  `fieldByKey`.
- Parallel binding: `fieldByAxis`. Histogram binding: `fieldByParameter`.
  Additional fields must follow immutable source-row order. Helpers
  `createParallelClientDataSet`, `createHistogramClientDataSet`,
  `evaluateParallelClientView`, `evaluateHistogramClientView` are exported too.
- Both render color and opacity, preserving source styling unless
  `sourceStyleMode: 'ignore'`. Scatter-only shape/size/rotation have no visual
  effect on these charts. Histogram embeds opacity in RGBA32 color stacks.
- Parallel masks drawing, density, representatives, hover and exact CPU/WASM
  brush selection without remapping source identities. It reuses the GPU device,
  coordinates and styles across unchanged stages and coalesces rapid revisions.
  Its `clientView.pending` diagnostic indicates outstanding GPU projection work.
  Without a client view, updating the plot with unmasked parallel buffers
  restores all brush matches on both TypeScript and WASM.
- Histogram excludes filtered rows before binning/membership, recalculates
  transformed numeric domains, retains viewport/bin-size controls, and clears
  obsolete selection after data/filter edits. Style-only edits preserve selection.
  On fixed WebGL2, pass an explicit `aggregationBackend` to reuse sorted
  indexes. Eligible typed columns retain WASM aggregation and the existing
  exact TypeScript fallback rules still apply.
- A client binding is creation-bound: source buffers/columns cannot be replaced;
  histogram aggregation overrides are also creation-bound. Histogram specs may
  update resident raw parameters/subplots. Finish all lazy CPU decoding first.
  `updateFields` atomically replaces same-row fields; recreate the view and chart
  for changed row identities. Attached bindings reject removal of mapped outputs.
- Omit `clientView` to keep all pre-existing data replacement, WebGL2, streaming
  and pre-aggregated bar contracts. A raw-row view cannot attach to a bar plot.
  Streaming constructors do not expose this option.
- Resident demos offer numeric/category/boolean/selection filters, transform
  controls, source-style toggles, color/opacity presets, item enable/remove/
  reorder, reset, and dataset-validated JSON export/import. They perform no
  source refetch on pipeline edits. See `CLIENT_DATA_VIEW.md` for examples.

- All chart client factories decode semantic category, boolean, datetime-ns and
  numeric scale metadata. Transforms regenerate kind/domain/encoding metadata.
  Indexed scatter styles and unmatched histogram colors preserve legacy output.
- Prefer a content-aware `datasetVersion`, or `fingerprint: true` at view creation.
  Row count alone is unsafe. Fingerprints include source content/order/IDs, update
  on `updateFields`, and are checksums rather than authentication. Host-provided
  versions must be updated by the host. State automatically uses version 2 for
  extended operations; existing version 1 imports and synchronous APIs still work.
- Direct style `field` expressions consume existing/calculated style columns.
  See `CLIENT_DATA_VIEW.md` for the full expression grammar, worker and lifecycle
  contracts. The demos use workers and content fingerprints.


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
The same browser fixtures can be opened in the in-app browser; see
[CLIENT_DATA_VIEW.md](CLIENT_DATA_VIEW.md#residency-and-release-validation) for URLs, metrics, budgets and limitations.
GPU plots expose `waitForGpuIdle()` for submitted-work fencing. Scatter/parallel
client diagnostics include `totalSourceUploadBytes` and `sourceBufferBuildCount`.

## Demo pipeline controls

The resident WebGL2 and WebGPU demos share the pipeline
panel, row/rule summary, rule controls, diagnostics, and state download/import.
Range/category/boolean/text presets and affine/difference transforms update their
existing rule; calculations and style presets append rules. Histogram and
parallel keep separate numeric-field controls, including source/result range
bounds and difference ordering. Scatter retains its glyph channels and selection
menu; histogram and parallel expose color and opacity.

Keep-inside/outside actions (Alt+I / Alt+O outside editable controls) freeze source
row identities and clear the selection after applying. Reset all clears pipeline
rules and selection, restores dataset styling, and resets the chart viewport.
Transform edits and successful imports fit the chart's projected values; histogram
fits the complete resident domain before calculating the visible bins.

Run the UI regression checks with:

```sh
M_CHARTS_ENABLE_WEBGPU_E2E=1 pnpm test:e2e tests/e2e/clientPipelineControls.spec.ts --workers=1
```

Set `M_CHARTS_E2E_PORT` to use a different test-server port when 5176 is occupied.
Run `pnpm run setup` once per worktree to install dependencies and generate samples.
Use `pnpm test:e2e:gpu tests/e2e/gpuAdapter.spec.ts` to check hardware WebGL2
and WebGPU before `pnpm test:e2e:gpu`. See [browser tests](https://github.com/MatthiasLettl/m-charts/blob/main/README.md#browser-tests)
for Chromium setup and optional worker limits. GPU tests run headless by
default and require full Chromium on macOS. Use `--headed` only when a
visible browser is requested. For the larger single-worker run, set
`M_CHARTS_ENABLE_PARALLEL_10M_E2E=1` for the parallel memory test and both
`M_CHARTS_STREAM_E2E_POINTS=10000000` and `M_CHARTS_STREAM_E2E_FULL=1` to
exercise WebGL2 and WebGPU scatter through the last batch.
Run `pnpm test:e2e:gpu:ui` to control GPU tests at `http://127.0.0.1:5187/`
from an in-app browser. Playwright's Chromium performs the rendering.

## Streaming viewport policy

Streaming plots expose `streaming.getBounds()`, `getViewportFollowing()`,
`fitViewport()`, `setViewportFollowing(boolean)`, and `on('boundschange' |
'followingchange', handler)`. Automatic growth pauses on viewport interaction;
fit-once stays paused and explicit resume fits the latest bounds immediately.
Use `pauseViewportFollowingOnInteraction: false` for application-owned policy.
For scatter streams with `viewportPolicy: 'expand'`, each axis keeps its
supplied bounds until finite values on that axis extend the range.
Viewport events identify automatic updates with `reason: 'stream'` and explicit
fitting with `reason: 'fit'`. Prepared full-stream domains stay stable; parallel
continues to require them. Histogram `commands.getDataViewport()` calculates
full-data fit bounds independently of the current zoom. See
[the viewport policy guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/streaming-viewport.md) for defaults, events, and demo verification.

## Hosted demo

`pnpm build:vercel` skips local public fixtures and enforces a 20 MB static
output budget. Large default samples are generated on demand in a Web Worker
with an optional IndexedDB cache. Keep `pnpm generate:data:local` for local
file-based benchmarks. These choices do not affect the package API.
