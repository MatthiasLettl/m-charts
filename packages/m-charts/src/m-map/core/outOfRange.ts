import { toAltitude, unpackPoles, WORLD_UNITS } from './mercator.js';
import type { MapScene } from './scene.js';
import { hasPosition } from './spatialOrder.js';

/** Rows that lie outside of the view, at the place of the edge that points to them. */
export interface MapOutOfRangeMarker {
  /** Direction from the middle of the view in degrees clockwise from the top of the screen. */
  readonly angleDegrees: number;
  readonly count: number;
  /** The nearest of the rows. */
  readonly sourceIndex: number;
  readonly xCssPx: number;
  readonly yCssPx: number;
}

const CELL_CSS_PX = 28;
const DEGREES = Math.PI / 180;

/** @internal Groups rows of the first layer with a position. `inset` is the distance of a marker from the edge. */
export function findOutOfRangeRows(
  scene: MapScene, rows: ArrayLike<number>, inset: number, getSourceIndex: (row: number) => number,
): MapOutOfRangeMarker[] {
  const { camera } = scene;
  const layers = scene.getLayers();
  const state = layers.find(({ layer }) => layer.type === 'point') ?? layers[0];
  const [halfWidth, halfHeight] = [camera.width / 2 - inset, camera.height / 2 - inset];
  if (state === undefined || halfWidth <= 0 || halfHeight <= 0) return [];
  const { valid, x, y } = state.order.readPositions(rows);
  const { bearing, center } = camera.viewport;
  const turn = bearing * DEGREES;
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  const isGlobe = camera.globeness > 0;
  const centerLatitude = center.y * DEGREES;
  // The horizon can show another copy of the world, but not the closest one.
  const copies = scene.getCopies();
  const isInView = (deltaX: number, deltaY: number, altitude: number) => copies.some((copy) =>
    camera.projectDelta(deltaX + copy * WORLD_UNITS, deltaY, altitude) &&
    camera.x >= 0 && camera.x <= camera.width && camera.y >= 0 && camera.y <= camera.height);
  const cells = new Map<number, { angle: number; count: number; distance: number; row: number; x: number; y: number }>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (!hasPosition(valid, index)) continue;
    if (isInView((x[index]! - camera.originX) | 0, y[index]! - camera.originY, toAltitude(state.altitude, row))) continue;
    // Steps to the east and south. On a globe the shortest way starts in another direction.
    let east = (x[index]! - camera.originX) | 0;
    let south = y[index]! - camera.originY;
    if (isGlobe) {
      const latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * unpackPoles(y[index]!) / WORLD_UNITS)));
      const delta = east / WORLD_UNITS * 2 * Math.PI;
      east = Math.sin(delta) * Math.cos(latitude);
      south = Math.sin(centerLatitude) * Math.cos(latitude) * Math.cos(delta) - Math.cos(centerLatitude) * Math.sin(latitude);
    }
    const right = east * cos + south * sin;
    const down = south * cos - east * sin;
    const scale = 1 / Math.max(Math.abs(right) / halfWidth, Math.abs(down) / halfHeight, 1e-12);
    const markerX = camera.width / 2 + right * scale;
    const markerY = camera.height / 2 + down * scale;
    const key = Math.round(markerX / CELL_CSS_PX) * 65_536 + Math.round(markerY / CELL_CSS_PX);
    const distance = Math.hypot(right, down);
    const cell = cells.get(key);
    if (cell === undefined) {
      cells.set(key, { angle: Math.atan2(right, -down), count: 1, distance, row, x: markerX, y: markerY });
    } else {
      cell.count += 1;
      if (distance < cell.distance) Object.assign(cell, { angle: Math.atan2(right, -down), distance, row, x: markerX, y: markerY });
    }
  }
  return [...cells.values()].map(({ angle, count, row, x: xCssPx, y: yCssPx }) => ({
    angleDegrees: (angle / DEGREES + 360) % 360, count, sourceIndex: getSourceIndex(row), xCssPx, yCssPx,
  }));
}
