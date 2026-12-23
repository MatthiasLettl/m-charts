# Map Source-Copy Example

Copy `plot-engine`, `client-data-view`, `xy-plot`, `m-map/core`, `m-map/engine`
and `m-map/adapters` from `packages/m-charts/src` to `src/vendor/m-charts`, with
their relative layout. Rewrite the import prefix to match your host file. The map
below the data needs `maplibre-gl` in your application. Without it, leave out
`basemap` and the adapters.

```ts
import { Map } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createMapLibreBasemap } from './vendor/m-charts/m-map/adapters/index.js';
import { stepMapSizeScale, type MapColumns, type MapPlotSpec } from './vendor/m-charts/m-map/core/index.js';
import {
  createDefaultMapBindings,
  createDefaultMapOverlays,
  createMapPlot,
} from './vendor/m-charts/m-map/engine/index.js';

export function mountMapExample(host: HTMLDivElement): () => void {
  const columns: MapColumns = {
    ids: ['row-1', 'row-2', 'row-3', 'row-4'],
    series: new Uint8Array([0, 0, 1, 1]), // two paths
    x: new Float64Array([8.54, 8.31, 7.44, 6.14]),
    y: { latitude: new Float64Array([47.38, 47.05, 46.95, 46.2]) },
  };
  const spec: MapPlotSpec = {
    layers: [{ type: 'line', yKey: 'latitude' }, { type: 'point', yKey: 'latitude' }],
    series: [{ label: 'Truck 1' }, { label: 'Truck 2', dash: 'dashed' }],
  };
  const map = new Map({
    center: [7.5, 46.9],
    container: host,
    interactive: false,
    style: 'https://tiles.versatiles.org/assets/styles/gray/style.json',
    zoom: 7,
  });

  const plot = createMapPlot(host, { basemap: createMapLibreBasemap(map), columns, spec });
  plot.use(createDefaultMapBindings());
  plot.use(createDefaultMapOverlays());
  plot.on('selectionchange', ({ sourceIndices }) => console.log(sourceIndices));
  plot.on('sizeadjustrequest', ({ delta, sizeScale }) => {
    plot.update({ sizeScale: stepMapSizeScale(sizeScale, delta) });
  });

  return () => {
    plot.dispose();
    map.remove();
  };
}
```

For WebGPU also copy `plot-engine-webgpu`, `m-map-webgpu/core` and
`m-map-webgpu/engine`, import `createMapPlot` from `m-map-webgpu/engine/index.js`,
and await `plot.ready`. The options, bindings and events stay the same. See
[MAP.md](../../packages/m-charts/MAP.md) for the API.
