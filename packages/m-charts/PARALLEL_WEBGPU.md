# WebGPU Parallel Coordinates

For automatic WebGPU startup with a WebGL2 fallback, see
[Choosing a renderer](PLOTS.md). The fixed entry below always selects WebGPU.

`@matthiaslettl/m-charts/m-parallel-webgpu` is an export and type superset of
`@matthiaslettl/m-charts/m-parallel`. Existing integrations keep their buffers, options,
bindings, commands, events, overlays, themes, and selection payloads and switch
the constructor import:

```ts
import {
  createParallelPlot,
  type ParallelWebgpuPlotInstance,
} from '@matthiaslettl/m-charts/m-parallel-webgpu';

const plot = createParallelPlot(host, { buffers });
await plot.interactive;
```

The original `m-parallel` entry remains WebGL2. A host may dispose a failed
WebGPU instance and create the WebGL2 plot as its product fallback.
See the [copy-ready migration example](https://github.com/MatthiasLettl/m-charts/blob/main/docs/examples/parallel-webgpu-migration.md)
for source-copy paths, startup handling, and a complete fallback lifecycle.

The demo's ↑ Reset / ↓ Reset pills restore only the maximum/minimum of one axis,
leaving its opposite bound, other axes, and brushes unchanged. They appear only
on clipped sides, support keyboard activation, and connect to the overflow
rails. Missing values retain a separate, noninteractive ∅ Missing rail. The shared
WebGL2 demo overlay provides the same controls using `setAxisViewports`; no
renderer or package API change is required.

## Live typed streams

Static `buffers` remain supported. To create the plot as soon as the first
typed batch arrives, switch only the constructor and data option:

```ts
import { createParallelWebgpuStreamingPlot } from '@matthiaslettl/m-charts/m-parallel-webgpu';

const plot = await createParallelWebgpuStreamingPlot(host, {
  dataSource: {
    batches, // AsyncIterable<{ columns, packedPage? }>
    domainsByAxis, // prepared domains for the complete stream
    expectedCount,
  },
  theme,
});

await plot.interactive;
await plot.streaming.done;
```

The plot remains interactive between batches. While resident capacity is
available, a decoder-prepared `packedPage` is appended immediately and only
that page is added to the existing density bins; prior pages, pipelines, and
interaction state remain resident. Unknown streams grow capacity geometrically
and rebuild all resident pages only when they cross a capacity boundary.
Sources without packed pages retain a geometrically growing replacement
fallback. Stable full-stream domains are required so already
visible polylines do not move when a later batch extends an axis.
`expectedCount` and `initialCapacity` are optional hints; a supplied expected
count reserves streaming membership capacity and is validated at completion.
`plot.streaming` exposes `done`, `abort()`, `getBuffers()`, and `getProgress()`.
A failed or aborted source rejects `done` while leaving the loaded prefix
available until disposal.

The repository's `?webgpuData=stream-function` demo maps the same genuinely
chunked Vercel Function response used by scatter into parallel columns and
packed pages and never materializes the complete HTTP body. See the
[server-function streaming guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/server-function-streaming.md).

Decoders that already produce quantized record-major values may attach a
`packedPage: { start, count, values, densityStyles }` to each batch. These pages
are uploaded directly once, avoiding repeated CPU normalization, packing, or
full-prefix GPU uploads. Each page contributes a proportional bounded
representative sample for direct rendering and hover. CPU columns are likewise
retained as segmented views instead of being recopied into a new full-prefix
allocation. Every batch must use the same axis order and must consistently
include or omit `packedPage`. Active brushes are re-evaluated against arriving
rows so public selection counts and source indices do not become stale.
The stream owns `buffers`; other mutable interaction/theme options remain
available through `plot.update(...)`.

The `/m-parallel?renderer=webgpu&webgpuData=stream-local` demo progressively delivers
the same generated typed data and keeps brush/viewport interaction enabled.

## Large-data renderer

The renderer does not expand one WebGL vertex buffer per adjacent-axis
segment. It pages normalized record-major values into storage buffers and runs
a compute invocation for every record. Each invocation evaluates all brushes,
writes GPU membership bits, increments one pairwise screen bin per
adjacent-axis segment, accumulates quantized RGB/opacity, and
increments independent selected and preselected counts.

The render pass draws one weighted line for every possible bin and discards
empty bins. Analytic alpha `1 - (1 - alpha)^count` represents repeated
transparent lines without drawing every source segment.

Automatic mode draws every line directly while the segment count fits
`directSegmentLimit`. Larger datasets use density plus up to
`representativeRecordLimit` deterministic exact-style records. The bounded
representative set retains every axis's numeric extrema and categorical values
when they fit, adds category or extrema coverage across source-order blocks,
deduplicates records selected by multiple axes, and fills remaining capacity
with one pseudo-randomized record per source-order bucket. If mandatory
coverage exceeds the limit, extrema take priority and categories are admitted
round-robin across axes. Set
`renderMode: 'direct' | 'density' | 'auto'` to override this creation-time
choice. `binResolution` defaults to 256 and is bounded to 32–1024.

Axis zoom and pan change scales, not the record population. Hybrid mode keeps
its deterministic representative source rows and exact styles across every
axis, including rows outside the viewport or with missing values. It reprojects
the same bounded set into raw-derived, viewport-relative Float32 coordinates
for preview and commit. Narrow zooms no longer replace the sample or promote
all viewport-matching rows. Use explicit client-view filters to restrict rows;
brushes select rows independently of zoom.

Only density pairs adjacent to changed axes recompute; untouched pairs stay
visible during the update and retain their geometry afterward. There is no
viewport-qualified GPU compaction, source-index readback, or full-data CPU scan.
Inspection searches all active resident records once density is visible, even
when an exact representative line matches. Before density is ready, it searches
only the drawn representatives. Near an axis, both adjacent segment pairs
participate; each matching record is returned once.

Arbitrary per-record colors use continuous aggregate color in the density
layer and exact colors in the representative layer. Transparent source-order
compositing is intentionally order-independent in density mode. Selected and
preselected density use the theme's uniform overlay colors.

## Selection, hover, and Wasm

During a pointer brush, preview events and the lightweight brush box update
without recomputing line membership. Brush membership is evaluated in the GPU
density pass only when the pointer is released and the brush commits. Commit
uses a selection-only compute pass: it preserves the existing background bins,
does not restream per-record colors, and reads back a compact padded candidate
mask. Exact CPU finalization validates only those candidates against raw source
columns. The public `selectionchange` remains WebGL-compatible and contains
exact source indices.
`aggregationBackend: 'auto' | 'rust-wasm' | 'typescript'` controls exact CPU
finalization:

- `auto` uses the shared Rust/Wasm binary through two million rows, where its
  persistent typed-column copy has a bounded memory cost;
- larger inputs retain GPU-resident density and use exact source columns
  instead of duplicating hundreds of megabytes into Wasm;
- `typescript` always selects the compatibility implementation.

Committed selected density is rendered last with stronger opacity. Background
counts exclude selected records while a selection is active, so bins consisting
only of selected paths show the selection color without the original series
color underneath. Remaining density keeps 62% opacity with mild desaturation,
while exact-color representatives retain 42%. Dense selected bundles render as
clean bright-yellow paths; only sparse selected bins receive a subtle,
viewport-aware contrasting halo. This keeps the full population readable,
avoids dark hatching in dense selections, and makes sparse selected paths
independent of the underlying series palette.

Shift-hover collects every record within 3 CSS pixels of the pointer, or the
caller's `maxDistancePx` if smaller. Full paths are highlighted with a translucent
overlay and the background is dimmed without rebuilding density. The demo shows
“N records here” and the radius; individual axis values appear only for a single
match. There is no match-count cap or silent subsampling.
Datasets of 4,096 or more rows fuse picking and highlight projection in the
same compute pass. Groups of at least 4,096 matches draw that resident segment
union indirectly, avoiding a membership re-upload and second population scan.
Match counts reduce alongside the nearest hit on the GPU. Per-page uniforms use
one batched upload and cached bind groups; ID decoding reads mapped memory
directly without retaining a second copy of the membership mask. Older concurrent
results and resized canvases regenerate geometry on demand. There
is no per-record CPU geometry traversal or GPU geometry readback. Endpoint bins
normally have one-device-pixel spacing (at most half a pixel displacement);
very tall/many-axis plots are limited to 2,048 bins per endpoint and 64 MiB of
geometry. Every matched record contributes; only coincident screen segments are
merged. Small groups retain the quarter-device-pixel Canvas overlay, and the
public hover canvas remains Canvas 2D through canvas-to-canvas composition.

Inspection payloads add `sourceIndices: Uint32Array` (deduplicated, source order)
and `hitRadiusPx`. Existing `recordIndex`, `id`, values and projection fields still
identify the nearest member, with the lowest source index breaking ties. Hosts
should use the group length before displaying those values as a unique result.
Custom hover renderers can implement the optional `setHoverSourceIndices` method;
legacy renderers still receive the nearest member through `setHoverSourceIndex`.

The GPU picking pass scans source coordinates once, writes a one-bit-per-source match mask,
and reduces distance/source-index pairs in two passes for the compatibility
nearest record. Mask readback is bounded by population size, not match count.
Scratch buffers use exclusive leases for concurrent queries. Default bindings
allow one pointer lookup in flight, retain only the latest pending pointer, and
publish completions during movement. Shift release, pointer leave, viewport
changes and disposal invalidate pending results. Fixed WebGL2 plots with expanded buffers
retain single-record inspection at full extent. The neutral entry uses overlap
inspection on both backends.

## Axis viewports

Axis viewports are independent of selection brushes:

- left-drag a brush-like vertical box to zoom the nearest axis only;
- middle-drag near an axis to pan that viewport;
- middle-click undoes the latest viewport;
- `commands.resetAxisViewports()` restores every full domain.

Use `commands.setAxisViewports(...)`, `commands.undoAxisViewport()`, and the
`axisviewportpreview`/`axisviewportchange` events for controlled integrations.
Pointer zoom and pan show only a lightweight axis overlay while dragging, then
commit the viewport and recompute only density pairs adjacent to changed axes
once on pointer release. Density becomes visible only after that submitted
aggregation completes, so page-by-page work cannot appear as a gradual opacity
change.
Programmatic previews remain available through `commands.setAxisViewports()`.
Brushes retain raw-value semantics.

Values outside a committed axis viewport route to fixed rails just beyond the
visible axis instead of appearing to stop at its endpoints. The demo reveals
the blue above/below rail labels only when that axis is zoomed and data exists
beyond the corresponding boundary. Missing values use a separate neutral rail
below them; it is labeled only on axes with missing records. All three rail
coordinates are permanently reserved, so zoom and reset do not move the axes
or surrounding layout. `ParallelBuffers.missingValueCountByAxis` exposes the
per-axis counts for host overlays.

The demo serializes committed ranges as
`pf.<axis>.min`/`pf.<axis>.max`, preserving them across refreshes while keeping
drag previews out of the URL. This is route-owned state: library integrations
continue to pass initial ranges with `axisViewports`, update them with
`commands.setAxisViewports(...)`, and subscribe to viewport events. Inspection
projection interpolates in display space so its marker remains directly on
segments connecting normal axes, overflow rails, or missing-value rails.

## Compact buffers and diagnostics

`createParallelWebgpuBuffers(columns)` skips line-strip and WebGL segment
allocations. It reuses compatible `Float32Array` and unsigned-integer raw
columns plus packed RGBA8 style data without changing exact hover or brush
values. Normalized values are
derived page-by-page during GPU upload instead of being retained as another
full-dataset copy. Use `readParallelNormalizedValue(...)` for on-demand CPU
access. Use `createParallelFastBuffers` when Float64 raw selection boundaries
are required or the same buffers must feed WebGL.

The demo decoder runs in a worker, prefetches source pages, and streams each
page into the renderer after fusing domain-aware normalization, coordinate
quantization, density-style packing, and representative collection. It does
not materialize full identity, timestamp, categorical, or RGBA columns. The GPU
stores normalized coordinates as two 16-bit values per word and compact
RGBA4444 density styles as two records per word. These full-population buffers
remain resident, while the bounded exact-color representative layer keeps
RGBA8 styles. Zoom aggregation therefore submits one compute pass without
repacking or re-uploading pages, keeps full-dataset population coverage, and
bounds chart-tab and GPU memory. Hybrid zoom reprojects only its
bounded, stable representative population to viewport-relative Float32 coordinates. Direct
detail rendering and GPU hover therefore use the same raw-derived geometry as
the hovered-line overlay even at deep zoom. Any remaining repeated axis levels
come from the source encoding (for example the demo signal column's 0.0025-unit
scale), categorical data, or screen-bin density resolution rather than the
detail-coordinate encoding.
The demo adapter explicitly converts the shared scatter dataset's packed
RGB565/opacity/style metadata into RGBA8 before density compaction.

The legacy `refinedRecordCount` and `refinementQualifiedRecordCount` diagnostics
remain zero, and `refinementStride` remains one, for API compatibility. Zoom
never changes the representative source-row set; data updates and explicit
filters may rebuild it.

`interactive` resolves after device creation, paged upload, and the submitted
exact-style representative frame. `ready` resolves after the unchanged
full-population density aggregation and its submitted frame complete. Direct
or density-only modes have no representative preview, so both gates resolve
with the first complete frame.
`getWebgpuDiagnostics()` reports device limits, pages, resident/upload bytes,
render mode, bin counts, representative/direct counts, selection backend, hover
search count, style mode,
selected count, and the latest aggregation/render/hover timings.
Diagnostics also report 16-bit full-population density coordinates, 32-bit
representative coordinates, full-population hover usage (legacy fallback count remains available), and how
many adjacent-axis pairs the latest density pass recomputed.

Creation-only options are excluded from `plot.update(...)`:

- `aggregationBackend`
- `binResolution`
- `directSegmentLimit`
- `renderMode`
- `representativeRecordLimit`
- `requestTimestampQuery`

The WebGL2-only `forceWebglUnavailable` and `rendererFactory` options are
accepted and ignored so a shared options object remains valid after switching
factories. A custom `hoverRendererFactory` remains active, and
`preserveDrawingBuffer` is forwarded to it without configuring the WebGPU
surface. Device loss/restoration and renderer-produced metrics flow through
both the option callback and the typed `contextlost`, `contextrestored`, and
`metrics` engine events.

## Demo and validation

- `/m-parallel?renderer=webgpu&points=1000000` supports the shared browser-generated 1M, 10M, and 25M
  IndexedDB datasets. Overview links add a one-shot `?generate=auto` that
  generates a missing 1M dataset behind a progress screen; 10M/25M stay
  explicit.
- `?tables=multi` adds the fixed secondary table and table axis.
- Dataset size and table mode use full-document navigation so the previous
  chart and its GPU/CPU buffers are released before another large dataset is
  loaded. The route exposes the same explicit local generation, progress,
  cancellation, reuse, and deletion flow as the WebGPU scatter demo.
- `/m-parallel-fixture?renderer=webgpu` is the small package fixture.

Run:

```sh
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm test:e2e
pnpm build
pnpm lint:rust
pnpm check:aggregation-wasm
pnpm benchmark:parallel:webgpu
```

Hardware-backed WebGPU rendering, zoom, and hover validation is opt-in:

```sh
M_CHARTS_ENABLE_WEBGPU_E2E=1 pnpm test:e2e
```

For validation entirely in the in-app browser, start `pnpm dev` and open
`/@fs<absolute-repo-path>/tests/browser/parallelHover.html` on the dev server.
The fixture checks GPU picking, WASM selection, cancellation and continuous
movement with deliberately delayed readbacks, then reports zoomed fallback
median/p95 lookup timings plus main-thread overlay and GPU-completed interaction
timings at 1M rows. Add `?rows=10000000` or `?rows=25000000` for larger populations;
these use the existing TypeScript selection fallback. Add `&overlay=cpu` to
compare the previous Canvas group projection on the same data. Pixel checks
cover diverging groups, filtering and clearing, including the GPU overlay.
Open `parallelHoverCrossing.html` in the same directory for the four-axis demo
crossing workload at 25M rows (or `?rows=10000000`). It reuses the local dataset,
generating it in IndexedDB if absent. It reports lookup, submission,
GPU-completed interaction and frame-wait timings, then drives the actual pointer
bindings for two seconds and checks that the final pointer wins and leave clears.
Run GPU benchmarks sequentially: other plots/GPU tests distort queue timings.
Both fixtures are exercised by `tests/e2e/parallelHoverPerformance.spec.ts` in
automated WebGPU runs.

The fused path targets unnecessary transfers and repeated work before adding
Wasm: Wasm alone would not remove the GPU readback, membership re-upload, or
second GPU population scan. Public source IDs still require readback and decoding.
Following [WebGPU timing guidance](https://webgpufundamentals.org/webgpu/lessons/webgpu-timing.html),
submission time is reported separately from the complete interaction awaited via
`onSubmittedWorkDone`; that wall time includes CPU work and synchronization and
is not a shader timestamp. Frame waits and sustained update cadence are separate
measurements. These results depend on the adapter, display cadence and workload.

On an Apple M4 Pro in the in-app browser (1200×800 CSS pixels, DPR 2), the 25M-row
crossing returned 192k–1.22M matches. Before fusion, GPU-completed interaction
wall time was 16.4 ms median / 22.3 ms p95; the final implementation measured
13.0 / 18.8 ms, with 0.1 / 0.2 ms overlay submission. Sustained input produced
75.4 inspection updates/second (13.2 ms median / 17.2 ms p95 between updates).
These warm measurements are not a guaranteed frame rate: first use, heavier
match populations, GPU contention and weaker adapters can still exceed 16.7 ms.

## Optional resident client pipeline

Attaching a no-op parallel client view preserves source coordinate identities
and worker-prepared upload pages. Categorical/boolean/date fields decode lazily,
so creating controls does not allocate a boxed semantic column for every row.
Coordinate or style edits invalidate incompatible packed data; visibility masks
are appended without repacking source coordinates. The demo versions its
deterministic benchmark sources from their manifest and secondary fixture,
uses prepared domains for filter defaults, and releases upload pages as consumed.
Callers without prepared pages use CPU packing in chunks of at most 250,000 rows
with a main-thread yield between chunks.

Create `createParallelClientDataView({ buffers })` and pass `clientView: { view }`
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
GPU source coordinates remain resident; visibility and changed derived
coordinates/styles still require updates. Rules evaluate in TypeScript, with an
optional module worker. Streaming append requires omitting the binding.

Client views decode source category/boolean/datetime metadata and regenerate
transformed domains and kinds. Shared expressions support arithmetic, text,
conditions, field comparisons and post-transform filtering. Optional module-worker
batches, same-row `updateFields`, mapped-field validation, and content fingerprints
are described in [Client data views](CLIENT_DATA_VIEW.md). Existing synchronous
APIs remain available; streaming/new row identities require a new resident view.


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

Numeric-field and difference-order selectors are retained. Transform edits reset
axis viewports to the projected domains; diagnostics include source/view uploads.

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
