import type { MapBasemap, MapBasemapHandlers } from '../core/basemap.js';
import { normalizeBearing, type MapCameraState } from '../core/camera.js';
import type { MapProjection, ResolvedMapViewport } from '../core/types.js';

/** The part of a MapLibre GL JS map that the plot uses. */
export interface MapLibreMap {
  addLayer(layer: object, beforeId?: string): unknown;
  getBearing(): number;
  getCenter(): { readonly lat: number; readonly lng: number };
  getLayer(id: string): unknown;
  getMaxZoom(): number;
  getMinZoom(): number;
  getPitch(): number;
  /** From version 5. Older versions only have the flat map. */
  getProjection?(): { readonly type?: unknown } | null | undefined;
  getZoom(): number;
  jumpTo(options: object): unknown;
  off(type: string, listener: () => void): unknown;
  on(type: string, listener: () => void): unknown;
  removeLayer(id: string): unknown;
  triggerRepaint(): void;
}

/** What MapLibre gives to a custom layer from version 5. */
interface ProjectionData {
  readonly clippingPlane: ArrayLike<number>;
  readonly fallbackMatrix: ArrayLike<number>;
  readonly mainMatrix: ArrayLike<number>;
  readonly projectionTransition: number;
}

let layerCount = 0;

/**
 * Shows a MapLibre GL JS map below the data. The application creates the map
 * with its style and controls, and removes it after the plot. An empty custom
 * layer reads the exact camera of every frame, so data and map move together.
 */
export function createMapLibreBasemap(map: MapLibreMap): MapBasemap {
  const id = `m-charts-camera-${layerCount += 1}`;
  let drawn: { readonly data: ProjectionData; readonly viewport: ResolvedMapViewport } | null = null;

  const readViewport = (): ResolvedMapViewport => {
    const { lat, lng } = map.getCenter();
    return { bearing: normalizeBearing(map.getBearing()), center: { x: lng, y: lat }, pitch: map.getPitch(), zoom: map.getZoom() };
  };
  const layer = {
    id,
    render(_gl: unknown, input: { readonly defaultProjectionData?: ProjectionData } | undefined) {
      const data = input?.defaultProjectionData;
      drawn = data === undefined ? null : { data, viewport: readViewport() };
    },
    renderingMode: '2d',
    type: 'custom',
  };
  /** Another style removes the layer. */
  const addLayer = () => {
    try {
      if (!map.getLayer(id)) map.addLayer(layer);
    } catch {
      // The style is still loading. MapLibre reports `styledata` afterwards.
    }
  };

  return {
    get maxZoom() {
      return map.getMaxZoom();
    },
    get minZoom() {
      return map.getMinZoom();
    },
    attach({ onFrame, onViewChange }: MapBasemapHandlers) {
      const listeners = [
        ['styledata', addLayer], ['render', onFrame], ['move', () => onViewChange('preview')], ['moveend', () => onViewChange('commit')],
      ] as const;
      for (const [type, listener] of listeners) map.on(type, listener);
      addLayer();
      map.triggerRepaint();
      return () => {
        for (const [type, listener] of listeners) map.off(type, listener);
        drawn = null;
        try {
          if (map.getLayer(id)) map.removeLayer(id);
        } catch {
          // The application removed the map already.
        }
      };
    },
    getCamera(): MapCameraState {
      const viewport = readViewport();
      // The matrices of the last frame do not fit a view that the map has yet to draw.
      if (drawn === null || !equalViews(drawn.viewport, viewport)) return { projection: readProjection(map), viewport };
      const { clippingPlane, fallbackMatrix, mainMatrix, projectionTransition: transition } = drawn.data;
      const isGlobe = transition > 0;
      return {
        ...(isGlobe && { globe: { clippingPlane, matrix: mainMatrix, transition } }),
        mercatorMatrix: moveToMainWorld(isGlobe ? fallbackMatrix : mainMatrix, viewport.center.x),
        projection: isGlobe ? 'globe' : 'mercator',
        viewport,
      };
    },
    setView({ bearing, center, pitch, zoom }) {
      map.jumpTo({ bearing, center: [center.x, center.y], pitch, zoom });
    },
  };
}

function readProjection(map: MapLibreMap): MapProjection {
  const type = map.getProjection?.()?.type;
  return type === 'globe' || type === 'vertical-perspective' ? 'globe' : 'mercator';
}

/** While a user drags the map across the antimeridian, MapLibre looks at another copy of the world. */
function moveToMainWorld(matrix: ArrayLike<number>, longitude: number): ArrayLike<number> {
  const worlds = Math.floor((longitude + 180) / 360);
  if (worlds === 0) return matrix;
  const moved = Float64Array.from(matrix);
  for (let row = 0; row < 4; row += 1) moved[12 + row]! += moved[row]! * worlds;
  return moved;
}

function equalViews(left: ResolvedMapViewport, right: ResolvedMapViewport): boolean {
  return left.zoom === right.zoom && left.center.x === right.center.x && left.center.y === right.center.y &&
    left.bearing === right.bearing && left.pitch === right.pitch;
}
