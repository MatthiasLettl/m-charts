# Choosing a renderer

The framework-free `m-charts/plots` entry provides asynchronous factories for
scatter, histogram and parallel coordinates. Use it when the application can
await startup. Existing imports, including the short paths, `Fast` names and
WebGPU-specific entries, keep their original signatures and renderer choice.
No migration is required. The package is private. For source copies, import
from the copied `plots/index.js` as described in the
[source-copy guide](../../docs/source-copy-integration.md#automatic-renderer-selection).

## Mount a plot

Give the host a nonzero size. The example uses an existing HTML element.

```ts
import {
  createHistogramPlot, createDefaultHistogramBindings, createHistogramClientDataView,
} from 'm-charts/plots';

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
plot.on('selectionchange', ({ sourceIndices }) => console.log(sourceIndices));
view.addFilter({ id: 'upper-half', predicate: { field: 'score', op: 'gte', value: 0.5 } });
console.log(plot.renderer, plot.fallbackReason, plot.getDiagnostics());
// On unmount
plot.dispose();
```

| Creation option | Startup behavior |
| --- | --- |
| `renderer: 'auto'` or omitted | Prefer WebGPU. If unavailable or initialization fails, dispose the partial plot before trying WebGL2 in the same host. |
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

| Plot | Resident factory | Input | Streaming factory |
| --- | --- | --- | --- |
| Scatter | `createScatterPlot` | `columns`, `spec`, `viewport`, `mode`, `axisMode` | `createScatterStreamingPlot` |
| Histogram | `createHistogramPlot` | `columns` and `spec`, or pre-aggregated bars | `createHistogramStreamingPlot` |
| Parallel | `createParallelPlot` | `buffers: createParallelPlotBuffers(columns)` | `createParallelStreamingPlot` |

Both renderers accept the same compact parallel buffers. WebGL2 draws
instanced adjacent-axis segments, WebGPU can also aggregate density on the
GPU. Density, timestamp and representative-sampling settings tune WebGPU.
Visual sampling and antialiasing can differ. The shared interaction contract
covers brush payloads, per-axis viewports, undo, reset and hover matches within
3 CSS pixels. A fixed WebGL2 plot with original expanded buffers keeps the
single-record lookup at full extent. Scatter reference lines and their
callbacks work on both renderers.

## Resident data or streaming

- Create a resident view with `createScatterClientDataView({ columns })`,
  `createHistogramClientDataView({ columns })` or
  `createParallelClientDataView({ buffers })`. Attach it during creation.
  Mutate filters, transformations and styles on the view. Original row
  identities survive these edits. Recreate plot and view to change the source.
  See [Client Data Views](CLIENT_DATA_VIEW.md).
- For a stream pass `dataSource` with typed batches and matching metadata.
  Reuse the shapes from the [scatter](SCATTER_WEBGPU.md),
  [histogram](HISTOGRAM_WEBGPU.md) and [parallel](PARALLEL_WEBGPU.md) guides.
  Parallel requires full-stream domains. Histogram streams require raw rows.
  A stream owns its growing source, so it cannot attach a resident view.
- The first nonempty batch is retained during renderer selection. Fallback
  uses the same iterator and the same prefix. Await `plot.streaming.done` for
  completion. Use `streaming.abort()` to stop loading and keep the partial plot
  or `plot.dispose()` to release it. A supplied signal also stops loading.
  Appending parallel batches preserves selection and per-axis zoom history.
  [Viewport following](../../docs/streaming-viewport.md) works on both backends.
  Packed scatter style pages supplied separately from resident columns must
  be reproducible by `createPages()` for a retry.

## Computation

`aggregationBackend` is independent of the renderer and fixed at creation.
`auto` and `rust-wasm` prefer the shared embedded Rust/WebAssembly module.
Each chart owns its session. Unsupported data or unavailable WebAssembly
use TypeScript. `typescript` skips WASM. Read
`plot.getDiagnostics().aggregationBackend` after the operation of interest.

- Raw histograms index compatible typed columns for binning. Pre-aggregated
  bars skip raw binning. For scatter and histogram membership, selected
  source IDs outside the dense row range trigger exact TypeScript lookup.
- Scatter bubble and heat-map requests use the same builders on both
  renderers. The bubble display budget is one million aggregates per subplot.
  WASM arrays can be views into resident storage. Copy retained results
  before the next build. Omitting `aggregationBackend` on the original fixed
  WebGL2 scatter factory preserves its owned, uncapped TypeScript aggregates
  and representative colors.
- Parallel brush selection can use WASM for compatible columns up to two
  million rows. Larger inputs retain exact selection through the existing
  TypeScript or WebGPU-assisted paths. Client-view expressions run in TypeScript.
