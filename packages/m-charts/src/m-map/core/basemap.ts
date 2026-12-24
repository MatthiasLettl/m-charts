import type { MapCameraState } from './camera.js';
import type { ResolvedMapViewport } from './types.js';

export interface MapBasemapHandlers {
  /** Call it right after the basemap drew a frame, so that the data moves in the same one. */
  onFrame(): void;
  /** Call it when the basemap moved on its own, for example with its own gestures or commands. */
  onViewChange(phase: 'commit' | 'preview'): void;
}

/**
 * A map below the data. The plot sends every view to it and draws with the camera
 * that the basemap really shows. The application creates and removes the basemap.
 */
export interface MapBasemap {
  readonly maxZoom?: number;
  readonly minZoom?: number;
  /** Starts to report frames and views. The result stops it. */
  attach(handlers: MapBasemapHandlers): () => void;
  /** The view that the basemap shows now. */
  getCamera(): MapCameraState;
  /** Shows a view without an animation. The basemap can limit it. */
  setView(viewport: ResolvedMapViewport): void;
}

/** @internal Whether a new frame shows the data at the same place. */
export function equalMapCameras(left: MapCameraState | null, right: MapCameraState): boolean {
  if (left === null || left.projection !== right.projection) return false;
  const [a, b] = [left.viewport, right.viewport];
  return a.zoom === b.zoom && a.center.x === b.center.x && a.center.y === b.center.y &&
    a.bearing === b.bearing && a.pitch === b.pitch &&
    equalNumbers(left.mercatorMatrix, right.mercatorMatrix) &&
    left.globe?.transition === right.globe?.transition &&
    equalNumbers(left.globe?.matrix, right.globe?.matrix) &&
    equalNumbers(left.globe?.clippingPlane, right.globe?.clippingPlane);
}

function equalNumbers(left: ArrayLike<number> | undefined, right: ArrayLike<number> | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}
