# Histogram

Histogram is the WebGL2 histogram and bar-aggregation engine under
`packages/m-charts/src/m-histogram`. It supports raw per-record histogram mode,
pre-aggregated bar mode, stacked subplots, rectangle/lasso bin selection, hover,
measurement, bin-size requests, and typed event handoff to the host.

Both renderers support `clientView: { view }` on raw columns and
`aggregationBackend: 'auto' | 'rust-wasm' | 'typescript'` at creation.
The neutral entry defaults to `auto` and prefers Rust/WASM with a TypeScript
fallback. Both scope named bin sizes to their subplot. Omitting the option on
the fixed WebGL2 entry keeps the original TypeScript helper, including its
parameter-wide default for other subplots using the same parameter.
The neutral entry also exports `normalizeHistogramBarSeries`. Pre-aggregated
bars bypass raw binning and report `'external'` in
`plot.getDiagnostics().aggregationBackend`. See [Choosing a renderer](PLOTS.md)
for the streaming and automatic factories.

This document is the human-facing API guide. Keep
[llms.md](llms.md#histogram-reference) as the detailed reference for full
command signatures, event payload types, provenance, and bin-size planning
notes.

For the compatible WebGPU renderer, asynchronous lifecycle, Rust/WASM
aggregation, and migration guidance, see
[HISTOGRAM_WEBGPU.md](HISTOGRAM_WEBGPU.md). Existing integrations keep this
histogram contract and switch the constructor entry point.

Hover and measurement `canvasPoint` anchors are centered on the visible portion
of the bar clipped to its subplot. Zooming or panning therefore keeps inspection
anchors inside the correct subplot in both renderers.

## Source-Copy Imports

For public source-copy integration, copy `plot-engine` and `client-data-view` plus
`m-histogram/core` and `m-histogram/engine` into the host app. Add
`m-histogram/adapters` or `m-histogram/react` only when the host uses those
optional helpers. Import from copied `core` and `engine` paths:

```ts
import {
  buildHistogramAggregation,
  createDefaultHistogramViewport,
  type HistogramColumns,
  type HistogramPlotSpec,
} from './vendor/m-charts/m-histogram/core/index.js';
import {
  createDefaultHistogramBindings,
  createHistogramPlot,
} from './vendor/m-charts/m-histogram/engine/index.js';
```

Avoid importing from the chart top-level barrel in framework-neutral docs or
source-copy hosts because optional helpers can be copied independently.

## Minimal Example

```ts
const host = document.querySelector<HTMLDivElement>('#histogram');
if (!host) throw new Error('Missing #histogram');

const columns: HistogramColumns = {
  ids: ['row-1', 'row-2', 'row-3'],
  sourceIndex: new Uint32Array([0, 1, 2]),
  valuesByParameter: {
    latency: new Float32Array([12, 20, 35]),
  },
};

const spec: HistogramPlotSpec = {
  mode: 'histogram',
  parameters: [
    { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
  ],
  subplots: [
    { id: 'latency', label: 'Latency', parameterKey: 'latency' },
  ],
};

const binSizes = [
  { binSize: 10, mode: 'continuous', parameterKey: 'latency', subplotId: 'latency' },
] as const;
const initialAggregation = buildHistogramAggregation(columns, {
  binSizes,
  plotSpec: spec,
});
const viewport = createDefaultHistogramViewport(initialAggregation);
const aggregation = buildHistogramAggregation(columns, {
  binSizes,
  plotSpec: spec,
  viewport,
});

const plot = createHistogramPlot(host, {
  aggregation,
  binSizes,
  columns,
  mode: 'zoom',
  spec,
  viewport,
});

const bindings = plot.use(createDefaultHistogramBindings({
  inputElement: host.parentElement ?? host,
  suppressContextMenu: true,
}));

plot.on('binsizeadjustrequest', ({ delta, binSize }) => {
  console.log('host decides next bin size', delta, binSize);
});

// Later:
bindings.dispose();
plot.dispose();
```

## Data Contract

Raw histogram mode uses `columns` and computes visible bins from the current
viewport and `binSizes`. Bar mode uses a prebuilt `aggregation`, usually from
`normalizeHistogramBarSeries(...)`.

Required raw data:

- `columns.ids`: stable row IDs.
- `columns.valuesByParameter`: arrays keyed by `HistogramParameterSpec.key`.
- `spec.mode: 'histogram'`.
- `spec.parameters[]`: `key`, `kind`, and `label`; categories for categorical
  axes when useful.
- `spec.subplots[]`: `id`, `label`, and `parameterKey`.

Optional data:

- `sourceIndex`, `recordIdentityBySourceIndex`, and `tableBySourceIndex` for
  source materialization and provenance.
- `color` plus `colorFormat: 'rgba8' | 'rgba32'` for color-stacked raw bars.
- `displayFields` and `parameters` for host display metadata.

Supported parameter kinds are `numeric`, `datetime-ns`, `categorical`, and
`boolean`. Source-index membership may be unavailable in bar mode when bins are
query-only aggregates.

## Required Options And Updates

`createHistogramPlot(...)` requires `spec`. In practice, pass either raw
`columns` plus `aggregation`/`binSizes`, or a bar-mode `aggregation`.
Common optional state includes `viewport`, `mode`, `axisMode`,
`focusedSubplotId`, `selectedSourceIndices`, `hoverSourceIndex`, and `theme`.

Use `plot.update(partialOptions)` for controlled host state: data,
aggregation, viewport, selected source indices, hover source, theme, and
renderer options. Use `plot.commands.*` for user intents. Commands emit typed
events when observers need to react.

For a raw histogram without a client view, replace data with a fresh
`columns` object. After refilling existing arrays, call
`plot.update({ columns: { ...columns } })` to refresh values, row IDs,
colors and the visibility mask. Finish any pending row lookup with
`plot.commands.materializeSelectionSourceIndices()` before overwriting the
old buffers. With a client view attached, keep the source immutable and
apply filters and styles through the view. On fixed WebGL2, set
`aggregationBackend` explicitly at creation to reuse unchanged sorted
indexes across these edits. Omitting it keeps the original TypeScript
helper, which sorts again on each edit. Setting `aggregationBackend` to
`'typescript'` enables index reuse and scopes named bin sizes to their subplot.

The same bin can contain different rows after a filter, transformation,
stream append or horizontal zoom. The plot clears the old hover and marker
silently when it displays new rows, commits a new X range for the hovered
subplot or receives new columns, bars or bin sizes through `plot.update`.
Style-only client view edits keep the hover and refresh its color stack.

Read `plot.commands.getStateSnapshot().hover` after an edit to refresh a
custom tooltip immediately. The next `hoverAtPoint` reports current counts
and available samples even in the same bin. If the pointer misses or the
host calls `clearHover()` before another hit, listeners receive one
`hoverchange` event with a `null` payload. This also applies when the same
update resets `hoverSourceIndex` and changes the hovered bin. Updating
`hoverSourceIndex` alone stays silent.

Set `subplotId: ''` in a continuous bin-size entry to share a width across
subplots of that parameter. A named setting overrides the default.
If a setting occurs more than once for the same subplot and parameter,
the last continuous entry controls both binning and adjustment requests.
`setBinSizes` and `update({ binSizes })` preserve X zoom and refit the Y
axis only where the requested width changes. An explicit `viewport` wins
in the same update. A wheel request for a shared width identifies the
specific subplot under the pointer. The host can adjust just that subplot
or update the shared default.

Custom `HistogramAggregationProvider` implementations can omit `binSizeScope`.
The engine then preserves the original rows before any visible width change.
If the provider omits `continuousBinResolution`, the engine uses the
requested widths to decide which count axes to refit.
Providers matching the built-in rules can specify `'subplot'` for independent
named widths or `'parameter'` for the legacy inheritance rule. This lets
unaffected selections stay lazy.

Lifecycle:

1. Create a sized host DOM element.
2. Build a `HistogramPlotSpec` and raw columns or bar aggregation.
3. Build initial aggregation and viewport.
4. Create the plot and attach bindings with `plot.use(...)`.
5. Subscribe with `plot.on(...)`.
6. Rebuild aggregation or call `setBinSizes(...)` when bin-size policy changes.
7. Dispose subscriptions, bindings, then `plot.dispose()`.

## Default Interactions

These are owned by `createDefaultHistogramBindings`, not by the renderer. The
binding listens on `inputElement`, or the host parent/host if omitted.

| Input | Default action |
| --- | --- |
| Left drag in a subplot | Rectangle zoom; axis mode follows drag direction. |
| `Alt` + `Shift` + left drag | Force combined X/Y rectangle zoom. |
| Wheel over histogram subplot | Request continuous bin-size adjustment. |
| `Alt` + wheel | Zoom X axis. |
| `Shift` + wheel | Zoom Y axis; horizontal wheel delta is used when vertical delta is zero. |
| `Ctrl` + wheel | Zoom X and Y axes. |
| Right drag | Rectangle bin selection, replacing current selection. |
| `Ctrl` + right drag | Append rectangle bin selection. |
| `Space` + right drag or `mode: 'lasso'` | Lasso bin selection. |
| `Space` + `Ctrl` + right drag | Append lasso bin selection. |
| `Shift` + pointer move | Temporary bin hover inspection. |
| `Shift` + right drag | Measurement guide between bins. |
| Middle drag | Pan X/Y. |
| Middle click | Emit `viewportundorequest` with source `pointer`. |
| `Q` | Emit `viewportundorequest` with source `keyboard`. |
| `Escape` | Clear committed selection overlays and selection. |
| One finger drag | Rectangle zoom; axis mode follows drag direction. |
| Two fingers | Zoom and pan X/Y. |
| Tap | Inspect the bin. |
| Hold, then drag | Rectangle bin selection, or lasso with `mode: 'lasso'`. |
| Double tap | Emit `viewportundorequest` with source `pointer`. |

Every gesture can run another action, only report a `gesture` event, or be off.
See [GESTURES.md](GESTURES.md), also for scrolling the page over a plot.

`Space` lasso mode ignores editable targets (`input`, `select`, `textarea`, or
`contenteditable`). `Q` and `Escape` are not ignored by default; gate bindings
or prevent events in host-owned text inputs and popovers if needed.

The demo route also owns controls for histogram/bar mode, raw bin size, URL
state, export panels, and diagnostics. Those are not library responsibilities.

## Commands And Events

Most used commands:

- Lifecycle: `render`, `resize`, `getCanvas`, `getHostElement`,
  `getOverlayElement`, `getRenderSnapshot`, `getStateSnapshot`, `getLayout`,
  `getSpec`.
- Geometry: `getPlotRectAtPoint`, `getBinAtPoint`, `queryBinsInRectangle`,
  `queryBinsInLasso`.
- Viewport: `setViewport`, `zoomAtPointer`, `zoomToRectangle`, `panFromDrag`,
  `requestViewportUndo`.
- Selection/materialization: `selectRectangle`, `selectLasso`, `selectBins`,
  `clearSelection`, `materializeSelectionSourceIndices`,
  `materializeVisibleMembership`.
- Bin sizing: `requestBinSizeAdjust`, `setBinSizes`.
- Hover/measurement: `hoverAtPoint`, `clearHover`, `setMeasurement`.
- Overlays and cursor: `setOverlays`, `clearOverlays`, `getOverlays`,
  `setCursorState`, `setActivePlot`.

Important events:

- `viewportchange`: `{ viewport, reason, phase }`.
- `layoutchange`: `{ layout, reason }` after a resize (`'resize'`), an
  `update()` (`'update'`) or `setBinSizes` (`'binsizes'`). Plot rects or
  ranges may have moved.
- `selectionchange`: selected bin descriptors, source indices, materialization
  status, selected source/bin counts, selection kind/tool, viewport, and
  query-ready filters.
- `hoverchange` and `measurementchange`.
- `brushstart`, `brushpreview`, `brushcommit`, `brushcancel`: brush target,
  shape, CSS geometry, modifiers, bin descriptors, ranges, phase, source, and
  default action.
- `binsizeadjustrequest`: host handoff for bin-size policy; apply app policy,
  call `setBinSizes(...)` or rebuild aggregation, and optionally materialize
  visible membership after wheel bursts settle.
- `overlaychange`, `activeplotchange`, `cursorchange`,
  `viewportundorequest`, `metrics`, `renderstatechange`, `contextlost`,
  `contextrestored`.

Selection filters are the backend-query handoff. Do not infer query predicates
from overlay DOM.

## Default Axes

`createDefaultHistogramAxes(options?)` is an opt-in, framework-free binding
that draws each subplot's frame, grid lines, x and count tick labels and a
rotated count title as SVG. It works with both renderers and every factory
that returns a histogram instance:

```ts
import { createDefaultHistogramAxes, createHistogramPlot } from '@matthiaslettl/m-charts';

const plot = await createHistogramPlot(host, { columns, spec, binSizes });
const axes = createDefaultHistogramAxes({ title: false });
const attached = plot.use(axes);
axes.update({ yTickCount: 3 }); // merges options and redraws every attached plot
// Later: attached.dispose() removes the SVG. plot.dispose() also removes it.
```

Use either these axes or your own axis UI, not both. The axes redraw on
`viewportchange` (including drag previews) and `layoutchange`, and reuse their
tick nodes while panning.

Options, all optional:

| Option | Default | Effect |
| --- | --- | --- |
| `xTickCount` | one per 84 px of width (140 px for datetimes), 2-5 | Fixed x tick count. Categories always get one tick each. |
| `yTickCount` | `5` | Count axis tick count. |
| `formatTick(tick)` | built-in label | Return the label for `{ axis, value, label, subplotId, parameter, parameterKey, rect }`. On continuous x axes, interior ticks that repeat a shown label are dropped. |
| `title` | `# <label> (<unit>)` | A string for every subplot, `false` to hide, or a function of the subplot. |
| `className` | none | Extra class on the root `<svg>`. |

`createDefaultHistogramAxes()` returns a `DefaultHistogramAxes` binding with
`attach(plot)`, `update(options)` and `redraw()`. One binding can serve several
plots: `update()` merges the options and redraws each attached plot, and
`redraw()` forces a redraw, such as after a host CSS change. `plot.use(axes)`
returns the Disposable for that plot.

The SVG is appended to `plot.overlayElement` with `pointer-events: none`.
Elements carry presentation attributes based on `currentColor`, so they render
without CSS. Frames and grid lines use a translucent
`color-mix(in srgb, currentColor N%, transparent)` stroke rather than
`stroke-opacity`, so a CSS `stroke` replaces the default alpha instead of
multiplying with it. CSS rules on these classes override them:

| Class | Element |
| --- | --- |
| `histogram-fast-overlay` | Root `<svg>` (`data-testid="histogram-default-axes"`). |
| `histogram-fast-overlay-plot-frame` | Subplot frame `<rect data-plot-id>`. Its parent `<g>` holds that subplot's ticks. |
| `histogram-fast-overlay-grid-line` | Grid `<line>` per tick. |
| `histogram-fast-overlay-x-label` | X tick `<text>`. |
| `histogram-fast-overlay-y-label` | Count tick `<text>`, squeezed horizontally when long. |
| `histogram-fast-overlay-axis-title` | Rotated count title `<text>`. |

The same tick and title helpers are exported for custom axes:
`createHistogramAxisTicks`, `createHistogramCountTicks(range, count?)`,
`formatHistogramAxisTitle` and `formatHistogramCountAxisTitle`. Read geometry
with `plot.commands.getLayout()` and the spec with `plot.commands.getSpec()`.

## Overlays And Host UI

The engine owns WebGL drawing and emits plain overlay descriptors. The host owns
rendering those descriptors in DOM, SVG, React, canvas, or another UI layer.

Histogram overlay kinds include `rectangle-zoom`, `rectangle-selection`,
`lasso`, `committed-selection`, `color-rule-brush`, `hover-guide`,
`measurement-guide`, `cursor-tooltip`, and `custom`.

The host is responsible for sidebar UI, popovers, URL state, exports,
generated data loading, and diagnostics. Axes are the host's too, unless it
opts into [Default Axes](#default-axes). The demo route shows one
integration style; it is not the package API.

## Performance And Workers

Keep raw values in typed arrays where possible. Debounce continuous bin-size
changes and avoid materializing source indices on every wheel event. Large
rectangle/lasso selections can report `sourceIndicesStatus: 'pending'`; call
`plot.commands.materializeSelectionSourceIndices()` for selection filters,
export or detail panels. The result uses sorted, unique source indices even
when several selected bins contain the same rows. A deferred gesture keeps
its original viewport and bin sizes. Drag previews and offscreen selections
stay lazy. When a committed zoom or bin change affects a visible selection,
the engine can cache the original row indices to draw the exact highlight.
This emits no extra selection event. New rows streamed into the same bins
stay unselected.

For raw columns, `selectBins` returns the matching rows immediately, even
after a wheel zoom. Appending bins or explicit indices resolves a pending
gesture before combining the rows. Listeners receive one change with sample
IDs from the union. Selection and hover look up `ids[sourceIndex]` first.
For sparse external indices without an ID at that position, they use the
ID of the corresponding local row in `columns.sourceIndex`.
For supplied bars without membership, the result stays
`unavailable`. If you brush count-only bars and then append explicit row
indices, treat `selectedSourceCount` as an upper bound. An appended row may
already belong to a selected bar. Only `sourceIndicesAvailable: true`
guarantees a unique row count.

The `render` metric `selectedSourceCount` sums highlights across visible
bars. A selected row can appear once in each subplot. Use the materialized
selection event for the number of unique rows.

Use `materializeVisibleMembership()` after settled raw bin-size changes
when the host needs source membership for visible bins.

Histogram currently has no dedicated worker source requirement. If a host moves
aggregation into its own worker, keep the same command/event handoff and push
the resulting aggregation back through `plot.update(...)` or `setBinSizes(...)`.
