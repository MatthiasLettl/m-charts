import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { MapCamera } from './camera.js';
import { toAltitude, WORLD_UNITS } from './mercator.js';
import type { PathDetail } from './pathDetail.js';
import type { Area } from './spatialOrder.js';

/** Takes the place of a rank where no visible way starts. */
export const NO_WAY = 255;
const MAX_PIXELS = 2 ** 25;
const BLOCK_SHIFT = 4;
const BLOCK_PIXELS = 2 ** BLOCK_SHIFT;
/** Pixels to skip in a block where nothing more is visible. */
const BLOCK_STEP = 8;
/** Space around the screen for a camera that moves, as a share of its size. */
const SCREEN_ROOM = 0.3;
const MAX_TURN_DEGREES = 12;
/** Shorter ways are almost straight on a globe. */
const PIECE_UNITS = WORLD_UNITS / 64;

export interface PathView {
  /** With some room to move. Null contains the whole world. */
  readonly area: Area | null;
  readonly camera: MapCamera;
  /** Copies of the world in view, with the one around the center first. */
  readonly copies: readonly number[];
  /** For a view up to the horizon. */
  readonly detail: PathDetail | null;
  /** Whether the ground alone does not tell which strokes hide others, because of their height or the shape of the world. */
  readonly isOnScreen: boolean;
  /** A frame of a gesture that has less time. */
  readonly isPreview: boolean;
  /** So many paths in front of another one hide it. */
  readonly layers: number;
  readonly maxPoints: number;
  /** Only the strokes that start at these rows. */
  readonly only?: RowMask;
  readonly pixelRatio: number;
  /** Rows in the same square of 2^shift steps look like one, see `PathBlock`. */
  readonly shift: number;
  readonly visible: Area | null;
}

const isSameCamera = (left: MapCamera, right: MapCamera): boolean => left === right || (
  left.width === right.width && left.height === right.height && left.originX === right.originX && left.originY === right.originY &&
  left.globeness === right.globeness && left.mercator.every((value, index) => value === right.mercator[index]) &&
  left.globe.every((value, index) => value === right.globe[index])
);

export const isSameView = (left: PathView, right: PathView): boolean =>
  left.shift === right.shift && left.layers === right.layers && left.only === right.only && left.pixelRatio === right.pixelRatio &&
  isSameCamera(left.camera, right.camera);

/** Whether strokes that were chosen for one view are enough for another one. */
export function coversView(own: PathView, next: PathView): boolean {
  const { camera } = next;
  if (!own.isOnScreen) return containsArea(own.area, own.camera, next.visible, camera);
  if (isSameCamera(own.camera, camera)) return true;
  if (!next.isPreview) return false;
  const { camera: from } = own;
  const scale = camera.pxPerUnit / from.pxPerUnit;
  const turn = Math.abs(from.viewport.bearing - camera.viewport.bearing);
  return scale > 0.7 && scale < 4 && Math.min(turn, 360 - turn) <= MAX_TURN_DEGREES &&
    Math.abs(from.viewport.pitch - camera.viewport.pitch) <= MAX_TURN_DEGREES && camera.project(from.originX, from.originY) &&
    Math.hypot(camera.x - camera.width / 2, camera.y - camera.height / 2) <= SCREEN_ROOM * Math.min(camera.width, camera.height);
}

interface Origin {
  readonly originX: number;
  readonly originY: number;
}

export function containsArea(area: Area | null, own: Origin, inner: Area | null, next: Origin): boolean {
  if (area === null) return true;
  if (inner === null) return false;
  const x = (next.originX - own.originX) | 0;
  const y = next.originY - own.originY;
  return inner.minX + x >= area.minX && inner.maxX + x <= area.maxX && inner.minY + y >= area.minY && inner.maxY + y <= area.maxY;
}

/** Visits of one path to a pixel. More of them would be drawn on top of each other. */
const VISIT = 0x4000;
const MAX_VISITS = 2 * VISIT;
const PATH_BITS = VISIT - 1;

/**
 * Counts the paths in each pixel, from the ones in front to the ones behind
 * them. A path covers a pixel only once, with the first way that comes there.
 */
