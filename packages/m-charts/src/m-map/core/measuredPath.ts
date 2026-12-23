import type { MapCamera } from './camera.js';
import { latToRowUnits, lonToUnits, movePosition, WORLD_UNITS } from './mercator.js';
import type { MapMeasurementEvent } from './types.js';

/** The shortest way over the ground is a visible curve above this distance. */
const CURVED_DISTANCE_METERS = 50_000;

/** Which copy of the world shows the end of a distance at a CSS pixel. 0 is the closest one to the center. */
export function findMeasuredCopy(camera: MapCamera, { current }: MapMeasurementEvent, { x, y }: { readonly x: number; readonly y: number }): number {
  const ground = camera.unproject(x, y);
  return ground === null ? 0 : Math.round((ground.x - ((toUnits(current.x) - camera.originX) | 0)) / WORLD_UNITS);
}

/** The way over the ground in CSS pixels, from the reference to the end on a copy of the world. */
export function getMeasuredPath(
  camera: MapCamera, { bearingDegrees, current, distanceMeters, reference }: MapMeasurementEvent, copy: number,
): readonly { readonly visible: boolean; readonly x: number; readonly y: number }[] {
  const steps = distanceMeters > CURVED_DISTANCE_METERS ? 48 : 1;
  // From the end back, so that no step changes to another copy of the world.
  let deltaX = copy * WORLD_UNITS;
  let last = camera.originX;
  return Array.from({ length: steps + 1 }, (_, index) => {
    const { x, y } = index === 0 ? current : index === steps ? reference
      : movePosition(reference, bearingDegrees, distanceMeters * (1 - index / steps));
    const units = toUnits(x);
    deltaX += (units - last) | 0;
    last = units;
    const visible = camera.projectDelta(deltaX, latToRowUnits(y) - camera.originY);
    return { visible, x: camera.x, y: camera.y };
  }).reverse();
}

const toUnits = (longitude: number) => Math.floor(lonToUnits(longitude)) >>> 0;
