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
  return candidateCount < 100_000 ? 64 : candidateCount < 2_000_000 ? 256 : 1024;
}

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
    const firstRow = Math.max(0, Math.floor(Math.min(startY, endY)) - 1);
    const lastRow = Math.min(size - 1, Math.floor(Math.max(startY, endY)) + 1);
    for (let row = firstRow; row <= lastRow; row += 1) {
      // The part of the side within one row above and below this one.
      let from = 0;
      let to = 1;
      if (startY !== endY) {
        const a = (row - 1 - startY) / (endY - startY);
        const b = (row + 2 - startY) / (endY - startY);
        from = Math.max(0, Math.min(a, b));
        to = Math.min(1, Math.max(a, b));
      }
      const a = startX + (endX - startX) * from;
      const b = startX + (endX - startX) * to;
      const firstColumn = Math.max(0, Math.floor(Math.min(a, b)) - 1);
      const lastColumn = Math.min(size - 1, Math.floor(Math.max(a, b)) + 1);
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

/**
 * An exact test that only looks at the sides next to the height of a point. The
 * other ones can neither have the point on them nor cross a line to its side.
 * The segment test starts at the first or at the last point of a side, as its
 * rounding depends on that. Returns null as `createPolygonGrid` does.
 */
export function createOutlineTest(points: readonly Point[], startsAtLast: boolean): ((x: number, y: number) => boolean) | null {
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
  const coordinates = new Float64Array(count * 4);
  points.forEach((current, index) => {
    const previous = points[(index + count - 1) % count]!;
    coordinates.set([current.x, current.y, previous.x, previous.y], index * 4);
    const first = Math.floor((Math.min(current.y, previous.y) - minY) / cellHeight) - 1;
    const last = Math.floor((Math.max(current.y, previous.y) - minY) / cellHeight) + 1;
    for (let line = Math.max(0, first); line <= Math.min(OUTLINE_LINES - 1, last); line += 1) lines[line]!.push(index * 4);
  });
  const sides = lines.map((side) => Uint32Array.from(side));
  return (x, y) => {
    const line = Math.floor((y - minY) / cellHeight);
    if (!(line >= 0 && line < OUTLINE_LINES)) return false;
    // Without branches, as nobody can predict them next to the outline.
    let isInside = 0;
    const near = sides[line]!;
    for (let index = 0; index < near.length; index += 1) {
      const at = near[index]!;
      const currentX = coordinates[at]!;
      const currentY = coordinates[at + 1]!;
      const previousX = coordinates[at + 2]!;
      const previousY = coordinates[at + 3]!;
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