class PixelCounts {
  /** Where the fewest paths are in front of the last way. */
  best = 0;
  private readonly blockColumns: number;
  private readonly counts: Uint8Array;
  /** Pixels of each block that have room for more paths. */
  private readonly open: Uint16Array;
  private openPixels: number;
  /** The last path in each pixel, and how often it was there. */
  private readonly owners: Uint16Array;
  private path = 0;
  /** The last pixel, and how many paths are in front of this one there. */
  private last = -1;
  private rank = 0;

  constructor(private readonly columns: number, private readonly lines: number, private readonly layers: number) {
    this.counts = new Uint8Array(columns * lines);
    this.owners = new Uint16Array(columns * lines);
    this.blockColumns = Math.ceil(columns / BLOCK_PIXELS);
    this.open = new Uint16Array(this.blockColumns * Math.ceil(lines / BLOCK_PIXELS));
    this.openPixels = columns * lines;
    for (let line = 0; line < lines; line += BLOCK_PIXELS) {
      for (let column = 0; column < columns; column += BLOCK_PIXELS) {
        this.open[line / BLOCK_PIXELS * this.blockColumns + column / BLOCK_PIXELS] =
          Math.min(BLOCK_PIXELS, lines - line) * Math.min(BLOCK_PIXELS, columns - column);
      }
    }
  }

  get isFull(): boolean {
    return this.openPixels === 0;
  }

  /** The next ways belong to this path. */
  enter(path: number): void {
    this.path = path % PATH_BITS + 1;
    this.last = -1;
  }

  /** Paths in a pixel, up to the ones that hide everything else. */
  getCount(pixel: number): number {
    return this.counts[pixel]!;
  }

  /** How many paths are in front of the way between two places, where the fewest of them are. `NO_WAY` when it is hidden everywhere. */
  add(fromX: number, fromY: number, toX: number, toY: number): number {
    const { columns, lines } = this;
    const [wayX, wayY] = [toX - fromX, toY - fromY];
    const steps = Math.ceil(Math.max(Math.abs(wayX), Math.abs(wayY)));
    let least = NO_WAY;
    if (steps <= BLOCK_PIXELS) {
      for (let step = 0; step <= steps; step += 1) {
        const share = steps === 0 ? 0 : step / steps;
        const column = Math.floor(fromX + wayX * share);
        const line = Math.floor(fromY + wayY * share);
        if (column < 0 || column >= columns || line < 0 || line >= lines) continue;
        const rank = this.visit(line * columns + column, column, line);
        if (rank >= least) continue;
        least = rank;
        this.best = line * columns + column;
      }
      return least;
    }
    // Only the part inside.
    let [first, end] = [0, 1];
    for (const [from, way, size] of [[fromX, wayX, columns], [fromY, wayY, lines]] as const) {
      if (way === 0) {
        if (from < 0 || from >= size) return NO_WAY;
        continue;
      }
      const [left, right] = [-from / way, (size - from) / way];
      first = Math.max(first, Math.min(left, right));
      end = Math.min(end, Math.max(left, right));
    }
    if (!(first <= end)) return NO_WAY;
    const { blockColumns, open } = this;
    const last = Math.floor(end * steps);
    for (let step = Math.ceil(first * steps); step <= last;) {
      const column = Math.min(columns - 1, Math.max(0, Math.floor(fromX + wayX * step / steps)));
      const line = Math.min(lines - 1, Math.max(0, Math.floor(fromY + wayY * step / steps)));
      if (open[(line >>> BLOCK_SHIFT) * blockColumns + (column >>> BLOCK_SHIFT)] === 0) {
        this.last = -1;
        step += BLOCK_STEP;
        continue;
      }
      const rank = this.visit(line * columns + column, column, line);
      if (rank < least) {
        least = rank;
        this.best = line * columns + column;
      }
      step += 1;
    }
    return least;
  }

  private visit(pixel: number, column: number, line: number): number {
    if (pixel === this.last) return this.rank;
    this.last = pixel;
    const { counts, layers, owners, path } = this;
    const count = counts[pixel]!;
    const owner = owners[pixel]!;
    if ((owner & PATH_BITS) === path) {
      if (owner >= MAX_VISITS) return this.rank = NO_WAY;
      owners[pixel] = owner + VISIT;
      return this.rank = count - 1;
    }
    if (count === layers) return this.rank = NO_WAY;
    owners[pixel] = path + VISIT;
    counts[pixel] = count + 1;
    if (count + 1 === layers) {
      this.open[(line >>> BLOCK_SHIFT) * this.blockColumns + (column >>> BLOCK_SHIFT)]! -= 1;
      this.openPixels -= 1;
    }
    return this.rank = count;
  }
}

