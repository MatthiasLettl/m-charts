# Scatter WebGPU

For automatic WebGPU startup with a WebGL2 fallback, see
[Choosing a renderer](PLOTS.md). The fixed entry below always selects WebGPU.

`m-scatter-webgpu` is an alternative renderer over the same public scatter
contract, designed for larger resident datasets and bounded GPU work rather
than a different interaction model. It preserves the `m-scatter` columns,
viewport, styling, commands, events, bindings, overlays, and interaction
semantics across both demo routes.

Settled point views render every visible point through one million points per
subplot. Denser views render a deterministic sample capped at one million
representatives per subplot; zooming to at most one million visible points
returns to an exact stride-one view. Rectangle/lasso selection and their
payloads still evaluate the complete CPU data. Hover and the selected GPU
overlay follow the rendered sample, so those visual layers refine with the
point view rather than displaying every selected or hoverable source point in a
sampled overview.

Point, bubble, and heat-map visualization modes share the same factory and
controlled `visualizationMode` option. Bubble/heat-map hover, measurement,
selection, wheel adjustment, palette, bin-size, point-size, and theme behavior
matches the WebGL2 scatter.

Application-owned X reference lines are also shared with the backend-neutral
scatter engine. They are arbitrary encoded X positions rather than data-point
references, support multiple lines and optional subplot scopes, and remain
available in point, bubble, and heat-map modes. Creation, hover, and drag
interaction update only host-rendered overlay descriptors; they never rebuild
aggregation, upload point buffers, or schedule a WebGPU draw.

## Import And Lifecycle

The package import below uses the fixed WebGPU entry. Most applications should
start with `@matthiaslettl/m-charts`; the source-copy path described
below remains available.

```ts
import {
  calculateScatterDomain,
  createDefaultScatterBindings,
  createDefaultScatterViewport,
  createFastScatterPlot,
} from '@matthiaslettl/m-charts/m-scatter-webgpu';

const plot = createFastScatterPlot(host, {
  aggregationBackend: 'auto',
  axisMode: 'xy',
  columns,
  indexedStyle: false,
  mode: 'pan',
  spec,
  viewport: createDefaultScatterViewport(
    calculateScatterDomain(columns, spec),
  ),
});

plot.use(createDefaultScatterBindings());
await plot.interactive;
await plot.ready;
```

The WebGPU demo opts into configurable reference-line gestures and lets the
host own naming, deletion, and persistence policy. Its naming dialog supports
`Escape` cancellation with focus restoration; cancelling a new optimistic line
removes it, while cancelling a rename preserves the existing name:

```ts
plot.use(createDefaultScatterBindings({
  referenceLineGestures: {
    create: { button: 0, modifiers: { altKey: true } },
    drag: { button: 0, hitToleranceCssPx: 7 },
    hover: { hitToleranceCssPx: 7, modifiers: { shiftKey: true } },
  },
}));

plot.on('referencelinecreaterequest', ({ value, formattedValue }) => {
  openApplicationNamingFlow({ value, formattedValue });
});
```

