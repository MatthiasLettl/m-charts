/** Shared by the build and the download links. No request until a map is chosen. */
export const ZURICH_BOUNDS: [number, number, number, number] = [8.44, 47.28, 8.655, 47.486];
export const ZURICH_MIN_ZOOM = 11;
export const ZURICH = {
  map: { bytes: 3_051_991, maxZoom: 13, path: '/data/zurich-map.pmtiles' },
  aerial: { bytes: 2_926_442, maxZoom: 13, path: '/data/zurich-aerial.pmtiles' },
  terrain: { bytes: 1_366_487, maxZoom: 12, path: '/data/zurich-terrain.pmtiles' },
} as const;
export type ArchiveKind = keyof typeof ZURICH;
