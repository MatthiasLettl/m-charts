/** Cell classes of a polygon grid. Rows in an edge cell still need the exact test. */
export const POLYGON_CELL_OUTSIDE = 0;
export const POLYGON_CELL_INSIDE = 1;
export const POLYGON_CELL_EDGE = 2;

/** Cells around the polygon bounds, so a rounded coordinate cannot leave the edge cells. */
const MARGIN_CELLS = 2;
/** Absolute tolerance of `isPointInPolygon`. */
const SEGMENT_EPSILON = 1e-9;

export interface PolygonGrid {
  readonly cells: Uint8Array;
  readonly cellHeight: number;
  readonly cellWidth: number;
  readonly minX: number;
  readonly minY: number;
  readonly size: number;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

export function resolvePolygonGridSize(candidateCount: number): number {
  return candidateCount < 100_000 ? 64 : candidateCount < 2_000_000 ? 256 : 512;
}

/** Enough for the rounding of 32-bit floats, see `createPolygonTable`. */
export const NARROW_REACH = 1 / 8;

/**
 * Classifies the area around a polygon once, so most rows need one lookup
 * instead of a test against every polygon side. Returns null when the grid
 * cannot reproduce the exact test, for example for tiny coordinate ranges
 * where the exact test's absolute tolerance spans whole cells.
 */
export function createPolygonGrid(
  points: readonly Point[], size: number,
  /** The cells to use. By default they fit the bounds of the polygon. */
  frame?: Pick<PolygonGrid, 'cellHeight' | 'cellWidth' | 'minX' | 'minY'>,
  /** How far next to a side its edge cells reach, in cells. A test with rounded coordinates needs more. */
  reach = 1,
): PolygonGrid | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    // The exact test skips sides at such points, which leaves the outline open.
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const cellWidth = frame?.cellWidth ?? (maxX - minX) / (size - 2 * MARGIN_CELLS);
  const cellHeight = frame?.cellHeight ?? (maxY - minY) / (size - 2 * MARGIN_CELLS);
  const originX = frame?.minX ?? minX - MARGIN_CELLS * cellWidth;
  const originY = frame?.minY ?? minY - MARGIN_CELLS * cellHeight;
  if (!isCellResolvable(cellWidth, Math.min(minX, originX), maxX) || !isCellResolvable(cellHeight, Math.min(minY, originY), maxY)) return null;
  const minCell = Math.min(cellWidth, cellHeight);
  const cells = new Uint8Array(size * size);
  const count = points.length;

  // Fill by scanline first. Only cells without an edge keep this result.
  const crossings: number[] = [];
  for (let row = 0; row < size; row += 1) {
    const y = originY + (row + 0.5) * cellHeight;
    crossings.length = 0;
    for (let index = 0; index < count; index += 1) {
      const current = points[index]!;
      const previous = points[(index + count - 1) % count]!;
      if (current.y > y === previous.y > y) continue;
      crossings.push(((previous.x - current.x) * (y - current.y)) / (previous.y - current.y) + current.x);
    }
    crossings.sort((left, right) => left - right);
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      const start = Math.max(0, Math.ceil((crossings[index]! - originX) / cellWidth - 0.5));
      const end = Math.min(size, Math.ceil((crossings[index + 1]! - originX) / cellWidth - 0.5));
      if (end > start) cells.fill(POLYGON_CELL_INSIDE, row * size + start, row * size + end);
    }
  }

  for (let index = 0; index < count; index += 1) {
    const start = points[index]!;
    const end = points[(index + 1) % count]!;
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    if (length > 0 && SEGMENT_EPSILON / length > minCell / 2) return null;
    const startX = (start.x - originX) / cellWidth;
    const startY = (start.y - originY) / cellHeight;
    const endX = (end.x - originX) / cellWidth;
    const endY = (end.y - originY) / cellHeight;
    // The exact test also accepts points this far away.
    const around = reach + SEGMENT_EPSILON * Math.max(1, length > 0 ? 1 / length : 0) / minCell;
    const firstRow = Math.max(0, Math.floor(Math.min(startY, endY) - around));
    const lastRow = Math.min(size - 1, Math.floor(Math.max(startY, endY) + around));
    for (let row = firstRow; row <= lastRow; row += 1) {
      // The part of the side next to this row.
      let from = 0;
      let to = 1;
      if (startY !== endY) {
        const a = (row - around - startY) / (endY - startY);
        const b = (row + 1 + around - startY) / (endY - startY);
        from = Math.max(0, Math.min(a, b));
        to = Math.min(1, Math.max(a, b));
      }
      const a = startX + (endX - startX) * from;
      const b = startX + (endX - startX) * to;
      const firstColumn = Math.max(0, Math.floor(Math.min(a, b) - around));
      const lastColumn = Math.min(size - 1, Math.floor(Math.max(a, b) + around));
      if (lastColumn >= firstColumn) cells.fill(POLYGON_CELL_EDGE, row * size + firstColumn, row * size + lastColumn + 1);
    }
  }
  return { cells, cellHeight, cellWidth, minX: originX, minY: originY, size };
}

