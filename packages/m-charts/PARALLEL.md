# Parallel Coordinates

Parallel coordinates is the WebGL2 line-segment engine under
`packages/m-charts/src/m-parallel`. It supports numeric, categorical, boolean,
and datetime axes; axis brush intervals; selected and preselected overlays;
hover inspection; per-record color/opacity; and typed event handoff to the host.

The [renderer-neutral entry](PLOTS.md) accepts compact columns with per-axis
zoom, pan, undo, reset and overlapping paths within 3 CSS pixels. The fixed
WebGL2 factory still consults the supplied hover index for expanded buffers
at full extent while it draws every line directly. Compact inputs and resident `clientView` plots pick against
the rendered axes. `aggregationBackend` selects the brush computation. The
fixed WebGL2 entry keeps TypeScript unless explicitly opted into `auto` or
`rust-wasm`. The neutral entry defaults to `auto`.

Both renderers draw every line while the adjacent-axis segments fit
`directSegmentLimit` (default 2,000,000, about 500,000 rows with five axes).
Above it, `renderMode: 'auto'` switches to hybrid: pairwise density over every
record plus up to `representativeRecordLimit` (default 120,000) exact-style
records. Each adjacent axis pair counts its records in `binResolution` (default
256, 32–1024) screen bins per axis plus missing, below- and above-viewport
bins, and draws one line per bin whose color is the mean record color and whose
opacity grows with the count. Bins use 4 bits per color channel and at least
one opacity step per visible record; fully transparent records are not
counted. `renderMode: 'density'` skips the exact records
and `'direct'` always draws every line. These four options are creation-only
and match the WebGPU entry; commands, events, selection and brushing behave
the same in every mode and on both renderers.

WebGL2 counts bins with additive float blending. A context without
`EXT_color_buffer_float` or `EXT_float_blend`, or whose texture limit cannot
hold the bins, draws directly instead; `plot.getDensityDiagnostics()` reports
the reason as `densityFallbackReason` along with `renderMode`,
`densityVisible`, `binCount` and the last aggregation. An axis zoom or pan
recounts only the pairs next to the changed axis, and a selection recounts
only the selected and preselected layers. The first hybrid frame shows the
density; exact records follow as soon as they are sampled. Direct mode on
WebGL2 keeps its line opacity that adapts to the line count. For the
compatible WebGPU/Wasm backend, see
[PARALLEL_WEBGPU.md](PARALLEL_WEBGPU.md).

