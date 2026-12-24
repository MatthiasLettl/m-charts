# Maps

`createMapPlot` draws points, paths, rays and segments over longitude and
latitude, on WebGPU or WebGL2. It has the data format, gestures, commands and
events of the [scatter plot](SCATTER.md), and shows them flat or as a globe,
turned and tilted.

The plot draws your data. The map below it comes from a library of your choice,
or stays empty.

- [Draw positions](#draw-positions)
- [Put a map below](#put-a-map-below)
- [Data](#data)
- [Layers](#layers)
- [View](#view)
- [Globe, tilt, altitude and terrain](#globe-tilt-altitude-and-terrain)
- [Many rows](#many-rows)
- [Gestures](#gestures)
- [Hover, selection and measuring](#hover-selection-and-measuring)
- [Pins, legend and overlays](#pins-legend-and-overlays)
- [Filters and linked plots](#filters-and-linked-plots)
- [Live data](#live-data)
- [Use another map library](#use-another-map-library)
- [Options](#options)
- [Fixed renderers and source copies](#fixed-renderers-and-source-copies)

## Draw positions

```ts
import { createDefaultMapBindings, createDefaultMapOverlays, createMapPlot } from '@matthiaslettl/m-charts';

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = {
  ids: ['A', 'B', 'C', 'D'],
  x: new Float64Array([8.54, 8.31, 7.44, 6.14]), // longitude
  y: { latitude: new Float64Array([47.38, 47.05, 46.95, 46.2]) },
};
const plot = await createMapPlot(host, {
  columns,
  spec: { layers: [{ type: 'line', yKey: 'latitude' }, { type: 'point', yKey: 'latitude' }] },
});
plot.use(createDefaultMapBindings());
plot.use(createDefaultMapOverlays()); // drag boxes, distances and pins
```

Without `viewport` the plot shows all rows. Startup, fallback and `renderer`
work as in [Choosing a renderer](PLOTS.md).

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

## Data

| Column | Meaning |
| --- | --- |
| `ids` | One ID per row. |
| `x` | Longitude in degrees. |
| `y` | Latitude in degrees, and every other number that a layer reads, one array per key. |
| `series` | Optional codes from 0 to 65,535. Rows with the same code form one path. |
| `color` with `colorFormat`, `opacity`, `size`, `shape`, `rotation`, `width` | Optional looks of single rows. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` and the other scatter columns | As in the [scatter plot](SCATTER.md#data-contract). |

Use `Float64Array` for positions if meters matter: a `Float32Array` is off by up to
1 m near the 180th meridian. The plot keeps positions exact to a centimeter,
except in the last 200 m before the edge of the flat map.

A row without a finite longitude or latitude is not drawn and interrupts its path.
The flat map ends at 85.05° north and south, so rows closer to the poles are drawn there.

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
const spec = {
  layers: [
    { type: 'line', yKey: 'latitude', width: 1.5, opacity: 0.6 },
    { type: 'ray', yKey: 'latitude', angleKey: 'heading', length: 500, dash: 'dashed' },
    { type: 'point', yKey: 'latitude', size: 3, rowStyles: false, color: [220, 38, 38, 255] },
  ],
  series: [{ label: 'Truck 1' }, { label: 'Truck 2', dash: 'dotted' }],
};
```

Angles are degrees clockwise from north. Each layer can set `color`, `opacity`,
`label`, `visible` and an `id`, which it needs if two layers have the same type.
`xKey` takes the longitude from a column in `y` instead of `x`.

| Look | Layer | Series (`spec.series`) | Row (`columns`) | For all |
| --- | --- | --- | --- | --- |
| Color | `color` from 0 to 255 | `color` | `color` | `theme.layerColors` |
| Opacity | `opacity` | `opacity` | `opacity` | `opacityScale` |
| Radius in CSS pixels | `size`, 4 by default | | `size` | `sizeScale` |
| Width in CSS pixels | `width`, 2 by default | `width` | `width` | `sizeScale` |
| Line type | `dash` | `dash` | | |
| Shape | `shape` | | `shape` | |

A row wins over its series, and a series over the layer. `rowStyles: false`
ignores the rows. The default colors are chosen for light maps. Pass
`theme: { layerColors: DEFAULT_MAP_COLORS_DARK }` on dark ones.

Paths and segments are straight on the flat map. They take the shorter way
around the world, also across the 180th meridian. For a great circle add rows
in between, for example with `moveMapPosition`.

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

- **Points.** Up to 3 million points per layer are drawn one by one. Above that,
  the plot draws an even sample of the area in view, and zooming in shows every
  row again. Hover and selection always use all rows.
- **Paths.** Rows that are less than a pixel away from the one before are left
  out, since nobody could see them. The plot prepares these levels while it is idle.
  Until one is ready you see a coarser one for a moment. Above about 1 million
  visible rows, corners of a few pixels are left out as well, and above 4 million
  or when many paths are very short, you see an even sample of the ways between rows.
- **Directions and direct routes.** Up to 500,000 per layer are drawn one by one,
  and fewer when they are long curves or cross a globe. Above that, the plot draws
  an even sample as for points. Hover and selection use all rows here too.
- **While the view moves,** it draws fewer points if the computer needs that.

[docs/benchmarks.md](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#maps)
has measurements up to 25 million rows.

## Gestures

There are two sets of gestures. Both have the same actions, and you can change
each gesture. [GESTURES.md](GESTURES.md) explains how.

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
rows, as described in [Client Data Views](CLIENT_DATA_VIEW.md). `series` is a
field of its own. The `size` channel sets the radius of points, or the width of
lines on a map without a `point` layer.

```ts
const view = createMapClientDataView({ columns });
const plot = await createMapPlot(host, { clientView: { view }, columns, spec });
view.addFilter({ id: 'high', predicate: { field: 'altitude', op: 'gte', value: 1000 } });
```

A filtered row interrupts its path. `connectGaps: true` on the layer draws the
path across. The arrays of the view must not change while it is attached.

With a view, `createPlotLink` connects the map to the other charts of the same
rows: select an area on the map, and a histogram shows only its rows. See
[LINKED_PLOTS.md](LINKED_PLOTS.md). `sharedGpu` shares one GPU device between them.

## Live data

`createMapStreamingPlot` shows the first batch at once and appends the rest. It
takes the batches of a [scatter stream](SCATTER_WEBGPU.md#streaming-sources) with
the spec of a map:

```ts
import { createDefaultMapBindings, createMapStreamingPlot } from '@matthiaslettl/m-charts';

const plot = await createMapStreamingPlot(host, {
  dataSource: { batches, expectedCount, spec }, // batches yield { columns }
});
plot.use(createDefaultMapBindings());
await plot.streaming.done;
```

Batches leave hidden rows out, since a stream does not take an `activeMask`.
Without a `viewport` and a `basemap` the view grows with the rows. Otherwise it
stays, and `viewportPolicy: 'expand'` lets it follow, see
[streaming viewport](https://github.com/MatthiasLettl/m-charts/blob/main/docs/streaming-viewport.md).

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

## Options

`createMapPlot` needs `columns` and `spec`. The options below can also change
with `plot.update`:

| Option | Default | Effect |
| --- | --- | --- |
| `viewport` | all rows, or the view of the basemap | A view or bounds. |
| `minZoom`, `maxZoom` | `0`, `22`, or those of the basemap | Limits of the zoom. A small chart shows the whole world below 0. |
| `projection` | `'mercator'` | `'globe'`. Without a basemap. |
| `sizeScale` | `1` | Multiplies the size of points and the width of lines. |
| `opacityScale` | `1` | Multiplies all opacities. |
| `markers` | none | Pins. |
| `mode` | `'select'` | `'lasso'` lets every selection gesture draw a free shape. |
| `theme` | light | `layerColors` from 0 to 255, `backgroundColor` (transparent), `selectedOverlayColor` and `hoverColor` from 0 to 1. |
| `selectedSourceIndices`, `hoverSourceIndex` | none | As in the scatter plot. |

`basemap`, `clientView`, `sharedGpu`, `renderer` and `signal` are fixed at creation.

There are no heat maps, clusters or filled areas yet.

## Fixed renderers and source copies

`@matthiaslettl/m-charts/m-map` has the synchronous WebGL2 factory and
`@matthiaslettl/m-charts/m-map-webgpu` the WebGPU one, both named
`createMapPlot`. WebGPU plots also have `interactive`, `ready`,
`waitForGpuIdle()` and `getWebgpuDiagnostics()`. From the package root they are
`MMap.createMapPlot` and `MMapWebgpu.createMapPlot`.

To copy the source, take `plot-engine`, `client-data-view`, `xy-plot`,
`m-map/core` and `m-map/engine`, and `m-map/adapters` for MapLibre. Add
`plot-engine-webgpu`, `m-map-webgpu/core` and `m-map-webgpu/engine` for WebGPU,
and `m-map-webgpu/adapters` for streams.
