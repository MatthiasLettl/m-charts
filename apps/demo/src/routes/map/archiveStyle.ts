import { addProtocol, MercatorCoordinate, type Map as MapLibreMap, type StyleSpecification } from 'maplibre-gl';
import { PMTiles, Protocol, SharedPromiseCache } from 'pmtiles';
import type { MapTexts } from '../../intl/texts/map.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { WORLD_URLS, type Archive } from './archives.ts';
import { ZURICH } from './zurich.ts';
import { addTerrain } from './basemaps.ts';

// AttributionControl renders HTML. Only trusted, fixed credits may be links.
const sourceLink = (name: string, href = '/zurich-sources.txt') => `<a href="${href}" target="_blank" rel="noreferrer">${name}</a>`;
const osm = sourceLink('© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright');
const mapterhorn = 'https://mapterhorn.com/attribution/';
const world = '/world-sources.txt';

function address(archive: Archive) {
  const url = archive.custom?.url;
  return url && url.origin + url.pathname;
}

function attribution(archive: Archive, t: MapTexts, imageryCreditsSwisstopo: boolean) {
  switch (address(archive)) {
    case WORLD_URLS.map: return `${sourceLink('Protomaps · Jason Tally', world)} · ${osm}`;
    case WORLD_URLS.aerial:
      return `${sourceLink('Mapterhorn Imagery', mapterhorn)} · ${sourceLink('Copernicus · ©swisstopo · NASA', world)}`;
    case WORLD_URLS.terrain: {
      const credit = imageryCreditsSwisstopo ? 'COP-DEM' : '©swisstopo · COP-DEM';
      return `${sourceLink('Mapterhorn Terrain', mapterhorn)} · ${sourceLink(credit, world)}`;
    }
  }
  switch (archive.sample) {
    case 'map': return `${sourceLink('Protomaps')} ${osm}`;
    case 'aerial': return sourceLink('VersaTiles · ©swisstopo · Planet');
    case 'terrain': return sourceLink(imageryCreditsSwisstopo
      ? 'Mapterhorn · Kanton Zürich · COP-DEM'
      : 'Mapterhorn · ©swisstopo · Kt. Zürich · COP-DEM');
  }
  const credit = archive.custom?.credit;
  if (!credit || credit.length > 70) return archive.custom?.url ? t('Remote archive') : t('Local file');
  return credit.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** A quiet background for flights, using the Protomaps schema. No sprite
 * or glyph URL. MapLibre draws the labels with the demo's own font.
 * https://docs.protomaps.com/basemaps/layers
 * https://maplibre.org/maplibre-style-spec/root/#glyphs
 */
function streets(dark: boolean): StyleSpecification['layers'] {
  const ink = dark ? '#e2e8ef' : '#303945';
  const halo = dark ? '#192330' : '#fafaf9';
  const water = dark ? '#0e3550' : '#9dcbdf';
  const road = dark ? '#555f6a' : '#ffffff';
  const label = { 'text-color': ink, 'text-halo-color': halo, 'text-halo-width': 1.5 };
  return [
    { id: 'land', type: 'background', paint: { 'background-color': dark ? '#202731' : '#eeede7' } },
    {
      id: 'landuse', type: 'fill', source: 'base', 'source-layer': 'landuse',
      paint: { 'fill-color': ['match', ['get', 'kind'],
        ['wood', 'forest', 'nature_reserve'], dark ? '#203932' : '#c9dcc9',
        ['park', 'meadow', 'grass', 'grassland', 'garden', 'pitch', 'recreation_ground', 'golf_course', 'allotments'], dark ? '#253a36' : '#dce7d2',
        ['industrial', 'commercial', 'aerodrome', 'airfield', 'railway'], dark ? '#313744' : '#dfdfe0',
        'transparent'] },
    },
    {
      id: 'water', type: 'fill', source: 'base', 'source-layer': 'water',
      filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': water },
    },
    {
      id: 'rivers', type: 'line', source: 'base', 'source-layer': 'water',
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': water, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 15, 2.4] },
    },
    {
      id: 'buildings', type: 'fill', source: 'base', 'source-layer': 'buildings', minzoom: 12,
      paint: { 'fill-color': dark ? '#3d444e' : '#d6d3ce' },
    },
    {
      id: 'streets', type: 'line', source: 'base', 'source-layer': 'roads',
      filter: ['!', ['in', ['get', 'kind'], ['literal', ['path', 'ferry', 'aerialway']]]],
      paint: {
        'line-color': ['match', ['get', 'kind'],
          'rail', dark ? '#636976' : '#c4bfc0', 'aeroway', dark ? '#83909b' : '#acb1b8',
          'highway', dark ? '#b29368' : '#e5b678', 'major_road', dark ? '#87929d' : '#fffdf5', road],
        'line-width': ['interpolate', ['exponential', 1.5], ['zoom'],
          11, ['match', ['get', 'kind'], 'highway', 2, 'major_road', 1.4, 'aeroway', 2.5, 0.6],
          15, ['match', ['get', 'kind'], 'highway', 9, 'major_road', 6, 'aeroway', 14, 'rail', 1, 3]],
      },
    },
    {
      id: 'street-names', type: 'symbol', source: 'base', 'source-layer': 'roads', minzoom: 13,
      filter: ['all', ['has', 'name'], ['in', ['get', 'kind'], ['literal', ['major_road', 'minor_road']]]],
      layout: { 'symbol-placement': 'line', 'text-font': ['Geist Variable', 'sans-serif'], 'text-field': ['get', 'name'], 'text-size': 11 },
      paint: label,
    },
    {
      id: 'cities', type: 'symbol', source: 'base', 'source-layer': 'places', filter: ['==', ['get', 'kind'], 'locality'],
      layout: {
        'text-font': ['Geist Variable', 'sans-serif'], 'text-field': ['get', 'name'],
        'text-size': ['match', ['get', 'kind_detail'], 'city', 18, 'town', 14, 12],
        'text-padding': 8, 'symbol-sort-key': ['get', 'sort_key'],
      },
      paint: label,
    },
    {
      id: 'airport', type: 'symbol', source: 'base', 'source-layer': 'pois', filter: ['==', ['get', 'kind'], 'aerodrome'],
      layout: { 'text-font': ['Geist Variable', 'sans-serif'], 'text-field': ['coalesce', ['get', 'iata'], ['get', 'name']], 'text-size': 14 },
      paint: label,
    },
  ];
}

/** Max bounds assume a level, north-up map. Check the actual footprint after
 * rotation and tilt. Work in the same units along both axes, including at high latitudes.
 * https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#settransformcameraupdate
 * https://maplibre.org/maplibre-gl-js/docs/API/classes/MercatorCoordinate/ */
function keepCornersInside(map: MapLibreMap) {
  const region = map.getMaxBounds();
  if (!region || region.getEast() - region.getWest() >= 180) return;
  const project = MercatorCoordinate.fromLngLat;
  const start = project(region.getNorthWest());
  const end = project(region.getSouthEast());
  map.setTransformCameraUpdate(({ bearing, center, pitch, zoom }) => {
    if (!bearing && !pitch) return {};
    const view = map.getBounds();
    if (region.contains(view.getSouthWest()) && region.contains(view.getNorthEast())) return {};
    const near = project(view.getNorthWest());
    const far = project(view.getSouthEast());
    const next = project(center);
    // At low zoom, the centre may already be fixed at the middle of the region.
    // Make room for the longer side, then pan only as far as necessary.
    const scale = Math.max(1,
      2 * Math.max(next.x - near.x, far.x - next.x) / (end.x - start.x),
      2 * Math.max(next.y - near.y, far.y - next.y) / (end.y - start.y));
    for (const axis of ['x', 'y'] as const) {
      const min = start[axis] + (next[axis] - near[axis]) / scale;
      const max = end[axis] - (far[axis] - next[axis]) / scale;
      next[axis] = Math.min(max, Math.max(min, next[axis]));
    }
    return { center: next.toLngLat(), zoom: zoom + Math.log2(scale) };
  });
}

// MapLibre registers protocols for the whole application. A tile request can
// still arrive between two styles. Never let it fall back to fetching a file key.
// https://docs.protomaps.com/pmtiles/maplibre
let active: Protocol | undefined;
addProtocol('pmtiles', (request, controller) => {
  const key = request.url.slice('pmtiles://'.length).replace(/\/\d+\/\d+\/\d+$/u, '');
  if (!active?.get(key)) throw new DOMException('Inactive archive', 'AbortError');
  return active.tile(request, controller);
});

/** Concurrent tiles share one directory read. A rejected promise also stays
 * in this cache, so an explicit retry needs a fresh one for each remote source. */
export function resetRemoteIndexes(...archives: (Archive | undefined)[]) {
  for (const archive of archives) {
    if (archive?.custom?.url) archive.custom.pmtiles.cache = new SharedPromiseCache();
  }
}

/** Discard the active style's file references on switch or unmount. */
export function showArchive(map: MapLibreMap, base: Archive, terrain: Archive | undefined, mode: ThemeMode, t: MapTexts, diff: boolean) {
  const protocol = new Protocol();
  const imageryCreditsSwisstopo = base.sample === 'aerial' || address(base) === WORLD_URLS.aerial;
  const source = (archive: Archive) => {
    const data = archive.custom ? archive.custom.pmtiles : new PMTiles(new URL(ZURICH[archive.sample].path, window.location.origin).href);
    protocol.add(data);
    return { attribution: attribution(archive, t, imageryCreditsSwisstopo), url: `pmtiles://${data.source.getKey()}` };
  };
  const style: StyleSpecification = {
    version: 8, projection: { type: 'mercator' },
    sources: base.vector
      ? { base: { type: 'vector', ...source(base) } }
      : { pictures: { type: 'raster', ...source(base), tileSize: base.tileSize } },
    layers: base.vector ? streets(mode === 'dark') : [{ id: 'pictures', source: 'pictures', type: 'raster' }],
  };
  const next = terrain ? addTerrain(style, mode, {
    // MapLibre doubles this visual size for terrain. Use 512 px DEMs at 2×
    // so the lowest zoom still has heights in the overview.
    // https://github.com/maplibre/maplibre-gl-js/blob/v6.23.1/src/tile/terrain_tile_manager.ts
    type: 'raster-dem', ...source(terrain), tileSize: 256, encoding: 'terrarium',
  }) : style;
  active = protocol;
  const release = () => {
    map.setTransformCameraUpdate(null);
    if (active === protocol) active = undefined;
  };
  try {
    keepCornersInside(map);
    map.setStyle(next, { diff });
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
