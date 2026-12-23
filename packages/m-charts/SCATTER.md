# Scatter

Scatter is the WebGL2 XY plot engine under `packages/m-charts/src/m-scatter`.
It supports stacked subplots sharing one X column, point/bubble/heatmap modes,
rectangle and lasso selection, hover inspection, measurements, point markers,
application-owned X reference lines,
navigator range control, and typed event handoff to the host application.

Pass `clientView: { view }` to filter, transform and style resident data.
Plots sharing immutable client-view buffers reuse their X and source-row
indexes. After the last bound plot is disposed, a new mount checks the arrays
again. The [record adapter](SCATTER_WEBGPU.md#streaming-sources) keeps category
codes, datetime origins and generated IDs consistent across batches.
The fixed WebGL2 factory keeps its owned TypeScript bubble and heat-map
results by default. Set `aggregationBackend: 'auto'` to use the shared
WASM/TypeScript builders and the bounded bubble display budget. For automatic
renderer selection or typed streams use [the asynchronous factories](PLOTS.md).

For the WebGPU renderer that reuses this data, engine, command, event, binding,
and overlay contract, see [SCATTER_WEBGPU.md](SCATTER_WEBGPU.md). Existing
WebGL2 integrations can add the WebGPU source folders and switch only the
factory import; the source-copy and fallback procedure is documented under
[Migrating An Existing WebGL2 Scatter](https://github.com/MatthiasLettl/m-charts/blob/main/docs/source-copy-integration.md#migrating-an-existing-webgl2-scatter).

This document is the human-facing API guide. Keep
[llms.md](llms.md#scatter-reference) as the detailed reference for full command
signatures, event payload types, provenance, and migration notes.

## Source-Copy Imports

For public source-copy integration, copy `plot-engine`, `client-data-view` and `xy-plot` plus
`m-scatter/core` and `m-scatter/engine` into the host app. Add
`m-scatter/adapters`, `m-scatter/workers`, or `m-scatter/react` (color rules) only when the
host uses those optional helpers. Import from copied `core` and `engine` paths:

```ts
import {
  calculateScatterDomain,
  createDefaultScatterViewport,
  type ScatterPlotSpec,
  type ScatterDisplayColumns,
} from './vendor/m-charts/m-scatter/core/index.js';
import {
  createDefaultScatterBindings,
  createScatterPlot,
} from './vendor/m-charts/m-scatter/engine/index.js';
```

In source-copy hosts, prefer the engine barrel. The chart top-level barrel also
re-exports adapters, workers and the framework-free color-rule helpers, so it
pulls in more folders.

## Minimal WebGL2 Example

```ts
const host = document.querySelector<HTMLDivElement>('#scatter');
if (!host) throw new Error('Missing #scatter');

const columns: ScatterDisplayColumns = {
  ids: ['row-1', 'row-2', 'row-3'],
  x: new Float32Array([1, 2, 3]),
  xKey: 'time',
  y: { latency: new Float32Array([12, 20, 15]) },
  sourceIndex: new Uint32Array([0, 1, 2]),
};

const spec: ScatterPlotSpec = {
  xLabel: 'Time',
  plots: [{ id: 'latency', label: 'Latency', yKey: 'latency' }],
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

const bindings = plot.use(createDefaultScatterBindings({
  inputElement: host.parentElement ?? host,
  suppressContextMenu: true,
}));

const unsubscribeSelection = plot.on('selectionchange', (event) => {
  console.log(event.selectedCount, event.sourceIndices);
});

// Later, when the route/component unmounts:
unsubscribeSelection();
bindings.dispose();
plot.dispose();
```

## Data Contract

`columns.ids`, `columns.x`, every `columns.y[key]`, and optional style arrays
must describe the same source-order record set. `sourceIndex` maps displayed
rows back to host records; omit it only when display order equals source order.
Use `recordIdentityBySourceIndex` and `tableBySourceIndex` when the host needs
provenance in events.

Required data:

- `ids`: stable row IDs.
- `x`: `Float32Array` or `Float64Array`. For absolute milliseconds use
  `Float64Array`. Both renderers can shift large coordinates before upload
  to retain small differences. For nanoseconds keep using the schema's
  explicit time origin and encoded offsets.
- `y`: record of Y arrays keyed by plotted parameter.
- `spec.xLabel` and `spec.plots[]` with `id`, `label`, and `yKey`.

Optional style data for point mode:

- `color` plus `colorFormat: 'rgba8' | 'rgba32'`.
- `opacity` in `0..1`.
- `size` in CSS px before `pointSizeScale`.
- `rotation` in radians. Buffer helpers also expose `rotationRadians` and
  `rotationDegrees` for the host. For hand-built columns, set `rotation`.
- `shape` using `FAST_SCATTER_SHAPE_CODES`.

Keep records sorted by nondecreasing X where possible. Hover, selection,
visible summaries, and aggregation reuse a shared index on unordered X.
For new coordinates or source mappings, pass a new columns object to
`plot.update({ columns })`. A replacement refreshes the X and source indexes
even when it reuses typed arrays. The same applies after disposing and
recreating a plot. Refresh any explicit `xOrder` and `hoverIndex` as well.
The library leaves your row order intact.

For resident columns, `activeMask` is an optional `Uint32Array` with one bit
per row. A set bit makes that row visible. Pass a new columns object after
changing a mask or refilling its coordinate arrays. When using a `clientView`,
keep the source immutable and change visibility through the view instead.
For sparse external source IDs, event samples and exports use the ID at
the displayed row when there is no entry at the external index.

## Required Options And Updates

`createScatterPlot(...)` requires `columns`, `spec`, `viewport`, `mode`, and
`axisMode`. Common optional state includes `visualizationMode`,
`selectedSourceIndices`, `hoverSourceIndex`, `focusedPlotId`, `pointSizeScale`,
`opacityScale`, `heatmapBinSizePx`, `heatmapPalette`, `aggregation`, and
`theme`.

Use `plot.update(partialOptions)` for controlled host state: new data, restored
viewport, selected IDs, hover source, theme, renderer options, and aggregation.
Use `plot.commands.*` for user intents and product actions. Commands emit typed
events where observers need to react.

Lifecycle:

1. Create a sized host DOM element.
2. Build typed columns and a plot spec.
3. Compute or restore an initial viewport.
4. Create the plot and attach bindings with `plot.use(...)`.
5. Subscribe with `plot.on(...)` and unsubscribe when observers unmount.
6. Reconcile host state through `plot.update(...)`.
7. Dispose subscriptions, bindings, any external worker controllers, then
   `plot.dispose()`.

## Default Interactions

These are owned by `createDefaultScatterBindings`, not by the renderer itself.
The binding listens on `inputElement`, or the host parent/host if omitted.

| Input | Default action |
| --- | --- |
| Left drag in a subplot | Rectangle zoom; axis mode follows drag direction. |
| `Alt` + `Shift` + left drag | Force combined X/Y rectangle zoom. |
| Wheel | Request point-size adjustment, or heatmap bin-size adjustment in heatmap mode. |
| `Alt` + wheel | Zoom X axis. |
| `Shift` + wheel | Zoom focused subplot Y axis; horizontal wheel delta is used when vertical delta is zero. |
| `Ctrl` + wheel | Zoom X and Y axes. |
| Right drag | Rectangle selection, replacing current selection. |
| `Ctrl` + right drag | Append rectangle selection. |
| `Space` + right drag or `mode: 'lasso'` | Lasso selection. |
| `Space` + `Ctrl` + right drag | Append lasso selection. |
| `Shift` + pointer move | Temporary point or aggregate inspection. |
| `Shift` + right drag | Measurement guide from the hovered point/aggregate. |
| Left double-click point | Toggle a point marker in point mode. |
| Configured reference-line create gesture | Emit `referencelinecreaterequest` at an arbitrary X position. |
| Left drag near a draggable reference line | Move it with overlay-only previews when reference-line gestures are enabled. |
| Middle drag | Pan X/Y. |
| Middle click | Emit `viewportundorequest` with source `pointer`. |
| `Q` | Emit `viewportundorequest` with source `keyboard`. |
| `Escape` | Clear committed selection and point markers. |
| One finger drag | Rectangle zoom; axis mode follows drag direction. |
| Two fingers | Zoom and pan X/Y. |
| Tap | Inspect the point or aggregate, or show the details of a reference line. |
| Hold, then drag | Rectangle selection, or lasso with `mode: 'lasso'`. |
| Double tap | Emit `viewportundorequest` with source `pointer`. |

Every gesture can run another action, only report a `gesture` event, or be off.
See [GESTURES.md](GESTURES.md), also for scrolling the page over a plot.

`Space` lasso mode ignores editable targets (`input`, `select`, `textarea`, or
`contenteditable`). `Q` and `Escape` are not ignored by default; gate bindings
or prevent events in host-owned text inputs and popovers if needed.

Additional app-owned shortcuts are not scatter engine defaults; implement them
in the host by calling commands or `plot.update(...)`.

Reference-line creation is opt-in and configurable. The WebGPU demo uses
`Alt`/`Option` + double-click to request creation, unmodified left drag within a
7 CSS-pixel hit tolerance to move a draggable line, and `Shift` + hover to show
details:

```ts
plot.use(createDefaultScatterBindings({
  referenceLineGestures: {
    create: { button: 0, modifiers: { altKey: true } },
    drag: { button: 0, hitToleranceCssPx: 7 },
    hover: { hitToleranceCssPx: 7, modifiers: { shiftKey: true } },
  },
}));
```

Starting a drag in the reference-line hit corridor moves that line and takes
priority over rectangle zoom. A brush that starts elsewhere can cross a line
without being interrupted. Set `drag: false`, require modifiers, or set
`draggable: false` on a line when the host wants brushes to start on it.

## Commands And Events

Most used commands:

- Lifecycle: `render`, `resize`, `getCanvas`, `getHostElement`,
  `getOverlayElement`, `getRenderSnapshot`, `getStateSnapshot`.
- Layout: `getLayout` returns the plot, chart and navigator rects plus the
  spec, focused plot, viewport, `xKey` and `axisByColumn` that axes draw from.
- Viewport: `setViewport`, `zoomAtPointer`, `zoomToRectangle`, `panFromDrag`,
  `dragNavigator`, `requestViewportUndo`.
- Selection: `selectRectangle`, `selectLasso`, `clearSelection`, and
  `selectRectangleAsync` and `selectLassoAsync`, which do not block the page.
  See [LINKED_PLOTS.md](LINKED_PLOTS.md#select-without-blocking-the-page).
- Hover/measurement/markers: `hoverAtPoint`, `clearHover`,
  `setHoverSourceIndex`, `setMeasurement`, `togglePointMarker`,
  `clearPointMarkers`.
- Reference lines: `getReferenceLines`, `setReferenceLines`,
  `setReferenceLineValue`, `getReferenceLineAtPoint`,
  `requestReferenceLineCreate`, and `setReferenceLineHover`.
- Overlays and cursor: `setOverlays`, `clearOverlays`, `getOverlays`,
  `setCursorState`, `setActivePlot`.
- Requests: `requestPointSizeAdjust`, `requestHeatmapBinSizeAdjust`.
- Aggregation: `getAggregation`.

Important events:

- `viewportchange`: `{ viewport, reason, phase }`.
- `viewportrender`: `{ viewport }` after the renderer drew a frame. WebGPU
  can draw a drag preview a frame or more after its `viewportchange`; follow
  this event to keep custom overlays in step with the points.
- `layoutchange`: `{ layout, reason }`. `reason` is `resize` when the host
  size changes, `update` when `update()` changes the spec, columns,
  focused plot, navigator height or viewport, and `data` when streamed batches
  change the columns' axis metadata (for example new categories).
- `selectionchange`: source indices, selected count, selected ID samples,
  selection kind/tool, viewport, and query-ready filters.
- `hoverchange`: active point or aggregate, source index, labels, canvas point,
  distance, and lookup timing.
- `measurementchange`: reference/current measurement points.
- `referencelinecreaterequest`: proposed encoded X value, formatted value,
  X key, subplot, and canvas point. The host assigns an ID and adds the line.
- `referencelinechange`: `start`, RAF-coalesced `preview`, `commit`, or
  `cancel` with previous/current values and pointer/programmatic source.
- `referencelinehoverchange`: line, formatted value, subplot, pointer anchor,
  and whether the configured detail gesture is active.
- `brushstart`, `brushpreview`, `brushcommit`, `brushcancel`: brush target,
  shape, CSS geometry, modifiers, range, phase, source, and default action.
- `overlaychange`, `activeplotchange`, `cursorchange`.
- `pointsizeadjustrequest` and `heatmapbinsizeadjustrequest`: host handoffs;
  apply host policy, then call `plot.update(...)`.
- `viewportundorequest`, `metrics`, `renderstatechange`, `contextlost`,
  `contextrestored`.

Selection filters are the backend-query handoff. Do not infer query predicates
from overlay DOM.

## Overlays And Host UI

The `m-scatter` engine owns WebGL2 drawing and emits plain overlay descriptors.
The host owns rendering those descriptors in DOM, SVG, React, canvas, or
another UI layer. The WebGPU factory retains the same descriptor contract and
shared host/canvas CSS hooks.

Scatter overlay kinds include `rectangle-zoom`, `rectangle-selection`, `lasso`,
`committed-selection`, `color-rule-brush`, `hover-guide`, `measurement-guide`,
`cursor-tooltip`, `navigator`, `out-of-range-markers`, `point-marker`, and
`reference-line`.

## Default Axes

`createDefaultScatterAxes(options?)` draws framework-free SVG axes on either
renderer. It returns a `DefaultScatterAxes` binding with `attach(plot)`,
`update(options)` and `redraw()`. Pass it to `plot.use()`; the returned
disposable removes the SVG. One binding can serve several plots. Use either
these axes or your own, not both.

```ts
import { createDefaultScatterAxes, createScatterPlot } from '@matthiaslettl/m-charts';

const plot = await createScatterPlot(host, { columns, spec, viewport, mode: 'pan', axisMode: 'xy' });
const axes = createDefaultScatterAxes({ yTickCount: 4 });
const attached = plot.use(axes);
axes.update({ xTitle: 'Time (s)' }); // merges options, redraws every plot
axes.redraw(); // for example after state read by formatTick changed
// Later: attached.dispose();
```

The axes follow resize, `focusedPlotId`, spec and column changes, streamed
batches and committed viewports. During drags and wheel previews they move
with the frames the renderer draws (`viewportrender`), so they never run ahead
of the points. They draw a frame, grid,
ticks, tick labels, a shared X title under the last subplot and one rotated
Y title per subplot. Datetime X axes append the shared UTC date to the title.

Options, all optional:

| Option | Default | Effect |
| --- | --- | --- |
| `xTickCount` | 5, or 3 below 360 CSS px | X ticks per subplot |
| `yTickCount` | 3 | Y ticks per subplot, at most 3 below 96 CSS px |
| `formatTick` | built-in | `({ axis, value, label, plotId, columnKey, encodedAxis }) => string` |
| `xTitle` | `spec.xLabel` | Title string, or `false` to hide |
| `yTitle` | each plot's `label` | One title for every subplot, or `false` to hide |
| `hitRegions` | `true` | Transparent per-plot rects with viewport data attributes |
| `className` | none | Extra class names on the root `<svg>` |

To change options later, call `axes.update(partialOptions)`; it merges them and redraws.

The SVG is the first child of `plot.overlayElement`, with
`pointer-events: none`. Elements use `currentColor` presentation attributes,
so they read on light and dark hosts without CSS. Any CSS rule on these
classes overrides them:

| Class | Element |
| --- | --- |
| `scatter-fast-overlay` | Root `<svg>` (`data-testid="scatter-fast-overlay"`) |
| `scatter-fast-hit-region` | Plot rect with `data-plot-id`, `data-plot-index`, `data-y-key`, `data-x-min/max`, `data-y-min/max` |
| `scatter-fast-overlay-plot-frame` | Plot frame |
| `scatter-fast-overlay-grid-line` | Grid lines |
| `scatter-fast-overlay-axis-line`, `scatter-fast-overlay-axis-tick` | Axis lines and tick marks |
| `scatter-fast-overlay-x-label`, `scatter-fast-overlay-y-label` | Tick labels |
| `scatter-fast-overlay-axis-title` with `scatter-fast-overlay-x-title` or `scatter-fast-overlay-y-title` | Titles |

Each subplot is a `<g data-testid="scatter-fast-overlay-plot-<id>">`. Hit
regions ignore pointer events unless your CSS sets `pointer-events`.

## X Reference Lines

Reference lines are distinct from point markers. Point markers are tied to a
source index, show point values, work only in point mode, and are cleared by
the point-marker commands or `Escape`. Reference lines are application-owned,
use arbitrary X-axis positions, work in point/bubble/heat-map modes, may span
all or selected subplots, and persist until the host replaces or removes them.

```ts
const referenceLines: FastScatterReferenceLine[] = [
  {
    axis: 'x',
    draggable: true,
    id: 'video-playhead',
    label: 'Playback',
    style: { color: '#d9485f', dash: [7, 5], widthCssPx: 1.5 },
    value: encodedTimestamp,
  },
];

plot.commands.setReferenceLines(referenceLines);

// High-frequency playhead update: overlay only, no renderer/GPU draw.
plot.commands.setReferenceLineValue({
  id: 'video-playhead',
  value: nextEncodedTimestamp,
});
```

`value` is always a finite number in the same encoded coordinate space as
`columns.x` and `viewport.x`. Numeric axes use their numeric coordinate;
categorical/boolean axes use encoded category coordinates; `datetime-ns` axes
use the schema encoder's millisecond offset from `datetimeOriginNs`. Use the
axis metadata and `formatFastScatterAxisValue(...)` for display, and keep raw
timestamp-to-encoded conversion explicit in the host to avoid confusing epoch
numbers with encoded offsets.

Persist canonical application values rather than axis-specific encoded offsets
when a reference can be shown against more than one X column. For example, a
database record can store an absolute nanosecond timestamp plus an application
semantic dimension such as `experiment-time`. When the active X axis changes,
the host should retain the record, project it through that axis's
`datetimeOriginNs` and `encodedScaleMs` when the semantic dimension is
compatible, and omit it from `setReferenceLines(...)` while it is incompatible.
Do not delete a persistent reference merely because the current X column cannot
display it. Physical column names and axis kinds alone are not always semantic
compatibility identifiers: two timestamp columns may share a timeline, while
two other timestamp columns may represent unrelated concepts.

Creation is a request rather than an automatic persistent mutation. This lets
the host open a naming dialog, enforce limits or permissions, store a database
record, then call `setReferenceLines(...)` with the stable application ID.
Simple hosts may accept synchronously so the line appears immediately.

Replacing lines through either `setReferenceLines(...)` or
`plot.update({ referenceLines })` also reconciles the active reference-line
hover payload. Updated labels and values are published, while removed,
out-of-viewport, or no-longer-scoped hovered lines clear the hover state.

Reference-line projection, hit testing, hover, and live dragging are confined
to the overlay engine. They do not scan points, rebuild aggregation, upload GPU
buffers, or schedule WebGL2/WebGPU drawing, so their cost depends on the number
of reference lines rather than the dataset size.

The demo app owns side panels, URL state, generated data loading, exports,
diagnostics, and most visible overlay rendering. Those are integration examples,
not reusable library responsibilities.

## Performance And Workers

Keep hot data in typed arrays, avoid recreating the plot for state changes, and
coalesce pointer-preview work through the default bindings or equivalent RAF
scheduling. Rebuild bubble/heatmap aggregation when viewport, subplot pixel
size, selection, hover source, heat bin size, or plotted columns change.

### Dragging and zooming large plots

Above a million points, or half a million while points are selected, the WebGL2
renderer moves and scales a finished image while the viewport changes with phase
`'preview'`, as drags and the wheel do. It draws the next image meanwhile, with
at most a million rows per subplot and frame. Plots with fewer points do the same once complete frames take the GPU too
long. During a fast gesture, points can look slightly blurred, and what lies past
the image stays empty for a moment.

At rest every point is drawn as before: after `'commit'`, or when the viewport
has not changed for 200 ms. `commands.setViewport` without a phase commits, so
animations of your own should pass `'preview'` until their last step. Bubbles and
heat maps are counted again for every frame. Where that is slow, their last image
moves too and they are counted about ten times a second.

The two images take up to 18 bytes per canvas pixel of GPU memory. The renderer
creates them only for the plots described here.

### Density overview

`overviewMode: 'density'` counts every visible point per CSS pixel once more
than about a million of them are visible. A pixel shows the average color of
its points, and more points make it more opaque. Selected points keep the
selection color where they are few. Glyphs return after zooming in. The default
`'points'` always draws glyphs, of which the WebGPU renderer takes a sample of
up to one million. `plot.update({ overviewMode })` switches between the two.

Both renderers support it in point mode. WebGL2 needs float color buffers with
blending and draws glyphs without them. Hover still finds single points.

### Workers

Scatter has optional worker controllers under `m-scatter/workers` for
aggregation and selection. They are not required for the basic engine path. If
the host creates `FastScatterAggregationController` or
`FastScatterSelectionController` directly, provide a bundler-specific
`createWorker` callback when needed and dispose those controllers separately
from `plot.dispose()` so module workers are terminated.
