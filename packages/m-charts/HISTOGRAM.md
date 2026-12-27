<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Histograms and bars

`createHistogramPlot` counts your rows into bars. It counts again whenever someone
zooms or changes the bar width, so the bars always fit the visible range.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import { createDefaultHistogramAxes, createDefaultHistogramBindings, createHistogramPlot } from '@matthiaslettl/m-charts';

// Response times of a million requests, and the server that answered.
const count = 1_000_000;
const servers = ['Berlin', 'Dublin', 'Oslo'];
const duration = new Float32Array(count);
const server = new Uint8Array(count);
for (let row = 0; row < count; row += 1) {
  server[row] = Math.random() < 0.5 ? 0 : Math.random() < 0.6 ? 1 : 2;
  duration[row] = 40 + server[row]! * 25 + (Math.random() + Math.random() + Math.random()) * 30 - 30 * Math.log(1 - Math.random());
}

const parameters = [
  { key: 'duration', kind: 'numeric' as const, label: 'Duration', unit: 'ms' },
  {
    key: 'server', kind: 'categorical' as const, label: 'Server',
    categories: servers.map((label, encoded) => ({ encoded, label, value: label })),
  },
];
const plot = await createHistogramPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns: {
    ids: Array.from({ length: count }, (_, row) => `request-${row}`), parameters, valuesByParameter: { duration, server },
  },
  spec: {
    mode: 'histogram', parameters,
    subplots: [
      { id: 'duration', label: 'Duration', parameterKey: 'duration' },
      { id: 'server', label: 'Server', parameterKey: 'server' },
    ],
  },
  binSizes: [{ binSize: 5, mode: 'continuous', parameterKey: 'duration', subplotId: 'duration' }],
});
plot.use(createDefaultHistogramBindings());
plot.use(createDefaultHistogramAxes());
```

## Data

A histogram has its own names for the parts of a chart. A **parameter** is a column
that can be counted, and a **subplot** shows one of them:

| Part | Meaning |
| --- | --- |
| `columns.ids` | One stable id per row. |
| `columns.valuesByParameter` | One array per parameter key. |
| `spec.parameters` | Key, kind, label, unit and, for categories, their names. |
| `spec.subplots` | What to show, from top to bottom. |
| `binSizes` | The bar widths. Without them, the chart picks some. |

A parameter is `numeric`, `categorical`, `boolean` or `datetime-ns`. Categories come
as numbers, and `categories` names them, as in the example above. If you know the range
of a column, pass it as `domain`, so that the first bars do not wait for a scan.

For new data, pass a new `columns` object:

```ts
plot.update({
  columns: { ...columns, valuesByParameter: { ...columns.valuesByParameter, duration: newDurations } },
});
```

## Bar width

By default the wheel asks for another width, and your app decides:

```ts
plot.on('binsizeadjustrequest', ({ binSize, delta }) => {
  if (binSize?.mode !== 'continuous') return;
  const width = Math.min(100, Math.max(1, binSize.binSize * (delta > 0 ? 1.25 : 0.8)));
  plot.commands.setBinSizes({ binSizes: [{ ...binSize, binSize: width }] });
});
```

The zoom stays, and only the axis with the counts adapts. To use one width for all
subplots of a parameter, pass `subplotId: ''`. A width for a certain subplot wins over it.

## Selection

Drag with the right button to select bars. A straight drag along the axis takes the bars it
crosses. The event contains the bars and, once they are looked up, the rows in them:

```ts
plot.on('selectionchange', async ({ selectedBinCount, sourceIndicesStatus, sourceIndices }) => {
  if (sourceIndicesStatus === 'pending') {
    // Many rows. The chart collects them only when you ask.
    plot.commands.materializeSelectionSourceIndices();
    return;
  }
  console.log(`${selectedBinCount} bars with ${sourceIndices.length} rows`);
});
```

The lookup changes nothing on the screen, and reports the rows in a second
`selectionchange`. A selection means rows, not bars: after a zoom, the chart marks the
same rows in the new bars. Rows that arrive later in the same bar are not selected.

`plot.commands.selectBins(...)` selects from your own code.

## Colors within the bars

`columns.color` splits each bar by the color of its rows. For colors by rule, use a
[client data view](CLIENT_DATA_VIEW.md#filters-calculated-fields-and-styles):

```ts
view.addStyle({
  id: 'by-server', channels: { color: { op: 'hashedColor', field: 'server' } },
});
```

## Bars that you counted yourself

If your database has already counted, pass the bars. The chart then skips the counting:

```ts
import {
  createDefaultHistogramAxes, createDefaultHistogramBindings, createHistogramPlot, normalizeHistogramBarSeries,
} from '@matthiaslettl/m-charts';

