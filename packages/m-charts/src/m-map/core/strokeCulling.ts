import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { MapCamera } from './camera.js';
import { createHiddenStrokes, NO_WAY, PixelCounts, PlainStrokes, type HiddenStrokes } from './hiddenStrokes.js';
import { toAltitude, WORLD_UNITS } from './mercator.js';
import type { PathDetail } from './pathDetail.js';
import type { Area } from './spatialOrder.js';

const MAX_PIXELS = 2 ** 25;
/** Space around the screen for a camera that moves, as a share of its size. */
const SCREEN_ROOM = 0.3;
const MAX_TURN_DEGREES = 12;
/** Shorter ways are almost straight on a globe. */
const PIECE_UNITS = WORLD_UNITS / 64;

/** Tells how wide and how opaque strokes are that do not all look the same. */
export interface StrokeForms {
  /** Stays the same as long as the looks of the rows do. */
  readonly key: object;
  /** Strokes that let more through do not hide others. */
  readonly opacity: number;
  /** Device pixels per CSS pixel. */
  readonly scale: number;
  /** See `Ways.forms`. */
  read(rows: Uint32Array, out: Uint8Array): void;
}

export interface PathView {
  /** With some room to move. Null contains the whole world. */
  readonly area: Area | null;
  readonly camera: MapCamera;
  /** Copies of the world in view, with the one around the center first. */
  readonly copies: readonly number[];
  /** For a view up to the horizon. */
  readonly detail: PathDetail | null;
  /** Null when all strokes hide others and are as wide as each other. */
  readonly forms: StrokeForms | null;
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

const hasSameForms = ({ forms: left }: PathView, { forms: right }: PathView): boolean =>
  left?.key === right?.key && left?.opacity === right?.opacity && left?.scale === right?.scale;

export const isSameView = (left: PathView, right: PathView): boolean =>
  left.shift === right.shift && left.layers === right.layers && left.only === right.only && left.pixelRatio === right.pixelRatio &&
  hasSameForms(left, right) && isSameCamera(left.camera, right.camera);

/** Whether strokes that were chosen for one view are enough for another one. */
export function coversView(own: PathView, next: PathView): boolean {
  const { camera } = next;
  if (!hasSameForms(own, next)) return false;
  // Which strokes hide others depends on the size of a pixel. Only a gesture has no time for that.
  if (!own.isOnScreen) return (next.isPreview || own.camera.pxPerUnit === camera.pxPerUnit) && containsArea(own.area, own.camera, next.visible, camera);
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

/** Finds the ways of a view that others hide, when it gets the paths from the front to the back. */
export function createCuller(view: PathView, altitude: ArrayLike<number> | undefined, hasKernels = true): HiddenStrokes {
  return view.isOnScreen ? createScreenCuller(view, altitude) : createGroundCuller(view, hasKernels);
}

/** For a flat map without heights, where the same strokes hide others when the view moves. */
function createGroundCuller({ area, camera: { originX, originY, pxPerUnit }, forms, layers, pixelRatio }: PathView, hasKernels: boolean): HiddenStrokes {
  const width = area === null ? WORLD_UNITS : Math.min(WORLD_UNITS, area.maxX - area.minX);
  const centerX = area === null || width === WORLD_UNITS ? originX : (originX + Math.floor((area.minX + area.maxX) / 2)) >>> 0;
  const minY = area === null ? 0 : Math.max(0, Math.floor(originY + area.minY));
  const height = Math.max(1, (area === null ? WORLD_UNITS : Math.min(WORLD_UNITS, originY + area.maxY)) - minY);
  let scale = pxPerUnit * pixelRatio;
  scale *= Math.min(1, Math.sqrt(MAX_PIXELS / (width * scale) / (height * scale)));
  return createHiddenStrokes({
    centerX, columns: Math.ceil(width * scale), halfWidth: width / 2, hasForms: forms !== null, layers, lines: Math.ceil(height * scale), minY, scale,
  }, hasKernels);
}

function createScreenCuller({ camera, copies, forms, layers, pixelRatio }: PathView, altitude: ArrayLike<number> | undefined): HiddenStrokes {
  const room = SCREEN_ROOM * Math.max(camera.width, camera.height);
  const wide = camera.withRoom(room);
  const scale = pixelRatio * Math.min(1, Math.sqrt(MAX_PIXELS / (wide.width * pixelRatio) / (wide.height * pixelRatio)));
  const { globeness, originX, originY } = camera;
  const pixels = new PixelCounts(Math.ceil(wide.width * scale), Math.ceil(wide.height * scale), layers);
  /** The way between two places, as steps from the center. */
  const addPiece = (fromX: number, fromY: number, fromHeight: number, toX: number, toY: number, toHeight: number, form: number): number => {
    const isVisible = wide.projectDelta(fromX, fromY, fromHeight);
    const [startX, startY] = [wide.x * scale, wide.y * scale];
    const isEndVisible = wide.projectDelta(toX, toY, toHeight);
    if (!isVisible && !isEndVisible) return NO_WAY;
    // Where a way comes from behind the camera is not known.
    if (globeness === 0 && isVisible !== isEndVisible) return 0;
    return pixels.add(startX, startY, wide.x * scale - startX, wide.y * scale - startY, form);
  };
  return new PlainStrokes(pixels, (x, y, row, nextX, nextY, nextRow, form) => {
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
          deltaX + wayX * to, deltaY + wayY * to, height + (nextHeight - height) * to, form,
        ));
      }
    }
    return rank;
  }, forms !== null);
}