This document is the human-facing API guide. Keep
[llms.md](llms.md#parallel-coordinates-reference) as the detailed reference for
full command signatures, event payload types, provenance, overlay contracts, and
formatting helpers.

## Source-Copy Imports

For public source-copy integration, copy `plot-engine` and `client-data-view` plus
`m-parallel/core` and `m-parallel/engine` into the host app. Add
`m-parallel/adapters` or `m-parallel/react` only when the host uses those
optional helpers. Import from copied `core` and `engine` paths:

```ts
import {
  createParallelHoverIndex,
  createParallelPlotBuffers,
  type ParallelFastColumns,
} from './vendor/m-charts/m-parallel/core/index.js';
import {
  createDefaultParallelBindings,
  createParallelDomBrushHitTest,
  createParallelPlot,
} from './vendor/m-charts/m-parallel/engine/index.js';
```

Avoid importing from the chart top-level barrel in framework-neutral docs or
source-copy hosts because optional helpers can be copied independently.

## Minimal Example

```ts
const host = document.querySelector<HTMLDivElement>('#parallel');
if (!host) throw new Error('Missing #parallel');

const columns: ParallelFastColumns = {
  axisOrder: ['latency', 'throughput', 'healthy'],
  axes: [
    { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
    { key: 'throughput', kind: 'numeric', label: 'Throughput' },
    { key: 'healthy', kind: 'boolean', label: 'Healthy' },
  ],
  ids: ['row-1', 'row-2'],
  valuesByAxis: {
    latency: new Float32Array([12, 20]),
    throughput: new Float32Array([900, 840]),
    healthy: [true, false],
  },
};

const buffers = createParallelPlotBuffers(columns, {
  includeWebglSegmentBuffers: true,
});
const hoverIndex = createParallelHoverIndex(buffers);

const plot = createParallelPlot(host, { buffers });

const bindings = plot.use(createDefaultParallelBindings({
  brushHitTest: createParallelDomBrushHitTest(),
  coordinateTarget: host,
  inputElement: host.parentElement ?? host,
  inspection: { getHoverIndex: () => hoverIndex },
  keyboardTarget: window,
}));

plot.on('selectionchange', (event) => {
  console.log(event.selectedCount, event.filters);
});

// Later:
bindings.dispose();
plot.dispose();
```

`createParallelDomBrushHitTest()` only works if the host renders compatible DOM
axis guides and brush handles. `createDefaultParallelAxes()` renders exactly
that DOM (see [Default Axes](#default-axes)). The default DOM contract selectors expect a
`.parallel-fast-axis-guide` element with `data-axis="<parameterKey>"`, plus
existing brush wrappers with `data-axis-range-index="<index>"` when move,
resize, or remove interactions should target an existing interval. Hosts with
different DOM, SVG, or canvas overlays should provide their own `brushHitTest`.

## Data Contract

Build `ParallelBuffers` with `createParallelPlotBuffers(...)`. It encodes raw
values into normalized typed arrays and can prebuild WebGL segment buffers.

Required data:

- `ids`: stable row IDs.
- `axisOrder`: axis keys in display order.
- `valuesByAxis`: arrays keyed by axis.

Recommended data:

- `axes[]`: axis labels, kinds, units, categories, and provenance source.
- `includeWebglSegmentBuffers: true` in active rendering hosts.
- `recordIdentityBySourceIndex` and `tableBySourceIndex` when events need
  provenance or table identity.
- `color` and `opacity` for per-record styling.
- `preselectedSourceIndices` when the host wants a secondary highlighted set.

Supported axis kinds are `numeric`, `datetime-ns`, `categorical`, and
`boolean`. Brush intervals use raw display values in each axis domain. Multiple
intervals on one axis are ORed; intervals across axes are ANDed.

## Required Options And Updates

`createParallelPlot(...)` requires `buffers`. Common optional state includes
`brushIntervals`, `inspection`, `selectedSourceIndices`,
`preselectedSourceIndices`, `preselectedOverlayEnabled`, `lineOpacityScale`, and
`theme`.

Use `plot.update(partialOptions)` for controlled host state. Parallel has one
important exception: `plot.update({ brushIntervals })` is treated as a committed
brush update and emits brush/selection events. Use
`commands.previewBrushIntervals(...)` for lightweight drag previews and
`commands.commitBrushIntervals(...)` for committed user actions.

Lifecycle:

1. Create a sized host DOM element.
2. Build columns, then `ParallelBuffers`.
3. Create the plot.
4. Render host-owned axis guides/brush handles if pointer brushing is needed.
5. Attach bindings with a matching `brushHitTest`.
6. Subscribe with `plot.on(...)`.
7. Reconcile host state through `plot.update(...)` or commands.
8. Dispose subscriptions, bindings, then `plot.dispose()`.

## Default Interactions

These are owned by `createDefaultParallelBindings`, not by the renderer. The
binding listens on `inputElement` for pointer/key input and can also listen on
`keyboardTarget`. Shortcut handling ignores prevented events, `Alt`/`Ctrl`/Meta
modified events, `shortcutGate() === false`, and targets rejected by
`ignoreKeyboardTarget`.

| Input | Default action |
| --- | --- |
| Right drag on an axis guide | Create or replace a brush interval on that axis. |
| `Ctrl` + right drag on an axis guide | Append a brush interval on that axis. |
| Right drag existing brush band | Move the brush interval. |
| Right drag min/max handle | Resize the brush interval. |
| Right double-click existing brush | Remove the brush interval. |
| `Shift` + pointer move | Inspect nearest line path. |
| `Escape` | Clear all active brushes when brushes exist. |
| `,` or `-` | Emit line opacity decrease request. |
| `.` or `+` | Emit line opacity increase request. |
| `0` | Emit line opacity reset request. |
| Left drag, or one finger drag | Zoom the nearest axis. |
| Middle drag | Pan the nearest axis. |
| Middle click, or double tap | Undo the last axis range. |
| Two fingers | Zoom and pan the nearest axis. |
| Tap | Inspect nearest line path. |
| Hold, then drag | Create or replace a brush interval on the nearest axis. |
| Finger drag on a brush or its ends | Move or resize the brush interval. |
| Double tap on a brush | Remove the brush interval. |

Every gesture can run another action, only report a `gesture` event, or be off.
See [GESTURES.md](GESTURES.md), also for scrolling the page over a plot.

Pointer brushing requires `brushHitTest` because axis guides and brush handles
are host-rendered. Without a hit test, inspection and keyboard opacity
shortcuts can still work, but pointer brushing cannot.

The demo cheat sheet labels this as "Drag axis". In reusable bindings,
right-drag is the built-in selection gesture. The demo route owns the concrete
axis overlay DOM, sidebar controls, URL state, exports, and diagnostics. Those
are not library responsibilities.

## Commands And Events

`commands.resolveInspectionAtPoint(query)` accepts an optional
`query.isCurrent()`. Return `false` to discard a stale lookup. The default
bindings cancel pending hover work on pointer leave, Shift release and
viewport changes. WebGL2 stops at the next scan yield. WebGPU can finish
submitted work and skip decoding the discarded result.

Most used commands:

- Lifecycle: `render`, `resize`, `getCanvas`, `getHoverCanvas`,
  `getHostElement`, `getLayout`, `getRenderSnapshot`, `getStateSnapshot`.
- Brush/selection: `previewBrushIntervals`, `cancelBrushPreview`, `commitBrushIntervals`,
  `removeBrushInterval`, `clearBrushes`, `setSelectedSourceIndices`,
  `setPreselectedSourceIndices`.
- Inspection/hover: `setInspection`, `clearInspection`, `setHoverSourceIndex`,
  `setHoverState`, `drawHover`.
- Style/theme: `requestLineOpacityAdjustment`, `updateLineOpacityScale`,
  `updateTheme`.
- Overlays: `setOverlays`, `clearOverlays`, `getOverlays`.
- Low-level event bridge: `emitBrushEvent`.

Important events:

- `brushpreview`, `brushcommit`, `brushchange`: active brushes, brush intervals,
  target axis/range index, reason, source, modifiers, phase, and default action.
- `brushcancel`: a preview ended without a commit, through
  `cancelBrushPreview` or `pointercancel`. The committed brushes are back.
- `selectionchange`: selected source indices, selected count, active brushes,
  brush intervals, compute timings, reason, source, and query-ready filters.
- `inspectionchange`: nearest record/segment, active axis, lookup source, and
  resolve timing.
- `hovervisualchange`: hover canvas visual state.
- `lineopacityadjustrequest`: host handoff for opacity scale policy.
- `overlaychange`, `metrics`, `renderstatechange`, `contextlost`,
  `contextrestored`, `dispose`.
- `layoutchange`: the host size (`reason: 'resize'`) or the buffers, axes or
  domains (`reason: 'data'`, including streamed appends) changed. The payload
  carries the same layout as `commands.getLayout()`.
- `axisviewportpreview`, `axisviewportchange`: additive per-axis zoom/pan state
  shared by WebGL-compatible engine integrations and the WebGPU renderer. The
  default pointer binding commits once on release; previews remain available
  for controlled/programmatic integrations.

Selection filters are the backend-query handoff. Do not infer query predicates
from overlay DOM.

## Default Axes

`createDefaultParallelAxes(options?)` is an opt-in, framework-free binding that
draws the axes on WebGL2 and WebGPU plots. Use either it or your own axes:

```ts
import {
  createDefaultParallelAxes,
  createDefaultParallelBindings,
  createParallelDomBrushHitTest,
  createParallelPlot,
} from '@matthiaslettl/m-charts';

const plot = await createParallelPlot(host, { buffers });
const axes = createDefaultParallelAxes();
const axesBinding = plot.use(axes);
plot.use(createDefaultParallelBindings({
  brushHitTest: createParallelDomBrushHitTest(),
  coordinateTarget: host,
  inputElement: host,
}));
axes.update({ tickCount: 4 }); // merges options, redraws every attached plot
axes.redraw(); // forces a redraw, e.g. after host CSS changed
axesBinding.dispose(); // removes the axes DOM
```

It appends `.parallel-fast-axis-overlay` to the plot host and redraws on
`layoutchange`, `axisviewportpreview`, `axisviewportchange` and brush overlay
changes. Hover inspection does not redraw it. Each axis is a
`.parallel-fast-axis-guide[data-axis]` with an axis line, ticks, boundary
values, a title, missing and overflow rails, brush ranges and, on zoomed axes,
reset buttons that restore one end of the range.

Options (all optional):

- `tickCount`: ticks per numeric or datetime axis, including both boundaries.
  Defaults to 6, or 5 from six axes and 4 from eight axes. Categorical and
  boolean axes label every visible category that fits the plot height.
- `formatTick(value, axis, metadata)`: replaces tick, boundary and brush labels.
- `title`: `(axis, metadata) => string`, or `false` to hide axis titles.
- `restoreButtons`: set `false` to hide the per-end zoom reset buttons.
- `className`: extra classes on the overlay root.
- `defaultStyles`: the axes install zero-specificity (`:where()`) default
  styles and add `parallel-fast-axis-defaults` to the root, so they render
  without application CSS. Pass `false` when your CSS styles every class below,
  including the root's position (for example `position: absolute; inset: 0`).

The axis titles sit about 1.8rem below the plot host, under the lowest
boundary value. Leave that much room below the host, for example with
`padding-bottom: 2rem` on its container, or hide them with `title: false`.

CSS hooks: `.parallel-fast-axis-overlay` (sets
`--parallel-fast-axis-label-max-width` and `--parallel-fast-axis-tick-max-width`),
`.parallel-fast-axis-guide` (plus `-first` and `-last`, and the
`--parallel-fast-normal-axis-top`, `--parallel-fast-normal-axis-bottom`,
`--parallel-fast-missing-axis-anchor`, `--parallel-fast-below-viewport-anchor`
and `--parallel-fast-above-viewport-anchor` positions),
`.parallel-fast-axis-line`, `.parallel-fast-axis-ticks`,
`.parallel-fast-axis-tick`, `.parallel-fast-axis-tick-label`,
`.parallel-fast-axis-tick-unit`, `.parallel-fast-axis-value-min` and `-max`,
`.parallel-fast-axis-label`, `.parallel-fast-axis-special-rail`
(`-missing-rail`, `-overflow-rail-below`, `-overflow-rail-above`, with
`data-visible`), `.parallel-fast-axis-range-reset` (`-below`, `-above`), and the
brush classes listed below. Test hooks use `data-testid` values such as
`parallel-fast-axis-overlay`, `parallel-fast-axis-tick`,
`parallel-fast-axis-brush` and `parallel-axis-restore-min`/`-max`.

`commands.getLayout()` returns the host size and axis positions that custom
axes can align to. `layoutchange` fires with `reason: 'resize'` (host resize or
`commands.resize()`) or `'data'` when they change.

## Overlays And Host UI

The engine owns the base and hover canvases. With `createDefaultParallelAxes`
the package also draws axis guides, labels and brushes. Otherwise the host owns
axis labels, axis guides, brush handles. The host always owns inspection labels, side panels, popovers, URL state,
exports, generated data loading, and diagnostics.

Parallel overlay kinds are `axis-brush`, `color-rule-brush`, and `inspection`.
`axis-brush` and `color-rule-brush` carry `activeBrushes` and
`brushIntervals`; `inspection` carries the current inspection payload.

`createParallelDomBrushHitTest()` expects the default/demo DOM contract classes:
`.parallel-fast-axis-guide`, `.parallel-fast-axis-brush`,
`.parallel-fast-axis-brush-handle-min`,
`.parallel-fast-axis-brush-handle-max`, and
`.parallel-fast-axis-brush-band`. The axis guide must expose `data-axis`, and
existing brush wrappers should expose `data-axis-range-index` so move, resize,
and right double-click removal resolve the intended interval. Use a custom
`brushHitTest` when your host renders different markup.

## Performance And Workers

Build `webglSegmentBuffers` once with `includeWebglSegmentBuffers: true` and
reuse buffers during interaction. Cache `createParallelHoverIndex(buffers)` for
large datasets and provide it through `inspection.getHoverIndex`; without an
index, the default binding only uses a small-dataset fallback up to
`smallDatasetFallbackRecordLimit`.

Use `previewBrushIntervals(...)` during drags and commit once on pointer up.
Keep selected source indices as typed arrays and materialize row objects only
for panels or export.
Without a client view, `plot.update({ buffers })` with the original unmasked
buffers restores every row matching the current brush, including when
WASM reuses its index.

Parallel currently has no dedicated worker source requirement. If a host moves
buffer building or selection into its own worker, keep the same command/event
handoff and push finished buffers or selection state back through
`plot.update(...)` or commands.

The default binding also reserves left drag for axis box zoom and middle drag
for axis pan. Middle click invokes viewport undo. Programmatic hosts can use
`setAxisViewports`, `undoAxisViewport`, and `resetAxisViewports`; viewport
ranges do not change brush selection semantics.

For numeric axes, `createParallelFastAxisTicks` increases decimal precision
when neighboring ticks would have identical labels. The demo keeps the unit
on the endpoints and hides repeated units on phones up to 480 CSS pixels wide.

The shared WebGL2/WebGPU demo overlay shows ↑ Reset / ↓ Reset pills connected to overflow
rails only where a range is clipped. Each restores just that axis's full
maximum/minimum through `setAxisViewports`, preserving its opposite bound,
other axes, and brushes. The buttons support keyboard activation; the
separate ∅ Missing rail remains noninteractive.