const parameters = [{ key: 'weekday', kind: 'categorical' as const, label: 'Weekday' }];
const plot = await createHistogramPlot(document.querySelector<HTMLElement>('#chart')!, {
  aggregation: normalizeHistogramBarSeries({
    subplotId: 'orders', parameterKey: 'weekday',
    bins: [
      { categoryValue: 'Mon', count: 120 }, { categoryValue: 'Tue', count: 98 }, { categoryValue: 'Wed', count: 143 },
    ],
  }),
  spec: { mode: 'bar', parameters, subplots: [{ id: 'orders', label: 'Orders', parameterKey: 'weekday' }] },
});
plot.use(createDefaultHistogramBindings());
plot.use(createDefaultHistogramAxes());
```

Such bars know no rows. Selections contain the bars and a filter for your server, and
filters in the browser are not possible.

## Hover

```ts
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover ? `${hover.bin.count} rows` : '';
});
```

After new data or a filter, the chart clears the hover without an event, because the
same bar may mean other rows. Read `plot.commands.getStateSnapshot().hover` if you
keep a tooltip open.

## What to expect with many rows

- All rows count, always. From about 4 million rows on, the first image shows bars estimated from a
  sample, and the exact ones take their place a moment later. Whatever reads the counts, such as
  `commands.getRenderSnapshot()`, gets the exact ones at once.
- The numbers behind a bar, such as `sourceIndices` or the counts per color, are only worked out when
  you read them. Reading `sourceIndices` of a selection with millions of rows writes a list of that length.
- Counting is fastest with typed arrays, and in shared memory on
  [all processor cores](https://m-charts.matthiaslettl.com/docs/guides/speed/#use-all-processor-cores). With WebGPU, the graphics card counts
  as well. [Who counts](PLOTS.md#who-counts) has the details.

## Histograms and bars

How to use them is described in [Histograms and bars](#histograms-and-bars).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `spec` (required) | `HistogramPlotSpec` | Parameters and subplots to show. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `aggregationBackend` | `'auto' \| 'rust-wasm' \| 'typescript'` | Aggregation preference. `auto` uses Rust/WASM when the input supports it. |
| `requestTimestampQuery` | `boolean` | Requests GPU timestamp-query support when the adapter exposes it. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `HistogramClientViewBinding` | Optional creation-bound client pipeline; source data remains immutable. |
| `forceWebglUnavailable` | `boolean` | Behaves as if WebGL2 were missing, to test your fallback. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `columns` | `HistogramColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `viewport` | `HistogramViewport` | Visible range of each subplot. Fits the data without it. |
| `mode` | `'zoom' \| 'pan' \| 'select' \| 'lasso' \| 'hover' \| 'measure'` | The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. |
| `axisMode` | `'x' \| 'y' \| 'xy'` | For bindings of your own. The default gestures take their axes from `gestures`. |
| `theme` | `HistogramRendererTheme` | Colors of the background, bars, selection and hover. |
| `aggregation` | `HistogramAggregationSet` | Counts you computed yourself. The chart then does not count the rows. |
| `selectedSourceIndices` | `Uint32Array \| number[]` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: HistogramViewport, reason: HistogramViewportChangeReason, phase: HistogramViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(event: HistogramSelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(event: HistogramHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(event: HistogramMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(event: HistogramMetricsEvent) => void` | Called with every `metrics`. |
| `binSizes` | `HistogramBinSizeState[]` | Bin size per subplot. Chosen from the data without it. |
| `focusedSubplotId` | `string \| null` | Shows only this subplot. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `mode` | `'histogram' \| 'bar'` | `'histogram'` counts the rows: numbers in bins, categories with one bar each. `'bar'` draws bars that you counted yourself. |
| `parameters` | `HistogramParameterSpec[]` | The columns that can be shown, with their kind, label and unit. |
| `subplots` | `HistogramSubplotSpec[]` | One entry per subplot, stacked from top to bottom. |

A parameter in `parameters`:

| Name | Type | Meaning |
| --- | --- | --- |
| `key` (required) | `HistogramParameterKey` | Column key. |
| `kind` (required) | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | How the values are read: as numbers, categories, booleans or times. |
| `label` (required) | `string` | Name shown to the user. |
| `categories` | `HistogramCategorySpec[]` | The categories in the order of their bars, with the number stored in the column. |
| `datetimeOriginNs` | `string` | Time that the stored values count from, in nanoseconds since 1970. |
| `epochNsValues` | `string[]` | Lossless semantic values when the column stores millisecond offsets. |
| `encodedScaleMs` | `number` | Milliseconds per stored unit of a time column. |
| `domain` | `HistogramRange` | Smallest and largest value to show. Read from the data without it. |
| `source` | `HistogramSelectionSource` | Where the column comes from. Returned with selections. |
| `sourceTables` | `HistogramTableKey[]` | Names of the tables that have this column. |
| `unit` | `string` | Unit shown after the label. |

A subplot in `subplots`:

| Name | Type | Meaning |
| --- | --- | --- |
| `id` | `HistogramSubplotId` | Unique id of the subplot. |
| `label` | `string` | Label of the subplot. |
| `parameterKey` | `HistogramParameterKey` | The parameter it shows. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `ids` (required) | `string[]` | One stable id per row. |
| `valuesByParameter` (required) | `Readonly< Record<HistogramParameterKey, HistogramValueColumn> >` | The values of each parameter, one per row. |
| `activeMask` | `Uint32Array` | Optional row visibility bitset; source columns and indexes remain immutable. |
| `color` | `HistogramColorArray` | One color per row, used to split the bars. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `displayFields` | `HistogramDisplayField[]` | Extra columns to show in your own details view. |
| `parameters` | `HistogramParameterSpec[]` | Column descriptions, when they are not part of the spec. |
| `recordIdentityBySourceIndex` | `HistogramRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `HistogramSourceIndexArray` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `HistogramTableKey[]` | Name of the table each source row came from. |

### Bar width

An entry in `binSizes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `binSize` (required) | `number` | Width of a bin in the unit of the values. |
| `mode` (required) | `'continuous' \| 'fixed-category'` | `'continuous'` for numbers and times, `'fixed-category'` for one bar per category. |
| `parameterKey` (required) | `HistogramParameterKey` | The parameter it belongs to. |
| `subplotId` (required) | `HistogramSubplotId` | The subplot it belongs to. |
| `adjustment` | `'set' \| 'none' \| 'increase' \| 'decrease'` | Whether the size was raised, lowered or set. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `subplotById` | `Readonly<Record<HistogramSubplotId, HistogramSubplotViewport>>` | Visible x and y range of each subplot. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `clearHover` | `(reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearOverlays` | `(kind?: HistogramOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `clearSelection` | `(kind?: HistogramSelectionKind) => HistogramSelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `getBinAtPoint` | `(pointerCssX: number, pointerCssY: number) => HistogramBinHit \| null` | The bar under a point, or `null`. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getLayout` | `() => HistogramLayout` | Current CSS-pixel layout of the host and its subplot rects. |
| `getOverlays` | `() => HistogramOverlayDescriptor[]` | All current overlays: boxes while dragging and those from `setOverlays`. |
| `getPlotRectAtPoint` | `(pointerCssX: number, pointerCssY: number) => HistogramPlotRect \| null` | The subplot under a point, or `null`. |
| `getRenderSnapshot` | `() => HistogramRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getDataViewport` | `() => HistogramViewport` | Full-data fit bounds at the current bin sizes, without changing the viewport. |
| `getSpec` | `() => HistogramPlotSpec` | The plot spec currently in use, including any `update({ spec })`. |
| `getStateSnapshot` | `() => HistogramStateSnapshot` | The current state: viewport, selection, hover and options. |
| `emitBrushEvent` | `(event: HistogramBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `hoverAtPoint` | `(request: { pinned?: boolean; pointerCssX: number; pointerCssY: number; source: Exclude<HistogramHoverEvent['source'], 'programmatic'> }) => HistogramHoverEvent \| null` | Finds the bar at a point, shows it as hovered and emits `hoverchange`. |
| `panFromDrag` | `(request: { axisMode?: HistogramAxisMode; currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number; startViewport: HistogramViewport; subplotId: string; updateCount?: number }) => HistogramDragPanResult \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `materializeSelectionSourceIndices` | `() => HistogramSelectionEvent \| null` | Lists the source rows of the selected bars. |
| `materializeVisibleMembership` | `() => HistogramAggregationSet \| null` | Lists the source rows of every visible bar. Costs time and memory on large data. |
| `queryBinsInLasso` | `(request: { points: HistogramPoint[]; subplotId?: string }) => HistogramSelectionResult \| null` | The bars inside a lasso, without selecting them. |
| `queryBinsInRectangle` | `(request: { bounds: HistogramPixelBounds; subplotId?: string }) => HistogramSelectionResult \| null` | The bars inside a rectangle, without selecting them. |
| `render` | `() => HistogramRendererRenderMetrics \| null` | Draws now instead of on the next frame. |
| `requestBinSizeAdjust` | `(request: { binSize?: HistogramBinSizeAdjustRequestEvent['binSize']; delta: number; source?: HistogramBinSizeAdjustRequestEvent['source']; subplotId?: string }) => void` | Emits `binsizeadjustrequest`. Your app decides on the new bin size. |
| `requestViewportUndo` | `(source?: HistogramViewportUndoRequestEvent['source']) => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `selectBins` | `(request: { binDescriptors?: HistogramBinDescriptor[]; binIndices?: number[]; kind?: HistogramSelectionKind; sourceIndices?: Uint32Array \| number[]; subplotId?: string }) => HistogramSelectionEvent \| null` | Selects bars by index, descriptor or source rows. |
| `selectLasso` | `(request: { kind?: HistogramSelectionKind; points: HistogramPoint[]; subplotId?: string }) => HistogramSelectionEvent \| null` | Selects the bars inside a lasso. |
| `selectRectangle` | `(request: { bounds: HistogramPixelBounds; kind?: HistogramSelectionKind; subplotId?: string }) => HistogramSelectionEvent \| null` | Selects the bars inside a rectangle. |
| `setBinSizes` | `(request: { binSizes: HistogramBinSizeState[]; materializeMembership?: boolean }) => HistogramAggregationSet \| null` | Changes the bin sizes and counts again. |
| `setActivePlot` | `(plotId: string \| null, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the subplot that keyboard and tools act on. |
| `setCursorState` | `(cursor: HistogramCursorState, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the mouse cursor over the chart. |
| `setMeasurement` | `(measurement: HistogramMeasurementEvent \| null) => void` | Shows a measurement, or removes it with `null`. |
| `setOverlays` | `(overlays: HistogramOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `setViewport` | `(viewport: HistogramViewport, reason?: HistogramViewportChangeReason, phase?: HistogramViewportChangePhase) => void` | Shows this range and emits `viewportchange`. |
| `zoomAtPointer` | `(request: { axisMode?: HistogramAxisMode; deltaMode: number; deltaY: number; pointerCssX: number; pointerCssY: number }) => HistogramWheelZoomResult \| null` | Zooms by a wheel step around a point. |
| `zoomToRectangle` | `(request: { axisMode?: HistogramAxisMode; axisModeStrategy?: HistogramRectangleZoomAxisModeStrategy; currentPointerCssX: number; currentPointerCssY: number; plotRect: HistogramPlotRect; startPointerCssX: number; startPointerCssY: number; startedAt?: number }) => HistogramRectangleZoomResult \| null` | Zooms to a dragged rectangle. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `activeplotchange` | `HistogramActivePlotChangeEvent` | Another subplot became active. |
| `binsizeadjustrequest` | `HistogramBinSizeAdjustRequestEvent` | The user asked for larger or smaller bins. |
| `brushcancel` | `HistogramBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `HistogramBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `HistogramBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `HistogramBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `HistogramContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `HistogramContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `HistogramCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `hoverchange` | `HistogramHoverEvent \| null` | Another bar is hovered, or none (`null`). |
| `layoutchange` | `HistogramLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `measurementchange` | `HistogramMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `HistogramMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `HistogramOverlayChangeEvent` | The overlays changed. |
| `renderstate` | `HistogramRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `HistogramRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `HistogramSelectionEvent` | The selected rows changed. |
| `viewportchange` | `HistogramViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportundorequest` | `HistogramViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `binDescriptors` (required) | `HistogramBinDescriptor[]` | The selected bars. |
| `filters` (required) | `HistogramSelectionFilter[]` | The selected bars as filters, for repeating the selection elsewhere. |
| `kind` (required) | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `selectedBinCount` (required) | `number` | Number of selected bars. |
| `selectedSourceCount` (required) | `number` | Number of rows in the selected bars. |
| `sourceIndices` (required) | `HistogramSourceIndexArray` | Source rows of the selection. |
| `sourceIndicesAvailable` (required) | `boolean` | Whether `sourceIndices` lists the rows. |
| `tool` (required) | `'lasso' \| 'programmatic' \| 'rectangle'` | The tool that made the selection. |
| `viewport` (required) | `HistogramViewport` | The visible range at that moment. |
| `durationMs` | `number` | Time the lookup took. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |
| `sourceIndicesStatus` | `'available' \| 'pending' \| 'unavailable'` | Whether `sourceIndices` is ready, still being computed or not possible. |
| `subplotId` | `HistogramSubplotId` | Id of the subplot it happened in. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `bin` | `HistogramBinRef` | The hovered bar with its range and count. |
| `canvasPoint` | `HistogramCanvasPoint` | Position in the canvas, in CSS pixels. |
| `candidateCount` | `number` | Number of items that were compared. |
| `durationMs` | `number` | Time the lookup took. |
| `pinned` | `boolean` | Whether the hover stays when the pointer leaves. |
| `source` | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `HistogramRendererColor` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `defaultBarColor` | `HistogramRendererColor` | Color of bars without their own, with channels from 0 to 1. |
| `gridLineColor` | `HistogramRendererColor` | Color of the grid lines, with channels from 0 to 1. |
| `hoverOverlayColor` | `HistogramRendererColor` | Color over the hovered bar, with channels from 0 to 1. |
| `outOfRangeMarkerColor` | `HistogramRendererColor` | Color of the marks for bars outside the visible range, with channels from 0 to 1. |
| `selectedOverlayColor` | `HistogramRendererColor` | Color of selected rows, as RGBA with channels from 0 to 1. |
| `subplotBackgroundColor` | `HistogramRendererColor` | Background of each subplot, as RGBA with channels from 0 to 1. |

### Gestures

Options of `createDefaultHistogramBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `gestures` | `HistogramGestureMap` | What each mouse, keyboard and touch gesture does, on top of the defaults. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the parent of the chart's host. |
| `pageScroll` | `boolean` | Vertical swipes over the plot scroll the page. One finger then drags sideways or after a hold. Default false: the plot takes every swipe. |
| `rectangleBrushGestures` | `HistogramRectangleBrushGesture[]` | Extra modifier and button combinations that draw a rectangle. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

### Axes

Options of `createDefaultHistogramAxes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `className` | `string` | Extra class names for the root `<svg class="histogram-fast-overlay">`. |
| `formatTick` | `(tick: DefaultHistogramAxisTickContext) => string` | Replace or adjust tick labels. Receives the built-in label. |
| `title` | `string \| false \| ((subplot: DefaultHistogramAxisSubplot) => string \| false)` | Count axis title. A string applies to every subplot, `false` hides it. Defaults to `# <parameter label> (<unit>)`. |
| `xTickCount` | `number` | Fixed x tick count. By default it follows the plot width: one tick per 84 px (140 px for datetimes), clamped to 2-5. Categories always get one tick each. |
| `yTickCount` | `number` | Count axis tick count. Defaults to 5. |

| Class name | Element |
| --- | --- |
| `histogram-fast-overlay` | The `<svg>` with everything |
| `histogram-fast-overlay-plot-frame` | Frame of a subplot |
| `histogram-fast-overlay-grid-line` | Grid lines |
| `histogram-fast-overlay-x-label`, `histogram-fast-overlay-y-label` | Values at the ticks |
| `histogram-fast-overlay-axis-title` | Title of the counts |

### Helpers

| Function | Result |
| --- | --- |
| `normalizeHistogramBarSeries(series)` | An `aggregation` from [bars that you counted](#bars-that-you-counted-yourself) |
| `createDefaultHistogramViewport(aggregation)` | A visible range for these bars |
| `createHistogramClientDataView(options)` | A [client data view](CLIENT_DATA_VIEW.md#client-data-view) |
