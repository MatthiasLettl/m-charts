import type { MapGesturePreset, MapProjection, MapViewport } from '@matthiaslettl/m-charts';

import { writeUrl } from '../line/lineUrl.ts';
import type { BasemapName } from './basemaps.ts';
import type { MapSource } from './archives.ts';

export const MAP_LAYERS = [
  ['paths', 'Paths'], ['positions', 'Positions'], ['headings', 'Headings'], ['routes', 'Direct routes'],
] as const;
export type MapLayerName = (typeof MAP_LAYERS)[number][0];
/** `raised` is ten times the real height. */
export type MapHeights = 'ground' | 'raised' | 'real';

export interface MapLook {
  readonly basemap: BasemapName;
  readonly gestures: MapGesturePreset;
  readonly heights: MapHeights;
  readonly layers: readonly MapLayerName[];
  readonly opacity: number;
  readonly projection: MapProjection;
  readonly size: number;
  readonly source: MapSource;
  readonly terrain: boolean;
}

export const DEFAULT_LOOK: MapLook = {
  basemap: 'versatiles', gestures: 'charts', heights: 'ground', layers: ['paths'], opacity: 1, projection: 'mercator', size: 1, source: 'online', terrain: false,
};

const pick = <Value extends string>(params: URLSearchParams, key: string, values: readonly Value[]): Value =>
  values.find((value) => value === params.get(key)) ?? values[0]!;
const readNumber = (params: URLSearchParams, key: string, min: number, max: number) => {
  const value = Number.parseFloat(params.get(key) ?? '');
  return value >= min && value <= max ? value : 1;
};

export const readLook = (params: URLSearchParams): MapLook => ({
  basemap: pick(params, 'basemap', ['versatiles', 'satellite', 'openfreemap', 'none']),
  gestures: pick(params, 'gestures', ['charts', 'maps']),
  heights: pick(params, 'heights', ['ground', 'real', 'raised']),
  layers: params.has('layers') ? MAP_LAYERS.map(([name]) => name).filter((name) => params.get('layers')!.split(',').includes(name)) : DEFAULT_LOOK.layers,
  opacity: readNumber(params, 'opacity', 0.05, 1),
  projection: pick(params, 'projection', ['mercator', 'globe']),
  size: readNumber(params, 'size', 0.25, 8),
  source: pick(params, 'source', ['online', 'zurich', 'local']),
  terrain: params.get('terrain') === 'true',
});

export const writeLook = (look: MapLook) => writeUrl((params) => {
  if (look.source === 'local') params.delete('map');
  for (const key of Object.keys(DEFAULT_LOOK) as (keyof MapLook)[]) {
    const value = String(look[key]);
    if (value === String(DEFAULT_LOOK[key])) params.delete(key);
    else params.set(key, value);
  }
});

/** Longitude, latitude, zoom, direction and tilt. */
export function readView(params: URLSearchParams): MapViewport | null {
  const [x, y, zoom, bearing = 0, pitch = 0] = (params.get('map') ?? '').split(',').map((text) => Number.parseFloat(text));
  if (![x, y, zoom, bearing, pitch].every(Number.isFinite) || Math.abs(x!) > 180 || Math.abs(y!) > 90) return null;
  return { bearing, center: { x: x!, y: y! }, pitch, zoom: zoom! };
}

export const writeView = (view: MapViewport | null) => writeUrl((params) => {
  if (view === null) params.delete('map');
  else {
    const { bearing = 0, center, pitch = 0, zoom } = view;
    params.set('map', [center.x.toFixed(5), center.y.toFixed(5), zoom.toFixed(2), bearing.toFixed(0), pitch.toFixed(0)].join(','));
  }
});
