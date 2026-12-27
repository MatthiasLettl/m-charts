<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Parallel coordinates

`createParallelPlot` draws one vertical axis per column, and one line per row. It shows
which values go together across many columns. The idea goes back to
[Alfred Inselberg](https://doi.org/10.1007/BF01898350) (1985).

```html
<div id="chart" style="height: 420px; margin: 12px 24px 40px"></div>
```

```ts
import {
  createDefaultParallelAxes, createDefaultParallelBindings, createParallelDomBrushHitTest, createParallelPlot,
  createParallelPlotBuffers,
} from '@matthiaslettl/m-charts';

// 50,000 batteries. Capacity depends on temperature, and the maker on both.
const count = 50_000;
const makers = ['Alpha', 'Beta', 'Gamma'];
const temperature = new Float32Array(count);
const current = new Float32Array(count);
const capacity = new Float32Array(count);
const cycles = new Float32Array(count);
const maker = Array.from({ length: count }, (_, row) => {
  temperature[row] = 5 + Math.random() * 40;
  current[row] = 1 + Math.random() * 4;
  const code = Math.floor(Math.random() * makers.length);
  capacity[row] = 95 - Math.abs(temperature[row]! - 24) * 0.7 - current[row]! * 2 - code * 4 + Math.random() * 6;
  cycles[row] = capacity[row]! * 14 + Math.random() * 250;
  return makers[code]!;
});

const buffers = createParallelPlotBuffers({
  ids: Array.from({ length: count }, (_, row) => `battery-${row}`),
  axisOrder: ['maker', 'temperature', 'current', 'capacity', 'cycles'],
  axes: [
    { key: 'maker', kind: 'categorical', label: 'Maker' },
    { key: 'temperature', kind: 'numeric', label: 'Temperature', unit: '°C' },
    { key: 'current', kind: 'numeric', label: 'Current', unit: 'A' },
    { key: 'capacity', kind: 'numeric', label: 'Capacity', unit: '%' },
    { key: 'cycles', kind: 'numeric', label: 'Cycles' },
  ],
  valuesByAxis: { maker, temperature, current, capacity, cycles },
});
const plot = await createParallelPlot(document.querySelector<HTMLElement>('#chart')!, { buffers, lineOpacityScale: 0.5 });
plot.use(createDefaultParallelAxes());
plot.use(createDefaultParallelBindings({ brushHitTest: createParallelDomBrushHitTest() }));
plot.commands.commitBrushIntervals({ capacity: { min: 85, max: 100 } });
```

Drag with the right button on an axis to keep only a part of it. Several parts of one
axis add up, and several axes narrow each other down.

## Data

This chart takes `buffers`. Create them once from your columns:

```ts
import { createParallelPlotBuffers } from '@matthiaslettl/m-charts';

const buffers = createParallelPlotBuffers({
  ids: ['row-1', 'row-2'],
  axisOrder: ['latency', 'throughput', 'healthy'],
  axes: [
    { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
    { key: 'throughput', kind: 'numeric', label: 'Throughput' },
    { key: 'healthy', kind: 'boolean', label: 'Healthy' },
  ],
  valuesByAxis: {
    latency: new Float32Array([12, 20]), throughput: new Float32Array([900, 840]), healthy: [true, false],
  },
});
```

An axis is `numeric`, `categorical`, `boolean` or `datetime-ns`. `axisOrder` decides
which axes to show and in which order. A row with a missing value runs through a
separate lane below the axes. For new data, create new buffers and pass them to
`plot.update({ buffers })`. With a [client data view](CLIENT_DATA_VIEW.md#filters-calculated-fields-and-styles), only the order of the axes can
change that way: `plot.update({ buffers: { ...buffers, axisOrder } })` moves them and keeps filters, colors and
brushes. For new data, create the view and the chart again.

## Axes and brushes

The brushes need axes that can be grabbed. The default axes draw them, and the hit test
finds them:

```ts
plot.use(createDefaultParallelAxes());
plot.use(createDefaultParallelBindings({ brushHitTest: createParallelDomBrushHitTest() }));
```

The names of the axes are below the chart. Leave about 2 rem of space there, or hide
them with `title: false`. For axes of your own, pass your own `brushHitTest`.

## Selection

```ts
plot.on('selectionchange', ({ selectedCount, sourceIndices, filters }) => {
  console.log(selectedCount, sourceIndices, filters);
});
plot.commands.commitBrushIntervals({ latency: { min: 0, max: 15 }, healthy: { min: 0.5, max: 1.5 } });
```

Intervals use the values of the axis. `filters` describes the same choice as conditions
for a server. During a drag of your own, call `previewBrushIntervals` and commit at the
end.

Unlike in the other charts, `plot.update({ brushIntervals })` reports events, as if
someone had brushed.

## Zoom one axis

Dragging along an axis zooms only this axis, and the rows outside continue in lanes above
and below. The small buttons there bring one end back. From your code:

```ts
plot.commands.setAxisViewports({ latency: { min: 0, max: 50 } });
plot.commands.undoAxisViewport();
plot.commands.resetAxisViewports();
```

A zoom does not change which rows are selected.

## Many lines

Up to two million line segments, about 500,000 rows with five axes, the chart draws every
line. Above that, single lines would only fill the space. It then counts for each pair of
neighboring axes how many rows go from each pixel to each other pixel, and draws these
counts. Every row is in the picture, and lines with a large share of the rows stay sharp.

While someone drags an axis or zooms, the chart draws from the same counts, so it stays
fluid with 100 million rows as well. After a filter or a new color, the first picture can come from a
sample, and the exact one replaces it a moment later. If a slider changes a filter or a color, the picture
follows it from such samples, and is exact when it rests.
[All processor cores](https://m-charts.matthiaslettl.com/docs/guides/speed/#use-all-processor-cores) and
[small types](https://m-charts.matthiaslettl.com/docs/guides/speed/#prepare-the-data) help this chart most.

Counting rows per pair of axes and drawing these counts is also how
[Stumpfegger and others](https://doi.org/10.1016/j.cag.2022.10.008) (2022) show billions of rows. They
build on the binned plots of Matej Novotny and Helwig Hauser (2006).

These options change that, and can only be set at creation:

| Option | Default | Meaning |
| --- | --- | --- |
| `renderMode` | `'auto'` | `'direct'` always draws every line, `'density'` only the counts. |
| `directSegmentLimit` | 2,000,000 | Where `auto` switches. |
| `binResolution` | One per row of pixels | Steps per axis when counting. |
| `representativeRecordLimit` | 120,000 | Lines that stand for all rows if WebGL2 cannot count on this device. |

Selections and hover always cover all rows. `Shift` and moving the mouse highlights every
line near the pointer, also those hidden in the density.

## Line opacity

The keys `+`, `-` and `0` ask for another opacity, and your app decides:

```ts
plot.on('lineopacityadjustrequest', ({ adjustment, currentScale }) => {
  const scale = adjustment === 'reset' ? 1 : currentScale * (adjustment === 'increase' ? 1.25 : 0.8);
  plot.commands.updateLineOpacityScale(scale);
});
```

## Parallel coordinates

How to use them is described in [Parallel coordinates](#parallel-coordinates).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `buffers` (required) | `ParallelBuffers` | The data, prepared with `createParallelPlotBuffers`. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `aggregationBackend` | `'auto' \| 'rust-wasm' \| 'typescript'` | Exact CPU finalization preference. Rust/WASM falls back to TypeScript. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `ParallelClientViewBinding` | Optional creation-bound client pipeline; source data remains immutable. |
| `forceWebglUnavailable` | `boolean` | Behaves as if WebGL2 were missing, to test your fallback. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `theme` | `ParallelFastTheme` | Colors of the background, lines and selection. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `onMetrics` | `(event: ParallelFastRendererMetricsEvent) => void` | Called with every `metrics`. |
| `binResolution` | `number` | Bins along each axis in the density modes. Default: one per row of pixels. Creation-only. |
| `directSegmentLimit` | `number` | Maximum directly rendered adjacent-axis segments. Creation-only. |
| `renderMode` | `'auto' \| 'density' \| 'direct'` | Controls automatic direct/density selection. Creation-only. |
| `representativeRecordLimit` | `number` | Without effect on the picture, because the counts hold every row. Creation-only. |
| `axisViewports` | `ParallelAxisViewports` | Visible range per axis. An axis without one shows all of its data. |
| `baseCanvasClassName` | `string` | CSS class of the canvas with the lines. |
| `baseCanvasLabel` | `string` | Accessible name of the canvas with the lines. |
| `hoverCanvasClassName` | `string` | CSS class of the canvas with the hovered line. |
| `lineOpacityScale` | `number` | Multiplies the opacity of all lines. |
| `brushIntervals` | `ParallelBrushIntervals` | Selected ranges per axis. |
| `inspection` | `ParallelFastInspectionState \| null` | Row shown in detail. |
| `preselectedOverlayEnabled` | `boolean` | Highlights `preselectedSourceIndices`. |
| `preselectedSourceIndices` | `Uint32Array` | Source rows to highlight before the user filters. |
| `selectedVisualUpdateDelayMs` | `number` | Waits this long before drawing a new selection, so fast changes are drawn once. Default: 0. |

### Columns

What `createParallelPlotBuffers` takes:

| Name | Type | Meaning |
| --- | --- | --- |
| `axisOrder` (required) | `ParallelFastAxisKey[]` | Axis keys from left to right. |
| `ids` (required) | `string[]` | One stable id per row. |
| `valuesByAxis` (required) | `Readonly<Record<ParallelFastAxisKey, ParallelFastValueArray>>` | The values of each axis, one per row. |
| `axes` | `ParallelFastAxisSpec[]` | Label, kind, unit and range of each axis. |
| `color` | `ParallelFastColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'hex'` | `'rgba8'` for four bytes per row, `'hex'` for CSS hex strings. |
| `opacity` | `ParallelFastOpacityArray` | One opacity per row, from 0 to 1. |
| `preselectedSourceIndices` | `Uint32Array` | Source rows to highlight before the user filters. |
| `recordIdentityBySourceIndex` | `{ id: string; sourceIndex: number; table: string }[]` | Your own record keys per source row, for looking up the original records. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

An axis in `axes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `key` (required) | `ParallelFastAxisKey` | Column key. |
| `categories` | `ParallelFastCategorySpec[]` | The categories in the order they appear on the axis. |
| `kind` | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | How the values are read: as numbers, categories, booleans or times. |
| `label` | `string` | Name shown to the user. |
| `source` | `ParallelFastSelectionSource` | Where the column comes from. Returned with selections. |
| `unit` | `string` | Unit shown after the label. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHoverCanvas` | `() => HTMLCanvasElement` | The second canvas that shows the hovered line. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getLayout` | `() => ParallelFastLayout` | Current host size and axis positions. Changes emit `layoutchange`. |
| `getOverlays` | `() => ParallelFastOverlayDescriptor[]` | All current overlays: boxes while dragging and those from `setOverlays`. |
| `getRenderSnapshot` | `() => ParallelFastRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getStateSnapshot` | `() => ParallelFastStateSnapshot` | The current state: viewport, selection, hover and options. |
| `clearBrushes` | `(options?: ParallelFastBrushCommandOptions) => void` | Removes all ranges from the axes. |
| `resetAxisViewports` | `(options?: ParallelFastAxisViewportCommandOptions) => void` | Shows the full range of every axis again. |
| `undoAxisViewport` | `(options?: ParallelFastAxisViewportCommandOptions) => void` | Goes back to the previous axis ranges. |
| `clearInspection` | `(options?: ParallelFastInspectionCommandOptions) => void` | Removes the row shown in detail. |
| `clearOverlays` | `(kind?: ParallelFastOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `commitBrushIntervals` | `(brushIntervals: ParallelBrushIntervals, options?: ParallelFastBrushCommandOptions) => void` | Sets the ranges on the axes and selects the matching rows. |
| `drawHover` | `() => ParallelWebgl2HoverDrawMetrics \| null` | Draws only the hovered line again. |
| `emitBrushEvent` | `(event: ParallelFastBrushEvent \| ParallelFastBrushCancelEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `cancelBrushPreview` | `(options?: ParallelFastBrushCommandOptions) => void` | Drop a brush preview and show the committed brushes again. The selection does not change. |
| `previewBrushIntervals` | `(brushIntervals: ParallelBrushIntervals, options?: ParallelFastBrushCommandOptions) => void` | Shows ranges while the user drags, without a final selection. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestLineOpacityAdjustment` | `(adjustment: ParallelFastLineOpacityAdjustment, options?: ParallelFastLineOpacityAdjustCommandOptions) => void` | Emits a request for stronger or fainter lines. Your app applies it. |
| `removeBrushInterval` | `(axis: ParallelParameter, axisRangeIndex: number, options?: ParallelFastBrushCommandOptions) => void` | Removes one range from an axis. |
| `resolveInspectionAtPoint` | `(query: ParallelInspectionQuery) => Promise<ParallelNearestRecordResult \| null> \| null` | Finds the line nearest to a point. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => ParallelWebgl2HoverUpdateMetrics \| null` | Shows a source row as hovered, or none with `null`. |
| `setHoverState` | `(state: ParallelFastHoverVisualState) => ParallelWebgl2HoverUpdateMetrics \| null` | Sets the hovered row and how it is drawn. |
| `setInspection` | `(inspection: ParallelFastInspectionState \| null, options?: ParallelFastInspectionCommandOptions) => void` | Shows a row in detail, or none with `null`. |
| `setOverlays` | `(overlays: ParallelFastOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `setPreselectedSourceIndices` | `(sourceIndices: Uint32Array) => void` | Highlights these source rows. |
| `setAxisViewports` | `(axisViewports: ParallelAxisViewports, options?: ParallelFastAxisViewportCommandOptions) => void` | Sets the visible range of one or more axes. |
| `setSelectedSourceIndices` | `(sourceIndices: Uint32Array, options?: ParallelFastSelectionCommandOptions) => void` | Shows these source rows as selected. |
| `updateLineOpacityScale` | `(lineOpacityScale: number) => ParallelWebgl2RendererDrawMetrics \| null` | Changes how strong the lines are drawn. |
| `updateTheme` | `(theme: ParallelFastTheme \| undefined) => { base: ParallelWebgl2RendererDrawMetrics \| null; hover: ParallelWebgl2HoverDrawMetrics \| null }` | Changes the colors and draws again. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `axisviewportchange` | `ParallelFastAxisViewportChangeEvent` | The visible range of an axis changed. |
| `axisviewportpreview` | `ParallelFastAxisViewportChangeEvent` | The visible range of an axis changes while the user drags. |
| `contextlost` | `ParallelFastContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `ParallelFastContextEvent` | The graphics context is back and the chart was drawn again. |
| `dispose` | `ParallelFastDisposeEvent` | The chart was removed. |
| `brushcancel` | `ParallelFastBrushCancelEvent` | A drag was cancelled. The selection stays as it was. |
| `brushchange` | `ParallelFastBrushEvent` | The ranges on the axes changed. |
| `brushcommit` | `ParallelFastBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `ParallelFastBrushEvent` | A drag moved. |
| `hovervisualchange` | `ParallelFastHoverVisualChangeEvent` | The hovered line was drawn or removed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `inspectionchange` | `ParallelFastInspectionChangeEvent` | The row shown in detail changed. |
| `layoutchange` | `ParallelFastLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `lineopacityadjustrequest` | `ParallelFastLineOpacityAdjustRequestEvent` | The user asked for stronger or fainter lines. |
| `metrics` | `ParallelFastRendererMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `ParallelFastOverlayChangeEvent` | The overlays changed. |
| `renderstate` | `ParallelFastRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `ParallelFastRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `ParallelFastSelectionChangeEvent` | The selected rows changed. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `[number, number, number, number]` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `lineColor` | `[number, number, number, number]` | Color of lines without their own, with channels from 0 to 1. |
| `preselectedColor` | `[number, number, number, number]` | Color of highlighted rows, with channels from 0 to 1. |
| `selectedColor` | `[number, number, number, number]` | Color of selected rows, with channels from 0 to 1. |

### Gestures

Options of `createDefaultParallelBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `brushHitTest` | `ParallelFastBrushHitTest \| null` | Your own lookup of the axis or range under the pointer. |
| `axisBrushGestures` | `ParallelFastAxisBrushGesture[]` | Extra modifier and button combinations that draw a range on an axis. |
| `coordinateTarget` | `HTMLElement` | Element that pointer positions are measured from. Defaults to the chart's host. |
| `gestures` | `ParallelGestureMap` | What each mouse, keyboard and touch gesture does, on top of the defaults. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `ignoreKeyboardTarget` | `(target: EventTarget \| null) => boolean` | Return `true` to ignore keys pressed in an element, such as a text field. |
| `inputAdapter` | `DomInputAdapter` | Your own source of pointer, wheel and key events. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the chart's host. |
| `inspection` | `ParallelFastInspectionOptions` | How the row under the pointer is looked up. |
| `keyboardTarget` | `EventTarget` | Element that receives keyboard shortcuts. |
| `pageScroll` | `boolean` | Vertical swipes over the plot scroll the page. One finger then drags after a hold. Default false: the plot takes every swipe. |
| `shortcutGate` | `() => boolean` | Return `false` to turn keyboard shortcuts off for a moment. |

### Axes

Options of `createDefaultParallelAxes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `tickCount` | `number` | Ticks per numeric or datetime axis, including both boundary values. Defaults to 6, or 5 from six axes and 4 from eight axes. Categorical and boolean axes label every visible category that fits. |
| `formatTick` | `(value: number, axis: ParallelParameter, metadata: ParallelFastAxisMetadata \| undefined) => string` | Replaces tick, boundary and brush labels. Categories are passed as their encoded value. |
| `title` | `false \| ((axis: ParallelParameter, metadata: ParallelFastAxisMetadata \| undefined) => string)` | Axis titles. Defaults to the axis metadata label or key; `false` hides them. |
| `restoreButtons` | `boolean` | Shows "Reset" buttons that restore one end of a zoomed axis. Defaults to true. |
| `className` | `string` | Extra class names for the overlay root. |
| `defaultStyles` | `boolean` | Installs zero-specificity default styles so the axes render without application CSS, and marks the root with `parallel-fast-axis-defaults`. Any rule for the documented classes overrides them. Pass false when your CSS styles every class. Defaults to true. |

| Class name | Element |
| --- | --- |
| `parallel-fast-axis-overlay` | The element with everything |
| `parallel-fast-axis-guide` | One axis, with its key in `data-axis` |
| `parallel-fast-axis-line`, `parallel-fast-axis-tick`, `parallel-fast-axis-tick-label` | Line, ticks and values |
| `parallel-fast-axis-value-min`, `parallel-fast-axis-value-max` | Values at the ends |
| `parallel-fast-axis-label` | Name of the axis |
| `parallel-fast-axis-special-rail` | Lanes for missing values and values outside of the zoom |
| `parallel-fast-axis-range-reset` | Buttons that bring one end of the axis back |
| `parallel-fast-axis-brush`, `parallel-fast-axis-brush-band` | A selected part of the axis |
| `parallel-fast-axis-brush-handle-min`, `parallel-fast-axis-brush-handle-max` | Its ends |

`createParallelDomBrushHitTest()` finds axes and brushes by these names. For axes of your own, use
the same names, or pass your own `brushHitTest`.
