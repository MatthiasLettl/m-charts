import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { FIELD_OF_VIEW, type MapCamera } from './camera.js';
import type { MapPositions } from './mercator.js';
import { STROKE_START, type PathLevel } from './pathRows.js';
import { pickInGroup } from './spatialOrder.js';

const DEGREES = Math.PI / 180;
/** Squares of this many device pixels are fine at the center of the view. */
const SQUARE_PX = 0.5;
/** How far the camera can go before the detail has to follow, as shares of its distance to the center. */
const MOVE_ROOM = 0.25;
const TURN_ROOM = 12 * DEGREES;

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

  /** `coarseness` makes all squares larger. */
  constructor(camera: MapCamera, pixelRatio: number, readonly coarseness: number) {
    const { height, originX, originY, pxPerUnit, viewport, width } = camera;
    const distancePx = height / 2 / Math.tan(FIELD_OF_VIEW / 2);
    const pitch = viewport.pitch * DEGREES;
    this.bearing = viewport.bearing * DEGREES;
    this.distance = distancePx / pxPerUnit;
    this.height = this.distance * Math.cos(pitch);
    this.originX = originX;
    this.originY = originY;
    this.square = SQUARE_PX * coarseness / (pxPerUnit * pixelRatio);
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

  /** Whether the same rows still suit a camera that moved or turned a little. */
  suits(camera: MapCamera, pixelRatio: number): boolean {
    const next = new PathDetail(camera, pixelRatio, this.coarseness);
    const x = ((next.originX - this.originX) | 0) + next.x - this.x;
    const y = next.originY - this.originY + next.y - this.y;
    const turn = Math.abs(next.bearing - this.bearing);
    return Math.hypot(x, y) <= this.distance * MOVE_ROOM && Math.min(turn, 2 * Math.PI - turn) <= TURN_ROOM &&
      next.height >= this.height * 0.6 && next.distance >= this.distance * 0.6;
  }

  /** Largest square for a circle on the ground, or -1 out of view. */
  getSquare(x: number, y: number, radius: number): number {
    for (const [normalX, normalY] of this.sides) {
      if ((x - this.apexX) * normalX + (y - this.apexY) * normalY > radius) return -1;
    }
    const ground = Math.max(0, Math.hypot(x - this.x, y - this.y) - radius - this.distance * MOVE_ROOM);
    const share = Math.hypot(ground, this.height) / this.distance;
    // Far away the ground is so flat on the screen that most of a detour is not visible.
    return this.square * (share > 1 ? share * share : share);
  }

  /**
   * Visits the rows to draw, from coarse levels to finer ones where the squares
   * of a level are too large. The levels start with the coarsest. A sample only
   * visits one of `size` ways between the rows of a level, with all rows on it.
   */
  visit(
    levels: readonly PathLevel[], { x, y }: MapPositions, mask: RowMask | undefined, sample: PathWaySample,
    /** `hasNext` draws the way to the row of the next call. `isCut` ends a way that only the sample leaves there. */
    add: (row: number, hasNext: boolean, isCut?: boolean) => boolean,
  ): boolean {
    const { originX, originY } = this;
    let isOpen = false;
    const cut = (row: number): boolean => {
      if (!isOpen) return true;
      isOpen = false;
      return add(row, false, true);
    };
    const visitLevel = (depth: number, from: number, to: number): boolean => {
      const { count, rows, shift } = levels[depth]!;
      const inner = depth + 1 < levels.length ? getInnerRows(levels[depth]!, levels[depth + 1]!) : null;
      const size = 2 ** shift;
      const step = depth === sample.depth ? sample.size : 1;
      if (step > 1 && from < count && !cut(rows[from]! % STROKE_START)) return false;
      for (let place = step === 1 ? from : Math.floor(from / step); place * step < to; place += 1) {
        const index = step === 1 ? place : place * step + pickInGroup(place, step);
        if (index < from || index >= to) continue;
        const entry = rows[index]!;
        const row = entry >= STROKE_START ? entry - STROKE_START : entry;
        const nextRow = index + 1 < count && rows[index + 1]! < STROKE_START ? rows[index + 1]! : -1;
        // All rows up to the next one are in the same square.
        const px = x[row]!;
        const py = y[row]!;
        const centerX = shift === 0 ? 0 : (px >>> shift) * size + size / 2 - px;
        const centerY = shift === 0 ? 0 : (py >>> shift) * size + size / 2 - py;
        const wayX = nextRow < 0 ? 0 : (x[nextRow]! - px) | 0;
        const wayY = nextRow < 0 ? 0 : y[nextRow]! - py;
        const fromX = (px - originX) | 0;
        const fromY = py - originY;
        const square = this.getSquare(
          fromX + (centerX + wayX) / 2, fromY + (centerY + wayY) / 2, Math.hypot(wayX - centerX, wayY - centerY) / 2 + size * 0.71,
        );
        const isVisible = square >= 0 && (mask === undefined || (mask[row >>> 5]! >>> (row & 31) & 1) === 1);
        if (square >= 0 && inner !== null && square < size) {
          if (!visitLevel(depth + 1, inner[index]!, inner[index + 1]!)) return false;
        } else if (nextRow >= 0 && isVisible) {
          isOpen = true;
          if (!add(row, true)) return false;
        } else if (isOpen) {
          isOpen = false;
          if (!add(row, false)) return false;
        } else if (isVisible && entry >= STROKE_START) {
          // A path of one point is a dot.
          if (!add(row, true) || !add(row, false)) return false;
        }
        if (step > 1 && nextRow >= 0 && !cut(nextRow)) return false;
      }
      return true;
    };
    return visitLevel(0, 0, levels[0]!.count);
  }
}

/** Which ways of a view up to the horizon to visit: one of `size` in the level with this index. */
export interface PathWaySample {
  readonly depth: number;
  readonly size: number;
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
