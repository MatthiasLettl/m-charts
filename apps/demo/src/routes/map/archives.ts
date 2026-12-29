import type { PMTiles } from 'pmtiles';
import type { MapViewport } from '@matthiaslettl/m-charts';

import { ZURICH, ZURICH_BOUNDS, ZURICH_MIN_ZOOM, type ArchiveKind } from './zurich.ts';

export type MapSource = 'online' | 'zurich' | 'local';
export type Bounds = [west: number, south: number, east: number, north: number];

// Suggested addresses only. The visitor still has to open each one.
// https://tiles.jasontally.com/en/
// https://mapterhorn.com/data-access/
export const WORLD_URLS = {
  map: 'https://tiles.jasontally.com/basemap.pmtiles',
  aerial: 'https://download.mapterhorn.com/imagery/planet.pmtiles',
  terrain: 'https://download.mapterhorn.com/planet.pmtiles',
} as const;

export interface Coverage {
  readonly bounds: Bounds;
  readonly minZoom: number;
  readonly maxZoom: number;
}

export type Archive = Coverage & { readonly tileSize: number; readonly vector: boolean } & (
  | { readonly sample: ArchiveKind; readonly custom?: undefined }
  | { readonly sample?: ArchiveKind; readonly custom: { readonly name: string; readonly url?: URL; readonly pmtiles: PMTiles; readonly credit: string } }
);

export type Archives = Partial<Record<ArchiveKind, Archive>>;

export class ArchiveError extends Error {
  readonly reason: 'range' | 'network' | 'unavailable' | 'changed' | 'document';
  constructor(reason: ArchiveError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

const sample = (kind: ArchiveKind): Archive => ({
  bounds: ZURICH_BOUNDS, minZoom: ZURICH_MIN_ZOOM, maxZoom: ZURICH[kind].maxZoom,
  sample: kind, tileSize: 512, vector: kind === 'map',
});
export const EXAMPLES = { map: sample('map'), aerial: sample('aerial'), terrain: sample('terrain') };

export function intersect([w, s, e, n]: Bounds, other: Bounds): Bounds | null {
  const box: Bounds = [Math.max(w, other[0]), Math.max(s, other[1]), Math.min(e, other[2]), Math.min(n, other[3])];
  return box[0] < box[2] && box[1] < box[3] ? box : null;
}

/** Start inside the coverage, even when the map is much wider than the extract. */
export function archiveView(host: HTMLElement, archive: Coverage): MapViewport {
  const [west, south, east, north] = archive.bounds;
  const { width, height } = host.getBoundingClientRect();
  const latitude = (north + south) / 2;
  const horizontal = width * 360 / (east - west);
  const vertical = height * 360 * Math.cos(latitude * Math.PI / 180) / (north - south);
  const zoom = Math.max(archive.minZoom, Math.log2(Math.max(horizontal, vertical) / 512));
  return { center: { x: (west + east) / 2, y: latitude }, zoom };
}

/** Look along the incoming flights, with the runway in the foreground. */
export function zurichApproach(host: HTMLElement): MapViewport {
  const { width, height } = host.getBoundingClientRect();
  const scale = Math.max(width / 1050, height / 800);
  return { bearing: 177, center: { x: 8.565, y: 47.444 }, pitch: 51, zoom: 12.85 + Math.log2(scale) };
}