After the application accepts a request, call
`plot.commands.setReferenceLines(...)`. Use
`plot.commands.setReferenceLineValue(...)` for a high-frequency video playhead
or other programmatic cursor; the command changes only overlay geometry and
does not emit a user-interaction change event unless `emit: true` is requested.
The demo persists canonical application records for the browser session. It
re-encodes absolute timestamps for compatible datetime X columns and hides,
rather than deletes, records that do not belong to the active X coordinate
space.
See [SCATTER.md](./SCATTER.md#x-reference-lines) for the complete shared API.

The WebGPU scatter also accepts the additive creation-only `clientView` option
for declarative source/result filtering, ordered calculations, and
computed point styles. Source rows remain in their GPU buffers and selection
does not become a filter unless the host explicitly wires that action. Embedded
and packed source styles remain the default base, including paged packed style
sources; client rules override only assigned channels unless the host selects
`sourceStyleMode: 'ignore'`. See the
complete [client data-view contract](./CLIENT_DATA_VIEW.md), including typed
AST examples, application query adapters, persistence callbacks, arbitrary
metadata columns, state synchronization, performance behavior, and demo flows.

Use this optional API for repeated exploration of large loaded datasets without
refetching and rebuilding source buffers on every edit. Start with the
[complete source-copy example](https://github.com/MatthiasLettl/m-charts/blob/main/docs/examples/client-data-view-source-copy.md)
for controller updates, persistence, worker setup, and disposal, and the
[README diagram](https://github.com/MatthiasLettl/m-charts/blob/main/README.md#optional-client-side-data-views) for the architecture.
GPU source coordinates remain resident; visibility and changed derived
coordinates/styles still require updates. Rules evaluate in TypeScript, with an
optional module worker. Streaming append requires omitting the binding.

The WebGPU entry point is a superset of the `m-scatter` entry point. Existing
WebGL2 imports can therefore switch the module path while retaining the same
factory name, option object, bindings, overlay helpers, commands, events, and
callback payload types:

```diff
- import { createFastScatterPlot } from '@matthiaslettl/m-charts/m-scatter';
+ import { createFastScatterPlot } from '@matthiaslettl/m-charts/m-scatter-webgpu';
```

Existing source-copy consumers keep `m-scatter/core` and the shared scatter
contract, add `plot-engine-webgpu`, `m-scatter-webgpu/core`, and
`m-scatter-webgpu/engine`, then change the factory import:

```diff
- import { createFastScatterPlot } from './vendor/m-charts/m-scatter/engine/index.js';
+ import { createFastScatterPlot } from './vendor/m-charts/m-scatter-webgpu/engine/index.js';
```

Use the engine barrel in copied hosts. The top-level
`m-scatter-webgpu/index.ts` re-exports the full `m-scatter` barrel, so it needs
every scatter folder. See the
[source-copy migration and WebGL2 fallback guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/source-copy-integration.md#migrating-an-existing-webgl2-scatter)
and its [copy-ready example](https://github.com/MatthiasLettl/m-charts/blob/main/docs/examples/scatter-webgpu-migration.md).

The WebGL2 creation-only fields `forceWebglUnavailable`,
`preserveDrawingBuffer`, and `rendererFactory` are accepted and ignored by the
WebGPU factory so a shared option object does not require conditional cleanup.
The creation-only fields include `aggregationBackend`, `clientView`,
`indexedStyle`, `packedStyles`, and `requestTimestampQuery`. Recreate the plot
to change the attached view controller; mutate its typed state to update the
resident projection. The attached view and source `columns` form one immutable
dataset identity, so recreate both to replace the columns. `plot.update(...)`
remains for the other shared mutable options.

Creation remains synchronous so it fits the existing scatter lifecycle.
`plot.interactive` resolves after the first displayed frame. `plot.ready`
resolves after the first complete settled frame; inspect `settledExact` to
distinguish a stride-one view from a sampled high-density view.
Both reject
with a useful WebGPU availability, limit, allocation, or shader error.
The shared `renderstate`/`renderstatechange` events enter `ready` when the first
interactive WebGPU frame is available and enter `error` if initialization or
recovery fails. Device loss and successful recovery emit the same
`contextlost`, `contextrestored`, and `metrics` events used by WebGL2.

## Availability And Fallback

WebGPU requires a secure context and an adapter/device whose limits can hold the
requested dataset. `diagnoseWebgpuSupport()` from `plot-engine-webgpu` reports
whether `navigator.gpu` and an adapter are available, but callers must still
handle `plot.interactive` or `plot.ready` rejection because dataset limits,
allocation, device, and shader failures occur after basic feature detection.

Products that still support WebGL2-only clients can retain both factories,
attempt WebGPU, dispose the partial WebGPU instance if startup rejects, and then
create the original WebGL2 scatter in the same host. Products that require
WebGPU can instead surface the rejection as an initialization error. Fallback is
host policy; the library does not silently change renderers.

When you copy the source, add `@webgpu/types` and `skipLibCheck` before
TypeScript 7.1; the npm package loads the declarations it needs by itself. The
types only affect type checking and do not enable WebGPU at runtime.

`aggregationBackend` is a creation option on both fixed factories.
It applies to bubble and heat-map modes. WebGPU accepts
`auto` (the default), `rust-wasm`, or `typescript`. Both `auto` and `rust-wasm`
prefer the resident Rust/WebAssembly builder for supported sorted-X bubble and
heat-map inputs. `rust-wasm` is a preference rather than a strict requirement:
unsupported inputs or initialization/build failures use the exact TypeScript
builder. Choose `typescript` to bypass WebAssembly explicitly. Recreate the
WebGPU plot to change this creation-time choice.
`getWebgpuDiagnostics()` reports readiness, point count, selected count,
timestamp-query support, resident upload/cache bytes, cache readiness, and
submitted/coalesced frame counts. Compare `aggregationBackendPreference` with
the active `aggregationBackend` to detect fallback.

## Rendering Design

- `Float64Array` axes are normalized into GPU `f32` storage buffers using a
  per-axis offset and scale. Existing `Float32Array` values upload directly,
  while byte-valued axes remain byte-packed. This avoids redundant 10M-row
  conversion passes without changing the public CPU columns.
- Bubble and heat-map buffers use a local origin for large axis values.
  Interaction and event payloads retain the original coordinate system.
- Each point's color, opacity, shape, signed rotation, and size are packed into
  one 32-bit GPU record using RGB565, 4-bit opacity, 6-bit rotation, and a
  3-bit size code. Every point remains independently styled. Existing 8-byte
  and legacy 12-byte packed inputs are converted during bounded upload.
- The size code indexes a per-dataset table of eight sizes. In 4-byte records
  it means `code + 1` px, as before. Size columns and 8/12-byte records keep
  their exact sizes, as in WebGL2: up to eight distinct sizes use the table
  alone; a dataset with more adds one exact 4-byte size per point, bound in
  place of the second style window. Styles split across two storage bindings
  have no room for it and draw those points at the nearest table size.
- Packed styles larger than one storage-binding limit use two physical GPU
  buffers, avoiding oversized single allocations while preserving source order.
- Callers with an already packed `Uint32Array` can pass `packedStyles`; the
  renderer uploads those records directly instead of retaining expanded style
  columns and repacking them during initialization.
- Datasets without per-point style columns bind one shared 4-byte default
  style record instead of allocating a record for every point.
- `indexedStyle: true` makes a style-free dataset derive deterministic color,
  opacity, shape, rotation, and size variation from each point index in WGSL.
  It adds no per-point CPU or GPU style allocation and is ignored when style
  columns are present.
- Large coordinate and style buffers upload in bounded chunks instead of using
  one large mapped-at-creation allocation.
- Glyphs use a four-vertex triangle strip and WGSL shape tests for circle,
  rectangle, triangle, pin, and arrow styling.
- Pipeline constants specialize point storage and style modes;
  byte/16-bit/f32 Y, generated/general X, and style modes;
  a resident rotation lookup removes repeated trigonometry for real per-point
  rotation values.
- Sorted X data uses binary-search instance bounds, so zoomed views draw only
  the visible X span. Unsorted inputs retain correct shader culling.
- Selections upload a one-bit membership mask, bounding 25M selection storage
  to about 3 MiB instead of 100 MiB.
- Bubble and heat-map modes use a compact 32-byte aggregate instance and one
  WebGPU draw per subplot. Aggregate buffers replace the point glyph pass; the
  original coordinate/style buffers remain shared and resident when switching
  modes.
- Bubble aggregation preserves exact duplicate `(x, y)` counts and sorted
  membership for interaction, while retaining a deterministic maximum of one
  million visible bubbles per subplot. The largest bubble is always retained.
  This bounds a mostly-unique 25M dataset to about 32 MiB of bubble instance
  storage instead of attempting a 25M-instance allocation.
- Heat-map output is bounded by the pixel-derived cell grid. Its CPU interaction
  membership uses two typed passes and one packed source-index array instead of
  millions of JavaScript arrays, while the GPU receives populated cells only.
- Bubble and heat-map aggregation use the embedded Rust/WASM backend by default
  for sorted X input. Compact source columns are copied once when an aggregate
  mode is first entered and stay resident in WASM linear memory. Later viewport,
  bin-size, and selection builds read those resident columns and expose result
  arrays as direct memory views, avoiding request serialization and per-build
  input/result copies. The exact TypeScript builders remain the automatic
  fallback when WASM or sorted-X acceleration is unavailable.
- `getWebgpuDiagnostics()` reports `aggregationBackend` and
  `aggregationWasm`, including setup/build timing, resident/setup bytes, binary
  identity, build count, active allocation bytes, and the non-shrinking linear
  memory high-water mark. Returning to point mode releases the optional WASM
  session while preserving the original point coordinate/style GPU buffers.
- One X buffer is shared across subplots. Repeated Y keys share their encoded
  GPU buffer.
- `Uint8Array` categorical and boolean Y columns remain packed at one byte per
  point. Scaled `Uint16Array` continuous columns pack two values per GPU word;
  general continuous columns retain normalized `f32` storage.
- Settled frames render every visible point through one million points per
  subplot. Denser views use a deterministic, source-ordered sample capped at
  one million representatives per subplot, including categorical, numeric
  extrema, and maximum-size must-keep representatives.
- Continuous viewport previews composite a 1.5x overscanned, native-pixel-density
  version of the last complete cache. Explicit
  preview/commit metadata replaces the former fixed settle timer, including a
  cached target preview for discrete box zoom before the next settled sample.
- Interaction submissions do not wait for queue-completion fences, and newer
  settled work coalesces while one submitted frame is outstanding.
- WebGPU timestamp queries use a nonblocking three-slot readback ring when the
  adapter exposes the optional feature.
- Device limits are checked before storage allocation, and device loss triggers
  a fresh adapter/device initialization for nonintentional losses. When a real
  styled dataset needs more than the portable storage-binding baseline, the
  renderer requests the required adapter limit and reports a precise failure if
  the adapter cannot provide it.

Coordinate and style WebGPU resources stay resident across viewport,
visualization-mode, point-size, opacity, theme, hover, and selection updates.
Aggregate instance buffers rebuild only when aggregate geometry, membership,
selection fractions, or colors change. Columns/spec replacements rebuild the
resource set asynchronously and yield periodically during large CPU encodes.
Bubble radius scale and uniform theme color are applied in WGSL, so point-size
and bubble-theme updates do not rebuild aggregation or instance storage.
Heat-map palette/theme updates recolor populated instances without rebuilding
counts or exact membership.
Hover-only state updates do not submit a new WebGPU frame because hover guides
and tooltips are rendered by the overlay layer.

## Compatibility And Interaction

The WebGPU factory structurally reuses the mature scatter engine and default
bindings. The command and event surface therefore stays the same for zoom,
pan, rectangle/lasso selection, hover inspection, measurement, point markers,
X reference lines, navigator control, viewport undo, cursor state, overlays,
and controlled updates.

The renderer-owned `playEasterEgg()` implementation works on WebGPU as well as
WebGL2. The default typed `future` sequence temporarily replaces the first
rendered subplot and restores it after playback.

Point markers remain point-mode-only, matching WebGL2. Bubble inspection uses
the retained aggregate LOD at high density. Heat-map rectangle/lasso selection
selects complete cells, and aggregate hover/measurement exposes the same count,
axis bounds, membership span, and sample IDs as the WebGL2 renderer.

Reference lines are renderer-independent. Their live drag previews and
programmatic value updates modify only SVG/DOM overlay state, so choosing
Rust/WASM versus TypeScript aggregation has no effect on their cost or behavior.

Wheel zoom bursts emit coalesced `preview` viewport events at animation-frame
cadence and one `commit` event after the burst becomes idle. Pan and navigator
previews likewise stay on the imperative renderer path; controlled React/URL
state and diagnostic overlays publish at commit instead of invalidating the
GPU cache on every pointer event.

The generated host and canvas retain the backend-neutral
`scatter-fast-engine-host` and `scatter-fast-engine-canvas` classes in addition
to the WebGPU-specific `scatter-fast-webgpu-host` and
`scatter-fast-webgpu-canvas` classes. Existing host-owned overlays such as
hover info can keep using the shared overlay element, commands, and events.

Generated integer/overlap X columns subtract a viewport-relative integer origin
before conversion to `f32`. This preserves adjacent values through the 25M tail
instead of relying on absolute Float32 integers above 16,777,216.

The ten-million-point route supplies a compact `FastScatterHoverIndexSet`
created asynchronously with `createFastScatterCompactHoverIndex`. It stores one
quantized Y byte per point plus block occupancy masks. These values only reject
impossible candidates; surviving records still use the original CPU columns
for exact nearest-point distance and tie-breaking. The flat typed-array grid
from `createFastScatterHoverIndex` remains the faster option for smaller inputs,
and the sorted-X scan remains the compatibility fallback.

The existing selection command contract returns a complete synchronous
`Uint32Array`. Rectangle/lasso membership therefore remains exact on the CPU.
The selected overlay intersects that exact membership with the current rendered
sample on the GPU, bounding overlay work even when every source point is
selected. Hover uses the same sample membership, including per-subplot must-keep
representatives. Both the normal and selected layers refine together as zoom
reduces the visible range.

## Demo And Benchmark

- `/m-scatter?renderer=webgpu&points=1000000`, `points=10000000`, and `points=25000000` offer 1M,
  10M, and 25M deterministic datasets. On first use, the selected dataset is
  generated in a Web Worker; 250K-point coordinate and style pages are stored
  in versioned IndexedDB records and reused after reload. The route can delete
  each selected local dataset. Technical sampling and table-composition notes
  are available from the compact **Dataset details** disclosure. Switching
  dataset sizes performs a full-document navigation so the previous JavaScript
  and WebGPU resources are released before the next cached dataset is loaded.
- The demo overview links add a one-shot `?generate=auto`: a missing 1M
  dataset is generated behind a progress screen and the parameter is removed.
  Direct visits and 10M/25M keep the explicit Generate step. Generation and
  deletion of one dataset share a Web Lock across tabs where available.
- Changing the WebGPU route's X-axis column or switching between X values and
  X index also performs a full-document navigation. The target axis/mode stays
  URL-backed, while stale viewport ranges are cleared so the new representation
  starts from its correct default domain without overlapping old GPU resources.
- The route's **Single table** / **Multiple tables** control uses a
  full-document navigation and stores multiple-table mode as `?tables=multi`.
  That mode appends the same fixed 1,000-record secondary table generated for
  the WebGL2 mixed-table demo. Shared columns are merged with the selected
  primary size, while `secondarySignal` and `secondaryDrift` remain sparse
  secondary-only plots. `generate:data:local` emits this exact secondary table
  as a small sidecar, so the WebGPU route does not fetch or parse the 1M-record
  mixed-table JSON fixture.
- Browser and CLI generation share the same deterministic page builder. The
  compact format reconstructs the regular timestamp/overlap X column without a
  resident CPU or GPU X buffer.
- `?webgpuData=http` explicitly selects the paged HTTP loader for diagnostics.
  Browser-local generation is the default in development and production.
- The route's **Aggregation backend** selector recreates only the WebGPU plot
  instance and preserves the loaded data, viewport, selection, and styling.
  Its URL state is
  `aggregationBackend=auto|rust-wasm|typescript`, so identical bubble or
  heat-map views can be compared directly. A live status directly below the
  selector reports the implementation that is actually running and calls out
  TypeScript fallback explicitly; advanced diagnostics also show both the
  requested and active backend.
- `/m-scatter-fixture?renderer=webgpu` is the small direct-package fixture.

Generate HTTP diagnostic artifacts without constructing a JSON record array or
one monolithic binary buffer:

```sh
pnpm generate:data:webgpu
pnpm generate:data:webgpu:25m
```

The generator uses the same seeded record function and schema as the WebGL2
scatter-fast dataset. It writes 250,000-record binary pages under
`apps/demo/public/data`; generated pages are local artifacts and are ignored by
Git. Categorical/boolean Y columns use one byte per point, signal values use a
scaled 16-bit column, and the five style fields use one 32-bit record. Version 6
artifacts omit the derivable X column.
Coordinate/Y pages remain available on the CPU for exact selection and sampled
hover lookup. Separate
style pages prefetch one page ahead and stream directly into persistent GPU
style buffers. This compact layout is manifest version 6. Versions 2–5 remain
readable and are converted one bounded page at a
time; regenerate local artifacts with `pnpm generate:data:webgpu` to receive
the smaller files.

The route builds full two-dimensional hover indexes eagerly through one million
points. Larger inputs build compact exact-filter indexes with yielding passes,
avoiding three additional 32-bit point-index arrays. Paged routes also
avoid full-length table/record identity arrays; IDs and the single table name
remain lazy. GPU uploads drain after bounded groups of chunks to prevent queue
staging from accumulating a second large transient copy.

## Streaming Sources

`m-scatter-webgpu/adapters` supports live typed-column streams in addition to
the existing static `columns` API. The plot is created from the first non-empty
batch, later batches are appended to persistent GPU buffers with `writeBuffer`,
and rendering is coalesced by the existing animation-frame scheduler. A final
point count is not required: `expectedCount` is only a preallocation hint, and
known streams preallocate CPU and GPU storage while unknown streams grow CPU and
GPU capacity geometrically. `initialCapacity` can explicitly request a smaller
starting GPU allocation when that tradeoff is preferable.

While batches arrive, the renderer keeps the last completed cache usable for
zoom and pan and draws bounded representative previews of the newest loaded
prefix. Once the source explicitly completes, it submits the same exact/LOD
render policy used by a static dataset. This prevents pauses between expensive
batches from being mistaken for completion and avoids queuing several large
exact frames without changing the final point population or styling.

```ts
const plot = await createFastScatterWebgpuStreamingPlot(host, {
  dataSource: {
    batches: {
      async *[Symbol.asyncIterator]() {
        for await (const columns of applicationBatches) yield { columns };
      },
    },
    domain: preparedDomain,
    idAt: (sourceIndex) => `point-${sourceIndex}`,
    initialCapacity: 65_536,
    spec,
  },
  mode: 'pan',
  viewportPolicy: 'preserve',
});

await plot.interactive;
await plot.streaming.done;
const loadedColumns = plot.streaming.getColumns();
```

Batch numeric/style storage types must remain consistent. Batches arrive in
display order (`xOrder` is unsupported), and supplied `sourceIndex` values must
be contiguous global indices. Use `signal`, `plot.streaming.abort()`, or
`plot.dispose()` for cancellation. Without a prepared domain or explicit
viewport, the default `viewportPolicy: 'expand'` follows the growing domain.
Batches without finite coordinates leave that axis unchanged. The first
observed values replace the temporary range and establish the GPU encoding.
A lone timestamp becomes a local origin so nearby values remain distinct
on append. The stream adds margins after combining batch extrema. For
absolute millisecond timestamps, use `Float64Array` or `numericStorage: 'float64'`
on the record adapter.
If you provide a viewport with `expand`, a batch that extends X leaves any
still-empty Y axes at their supplied bounds, and vice versa.
Tracking stops as soon as the user changes the viewport, so an in-progress
pan or zoom is not reset by the next batch. Use `preserve` to keep the initial
viewport fixed even before the first interaction. Abort and transport failures
reject `plot.streaming.done`; if the plot remains mounted, its loaded prefix
leaves preview mode and receives the normal settled render.
The stream owns `columns`, `dataDomain`, and `spec`; other mutable plot options
remain available through `plot.update(...)`.

For the compact WebGPU style layout, a batch can provide `packedStyles` as one
32-bit word per point and the source can provide `maxPointSize`. A source-level
`idAt` resolver keeps global IDs lazy. These options avoid materializing the
expanded color, opacity, rotation, shape, size, and ID columns in high-volume
streams. Packed pages are released after upload to preserve that memory bound;
if the WebGPU device is lost after later pages arrive, recreate the stream-backed
plot because those released style pages cannot be replayed for device recovery.

The source is transport-neutral. For an HTTP JSON response, adapt its byte
stream without calling `response.json()`:

```ts
const response = await fetch('/api/points');
if (response.body === null) throw new Error('Missing response body');
const records = createFastScatterJsonRecordBatchSource(response.body, {
  batchSize: 16_384,
  schema,
});

const plot = await createFastScatterWebgpuStreamingPlot(host, {
  dataSource: createFastScatterWebgpuStreamSourceFromRecordBatches(records),
});
```

The record adapter and the known-count loader share one encoding per
stream. Category codes follow the schema order, then first appearance
across batches. Each `datetime-ns` axis uses its first valid timestamp
as the origin, even after batches of missing values. A missing value has
a `NaN` coordinate and an empty string in `epochNsValues`. Use
`numericStorage: 'float64'` for fine time offsets on Y. Without an explicit
ID or `idAt`, the ID is the global zero-based row index as a string.

Pass an `AbortSignal` as `signal` to cancel startup or a known-count load.
For a mounted live plot, `plot.streaming.abort()` keeps the loaded prefix
and `plot.dispose()` removes the chart. All three paths cancel the built-in
JSON reader and release its lock even when a read is stalled. Direct
iterator calls to `return()` and `throw()` also interrupt the read.
Neither a completed array nor a parse error waits for transport cleanup.
For custom iterators, implement `return()` to interrupt pending transport work.

`count` is optional on the live JSON/record bridge. Supply it when known to
preallocate storage and validate the final record total; omit it for an
open-ended response and let storage grow geometrically. The legacy
`createFastScatterWebgpuPlotFromDataSource` loader still requires a count because
it intentionally materializes final columns before plot creation. A prepared
`domain` also supplies stable high-precision GPU encoding ranges.

The older `createFastScatterWebgpuPlotFromDataSource` remains available for
callers that intentionally finish loading a known-count record stream before
creating the plot. `File.stream()`, NDJSON or binary framing can likewise be
decoded into typed batches; HTTP, WebSocket, and local producers all use the
same chart-facing contract.

The repository demo exercises this exact path with a capped Vercel Function at
`/api/webgpu-stream`: it passes `response.body` to the JSON record-batch adapter
and never calls `response.json()`. See the
[server-function streaming guide](https://github.com/MatthiasLettl/m-charts/blob/main/docs/server-function-streaming.md) for
the protocol, cost boundary, local development, and deployment checks.

Use the opt-in WebGPU smoke suite on Linux:

```sh
M_CHARTS_ENABLE_WEBGPU_E2E=1 pnpm test:e2e
```

The checked-in WASM payload is reproducible from the Rust source:

```sh
pnpm build:scatter-wasm
pnpm check:scatter-wasm
pnpm lint:rust
```

Run the dedicated benchmark on the stronger benchmark computer:

```sh
pnpm benchmark:scatter:webgpu -- --count 10000000 --frames 180 --runs 3
pnpm benchmark:scatter:webgpu -- --count 25000000 --visualization-mode bubble
pnpm benchmark:scatter:webgpu -- --count 25000000 --visualization-mode heatmap
```

Add `--max-frame-p95 16.7` when the named reference machine should enforce the
60 Hz p95 gate.

The benchmark reports cold route readiness (including the first completed settled
frame), rendered point count, upload and
cache bytes, coalesced frames, cached-frame use, viewport and point-size
submission latency, synthetic animation cadence, real wheel/pan submission
latency, refinement-contention latency, hover latency, long tasks, draw calls,
adapter diagnostics, cached/exact GPU time when supported, and median/p95/p99
animation-frame intervals, including the active rendered sample size and stride.
Aggregate-mode runs also report the Rust/WASM backend, one-time residency setup,
zero-copy build count/time, and linear-memory footprint.

The resident demo pipeline exposes finite scale/offset inputs, forward/backward
and grouped difference options, and independent color/opacity/size/shape/rotation
rules with all five glyphs. Rectangle/lasso completion opens keep-inside and
keep-outside actions. These filters freeze source-row membership so transformed
selections remain correct; repeated actions combine and each rule is removable.
See `CLIENT_DATA_VIEW.md` for ordering, shortcuts, and GPU validation commands.

### Client-view update guarantees

Client-view stage results and derived GPU buffers are retained when unchanged.
Queued GPU updates coalesce to the latest revision. Conditional styles preserve
unassigned source/theme channels, including live theme changes. Unsorted X and
nonfinite coordinate values use a stable display index without changing source
IDs. Transformed coordinates bypass source hover indexes until reset.
Streaming without a view grows its visibility mask along with point capacity;
streaming append with a creation-bound client view is rejected before mutation.
Subscriber failures are isolated via the optional `onListenerError` callback.
See [Client data views](CLIENT_DATA_VIEW.md) for optional worker evaluation,
batching, and the dedicated GPU regression command.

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

Scatter retains its selection menu and glyph channels. Transform toggles and
reordering refit the projected viewport, just like adding or removing transforms.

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
