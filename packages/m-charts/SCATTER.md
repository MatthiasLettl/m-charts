<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Scatter plots

`createScatterPlot` draws one point per row, in one or more subplots that share
the X axis.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot, FAST_SCATTER_SHAPE_CODES,
} from '@matthiaslettl/m-charts';

// Two measurements of 200,000 parts. Parts that failed stand out.
const count = 200_000;
const time = new Float64Array(count);
const pressure = new Float32Array(count);
const temperature = new Float32Array(count);
const color = new Uint8Array(count * 4);
const size = new Float32Array(count).fill(3);
const shape = new Uint8Array(count);
for (let row = 0; row < count; row += 1) {
  time[row] = row / 1000;
  pressure[row] = 5 + Math.sin(row / 9000) + (Math.random() + Math.random() - 1) * 1.5;
  temperature[row] = 60 + 8 * Math.cos(row / 15000) + (Math.random() + Math.random() - 1) * 9;
  const hasFailed = pressure[row]! > 6.9 && Math.random() < 0.4;
  color.set(hasFailed ? [225, 29, 72, 255] : [59, 130, 246, 120], row * 4);
  if (hasFailed) {
    size[row] = 7;
    shape[row] = FAST_SCATTER_SHAPE_CODES.triangle;
  }
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `part-${row}`), x: time, y: { pressure, temperature },
  color, colorFormat: 'rgba8' as const, size, shape,
};
const spec = {
  xLabel: 'Time in hours',
  plots: [
    { id: 'pressure', label: 'Pressure in bar', yKey: 'pressure' },
    { id: 'temperature', label: 'Temperature in °C', yKey: 'temperature' },
  ],
};
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes());
```

## Data

A scatter plot needs `columns` with the values and a `spec` that says what to draw:

| Column | Meaning |
| --- | --- |
| `ids` | One stable id per row. |
| `x` | `Float32Array` or `Float64Array`. Use `Float64Array` for times in milliseconds. |
| `y` | One array per key. A subplot draws the key in its `yKey`. |
| `color`, `opacity`, `size`, `shape`, `rotation` | Optional looks of single rows. |

Rows can come in any order. Rows that are already sorted by X start faster. A row
with `NaN` in `x` or `y` is not drawn.

The chart reads your arrays and never changes them. For new data, pass a new
`columns` object, even if it holds the same arrays:

```ts
plot.update({ columns: { ...columns, y: { ...columns.y, pressure: newPressure } } });
```

For names, categories and times on an axis, see
[Categories and dates](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#categories-and-dates).

## Several subplots

Each entry in `spec.plots` is a subplot. They are stacked and share the X axis,
so zooming into X changes all of them. `focusedPlotId` shows a single
one:

```ts
plot.update({ focusedPlotId: 'temperature' }); // null shows all again
```

## Color, size and shape

There are three ways to style points, from simple to flexible:

1. **All points:** `theme.defaultPointColor`, `pointSizeScale` and `opacityScale`.
2. **Single rows:** the style columns, as in the example above. `color` takes four
   bytes per row with `colorFormat: 'rgba8'`, or one packed `Uint32` per row with
   `'rgba32'`. `size` is in CSS pixels, `opacity` goes from 0 to 1, `rotation` is
   in radians.
3. **Rules:** a [client data view](CLIENT_DATA_VIEW.md#filters-calculated-fields-and-styles) computes the looks
   from your fields, such as "red where the fare is above 50". Changing a rule does
   not touch the source data.

## Bubbles, heatmap and density

A plot shows every point in view, also with hundreds of millions of them. Points that others cover
completely are left out while drawing, which changes nothing in the picture
([how it works](https://m-charts.matthiaslettl.com/docs/explanation/how-it-works/#nothing-that-others-cover)).

With many points per pixel, single points still say little, because you only see the
topmost ones. `visualizationMode` counts them instead:

```ts
plot.update({ visualizationMode: 'heatmap', heatmapBinSizePx: 12, heatmapPalette: 'viridis' });
plot.update({ visualizationMode: 'bubble' });
plot.update({ visualizationMode: 'points', overviewMode: 'density' });
```

- `heatmap` colors cells by the number of points in them.
- `bubble` draws a circle per group of points, sized by their number.
- `overviewMode: 'density'` stays with points, but shows a density image while more
  than about a million of them are visible. It keeps the colors of the points, and points
  without neighbors stay as large as before. After zooming in, you see single points again.

The count changes as you zoom. `plot.commands.getAggregation()` returns it.

## Zoom and pan

The visible range is the `viewport`: one X range, and one Y range per subplot.
Set it with a command, and listen to `viewportchange` to store it:

```ts
plot.commands.setViewport({
  x: { min: 0, max: 50 }, yByPlot: { pressure: { min: 4, max: 8 }, temperature: { min: 50, max: 70 } },
});
plot.on('viewportchange', ({ viewport, phase }) => {
  if (phase === 'commit') saveRange(viewport);
});
```

`phase` is `'preview'` while someone drags and `'commit'` at the end. In animations
of your own, pass `'preview'` until the last step. The chart then draws faster
intermediate images.

The gesture for "back" emits `viewportundorequest`. Your app keeps the history,
because it may cover more than this chart.

## Hover and selection

```ts
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover ? `${hover.point.id}: ${hover.point.y}` : '';
});
plot.on('selectionchange', ({ selectedCount, sourceIndices }) => {
  console.log(selectedCount, sourceIndices);
});
```

In bubbles and heatmaps, `hover.aggregate` describes the group under the pointer.
To select from your own code, use `plot.commands.selectRectangle`, `selectLasso` or
the option `selectedSourceIndices`. `selectRectangleAsync` and `selectLassoAsync`
do the same without blocking the page, see
[Rows and selections](https://m-charts.matthiaslettl.com/docs/explanation/rows-and-selections/).

With `mode: 'lasso'`, the right button draws a free shape instead of a rectangle.
Holding the space bar does the same for one drag.

## Point size with the wheel

By default the wheel asks for another point size, and your app decides:

```ts
plot.on('pointsizeadjustrequest', ({ delta, pointSizeScale = 1 }) => {
  plot.update({ pointSizeScale: Math.min(4, Math.max(0.5, pointSizeScale + delta * 0.1)) });
});
```

To zoom with the wheel instead, [change the gesture](GESTURES.md#gestures).

## What to expect with many points

- Every point in view shows, in both renderers and however many rows there are.
- Later rows lie on top of earlier ones. There is one exception: if more than a million
  rows are sorted by X and have their own colors, only an even sample of them keeps this
  order and lies on top. The others lie below in a fixed mixed order. Otherwise the points on the right would
  cover those on the left.
- While many new rows are on their way to the graphics card, you see an even sample of them. The exact picture
  follows a moment later.
- While a slider changes the size, the opacity or a filter faster than the plot can draw, you see some of the pictures on
  the way. The last one is always exact.
- Selections and counts always cover all rows.
- While the view moves, a plot with many points moves the last image until the next one is
  complete. This goes for gestures and for your own animations.

[How it works](https://m-charts.matthiaslettl.com/docs/explanation/how-it-works/) explains the reasons, and
[Speed](https://m-charts.matthiaslettl.com/docs/guides/speed/) what you can do on slow computers.

## Scatter plots

How to use them is described in [Scatter plots](#scatter-plots).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `FastScatterPointColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `spec` (required) | `FastScatterPlotSpec` | What to draw: subplots, axes and layers. |
| `viewport` (required) | `FastScatterViewport` | Visible x range and the y range of each subplot. |
| `mode` (required) | `'zoom' \| 'pan' \| 'select' \| 'lasso' \| 'hover' \| 'measure'` | The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. |
| `axisMode` (required) | `'x' \| 'y' \| 'xy'` | For bindings of your own. The default gestures take their axes from `gestures`. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `aggregationBackend` | `'auto' \| 'rust-wasm' \| 'typescript'` | Accepted for compatibility. Has no effect: rows are counted without WebAssembly, which is faster. |
| `indexedStyle` | `boolean` | Enables generated styles when explicit style columns are absent. Creation-only. |
| `packedStyles` | `FastScatterWebgpuPackedStyles` | Supplies prepacked WebGPU style storage. Creation-only. |
| `pointCapacity` | `number` | Optional initial GPU point capacity. Creation-only. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device and equal columns with other plots. Creation-only. |
| `clientView` | `FastScatterClientViewBinding` | Optional additive resident client-side data view. Creation-only. |
| `forceWebglUnavailable` | `boolean` | Behaves as if WebGL2 were missing, to test your fallback. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `navigatorCssPx` | `number` | Height reserved below the plots for the navigator, in CSS pixels. Defaults to 36. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `onReferenceLineChange` | `(event: FastScatterReferenceLineChangeEvent) => void` | Called with every `referencelinechange`. |
| `onReferenceLineCreateRequest` | `(event: FastScatterReferenceLineCreateRequestEvent) => void` | Called with every `referencelinecreaterequest`. |
| `onReferenceLineHoverChange` | `(event: FastScatterReferenceLineHoverEvent \| null) => void` | Called with every `referencelinehoverchange`. |
| `referenceLines` | `FastScatterReferenceLine[]` | Vertical lines at an x value. The user can move the draggable ones. |
| `dataDomain` | `FastScatterDataDomain` | Optional prepared domain used to avoid rescanning appended columns. |
| `hoverIndex` | `FastScatterHoverIndexSet \| null` | A lookup grid you built ahead of time. The chart builds its own without it. |
| `focusedPlotId` | `string \| null` | Shows only this subplot. |
| `renderingMode` | `FastScatterRenderingMode` | How overlapping points are combined. |
| `overviewMode` | `'points' \| 'density'` | What a plot shows while more than a million points are visible. `density` shows every point as a count per pixel, and glyphs again after zooming in. Defaults to `points`. |
| `opacityScale` | `number` | Multiplies the opacity of all points. |
| `pointSizeScale` | `number` | Multiplies the size of all points. |
| `theme` | `FastScatterTheme` | Colors of the background, points and selection. |
| `visualizationMode` | `'points' \| 'bubble' \| 'heatmap'` | Draws every point, counts in bubbles, or counts in a heatmap. |
| `heatmapBinSizePx` | `number` | Size of a heatmap cell in CSS pixels. |
| `heatmapPalette` | `'mono' \| 'viridis' \| 'magma' \| 'turbo'` | Colors of the heatmap. |
| `aggregation` | `FastScatterAggregationSet \| null` | Counts you computed yourself for the heatmap or bubbles. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: FastScatterViewport, reason: FastScatterViewportChangeReason, phase: FastScatterViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(selection: FastScatterSelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(hover: FastScatterHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(measurement: FastScatterMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(metrics: FastScatterMetricsEvent) => void` | Called with every `metrics`. |
| `onViewportRender` | `(viewport: FastScatterViewport) => void` | Called with every `viewportrender`. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `xLabel` | `string` | Label of the shared x axis. |
| `plots` | `XySubplotSpec[]` | One entry per subplot, stacked from top to bottom. |

A subplot in `plots`:

| Name | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Unique id of the subplot. |
| `label` | `string` | Label of its y axis. |
| `yKey` | `string` | Column in `columns.y` to draw. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `ids` (required) | `string[]` | One stable id per row. |
| `x` (required) | `XyTypedNumericArray` | The x values, one per row. |
| `y` (required) | `Readonly<Record<string, XyTypedNumericArray>>` | The y columns by key, each with one value per row. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `xKey` | `string` | Name of the x column, returned with selections and hovers. |
| `xOrder` | `Uint32Array` | Row numbers sorted by x, if you already have them. Saves sorting unsorted data. |
| `color` | `XyColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `opacity` | `Float32Array` | One opacity per row, from 0 to 1. |
| `size` | `Float32Array` | One point size per row, in CSS pixels. |
| `rotation` | `Float32Array` | One rotation per row, in radians. Same as `rotationRadians`. |
| `rotationDegrees` | `Float32Array` | One rotation per row, in degrees. |
| `rotationRadians` | `Float32Array` | One rotation per row, in radians. |
| `shape` | `Uint8Array` | One shape number per row, see `FAST_SCATTER_SHAPE_CODES`. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyRange` | Visible x range, shared by all subplots. |
| `yByPlot` (required) | `Readonly<Record<string, XyRange>>` | Visible range of the primary Y axis of each subplot, by subplot id. |
| `yByAxis` | `Readonly<Record<string, Readonly<Record<string, XyRange>>>>` | Additional Y ranges of line subplots, by subplot id and then axis id. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `getAggregation` | `() => FastScatterAggregationSet \| null` | The counts behind the heatmap or bubbles, or `null`. |
| `playEasterEgg` | `(options?: FastScatterEasterEggPlaybackOptions) => boolean` | Plays the hidden animation. Returns whether it started. |
| `requestHeatmapBinSizeAdjust` | `(request: { delta: number; heatmapBinSizePx?: number; palette?: FastScatterHeatmapPalette; source?: 'command' \| 'keyboard' \| 'wheel' }) => void` | Emits `heatmapbinsizeadjustrequest`. Your app sets the new cell size. |
| `requestPointSizeAdjust` | `(request: { delta: number; mode?: FastScatterVisualizationMode; pointSizeScale?: number; source?: 'command' \| 'keyboard' \| 'wheel' }) => void` | Emits `pointsizeadjustrequest`. Your app sets the new point size. |
| `getRenderSnapshot` | `() => FastScatterRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getStateSnapshot` | `() => FastScatterStateSnapshot` | The current state: viewport, selection, hover and options. |
| `hoverAtPoint` | `(request: { pointerCssX: number; pointerCssY: number; source: Exclude<FastScatterHoverEvent['source'], 'programmatic'> }) => FastScatterHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `setMeasurement` | `(measurement: FastScatterMeasurementEvent \| null) => void` | Shows a measurement, or removes it with `null`. |
| `selectLasso` | `(request: FastScatterLassoSelectionRequest) => FastScatterSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. |
| `selectLassoAsync` | `(request: FastScatterLassoSelectionRequest & { signal?: AbortSignal }) => Promise<FastScatterSelectionEvent \| null>` | Selects the same rows as `selectLasso` without blocking the page, on the GPU with the WebGPU renderer. Resolves with null and leaves the current selection alone when `signal` aborts, or when the selection changes in another way or the plot is disposed before the rows are known. |
| `selectRectangle` | `(request: FastScatterRectangleSelectionRequest) => FastScatterSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. |
| `selectRectangleAsync` | `(request: FastScatterRectangleSelectionRequest & { signal?: AbortSignal }) => Promise<FastScatterSelectionEvent \| null>` | Like `selectLassoAsync`, for a rectangle in data coordinates. |
| `clearHover` | `(reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearPointMarkers` | `() => void` | Removes all pinned points. |
| `clearSelection` | `(kind?: XySelectionKind) => XySelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `clearOverlays` | `(kind?: XyOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getOverlays` | `() => XyOverlayDescriptor[]` | All current overlays: boxes while dragging, reference lines and those from `setOverlays`. |
| `getReferenceLineAtPoint` | `(request: { draggableOnly?: boolean; hitToleranceCssPx?: number; pointerCssX: number; pointerCssY: number }) => XyReferenceLineHit \| null` | The reference line under a point, or `null`. |
| `getReferenceLines` | `() => XyReferenceLine[]` | The current reference lines. |
| `getLayout` | `() => XyLayoutSnapshot` | Plot, navigator and axis geometry for the current host size and options. |
| `getPlotRectAtPoint` | `(pointerCssX: number, pointerCssY: number) => XyPlotRect \| null` | The subplot under a point, or `null`. |
| `getPlotXKey` | `() => string \| null` | Name of the x column. |
| `getPlotYKey` | `(plotId: string) => string \| null` | Name of the y column of a subplot. |
| `getNavigatorRect` | `() => XyPlotRect \| null` | Position of the navigator below the chart, or `null` when it is off. |
| `getNavigatorWindowPixels` | `(widthCssPx: number) => { leftCssPx: number; widthCssPx: number }` | Position and width of the visible range inside the navigator. |
| `emitBrushEvent` | `(event: XyBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `setActivePlot` | `(plotId: string \| null, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the subplot that keyboard and tools act on. |
| `setCursorState` | `(cursor: XyCursorState, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the mouse cursor over the chart. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setOverlays` | `(overlays: XyOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `requestReferenceLineCreate` | `(request: { pointerCssX: number; pointerCssY: number; source?: 'pointer' \| 'programmatic' }) => XyReferenceLineCreateRequestEvent \| null` | Emits `referencelinecreaterequest`. Your app adds the line. |
| `setReferenceLineHover` | `(request: { detailsVisible?: boolean; hit: XyReferenceLineHit; pointerCssX: number; pointerCssY: number } \| null) => XyReferenceLineHoverEvent \| null` | Shows a reference line as hovered. |
| `setReferenceLines` | `(lines: XyReferenceLine[]) => void` | Replaces the reference lines. |
| `setReferenceLineValue` | `(request: { emit?: boolean; id: string; phase?: XyReferenceLineChangePhase; previousValue?: number; source?: XyReferenceLineChangeSource; value: number }) => boolean` | Moves a reference line. |
| `togglePointMarker` | `(request: { sourceIndex: number }) => boolean` | Pins a row, or removes its pin. Returns whether it is pinned now. |
| `setViewport` | `(viewport: XyViewport, reason?: XyViewportChangeReason, phase?: XyViewportChangePhase) => void` | Shows this range and emits `viewportchange`. |
| `panFromDrag` | `(request: { axisMode: XyAxisMode; currentPointerCssX: number; currentPointerCssY: number; plotId: string; startPointerCssX: number; startPointerCssY: number; startViewport: XyViewport; updateCount?: number }) => XyDragPanResult \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `dragNavigator` | `(request: { currentPointerCssX: number; edge: 'max' \| 'min' \| null; startPointerCssX: number; startWindow: XyRange; updateCount?: number; widthCssPx: number }) => XyRange \| null` | Moves or resizes the visible range by a drag in the navigator. |
| `zoomToRectangle` | `(request: { axisMode: XyAxisMode; axisModeStrategy?: XyRectangleZoomAxisModeStrategy; currentPointerCssX: number; currentPointerCssY: number; plotRect: XyPlotRect; startPointerCssX: number; startPointerCssY: number; startedAt?: number }) => XyRectangleZoomResult \| null` | Zooms to a dragged rectangle. |
| `zoomAtPointer` | `(request: { axisMode: XyAxisMode; deltaMode: number; deltaX?: number; deltaY: number; pointerCssX: number; pointerCssY: number; phase?: XyViewportChangePhase }) => XyWheelZoomResult \| null` | Zooms by a wheel step around a point. |
| `getPlotYKeys` | `(plotId: string, yAxisId?: string) => string[]` | Every column of a subplot, which can show several lines. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `heatmapbinsizeadjustrequest` | `FastScatterHeatmapBinSizeAdjustRequestEvent` | The user asked for larger or smaller heatmap cells. |
| `hoverchange` | `FastScatterHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `measurementchange` | `FastScatterMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `FastScatterMetricsEvent` | Timings of the last draw, for diagnostics. |
| `pointsizeadjustrequest` | `FastScatterPointSizeAdjustRequestEvent` | The user asked for larger or smaller points. |
| `activeplotchange` | `XyActivePlotChangeEvent` | Another subplot became active. |
| `brushcancel` | `XyBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `XyBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `XyBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `XyBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `XyContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `XyContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `XyCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `layoutchange` | `XyLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `overlaychange` | `XyOverlayChangeEvent` | The overlays changed. |
| `referencelinechange` | `XyReferenceLineChangeEvent` | A reference line was moved. |
| `referencelinecreaterequest` | `XyReferenceLineCreateRequestEvent` | The user asked for a new reference line. |
| `referencelinehoverchange` | `XyReferenceLineHoverEvent \| null` | Another reference line is hovered, or none (`null`). |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `XySelectionEvent` | The selected rows changed. |
| `viewportchange` | `XyViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportrender` | `XyViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `filters` (required) | `XySelectionFilter[]` | The drawn shape as a filter, for repeating the selection elsewhere. |
| `sourceIndices` (required) | `Uint32Array` | Source rows of the selection. |
| `selectedCount` (required) | `number` | Number of selected rows. |
| `kind` (required) | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `tool` (required) | `'lasso' \| 'programmatic' \| 'rectangle'` | The tool that made the selection. |
| `viewport` (required) | `XyViewport` | The visible range at that moment. |
| `sourceIndicesByYAxis` | `Readonly<Record<string, Uint32Array>>` | Selected source rows by Y axis id. A row can appear on several axes but only once in the union. |
| `durationMs` | `number` | Time the lookup took. |
| `plotId` | `string` | Id of the subplot it happened in. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `point` (required) | `XyPointRef` | The hovered row with its id, values and subplot. |
| `canvasPoint` (required) | `XyCanvasPoint` | Position in the canvas, in CSS pixels. |
| `candidateCount` (required) | `number` | Number of items that were compared. |
| `distancePx` (required) | `number` | Distance from the pointer in CSS pixels. |
| `durationMs` (required) | `number` | Time the lookup took. |
| `pinned` (required) | `boolean` | Whether the hover stays when the pointer leaves. |
| `source` (required) | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |
| `sourcePointIndex` (required) | `number` | Position of the row in the columns. |
| `aggregate` | `{ axis?: { x: FastScatterAggregateAxisRange; y: FastScatterAggregateAxisRange }; count: number; kind: 'bubble' \| 'heatmap'; membership?: FastScatterAggregationMembershipSpan; sampleIds?: string[]; visual?: \| { aggregateIndex: number; kind: 'bubble'; radiusCssPx: number } \| { cellIndex: number; kind: 'heatmap'; xBin: number; yBin: number }; xLabel: string; yLabel: string }` | The hovered bubble or heatmap cell, when counts are shown. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` (required) | `[number, number, number, number]` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `defaultPointColor` (required) | `[number, number, number, number]` | Color of points without their own, as RGBA from 0 to 255. |
| `selectedOverlayColor` (required) | `[number, number, number, number]` | Color of selected rows, as RGBA with channels from 0 to 1. |
| `subplotBackgroundColor` (required) | `[number, number, number, number]` | Background of each subplot, as RGBA with channels from 0 to 1. |
| `alphaScaleMultiplier` | `number` | Multiplies the opacity of all points. |
| `bubbleColor` | `[number, number, number, number]` | Color of the circles in the bubble view, as RGBA from 0 to 255. |
| `colorMixAmount` | `number` | How far point colors move towards `colorMixColor`, from 0 to 1. |
| `colorMixColor` | `[number, number, number]` | Color that all point colors are mixed with, as RGB from 0 to 255. |
| `selectedPointGrowth` | `number` | How much larger the mark of a selected point is than the point, from 0 (its size) to 1. Default 1. |

### Gestures

Options of `createDefaultScatterBindings`. The gestures themselves are listed under
[Gestures](GESTURES.md#gestures-1).

| Name | Type | Meaning |
| --- | --- | --- |
| `easterEgg` | `false \| ScatterEasterEggBindingOptions` | Settings of the hidden animation. `false` turns it off. |
| `asyncSelection` | `boolean` | Select without blocking the page, see `selectLassoAsync`. The `selectionchange` event then arrives after the gesture has ended. If the selection is dropped before that, a `brushcancel` event follows. |
| `gestures` | `XyGestureMap` | What each mouse, keyboard and touch gesture does, on top of the defaults. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the parent of the chart's host. |
| `pageScroll` | `boolean` | Vertical swipes over the plot scroll the page. One finger then drags sideways or after a hold. Default false: the plot takes every swipe. |
| `rectangleBrushGestures` | `XyRectangleBrushGesture[]` | Extra modifier and button combinations that draw a rectangle. |
| `referenceLineGestures` | `false \| XyReferenceLineGestures` | Gestures that create, move and inspect reference lines. `false` turns them off. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

### Axes

Options of `createDefaultScatterAxes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `className` | `string` | Extra class names on the root `<svg>`. |
| `formatTick` | `(context: DefaultXyAxesTickContext) => string` | Replaces tick labels. Return `context.label` to keep the default. |
| `hitRegions` | `boolean` | Transparent per-plot hit rectangles for tests and pointer tooling. Default true. |
| `xTickCount` | `number` | X ticks. Defaults to 5, or 3 when a plot is narrower than 360 CSS px. |
| `xTitle` | `string \| false` | X axis title. Defaults to `spec.xLabel`; `false` hides it. |
| `yTickCount` | `number` | Ticks on each Y axis. Defaults to 3. |
| `yTitle` | `string \| false` | Primary Y title of every subplot. Defaults to the axis or subplot label. `false` hides all Y titles. |

| Class name | Element |
| --- | --- |
| `scatter-fast-overlay` | The `<svg>` with everything |
| `scatter-fast-overlay-plot-frame` | Frame of a subplot |
| `scatter-fast-overlay-grid-line` | Grid lines |
| `scatter-fast-overlay-axis-line`, `scatter-fast-overlay-axis-tick` | Axis and its ticks |
| `scatter-fast-overlay-x-label`, `scatter-fast-overlay-y-label` | Values at the ticks |
| `scatter-fast-overlay-x-title`, `scatter-fast-overlay-y-title` | Titles |

### Reference lines

Lines for `setReferenceLines`:

| Name | Type | Meaning |
| --- | --- | --- |
| `axis` (required) | `'x'` | Always `'x'`: the line is vertical. |
| `id` (required) | `string` | Unique id of the line. |
| `value` (required) | `number` | Position on the x axis. |
| `draggable` | `boolean` | Lets the user move the line. |
| `label` | `string` | Text at the top of the line. |
| `plotIds` | `string[]` | Subplots that show the line. All of them without it. |
| `style` | `XyReferenceLineStyle` | Color, width and dash of the line. |

### Helpers

| Function | Result |
| --- | --- |
| `calculateScatterDomain(columns, spec)` | Smallest and largest values, for `dataDomain` |
| `createDefaultScatterViewport(domain)` | A visible range with a small margin |
| `encodeScatterSchemaRows(rows, schema)` | [Columns and spec](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#categories-and-dates) from objects |
| `createScatterClientDataView(options)` | A [client data view](CLIENT_DATA_VIEW.md#client-data-view) |
