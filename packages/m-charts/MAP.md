<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Maps

`createMapPlot` draws points, paths, rays and segments over longitude and latitude.
It has the data format, gestures, commands and events of the
[scatter plot](SCATTER.md#scatter-plots), and shows them flat or as a globe, turned and
tilted.

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import { createDefaultMapBindings, createDefaultMapOverlays, createMapPlot } from '@matthiaslettl/m-charts';

// 60 ships with 5,000 positions each, somewhere on the Atlantic.
const ships = 60;
const positions = 5000;
const count = ships * positions;
const longitude = new Float64Array(count);
const latitude = new Float64Array(count);
const series = new Uint16Array(count);
for (let ship = 0; ship < ships; ship += 1) {
  let heading = Math.random() * 2 * Math.PI;
  let x = -60 + Math.random() * 40;
  let y = 15 + Math.random() * 35;
  for (let step = 0; step < positions; step += 1) {
    heading += (Math.random() - 0.5) * 0.15;
    x += Math.cos(heading) * 0.01;
    y += Math.sin(heading) * 0.008;
    const row = ship * positions + step;
    longitude[row] = x;
    latitude[row] = y;
    series[row] = ship;
  }
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `position-${row}`), x: longitude, y: { latitude }, series,
};
const plot = await createMapPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec: { layers: [{ type: 'line', yKey: 'latitude', width: 1.5 }] },
});
plot.use(createDefaultMapBindings({ preset: 'maps' }));
plot.use(createDefaultMapOverlays());
```

The chart draws your data. The map below it comes from a library of your choice, or
stays empty as in this example. Without `viewport` the chart shows all rows.

## Put a map below

`createMapLibreBasemap` connects a map of
[MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/). m-charts does not
depend on it: install `maplibre-gl` in your application, version 5 or later for globes.

```ts
import { createDefaultMapBindings, createDefaultMapOverlays, createMapLibreBasemap, createMapPlot } from '@matthiaslettl/m-charts';
import { Map } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const map = new Map({
  center: [8, 47], container: host, interactive: false, zoom: 6,
  style: 'https://tiles.versatiles.org/assets/styles/gray/style.json',
});
const plot = await createMapPlot(host, { basemap: createMapLibreBasemap(map), columns, spec });
plot.use(createDefaultMapBindings());
plot.use(createDefaultMapOverlays());

