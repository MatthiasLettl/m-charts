/** Shared by the build and the download links. No request until a map is chosen. */
export const ZURICH_BOUNDS: [number, number, number, number] = [8.44, 47.28, 8.655, 47.486];
export const ZURICH_MIN_ZOOM = 11;
export const ZURICH = {
  map: { bytes: 3_045_357, maxZoom: 13, path: '/data/zurich-map.pmtiles' },
  aerial: { bytes: 2_913_102, maxZoom: 13, path: '/data/zurich-aerial.pmtiles' },
  terrain: { bytes: 1_352_945, maxZoom: 12, path: '/data/zurich-terrain.pmtiles' },
} as const;
export type ArchiveKind = keyof typeof ZURICH;
