import type { MapCamera } from './camera.js';
import { WORLD_UNITS } from './mercator.js';
import type { LayerData } from './scene.js';
import { toAltitude } from './scene.js';
import { getPieceUnits, StrokeTrace } from './strokeTrace.js';
import type { MapColumns, MapRayLayer } from './types.js';

/** Screen positions of strokes, without the parts behind the camera or on the back of the globe. */
export class StrokeProjection {
  /** Ends of the last visible piece in CSS pixels. */
  ax = 0;
  ay = 0;
  bx = 0;
  by = 0;
  private readonly clip = new Float64Array(8);
  private readonly pieceUnits: number;
  private readonly trace = new StrokeTrace();

  constructor(private readonly camera: MapCamera, private readonly columns: MapColumns, private readonly copy = 0) {
    this.pieceUnits = camera.globeness > 0 ? getPieceUnits(camera.radiusPx) : Infinity;
  }

  /** Calls `visit` for every visible piece from a row to the next one of its path, or to its end. Stops when it returns true. */
  visitPieces({ altitude, endAltitude, ends, layer, order: { positions } }: LayerData, row: number, next: number, visit: () => boolean): boolean {
    const { camera, trace } = this;
    if (ends !== undefined && layer.type === 'ray') {
      trace.setRay(layer as MapRayLayer, this.columns, row, positions, ends, this.pieceUnits);
    } else if (ends !== undefined) {
      trace.setLine(positions.x[row]!, positions.y[row]!, ends.x[row]!, ends.y[row]!, this.pieceUnits);
    } else {
      trace.setLine(positions.x[row]!, positions.y[row]!, positions.x[next]!, positions.y[next]!, this.pieceUnits);
    }
    const startX = ((positions.x[row]! - camera.originX) | 0) + this.copy * WORLD_UNITS;
    const startY = positions.y[row]! - camera.originY;
    const from = toAltitude(altitude, row);
    const to = ends === undefined ? toAltitude(altitude, next) : toAltitude(endAltitude, row);
    const pieces = trace.count - 1;
    for (let index = 0; index < pieces; index += 1) {
      const isVisible = this.project(
        startX + trace.x[index]!, startY + trace.y[index]!, from + (to - from) * index / pieces,
        startX + trace.x[index + 1]!, startY + trace.y[index + 1]!, from + (to - from) * (index + 1) / pieces,
      );
      if (isVisible && visit()) return true;
    }
    return false;
  }

  private project(ax: number, ay: number, altitudeA: number, bx: number, by: number, altitudeB: number): boolean {
    const { camera, clip } = this;
    camera.toClip(ax, ay, altitudeA, clip, 0);
    camera.toClip(bx, by, altitudeB, clip, 4);
    let start = 0;
    let end = 1;
    for (const [from, to] of [[clip[2]! - camera.near, clip[6]! - camera.near], [clip[3]!, clip[7]!]] as const) {
      if (from < 0 && to < 0) return false;
      if (from < 0) start = Math.max(start, from / (from - to));
      if (to < 0) end = Math.min(end, from / (from - to));
    }
    if (start > end) return false;
    const { height, width } = camera;
    const mix = (index: number, share: number) => clip[index]! + (clip[index + 4]! - clip[index]!) * share;
    const startW = Math.max(camera.near, mix(2, start));
    const endW = Math.max(camera.near, mix(2, end));
    this.ax = (mix(0, start) / startW + 1) * width / 2;
    this.ay = (1 - mix(1, start) / startW) * height / 2;
    this.bx = (mix(0, end) / endW + 1) * width / 2;
    this.by = (1 - mix(1, end) / endW) * height / 2;
    return true;
  }
}

/** Part of the way from a to b that is closest to a point. */
export function getClosestShare(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const square = (bx - ax) ** 2 + (by - ay) ** 2;
  return square === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / square));
}