// At the end: first the plot, then the map.
plot.dispose();
map.remove();
```

- The plot lies on its own canvas above the whole map, also above its labels.
  Both move in the same frame.
- With `interactive: false` only the bindings of the plot react. A map with
  gestures or controls of its own works too: the plot follows it.
- Without `viewport` the plot starts where the map is. `fitBounds()` shows all rows.
- Change the style of the map at any time. The plot stays as it is.
- Choose the projection with `map.setProjection()`. The plot follows.

**Tiles.** You choose the service and follow its terms. Most ask you to name
their sources, which the attribution control of MapLibre does. The demo uses
[VersaTiles](https://versatiles.org) and [OpenFreeMap](https://openfreemap.org),
which need no key. A tile service sees which area a visitor looks at, but
gets none of your rows.

**PMTiles.** The [map demo](https://m-charts.matthiaslettl.com/m-map) starts with
a world map from an external provider (**Map service**). Under **Map source**,
choose **Demo files** to explore Zurich. The browser reads only the data
needed for the current view from the archives on the demo site. **Terrain**
adds elevation colors and shaded relief to street maps. **3D** by the compass
tilts the view and turns on terrain. Aerial imagery follows the ground and
keeps its colors. **2D** returns to the view from above.

Under **Your sources**, open a PMTiles file from your device or enter its
direct HTTPS address and choose **Open**. You can mix files and URLs for
the basemap, aerial imagery and elevation. Try this with the downloads under
**Demo files**. Local files stay on your device. The demo keeps the addresses
out of shared links. A remote host sees which parts of the archive you request
and must support [HTTP range requests and CORS](https://docs.protomaps.com/pmtiles/cloud-storage).

To try a worldwide archive, select **URL** for a layer, then **Insert URL**.
You can edit the address. Only **Open** contacts the provider.
[Jason Tally](https://tiles.jasontally.com/en/) independently hosts the
Protomaps basemap. [Mapterhorn](https://mapterhorn.com/data-access/) provides
imagery and terrain. Follow the links on the map for the original sources
and their licences. The providers may update or remove these archives.

The application registers the [PMTiles protocol with MapLibre](https://docs.protomaps.com/pmtiles/maplibre).
It can read a URL with HTTP range requests or a
[file selected in the browser](https://pmtiles.io/typedoc/classes/FileSource.html).
The demo supplies the style and fonts. Both PMTiles modes use the same
`createMapLibreBasemap` and work without a tile service.

## Data

| Column | Meaning |
| --- | --- |
| `ids` | One ID per row. |
| `x` | Longitude in degrees. |
| `y` | Latitude in degrees, and every other number that a layer reads, one array per key. |
| `series` | Optional codes from 0 to 65,535. Rows with the same code form one path. |
| `color` with `colorFormat`, `opacity`, `size`, `shape`, `rotation`, `width` | Optional looks of single rows. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` and the other scatter columns | As in the [scatter plot](SCATTER.md#data). |

Use `Float64Array` for positions if meters matter: a `Float32Array` is off by up to
1 m near the 180th meridian. The plot keeps positions exact to a centimeter,
except in the last 200 m before the edge of the flat map.

A row without a finite longitude or latitude is not drawn and interrupts its path.
The flat map ends at [85.05° north and south](https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames),
so rows closer to the poles are drawn there.

For new data pass a new `columns` object to `plot.update({ columns })`, even if
it holds the same arrays.

## Layers

`spec.layers` lists what to draw, from back to front. All layers share the rows,
so a selection marks a row in each of them.

| Type | Draws | Needs |
| --- | --- | --- |
| `point` | One point per row. `angleKey` turns its shape with the map, for example an arrow along a heading. | `yKey` |
| `line` | A path through the rows of each series, in the order of the table. | `yKey` |
| `ray` | A line from each row into a direction. `lengthKey` or `length` in meters. | `yKey`, `angleKey` |
| `segment` | A line from each row to another place, for example from origin to destination. | `yKey`, `endXKey`, `endYKey` |

```ts
const spec: MapPlotSpec = {
  layers: [
    { type: 'line', yKey: 'latitude', width: 1.5, opacity: 0.6 },
    { type: 'ray', yKey: 'latitude', angleKey: 'heading', length: 500, dash: 'dashed' },
    { type: 'point', yKey: 'latitude', size: 3, rowStyles: false, color: [220, 38, 38, 255] },
  ],
  series: [{ label: 'Truck 1' }, { label: 'Truck 2', dash: 'dotted' }],
};
```

Angles are degrees clockwise from north. Each layer can set `color`, `opacity`,
`label`, `visible` and an `id`. Without one, its type is the id, and further layers of
that type get a number, such as `point-2`.
`xKey` takes the longitude from a column in `y` instead of `x`.

| Look | Layer | Series (`spec.series`) | Row (`columns`) | For all |
| --- | --- | --- | --- | --- |
| Color | `color` from 0 to 255 | `color` | `color` | `theme.layerColors` |
| Opacity | `opacity` | `opacity` | `opacity` | `opacityScale` |
| Radius in CSS pixels | `size`, 4 by default | | `size` | `sizeScale` |
| Width in CSS pixels | `width`, 2 by default | `width` | `width` | `sizeScale` |
| Line type | `dash` | `dash` | | |
| Shape | `shape` | | `shape` | |

A row wins over its series, and a series over the layer. Only opacities multiply. `rowStyles: false`
ignores the rows. The default colors are chosen for light maps. Pass
`theme: { layerColors: DEFAULT_MAP_COLORS_DARK }` on dark ones.

Paths and segments are straight on the flat map. They take the shorter way
around the world, also across the 180th meridian. For a great circle add rows
in between, for example with `moveMapPosition`.

Up to 100,000 points of a layer, later rows lie on top of earlier ones. With more, an even
sample of them lies on top, and it stays the same at every zoom.

## View

A view has a `center`, a `zoom`, and optionally a `bearing` and a `pitch` in
degrees. At zoom 0 the world is 512 CSS pixels wide, and every step doubles it,
as in MapLibre.

```ts
plot.commands.fitBounds(); // all rows
plot.commands.fitBounds({ x: { min: 5.9, max: 10.5 }, y: { min: 45.8, max: 47.8 } }, { durationMs: 400 });
plot.commands.setViewport({ center: { x: 8.54, y: 47.37 }, zoom: 12 }, 'programmatic', 'commit', { durationMs: 400 });
plot.commands.centerRow({ sourceIndex: 3 });

plot.on('viewportchange', ({ phase, viewport }) => {
  if (phase !== 'commit') return;
  // The area in view, for example to load only its rows.
  const bounds = plot.commands.getVisibleBounds();
  if (bounds !== null) load(bounds);
});
```

The bounds end just before the horizon of a tilted map, and at the edge of a
globe. `x.max` is above 180 when they cross the antimeridian.

`project` and `unproject` convert between degrees and CSS pixels. Place HTML of
your own above the map with `project` and the event `viewportrender`, which
follows every frame.

The application keeps the earlier views. `viewportundorequest` asks for the last one:

```ts
const views = [plot.commands.getStateSnapshot().viewport];
plot.on('viewportchange', ({ phase, reason, viewport }) => {
  if (phase === 'commit' && reason !== 'programmatic') views.push(viewport);
});
plot.on('viewportundorequest', () => {
  if (views.length > 1) views.pop();
  plot.commands.setViewport(views.at(-1)!, 'programmatic', 'commit', { durationMs: 400 });
});
```

## Globe, tilt, altitude and terrain

`projection: 'globe'` shows the earth as a sphere, which turns into the flat
map as you zoom in. With a basemap set the projection there instead. Only a
globe shows places beyond 85 degrees north and south. A flat map ends there.

Dragging a globe turns it and never changes its size. The same zoom shows a larger
globe closer to the poles, so its zoom falls on the way there. It can therefore go
below `minZoom`, which applies at the equator.

`altitudeKey` names a column with meters. A row then stands above its place on the
ground, which shows once the map is tilted. `segment` layers also take
`endAltitudeKey`. A view that fits all rows stays above the highest of them. For
an area of your own, add its `altitude` in meters to the bounds.

MapLibre can show mountains with
[`setTerrain`](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#setterrain).
Its ground then has its real height above the sea, so give your layers altitudes
above the sea as well. Rows without one are drawn at sea level, below the ground.
Mountains and buildings never hide your data, since the plot lies above the map.

## Many rows

- **Points.** Up to 3 million points per layer are drawn at once. Above that, you
  first see an even sample, and as soon as the view rests the plot adds all other
  rows within a moment. Points that others cover completely are left out, which changes
  nothing in the picture. Hover and selection always use all rows, and every selected
  point shows.
- **Paths.** At rest, every way between two rows shows, except those that others hide and
  steps of less than half a pixel. The first picture has the ways in front, and the rest
  follows, up to a few seconds later if one path with 100 million rows crosses the whole map.
  The page stays usable in the meantime.
- **Directions and direct routes.** The first picture has as many as fit into a frame, up to
  500,000 per layer, as an even sample. At rest, all others follow in short steps. Hover and
  selection always use all rows.
- **While the view moves,** a slow graphics card gets fewer points. When that is not enough on a flat
  map without heights, the plot moves its last picture and draws the next one in short steps. At the
  edges, new places then follow a moment later. Without a graphics card, a moving map shows a small
  part of its marks, and the full picture follows once it rests.

The [benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#maps)
have measurements up to 100 million rows.

## Gestures

There are two sets of gestures. Both have the same actions, and you can change
each gesture. [Gestures](GESTURES.md#gestures) explains how.

```ts
plot.use(createDefaultMapBindings()); // like the other charts
plot.use(createDefaultMapBindings({ preset: 'maps' })); // like usual maps
plot.use(createDefaultMapBindings({ gestures: { drag: 'pan', wheel: 'zoom' } })); // your own mix
```

| Action | `charts`, the default | `maps` |
| --- | --- | --- |
| Zoom into an area | Drag | `Shift` + drag |
| Zoom | `Ctrl` + wheel | Wheel, double click |
| Move the map | Middle drag | Drag |
| Turn and tilt | `Ctrl` + drag | `Ctrl` + drag, middle drag |
| Select with a rectangle | Right drag | Right drag |
| Select with a lasso | `Space` + right drag | `Space` + right drag |
| Add to the selection | `Ctrl` + right drag | `Ctrl` + right drag |
| Measure a distance | `Shift` + right drag | `Shift` + right drag |
| Show the values of a row | `Shift` + move | Move |
| Mark a row | Double click | `Shift` + double click |
| Size of points and lines | Wheel | `Ctrl` + wheel |
| Undo a zoom | Middle click, `Q` | Middle click, `Q` |
| North to the top | `N` | `N` |
| Clear the selection | `Esc` | `Esc` |
| One finger | Zoom into an area | Move the map, double tap to zoom |
| Hold, then drag | Select | Select |
| Two fingers | Zoom, move and turn | Zoom, move and turn |

To change a set, dispose what `plot.use` returned and use another one. The view
and the selection stay.

The wheel asks for another size, and your application decides:

```ts
plot.on('sizeadjustrequest', ({ delta, sizeScale }) => {
  plot.update({ sizeScale: stepMapSizeScale(sizeScale, delta) });
});
```

## Hover, selection and measuring

`hoverchange` reports the nearest row in `point`, its layer in `layerId` and, in
`stackCount`, how many points share its pixel. It is `null` when nothing is near.
Draw your own tooltip from it.

A rectangle or lasso selects every row with a mark that touches it, also a path
that only crosses it. `selectionchange`, `selectRectangle`, `selectLasso`, their
`Async` versions and the option `selectedSourceIndices` work as in the scatter
plot. Areas are given in degrees or in pixels:

```ts
plot.commands.selectRectangle({ bounds: { x: { min: 5.9, max: 10.5 }, y: { min: 45.8, max: 47.8 } } });
plot.commands.selectRectangle({ kind: 'append', rect: { xCssPx: 20, yCssPx: 20, widthCssPx: 200, heightCssPx: 100 } });
```

An area across the 180th meridian ends above 180: `{ min: 170, max: 190 }`.

Measuring reports meters along the ground and the direction in
`measurementchange`. `measureMapDistance`, `measureMapBearing` and
`moveMapPosition` calculate the same without a plot.

## Pins, legend and overlays

`createDefaultMapOverlays()` draws drag boxes, lassos, distances, pins, and arrows
at the edge towards selected rows out of view. `kinds` limits what it draws, and
`formatMeasurement` changes the text of a distance.

`markers` places pins. Your application owns the list:

```ts
plot.update({ markers: [{ id: 'depot', label: 'Depot', x: 8.54, y: 47.37, draggable: true }] });
plot.on('markerchange', ({ marker, phase }) => {
  if (phase === 'commit') save(marker);
});
```

`plot.commands.getLegend()` lists the label and color of every layer, or of
every series in it.

## Filters and linked plots

`createMapClientDataView({ columns })` filters, transforms and styles resident
rows, as described in [Filters, calculated fields and styles](CLIENT_DATA_VIEW.md#filters-calculated-fields-and-styles). `series` is a
field of its own. The `size` channel sets the radius of points, or the width of
lines on a map without a `point` layer.

```ts
const view = createMapClientDataView({ columns });
const plot = await createMapPlot(host, { clientView: { view }, columns, spec });
view.addFilter({ id: 'high', predicate: { field: 'altitude', op: 'gte', value: 1000 } });
```

A rule for the look colors every path by its height:

```ts
view.addStyle({
  id: 'height',
  channels: {
    color: { op: 'continuous', field: 'altitude', domain: [0, 12_000], range: ['#2563eb', '#f97316'] },
  },
});
```

A filtered row interrupts its path. `connectGaps: true` on the layer draws the
path across. The arrays of the view must not change while it is attached.

With a view, `createPlotLink` connects the map to the other charts of the same
rows: select an area on the map, and a histogram shows only its rows. See
[Linked plots](LINKED_PLOTS.md#linked-plots). `sharedGpu` shares one GPU device between them.

## Live data

`createMapStreamingPlot` shows the first batch at once and appends the rest. It
takes the batches of a [scatter stream](STREAMING.md#live-data) with
the spec of a map:

```ts
import { createDefaultMapBindings, createMapStreamingPlot } from '@matthiaslettl/m-charts';

const plot = await createMapStreamingPlot(host, {
  dataSource: { batches: receive(), spec }, // each batch is { columns }
});
plot.use(createDefaultMapBindings());
await plot.streaming.done;
```

New points, ways and directions lie on top of the others until the stream pauses for a few seconds. From then on, the
picture is the one of a map with the same rows.

Batches leave hidden rows out, since a stream does not take an `activeMask`.
Without a `viewport` and a `basemap` the view grows with the rows. Otherwise it
stays, and `viewportPolicy: 'expand'` lets it follow, see
[streaming viewport](STREAMING.md#follow-new-rows).

## Use another map library

A basemap is a small object. The plot sends every view to it, and draws with the
view that the map really shows:

```ts
import type { MapBasemap } from '@matthiaslettl/m-charts';

const basemap: MapBasemap = {
  attach({ onFrame, onViewChange }) {
    // onFrame: call it right after the map drew a frame, so that the data moves in the same one.
    // onViewChange: call it with 'preview' or 'commit' when the map moved on its own.
    myMap.on('render', onFrame);
    return () => myMap.off('render', onFrame);
  },
  getCamera: () => ({ projection: 'mercator', viewport: myMap.getView() }),
  setView: (viewport) => myMap.jumpTo(viewport),
};
```

The map must use Web Mercator tiles. If its zoom counts tiles of 256 pixels,
subtract 1. A map with a camera of its own, such as a globe, also passes its
matrices in `getCamera`, see the types `MapCameraState` and `MapGlobeMatrices`.
A few lines of your own, such as an SVG of coastlines, work the same way.

## Not included

There are no heatmaps, clusters or filled areas on maps yet.

## Maps

How to use them is described in [Maps](#maps).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `MapColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `spec` (required) | `MapPlotSpec` | What to draw: subplots, axes and layers. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `MapClientViewBinding` | Creation-only pipeline over resident source rows. |
| `preserveDrawingBuffer` | `boolean` | Keeps the pixels for `toDataURL()`. WebGL2 only. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `viewport` | `MapBounds \| MapViewport` | The view of the basemap by default, or all rows without a basemap. |
| `mode` | `'select' \| 'lasso'` | What a selection gesture draws. Default `select`, a rectangle. |
| `opacityScale` | `number` | Multiplies every opacity. Default 1. |
| `theme` | `MapTheme` | Colors of the layers, selection and hover. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: ResolvedMapViewport, reason: MapViewportChangeReason, phase: MapViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(selection: MapSelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(hover: MapHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(measurement: MapMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(metrics: MapMetricsEvent) => void` | Called with every `metrics`. |
| `basemap` | `MapBasemap` | A map below the data, see `createMapLibreBasemap`. Creation-only. Empty by default. |
| `markers` | `MapMarker[]` | Places with a pin above the data. |
| `maxZoom` | `number` | Default 22, or the limit of the basemap. |
| `minZoom` | `number` | Default 0, or the limit of the basemap. On a globe it applies at the equator and falls towards the poles, so that the smallest size stays the same. |
| `onMarkerChange` | `(event: MapMarkerChangeEvent) => void` | Called with every `markerchange`. |
| `projection` | `'mercator' \| 'globe'` | Without a basemap. A basemap brings its own projection. Default `mercator`. |
| `sizeScale` | `number` | Multiplies the size of points and the width of lines. Default 1. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `layers` (required) | `MapLayerSpec[]` | From back to front. |
| `series` | `MapSeriesSpec[]` | Looks and labels by the codes in `columns.series`. |

A layer in `layers`. Which fields apply depends on its `type`:

| Name | Type | Meaning |
| --- | --- | --- |
| `type` (required) | `'line' \| 'point' \| 'ray' \| 'segment'` | `'line'`: Connects the rows of each series, in their order. `'point'`: Draws one point per row. `'ray'`: Draws a line from the position of a row into a direction. `'segment'`: Draws a line from the position of a row to another one. |
| `yKey` (required) | `string` | Column in `columns.y` with the latitude. |
| `connectGaps` | `boolean` | `'line'`: Draws across missing and filtered rows. Default false. |
| `altitudeKey` | `string` | Column in `columns.y` with the height above the ground in meters. |
| `color` | `MapColor` | For rows without a color of their own. Defaults to the next color of `theme.layerColors`. |
| `id` | `string` | Defaults to the type of the layer. |
| `label` | `string` | Name in legends and tooltips. |
| `opacity` | `number` | From 0 to 1. |
| `rowStyles` | `boolean` | False ignores the colors, opacities, sizes and shapes of the rows. Default true. |
| `visible` | `boolean` | Default true. |
| `xKey` | `string` | Column in `columns.y` with the longitude. Defaults to `columns.x`. |
| `dash` | `'solid' \| 'dashed' \| 'dotted' \| 'dash-dot'` | `'line'`, `'ray'`, `'segment'`: Pattern of the line. Default `solid`. |
| `width` | `number` | `'line'`, `'ray'`, `'segment'`: In CSS pixels. Default 2. |
| `angleKey` | `string` | `'point'`: Column with a direction in degrees clockwise from north. It turns the shape together with the map. `'ray'` (required): Column with the direction in degrees clockwise from north. |
| `shape` | `'circle' \| 'square' \| 'triangle' \| 'pin' \| 'arrow'` | `'point'`: Shape of all points without their own. Default `circle`. |
| `size` | `number` | `'point'`: Radius in CSS pixels. Default 4. |
| `length` | `number` | `'ray'`: In meters, for rows without a value in `lengthKey`. Default 1000. |
| `lengthKey` | `string` | `'ray'`: Column with the length in meters. |
| `endAltitudeKey` | `string` | `'segment'`: Column with the altitude of the end in meters. |
| `endXKey` | `string` | `'segment'` (required): Column with the longitude of the end. |
| `endYKey` | `string` | `'segment'` (required): Column with the latitude of the end. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyTypedNumericArray` | The x values, one per row. |
| `y` (required) | `Readonly<Record<string, XyTypedNumericArray>>` | The y columns by key, each with one value per row. |
| `ids` (required) | `string[]` | One stable id per row. |
| `series` | `Uint8Array \| Uint16Array \| Uint32Array` | Path of each row from 0. |
| `width` | `Float32Array` | Width of lines, rays and segments per row in CSS pixels. 0 keeps the width of the layer. |
| `rotation` | `Float32Array` | One rotation per row, in radians. Same as `rotationRadians`. |
| `rotationDegrees` | `Float32Array` | One rotation per row, in degrees. |
| `rotationRadians` | `Float32Array` | One rotation per row, in radians. |
| `shape` | `Uint8Array` | One shape number per row, see `FAST_SCATTER_SHAPE_CODES`. |
| `size` | `Float32Array` | One point size per row, in CSS pixels. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `xKey` | `string` | Name of the x column, returned with selections and hovers. |
| `color` | `XyColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `opacity` | `Float32Array` | One opacity per row, from 0 to 1. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `center` (required) | `MapPosition` | Longitude and latitude in the middle of the map. |
| `zoom` (required) | `number` | At 0 the world is 512 CSS pixels wide. Every step doubles it. |
| `bearing` | `number` | Compass direction at the top in degrees. Default 0, north. |
| `pitch` | `number` | Tilt from 0, straight down, to 85 degrees. Default 0. |

### Markers

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Unique id of the marker. |
| `x` (required) | `number` | Longitude, from -180 to 180. |
| `y` (required) | `number` | Latitude, from -90 to 90. |
| `color` | `MapColor` | Color of the marker. |
| `draggable` | `boolean` | Lets users drag the marker, see `markerchange`. |
| `label` | `string` | Text next to the marker. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `centerRow` | `(request: MapAnimationOptions & { sourceIndex: number }) => ResolvedMapViewport \| null` | Moves a row to the middle without changing the scale. Null for a row without a position. |
| `clearHover` | `(reason?: CommandReason) => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearOverlays` | `(kind?: MapOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `clearPointMarkers` | `() => void` | Removes all pinned points. |
| `clearSelection` | `(kind?: XySelectionKind) => MapSelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `emitBrushEvent` | `(event: MapBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. The default bindings call it for gestures mapped to `'event'`. |
| `fitBounds` | `(bounds?: MapBounds \| null, options?: MapFitOptions) => ResolvedMapViewport \| null` | Shows an area, or all rows without one. Null while there is nothing to show. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getDataBounds` | `() => MapBounds \| null` | The area of all visible positions. Null without any. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getLayout` | `() => MapLayoutSnapshot` | Current size and position of the map, in CSS pixels. |
| `getLegend` | `() => MapLegendItem[]` | Label and color of every layer, or of every series in it. |
| `getMarkers` | `() => MapMarker[]` | The markers set with `setMarkers`. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getOverlays` | `() => MapOverlayDescriptor[]` | The overlays set with `setOverlays`. |
| `getRenderSnapshot` | `() => MapRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getStateSnapshot` | `() => MapStateSnapshot` | The current state: viewport, selection, hover and options. |
| `getVisibleBounds` | `() => MapBounds \| null` | The visible area, for example to load only its data. Null while only the sky is visible. |
| `hoverAtPoint` | `(request: { pointerCssX: number; pointerCssY: number; source: Exclude<MapHoverEvent['source'], 'programmatic'> }) => MapHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `moveViewport` | `(move: MapViewportMove) => ResolvedMapViewport \| null` | Changes position, scale, direction and tilt in one step, like two fingers do. |
| `panFromDrag` | `(request: { currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number; startViewport: MapViewport }) => ResolvedMapViewport \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `project` | `(position: MapPosition, altitudeMeters?: number) => { visible: boolean; xCssPx: number; yCssPx: number }` | Place of a position on the screen. `visible` is false behind the globe and the camera. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestSizeAdjust` | `(request: Pick<MapSizeAdjustRequestEvent, 'delta'> & Partial<MapSizeAdjustRequestEvent>) => void` | Emits `sizeadjustrequest`. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. The application keeps the earlier views. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `rotateFromDrag` | `(request: { currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number; startViewport: MapViewport }) => ResolvedMapViewport \| null` | Sideways turns the map around its center, up and down tilts it. |
| `selectLasso` | `(request: MapLassoSelectionRequest) => MapSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. |
| `selectLassoAsync` | `(request: MapLassoSelectionRequest & { signal?: AbortSignal }) => Promise<MapSelectionEvent \| null>` | Selects the same rows as `selectLasso` without blocking the page. Resolves with null and leaves the current selection alone when `signal` aborts, or when the selection changes in another way or the plot is disposed before the rows are known. |
| `selectRectangle` | `(request: MapRectangleSelectionRequest) => MapSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. |
| `selectRectangleAsync` | `(request: MapRectangleSelectionRequest & { signal?: AbortSignal }) => Promise<MapSelectionEvent \| null>` | Like `selectLassoAsync`, for a rectangle. |
| `setCursorState` | `(cursor: MapCursorState, reason?: CommandReason) => void` | Sets the mouse cursor over the chart. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setMarkerPosition` | `(request: { emit?: boolean; id: string; phase?: MapMarkerChangeEvent['phase']; position: MapPosition; previousPosition?: MapPosition; source?: MapMarkerChangeEvent['source'] }) => boolean` | Moves a marker until the application sets its markers again. |
| `setMarkers` | `(markers: MapMarker[]) => void` | Replaces the markers. |
| `setMeasurement` | `(measurement: MapMeasurementEvent \| null, pointer?: { x: number; y: number }) => void` | Shows a distance. `pointer` in CSS pixels tells which copy of the world it is on, when there is more than one. |
| `setOverlays` | `(overlays: MapOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `setViewport` | `(viewport: MapBounds \| MapViewport, reason?: MapViewportChangeReason, phase?: MapViewportChangePhase, options?: MapAnimationOptions) => void` | An animated change ends with one `commit`. |
| `togglePointMarker` | `(request: { sourceIndex: number }) => boolean` | Pins a row, or removes its pin. Returns whether it is pinned now. |
| `unproject` | `(xCssPx: number, yCssPx: number) => MapPosition \| null` | The place below a point of the screen. Null in the sky and next to the globe. |
| `zoomAtPointer` | `(request: { deltaMode: number; deltaY: number; phase?: MapViewportChangePhase; pointerCssX: number; pointerCssY: number }) => ResolvedMapViewport \| null` | Zooms by a wheel step around a point. |
| `zoomToRectangle` | `(request: MapAnimationOptions & { currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number }) => ResolvedMapViewport \| null` | Shows a rectangle of the screen as large as possible. Null when it is too small. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `brushcancel` | `MapBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `MapBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `MapBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `MapBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `XyContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `XyContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `MapCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `hoverchange` | `MapHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `layoutchange` | `MapLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `markerchange` | `MapMarkerChangeEvent` | A marker is being moved or was moved. |
| `measurementchange` | `MapMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `MapMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `MapOverlayChangeEvent` | The overlays changed. |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `MapSelectionEvent` | The selected rows changed. |
| `sizeadjustrequest` | `MapSizeAdjustRequestEvent` | The user asked for larger or smaller points. |
| `viewportchange` | `MapViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportrender` | `MapViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `durationMs` | `number` | Time the lookup took. |
| `filters` | `MapSelectionFilter[]` | The drawn shape as a filter, for repeating the selection elsewhere. |
| `kind` | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `plotId` | `string` | Id of the subplot it happened in. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |
| `selectedCount` | `number` | Number of selected rows. |
| `sourceIndices` | `Uint32Array` | Source rows of the selection. |
| `tool` | `'lasso' \| 'programmatic' \| 'rectangle'` | The tool that made the selection. |
| `viewport` | `ResolvedMapViewport` | The visible range at that moment. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `candidateCount` | `number` | Rows close to the pointer that were compared. |
| `canvasPoint` | `XyCanvasPoint` | Position in the canvas, in CSS pixels. |
| `distancePx` | `number` | Distance from the pointer in CSS pixels. |
| `durationMs` | `number` | Time the lookup took. |
| `layerId` | `string` | Id of the hovered layer. |
| `layerType` | `'line' \| 'point' \| 'ray' \| 'segment'` | Type of the hovered layer. |
| `pinned` | `boolean` | Whether the hover stays when the pointer leaves. |
| `point` | `MapPointRef` | `plotId` is always `map`. |
| `source` | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |
| `sourcePointIndex` | `number` | Position of the row in the columns. |
| `stackCount` | `number` | Points of the layer at the same pixel, including this one. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `[number, number, number, number]` | Transparent by default, so that the basemap or the page shows. |
| `hoverColor` | `[number, number, number, number]` | Color of the hovered item. |
| `layerColors` | `MapColor[]` | Colors of the layers, in order. They repeat when there are more layers. |
| `selectedOverlayColor` | `[number, number, number, number]` | Color of selected rows, as RGBA with channels from 0 to 1. |

### Gestures

Options of `createDefaultMapBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `asyncSelection` | `boolean` | Select without blocking the page, see `selectLassoAsync`. The `selectionchange` event then arrives after the gesture has ended. If the selection is dropped before that, a `brushcancel` event follows. |
| `gestures` | `MapGestureMap` | What each mouse, keyboard and touch gesture does, on top of the preset. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the chart's host. |
| `pageScroll` | `boolean` | Vertical swipes over the map scroll the page. One finger then drags sideways or after a hold. Default false: the map takes every swipe. |
| `preset` | `'charts' \| 'maps'` | Default `charts`. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

### Overlays

Options of `createDefaultMapOverlays`, which draws boxes, distances and pins:

| Name | Type | Meaning |
| --- | --- | --- |
| `defaultStyles` | `boolean` | False leaves all looks to the class names. They start with `map-plot-`. |
| `formatMeasurement` | `(measurement: MapMeasurementEvent) => string` | Text next to a measured distance. By default like `12.4 km · 243°`. |
| `kinds` | `MapOverlayKind[]` | What to draw. Everything by default. The application can draw the rest from `overlaychange`. |

All of its class names start with `map-plot-`.
