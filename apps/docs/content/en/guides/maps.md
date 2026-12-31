---
title: Maps
description: Show millions of positions and paths, flat or as a globe, over any map or none.
---

`createMapPlot` draws points, paths, rays and segments over longitude and latitude.
It has the data format, gestures, commands and events of the
[scatter plot](/guides/scatter/), and shows them flat or as a globe, turned and
tilted.

::example{name="map"}

The chart draws your data. The map below it comes from a library of your choice, or
stays empty as in this example. Without `viewport` the chart shows all rows.

## Put a map below

`createMapLibreBasemap` connects a map of
[MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/). m-charts does not
depend on it: install `maplibre-gl` in your application, version 5 or later for globes.

```ts put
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
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` and the other scatter columns | As in the [scatter plot](/guides/scatter/#data). |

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

```ts layers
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

```ts view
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

```ts view-2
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
each gesture. [Gestures](/guides/gestures/) explains how.

```ts gestures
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

```ts gestures-2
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

```ts hover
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

```ts pins
plot.update({ markers: [{ id: 'depot', label: 'Depot', x: 8.54, y: 47.37, draggable: true }] });
plot.on('markerchange', ({ marker, phase }) => {
  if (phase === 'commit') save(marker);
});
```

`plot.commands.getLegend()` lists the label and color of every layer, or of
every series in it.

## Filters and linked plots

`createMapClientDataView({ columns })` filters, transforms and styles resident
rows, as described in [Filters, calculated fields and styles](/guides/filter-and-style/). `series` is a
field of its own. The `size` channel sets the radius of points, or the width of
lines on a map without a `point` layer.

```ts filters
const view = createMapClientDataView({ columns });
const plot = await createMapPlot(host, { clientView: { view }, columns, spec });
view.addFilter({ id: 'high', predicate: { field: 'altitude', op: 'gte', value: 1000 } });
```

A rule for the look colors every path by its height:

```ts style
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
[Linked plots](/guides/linked-plots/). `sharedGpu` shares one GPU device between them.

## Live data

`createMapStreamingPlot` shows the first batch at once and appends the rest. It
takes the batches of a [scatter stream](/guides/streaming/) with
the spec of a map:

```ts live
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
[streaming viewport](/guides/streaming/#follow-new-rows).

## Use another map library

A basemap is a small object. The plot sends every view to it, and draws with the
view that the map really shows:

```ts use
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
