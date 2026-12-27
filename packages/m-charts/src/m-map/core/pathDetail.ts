import { FIELD_OF_VIEW, type MapCamera } from './camera.js';
import { WORLD_UNITS } from './mercator.js';
import { STROKE_START, type PathLevel } from './pathLevels.js';

const DEGREES = Math.PI / 180;
/** Squares of this many device pixels are fine at the center of the view. */
const SQUARE_PX = 0.5;
/** Room for a camera that moves before the detail follows, as shares of its distance to the center. */
const MOVE_ROOM = 0.25;
const TURN_ROOM = 12 * DEGREES;
/** Copies of the world to each side that a view up to the horizon shows. */
const COPIES = 2;

/**
 * Which squares are small enough where, for a view up to the horizon: fine
 * near the camera, coarser the farther away, and nothing outside of the view.
 */
export class PathDetail {
  private readonly bearing: number;
  private readonly distance: number;
  private readonly height: number;
  private readonly x: number;
  private readonly y: number;
  private readonly originX: number;
  private readonly originY: number;
  private readonly square: number;
  /** Point behind the camera from which the view opens, and the normals of its sides. */
  private readonly apexX: number;
  private readonly apexY: number;
  private readonly sides: readonly (readonly [x: number, y: number])[];

  constructor(camera: MapCamera, pixelRatio: number) {
    const { height, originX, originY, pxPerUnit, viewport, width } = camera;
    const distancePx = height / 2 / Math.tan(FIELD_OF_VIEW / 2);
    const pitch = viewport.pitch * DEGREES;
    this.bearing = viewport.bearing * DEGREES;
    this.distance = distancePx / pxPerUnit;
    this.height = this.distance * Math.cos(pitch);
    this.originX = originX;
    this.originY = originY;
    this.square = SQUARE_PX / (pxPerUnit * pixelRatio);
    const [aheadX, aheadY] = [Math.sin(this.bearing), -Math.cos(this.bearing)];
    const back = this.distance * Math.sin(pitch);
    this.x = -aheadX * back;
    this.y = -aheadY * back;
    this.apexX = this.x - aheadX * this.distance * MOVE_ROOM * 2;
    this.apexY = this.y - aheadY * this.distance * MOVE_ROOM * 2;
    // The lower edge of the screen shows the widest angle.
    const depth = distancePx * Math.sin(pitch) - height / 2 * Math.cos(pitch);
    const half = Math.atan2(width / 2, depth) + TURN_ROOM * 1.2;
    this.sides = half >= Math.PI / 2 ? [] : [-1, 1].map((side) => {
      const angle = this.bearing + side * half;
      return [Math.cos(angle) * side, Math.sin(angle) * side] as const;
    });
  }

  /** Largest square for a circle on the ground, or -1 when no copy of the world has it in view. */
  getSquare(x: number, y: number, radius: number): number {
    const closest = Math.round((this.x - x) / WORLD_UNITS);
    let nearest = this.getDistance(x, y, radius, closest);
    for (let step = 1; step <= COPIES + Math.abs(closest) && nearest === Infinity; step += 1) {
      nearest = Math.min(this.getDistance(x, y, radius, closest - step), this.getDistance(x, y, radius, closest + step));
    }
    if (nearest === Infinity) return -1;
    const ground = Math.max(0, nearest - radius - this.distance * MOVE_ROOM);
    return this.square * Math.hypot(ground, this.height) / this.distance;
  }

  /** From the camera to a circle on a copy of the world, or Infinity out of view. */
  private getDistance(x: number, y: number, radius: number, copy: number): number {
    if (Math.abs(copy) > COPIES) return Infinity;
    const copyX = x + copy * WORLD_UNITS;
    for (const [normalX, normalY] of this.sides) {
      if ((copyX - this.apexX) * normalX + (y - this.apexY) * normalY > radius) return Infinity;
    }
    return Math.sqrt((copyX - this.x) ** 2 + (y - this.y) ** 2);
  }

  /**
   * Visits the rows to draw, from some rows of the coarsest level to the ones
   * of finer levels where the squares of a level are too large. `isWay` draws
   * the way to the row of the next call.
   */
  visit(levels: readonly PathLevel[], from: number, to: number, add: (row: number, x: number, y: number, isWay: boolean) => void): void {
    const { originX, originY } = this;
    let isOpen = false;
    const visitLevel = (depth: number, first: number, end: number): void => {
      const { count, rows, shift, x, y } = levels[depth]!;
      const size = 2 ** shift;
      const finer = levels[depth + 1];
      const inner = finer && getInnerRows(levels[depth]!, finer);
      for (let index = first; index < end; index += 1) {
        const entry = rows[index]!;
        const row = entry >= STROKE_START ? entry - STROKE_START : entry;
        const hasNext = index + 1 < count && rows[index + 1]! < STROKE_START;
        // All rows up to the next one are in the same square.
        const px = x[index]!;
        const py = y[index]!;
        const centerX = shift === 0 ? 0 : (px >>> shift) * size + size / 2 - px;
        const centerY = shift === 0 ? 0 : (py >>> shift) * size + size / 2 - py;
        const wayX = hasNext ? (x[index + 1]! - px) | 0 : 0;
        const wayY = hasNext ? y[index + 1]! - py : 0;
        const square = this.getSquare(
          ((px - originX) | 0) + (centerX + wayX) / 2, py - originY + (centerY + wayY) / 2, Math.hypot(wayX - centerX, wayY - centerY) / 2 + size * 0.71,
        );
        if (square >= 0 && square < size && inner !== undefined) visitLevel(depth + 1, inner[index]!, inner[index + 1]!);
        else if (square >= 0 && hasNext) {
          isOpen = true;
          add(row, px, py, true);
        } else if (isOpen) {
          isOpen = false;
          add(row, px, py, false);
        } else if (square >= 0 && entry >= STROKE_START) {
          // A path of one point is a dot.
          add(row, px, py, true);
          add(row, px, py, false);
        }
      }
    };
    visitLevel(0, from, to);
    const [{ rows, x, y }] = levels as readonly [PathLevel];
    if (isOpen) add(rows[to]! & ~STROKE_START, x[to]!, y[to]!, false);
  }
}

const innerRows = new WeakMap<PathLevel, Map<PathLevel, Uint32Array>>();

/** Where each row of a level is in a finer one, which has all of them. */
function getInnerRows(level: PathLevel, finer: PathLevel): Uint32Array {
  let known = innerRows.get(level);
  if (known === undefined) innerRows.set(level, known = new Map());
  let inner = known.get(finer);
  if (inner === undefined) {
    inner = new Uint32Array(level.count + 1);
    let at = 0;
    for (let index = 0; index < level.count; index += 1) {
      const row = level.rows[index]! % STROKE_START;
      while (at < finer.count && finer.rows[at]! % STROKE_START !== row) at += 1;
      inner[index] = at;
    }
    inner[level.count] = finer.count;
    known.set(finer, inner);
  }
  return inner;
}
