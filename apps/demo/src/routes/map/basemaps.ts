import type { Map as MapLibreMap, RasterDEMSourceSpecification, RasterSourceSpecification, StyleSpecification } from 'maplibre-gl';
import type { MapProjection, MapViewport } from '@matthiaslettl/m-charts';

import type { ThemeMode } from '../../state/themeMode.ts';

export type BasemapName = 'none' | 'openfreemap' | 'satellite' | 'versatiles';

const GRAY_DARK = 'https://tiles.versatiles.org/assets/styles/gray-dark/style.json';
/** Free tiles that need no key. The styles name their sources on the map. */
const STYLES: Readonly<Record<Exclude<BasemapName, 'none'>, Readonly<Record<ThemeMode, string>>>> = {
  openfreemap: { dark: 'https://tiles.openfreemap.org/styles/dark', light: 'https://tiles.openfreemap.org/styles/positron' },
  // Bright names over the pictures.
  satellite: { dark: GRAY_DARK, light: GRAY_DARK },
  versatiles: { dark: GRAY_DARK, light: 'https://tiles.versatiles.org/assets/styles/gray/style.json' },
};

/** Satellite pictures of the world, and sharper ones from planes in much of Europe. All of them are open data. */
const PICTURES: RasterSourceSpecification = {
  attribution: '<a href="https://versatiles.org/sources/" target="_blank" rel="noreferrer">Copernicus Sentinel-2 and other open pictures from VersaTiles</a>',
  maxzoom: 19, tiles: ['https://tiles.versatiles.org/tiles/satellite-raster/{z}/{x}/{y}'], tileSize: 512, type: 'raster',
};

/** Heights of the ground for shaded relief and mountains in 3D. */
const HEIGHTS: RasterDEMSourceSpecification = {
  attribution: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noreferrer">© Mapterhorn</a>',
  encoding: 'terrarium', maxzoom: 12, tiles: ['https://tiles.versatiles.org/tiles/elevation-raster/{z}/{x}/{y}'], tileSize: 512, type: 'raster-dem',
};

export interface BasemapLook {
  readonly name: BasemapName;
  readonly projection: MapProjection;
  readonly terrain: boolean;
  readonly themeMode: ThemeMode;
}

const VERSATILES = '<a href="https://versatiles.org" target="_blank" rel="noreferrer">VersaTiles</a>';

const shownStyles = new WeakMap<MapLibreMap, string>();
/** The projection that a style gets once it has loaded. */
const projections = new WeakMap<MapLibreMap, MapProjection>();

/** The style of the names with pictures instead of drawn land. */
function addPictures(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    layers: [{ id: 'pictures', source: 'pictures', type: 'raster' }, ...style.layers.filter(({ id }) => /^label-(boundary|place-(capital|city|statecapital|town))/.test(id))],
    sky: { 'fog-color': '#c3d3e2', 'horizon-color': '#dbe6f0', 'sky-color': '#5b8fc7' },
    sources: { ...style.sources, pictures: PICTURES },
  };
}

/** Names the provider next to its sources. */
function addCredit(style: StyleSpecification): StyleSpecification {
  const sources = Object.entries(style.sources).map(([name, source]) => [
    name, 'attribution' in source ? { ...source, attribution: `${VERSATILES} ${source.attribution}` } : source,
  ]);
  return { ...style, sources: Object.fromEntries(sources) as StyleSpecification['sources'] };
}

