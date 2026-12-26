import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { FIELD_OF_VIEW, type MapCamera } from './camera.js';
import { WORLD_UNITS } from './mercator.js';
import { STROKE_START, type PathLevel } from './pathLevels.js';
import { isInSample, pickInGroup } from './spatialOrder.js';

const DEGREES = Math.PI / 180;
/** Squares of this many device pixels are fine at the center of the view. */
const SQUARE_PX = 0.5;
/** How far the camera can go before the detail has to follow, as shares of its distance to the center. */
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
   * Visits the rows to draw, from coarse levels to finer ones where the squares
   * of a level are too large. The levels start with the coarsest. A sample has
   * one of `size` ways, however coarse the level is that draws them.
   */
  visit(
    levels: readonly PathLevel[], mask: RowMask | undefined, sample: PathWaySample,
    /** `hasNext` draws the way to the row of the next call. `isCut` ends a way where only the sample leaves its path. */
    add: (row: number, x: number, y: number, hasNext: boolean, isCut?: boolean) => boolean,
  ): boolean {
    const { originX, originY } = this;
    const finest = levels[levels.length - 1]!;
    let isOpen = false;
    /** `isWhole` when the row is part of a way that already belongs to the sample. */
    const visitRow = (depth: number, index: number, isWhole: boolean, isAlone: boolean): boolean => {
      const { count, rows, shift, x, y } = levels[depth]!;
      const size = 2 ** shift;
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
      const isVisible = square >= 0 && (mask === undefined || (mask[row >>> 5]! >>> (row & 31) & 1) === 1);
      if (square >= 0 && square < size && depth + 1 < levels.length) {
        const inner = getInnerRows(levels[depth]!, levels[depth + 1]!);
        if (!visitLevel(depth + 1, inner[index]!, inner[index + 1]!, isWhole)) return false;
      } else if (!isWhole && !isInSample(row, sample.size)) {
        return true;
      } else if (hasNext && isVisible) {
        isOpen = true;
        if (!add(row, px, py, true)) return false;
      } else if (isOpen) {
        isOpen = false;
        if (!add(row, px, py, false)) return false;
      } else if (isVisible && entry >= STROKE_START) {
        // A path of one point is a dot.
        if (!add(row, px, py, true) || !add(row, px, py, false)) return false;
      }
      if (!isAlone || !isOpen) return true;
      isOpen = false;
      return add(rows[index + 1]!, x[index + 1]!, y[index + 1]!, false, index + 2 < count && rows[index + 2]! < STROKE_START);
    };
    const visitLevel = (depth: number, from: number, to: number, isWhole: boolean): boolean => {
      if (isWhole || depth < sample.depth) {
        for (let index = from; index < to; index += 1) if (!visitRow(depth, index, isWhole, !isWhole)) return false;
        return true;
      }
      const level = levels[depth]!;
      const heavy = getHeavyRows(level, finest);
      for (let place = Math.floor(from / sample.size); place * sample.size < to; place += 1) {
        const index = place * sample.size + pickInGroup(place, sample.size);
        if (index >= from && index < to && !heavy.has(index) && !visitRow(depth, index, true, true)) return false;
      }
      for (let at = heavy.findPlace(from); at < heavy.places.length && heavy.places[at]! < to; at += 1) {
        if (!visitRow(depth, heavy.places[at]!, false, true)) return false;
      }
      return true;
    };
    return visitLevel(0, 0, levels[0]!.count, sample.size === 1);
  }
}

/** One of `size` ways of a view up to the horizon. */
export interface PathWaySample {
  /** From this level on, a way leaves the sample together with the finer ones on it, which saves the time to visit them. */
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

/** So many rows of the finest level are too much to be in a sample or not as a whole. */
const HEAVY_ROWS = 1024;
const heavyRows = new WeakMap<PathLevel, Map<PathLevel, HeavyRows>>();

class HeavyRows {
  private readonly known: ReadonlySet<number>;

  constructor(readonly places: readonly number[]) {
    this.known = new Set(places);
  }

  has(index: number): boolean {
    return this.known.has(index);
  }

  /** Where the places from an index on start. */
  findPlace(index: number): number {
    let [low, high] = [0, this.places.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.places[middle]! < index) low = middle + 1;
      else high = middle;
    }
    return low;
  }
}

/** Places of a level with a large part of the table before the next one, such as many short paths in one square. */
function getHeavyRows(level: PathLevel, finest: PathLevel): HeavyRows {
  let known = heavyRows.get(level);
  if (known === undefined) heavyRows.set(level, known = new Map());
  let heavy = known.get(finest);
  if (heavy === undefined) {
    const places: number[] = [];
    if (level !== finest) {
      const inner = getInnerRows(level, finest);
      for (let index = 0; index < level.count; index += 1) if (inner[index + 1]! - inner[index]! > HEAVY_ROWS) places.push(index);
    }
    known.set(finest, heavy = new HeavyRows(places));
  }
  return heavy;
}