/** Finds out which ways others hide, when it gets the paths from the front to the back. */
export interface StrokeCuller {
  readonly pixels: PixelCounts;
  /** See `PixelCounts.add`. A point goes to itself. */
  add(x: number, y: number, row: number, nextX: number, nextY: number, nextRow: number): number;
}

export function createCuller(view: PathView, altitude: ArrayLike<number> | undefined): StrokeCuller {
  return view.isOnScreen ? createScreenCuller(view, altitude) : createGroundCuller(view);
}

/** For a flat map without heights, where the same strokes hide others when the view moves. */
function createGroundCuller({ area, camera: { originX, originY, pxPerUnit }, layers, pixelRatio }: PathView): StrokeCuller {
  const width = area === null ? WORLD_UNITS : Math.min(WORLD_UNITS, area.maxX - area.minX);
  const centerX = area === null || width === WORLD_UNITS ? originX : (originX + Math.floor((area.minX + area.maxX) / 2)) >>> 0;
  const minY = area === null ? 0 : Math.max(0, Math.floor(originY + area.minY));
  const height = Math.max(1, (area === null ? WORLD_UNITS : Math.min(WORLD_UNITS, originY + area.maxY)) - minY);
  let scale = pxPerUnit * pixelRatio;
  scale *= Math.min(1, Math.sqrt(MAX_PIXELS / (width * scale) / (height * scale)));
  const [columns, lines] = [Math.ceil(width * scale), Math.ceil(height * scale)];
  const pixels = new PixelCounts(columns, lines, layers);
  return {
    pixels,
    add(x, y, _row, nextX, nextY) {
      const fromX = (((x - centerX) | 0) + width / 2) * scale;
      return pixels.add(fromX, (y - minY) * scale, fromX + ((nextX - x) | 0) * scale, (nextY - minY) * scale);
    },
  };
}

function createScreenCuller({ camera, copies, layers, pixelRatio }: PathView, altitude: ArrayLike<number> | undefined): StrokeCuller {
  const room = SCREEN_ROOM * Math.max(camera.width, camera.height);
  const wide = camera.withRoom(room);
  const scale = pixelRatio * Math.min(1, Math.sqrt(MAX_PIXELS / (wide.width * pixelRatio) / (wide.height * pixelRatio)));
  const pixels = new PixelCounts(Math.ceil(wide.width * scale), Math.ceil(wide.height * scale), layers);
  const { globeness, originX, originY } = camera;
  /** The way between two places, as steps from the center. */
  const addPiece = (fromX: number, fromY: number, fromHeight: number, toX: number, toY: number, toHeight: number): number => {
    const isVisible = wide.projectDelta(fromX, fromY, fromHeight);
    const [startX, startY] = [wide.x * scale, wide.y * scale];
    const isEndVisible = wide.projectDelta(toX, toY, toHeight);
    if (!isVisible && !isEndVisible) return NO_WAY;
    // Where a way comes from behind the camera is not known.
    if (globeness === 0 && isVisible !== isEndVisible) return 0;
    return pixels.add(startX, startY, wide.x * scale, wide.y * scale);
  };
  return {
    pixels,
    add(x, y, row, nextX, nextY, nextRow) {
      const [height, nextHeight] = [toAltitude(altitude, row), toAltitude(altitude, nextRow)];
      const [wayX, wayY] = [(nextX - x) | 0, nextY - y];
      const deltaY = y - originY;
      // Long ways follow the globe.
      const pieces = globeness === 0 ? 1 : Math.max(1, Math.ceil(Math.max(Math.abs(wayX), Math.abs(wayY)) / PIECE_UNITS));
      let rank = NO_WAY;
      for (const copy of copies) {
        const deltaX = ((x - originX) | 0) + copy * WORLD_UNITS;
        for (let piece = pieces - 1; piece >= 0; piece -= 1) {
          const [from, to] = [piece / pieces, (piece + 1) / pieces];
          rank = Math.min(rank, addPiece(
            deltaX + wayX * from, deltaY + wayY * from, height + (nextHeight - height) * from,
            deltaX + wayX * to, deltaY + wayY * to, height + (nextHeight - height) * to,
          ));
        }
      }
      return rank;
    },
  };
}