export function addTerrain(style: StyleSpecification, themeMode: ThemeMode, heights = HEIGHTS): StyleSpecification {
  const sources: StyleSpecification['sources'] = { ...style.sources, ground: heights };
  const terrain = { exaggeration: 1, source: 'ground' };
  // Pictures already show light and shadow.
  if (sources.pictures !== undefined) return { ...style, sources, terrain };
  // Keep the lake, streets and labels above the terrain. Heights in metres.
  // https://maplibre.org/maplibre-style-spec/layers/#color-relief
  const foreground = style.layers.findIndex(({ id, type }) => id === 'water' || type === 'line' || type === 'symbol');
  const at = foreground < 0 ? style.layers.length : foreground;
  return {
    ...style,
    layers: [...style.layers.slice(0, at), {
      id: 'elevation-colors', type: 'color-relief', source: 'relief',
      paint: {
        'color-relief-color': ['interpolate', ['linear'], ['elevation'],
          0, 'transparent', 20, '#73b596', 400, '#99c682', 650, '#ebd494',
          1100, '#d7a671', 2000, '#a68572', 3000, '#d3cdca', 4000, '#ffffff'],
        'color-relief-opacity': themeMode === 'dark' ? 0.26 : 0.62,
      },
    }, {
      id: 'relief',
      paint: {
        'hillshade-exaggeration': 0.35,
        'hillshade-highlight-color': themeMode === 'dark' ? '#52525b' : '#ffffff',
        'hillshade-shadow-color': themeMode === 'dark' ? '#000000' : '#52525b',
      },
      source: 'relief', type: 'hillshade',
    }, ...style.layers.slice(at)],
    sky: themeMode === 'dark'
      ? { 'fog-color': '#18181b', 'horizon-color': '#27272a', 'sky-color': '#09090b' }
      : { 'fog-color': '#f4f4f5', 'horizon-color': '#ffffff', 'sky-color': '#cbdcf0' },
    // The 3D surface needs its own source. The two relief layers can share.
    sources: { ...sources, relief: heights },
    terrain,
  };
}

/** Another provider, theme or projection on the same map. */
export function showStyle(map: MapLibreMap, { name, projection, terrain, themeMode }: BasemapLook): void {
  if (name === 'none') {
    // Drop the previous provider before moving the camera to a local file.
    shownStyles.delete(map);
    map.setStyle({ version: 8, sources: {}, layers: [] }, { diff: false });
    return;
  }
  projections.set(map, projection);
  const url = STYLES[name][themeMode];
  const key = `${name} ${url} ${terrain}`;
  if (shownStyles.get(map) !== key) {
    shownStyles.set(map, key);
    map.setStyle(url, {
      diff: false,
      transformStyle: (_previous, next) => {
        // Some styles bring their own projection.
        let style: StyleSpecification = { ...next, projection: { type: projections.get(map)! } };
        if (name !== 'openfreemap') style = addCredit(style);
        if (name === 'satellite') style = addPictures(style);
        return terrain ? addTerrain(style, themeMode) : style;
      },
    });
  } else if (map.getStyle() !== undefined) map.setProjection({ type: projection });
}

const loadMapLibre = () => Promise.all([
  import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl-worker.mjs?raw'), import('maplibre-gl/dist/maplibre-gl.css'),
]);

/** Loads MapLibre while a page still waits for its rows. */
export function prepareBasemapMap() {
  // The page tells about it when it creates the map.
  loadMapLibre().catch(() => undefined);
}

/** MapLibre loads only with the first map that shows. The plot has its own gestures, so the map brings none. */
export async function createBasemapMap(
  container: HTMLElement, look: BasemapLook, { bearing = 0, center, pitch = 0, zoom }: MapViewport, signal: AbortSignal,
): Promise<MapLibreMap> {
  const [{ AttributionControl, Map, getWorkerUrl, setWorkerUrl }, { default: workerSource }] = await loadMapLibre();
  // Removing a map would take the styles of the next one in the same element with it.
  signal.throwIfAborted();
  // Load MapLibre's self-contained worker as a script with the map code. A
  // failed worker request leaves vector maps blank while raster tiles still load.
  // https://github.com/maplibre/maplibre-gl-js/issues/8018
  // The shared pool can restart its workers for the life of the page.
  if (!getWorkerUrl()) setWorkerUrl(URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' })));
  const map = new Map({
    attributionControl: false, bearing, center: [center.x, center.y], container, interactive: false, maxPitch: 85, pitch, zoom,
  });
  map.addControl(new AttributionControl({ compact: false }));
  showStyle(map, look);
  return map;
}