function isCellResolvable(cell: number, min: number, max: number): boolean {
  return Number.isFinite(cell) && cell > SEGMENT_EPSILON * 2 &&
    cell > Math.max(Math.abs(min), Math.abs(max)) * 2 ** -48;
}

const OUTLINE_LINES = 256;

/** The sides of a polygon next to each of 256 lines. */
export interface PolygonOutline {
  readonly cellHeight: number;
  readonly minY: number;
  /** Two points for each side near a line, one line after the other. */
  readonly sides: Float64Array;
  /** Where the sides of each line start, counted in sides, and where the last ones end. */
  readonly starts: Uint32Array;
  /**
   * Whether the segment test starts at the last point of a side instead of its
   * first one, as its rounding depends on that.
   */
  readonly startsAtLast: boolean;
}

/** Returns null as `createPolygonGrid` does. */
export function createPolygonOutline(points: readonly Point[], startsAtLast: boolean): PolygonOutline | null {
  const count = points.length;
  let bottom = Infinity;
  let top = -Infinity;
  for (const { x, y } of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  const cellHeight = (top - bottom) / (OUTLINE_LINES - 2 * MARGIN_CELLS);
  const minY = bottom - MARGIN_CELLS * cellHeight;
  if (!isCellResolvable(cellHeight, Math.min(bottom, minY), top)) return null;
  const lines = Array.from({ length: OUTLINE_LINES }, (): number[] => []);
  points.forEach((current, index) => {
    const previous = points[(index + count - 1) % count]!;
    const first = Math.floor((Math.min(current.y, previous.y) - minY) / cellHeight) - 1;
    const last = Math.floor((Math.max(current.y, previous.y) - minY) / cellHeight) + 1;
    for (let line = Math.max(0, first); line <= Math.min(OUTLINE_LINES - 1, last); line += 1) {
      lines[line]!.push(current.x, current.y, previous.x, previous.y);
    }
  });
  const starts = new Uint32Array(OUTLINE_LINES + 1);
  lines.forEach((line, index) => { starts[index + 1] = starts[index]! + line.length / 4; });
  const sides = new Float64Array(starts[OUTLINE_LINES]! * 4);
  lines.forEach((line, index) => { sides.set(line, starts[index]! * 4); });
  return { cellHeight, minY, sides, starts, startsAtLast };
}

/**
 * An exact test that only looks at the sides next to the height of a point. The
 * other ones can neither have the point on them nor cross a line to its side.
 * `polygon.rs` has the same test.
 */
export function createOutlineTest({ cellHeight, minY, sides, starts, startsAtLast }: PolygonOutline): (x: number, y: number) => boolean {
  return (x, y) => {
    const line = Math.floor((y - minY) / cellHeight);
    if (!(line >= 0 && line < OUTLINE_LINES)) return false;
    // Without branches, as nobody can predict them next to the outline.
    let isInside = 0;
    for (let at = starts[line]! * 4, end = starts[line + 1]! * 4; at < end; at += 4) {
      const currentX = sides[at]!;
      const currentY = sides[at + 1]!;
      const previousX = sides[at + 2]!;
      const previousY = sides[at + 3]!;
      const cross = startsAtLast
        ? (y - previousY) * (currentX - previousX) - (x - previousX) * (currentY - previousY)
        : (y - currentY) * (previousX - currentX) - (x - currentX) * (previousY - currentY);
      if (Math.abs(cross) <= SEGMENT_EPSILON &&
        x >= Math.min(currentX, previousX) - SEGMENT_EPSILON && x <= Math.max(currentX, previousX) + SEGMENT_EPSILON &&
        y >= Math.min(currentY, previousY) - SEGMENT_EPSILON && y <= Math.max(currentY, previousY) + SEGMENT_EPSILON) return true;
      isInside ^= (Number(currentY > y) ^ Number(previousY > y)) &
        Number(x < ((previousX - currentX) * (y - currentY)) / (previousY - currentY) + currentX);
    }
    return isInside === 1;
  };
}

/** Class of one finite coordinate. */
export function classifyPolygonCell(grid: PolygonGrid, x: number, y: number): number {
  const column = Math.floor((x - grid.minX) / grid.cellWidth);
  const row = Math.floor((y - grid.minY) / grid.cellHeight);
  return column >= 0 && column < grid.size && row >= 0 && row < grid.size
    ? grid.cells[row * grid.size + column]!
    : POLYGON_CELL_OUTSIDE;
}
