import {
  CELL_EDGE, CELL_INSIDE, createCellSearch, createPlaceTest, needsCellSearch, type CellSearch, type CellShape,
} from '../../client-data-view/core/cellSearch.js';
import { BLOCK_ROWS, createBlockReader } from '../../client-data-view/core/columnScan.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { createOutlineTest, createPolygonGrid, createPolygonOutline, type PolygonGrid } from '../../client-data-view/core/polygonGrid.js';
import { createRowSearch, isPointInPolygon, type SelectionColumns, type RowShape } from './selection.js';
import type { XyColumns, XyRange } from './types.js';

/** Finds the rows of a brush again and again while it moves. */
export interface BrushSearch {
  dispose(): void;
  find(shape: RowShape): RowMask;
  isReady(): boolean;
  /** Starts to group the rows, so that the first shapes find them ready. */
  prepare(): void;
}

/** Cells per axis. The first and the last one also have all rows beyond the viewport. */
const SIZE = 255;

export function createBrushSearch(
  columns: SelectionColumns, y: XyColumns['x'], viewport: { readonly x: XyRange; readonly y: XyRange },
): BrushSearch {
  const rowCount = columns.x.length;
  const xCells = createAxisCells(viewport.x);
  const yCells = createAxisCells(viewport.y);
  let cellSearch: CellSearch | null = null;
  /** The outline that `cellSearch` found last. */
  let lastPoints: RowShape['points'];
  const prepare = () => {
    if (cellSearch !== null || !needsCellSearch(rowCount, [columns.x, y]) || xCells === null || yCells === null) return;
    cellSearch = createCellSearch(rowCount, createLayout(columns.x, y, xCells, yCells));
  };
  return {
    dispose() { cellSearch?.dispose(); },
    find(shape) {
      prepare();
      const cells = cellSearch?.isReady() ? classifyShape(columns.x, y, shape, lastPoints, xCells!, yCells!) : null;
      const rows = cells && cellSearch!.find(cells);
      if (rows !== null) {
        lastPoints = shape.points;
        return rows;
      }
      const search = createRowSearch(columns, y, shape);
      search.run(search.start, search.end);
      return search.rows;
    },
    isReady: () => cellSearch?.isReady() ?? false,
    prepare,
  };
}

interface AxisCells {
  readonly min: number;
  readonly scale: number;
  readonly width: number;
}

function createAxisCells(range: XyRange): AxisCells | null {
  const min = Math.min(range.min, range.max);
  const width = (Math.max(range.min, range.max) - min) / (SIZE - 2);
  return Number.isFinite(width) && width > 0 && Number.isFinite(min - width) && Number.isFinite(1 / width) ? { min: min - width, scale: 1 / width, width } : null;
}

/** Never goes down with a larger value. */
function getCell(value: number, { min, scale }: AxisCells): number {
  return Math.max(0, Math.min(SIZE - 1, (value - min) * scale)) | 0;
}

function createLayout(x: XyColumns['x'], y: XyColumns['x'], xCells: AxisCells, yCells: AxisCells) {
  const cellCount = SIZE * SIZE;
  const readX = createBlockReader(x);
  const readY = createBlockReader(y);
  const xValues = new Float64Array(BLOCK_ROWS);
  const yValues = new Float64Array(BLOCK_ROWS);
  return {
    cellCount,
    readCells(start: number, count: number, out: Uint16Array) {
      readX(start, count, xValues);
      readY(start, count, yValues);
      for (let index = 0; index < count; index += 1) {
        const xValue = xValues[index]!;
        const yValue = yValues[index]!;
        const cell = getCell(yValue, yCells) * SIZE + getCell(xValue, xCells);
        out[index] = xValue * 0 + yValue * 0 === 0 ? cell : cellCount;
      }
    },
  };
}

/** Returns null for an outline that needs the exact test everywhere. */
function classifyShape(
  xValues: XyColumns['x'], yValues: XyColumns['x'], { points, x, y }: RowShape, lastPoints: RowShape['points'], xCells: AxisCells, yCells: AxisCells,
): CellShape | null {
  const [minX, maxX] = [Math.min(x.min, x.max), Math.max(x.min, x.max)];
  const [minY, maxY] = [Math.min(y.min, y.max), Math.max(y.min, y.max)];
  if (points !== undefined) {
    const grid = classifyOutline(points, xCells, yCells);
    if (grid === null) return null;
    const outline = createPolygonOutline(points, true);
    const isInside = outline ? createOutlineTest(outline) : (xValue: number, yValue: number) => isPointInPolygon({ x: xValue, y: yValue }, points);
    return {
      cells: grid.cells,
      changes: lastPoints && classifyOutline(getChangedOutline(lastPoints, points), xCells, yCells)?.cells,
      testRows: createPlaceTest(xValues, yValues, (xValue, yValue) =>
        xValue >= minX && xValue <= maxX && yValue >= minY && yValue <= maxY && isInside(xValue, yValue)),
    };
  }
  const [left, right, bottom, top] = [getCell(minX, xCells), getCell(maxX, xCells), getCell(minY, yCells), getCell(maxY, yCells)];
  const cells = new Uint8Array(SIZE * SIZE);
  for (let line = bottom; line <= top; line += 1) {
    cells.fill(CELL_EDGE, line * SIZE + left, line * SIZE + right + 1);
    if (line > bottom && line < top && right > left + 1) cells.fill(CELL_INSIDE, line * SIZE + left + 1, line * SIZE + right);
  }
  return {
    cells,
    testRows: createPlaceTest(xValues, yValues, (xValue, yValue) =>
      (Number(xValue >= minX) & Number(xValue <= maxX) & Number(yValue >= minY) & Number(yValue <= maxY)) === 1),
  };
}

type Outline = NonNullable<RowShape['points']>;

function classifyOutline(points: Outline, xCells: AxisCells, yCells: AxisCells): PolygonGrid | null {
  const grid = createPolygonGrid(points, SIZE, { cellHeight: yCells.width, cellWidth: xCells.width, minX: xCells.min, minY: yCells.min });
  // The cells around the viewport also have the rows far away from it.
  if (grid !== null && points.some(({ x, y }) => isNearBorder(getCell(x, xCells)) || isNearBorder(getCell(y, yCells)))) {
    const { cells } = grid;
    cells.fill(CELL_EDGE, 0, SIZE);
    cells.fill(CELL_EDGE, SIZE * (SIZE - 1));
    for (let line = 0; line < SIZE; line += 1) cells[line * SIZE] = cells[line * SIZE + SIZE - 1] = CELL_EDGE;
  }
  return grid;
}

function isNearBorder(cell: number): boolean {
  return cell <= 2 || cell >= SIZE - 3;
}

/**
 * The area between two outlines. A lasso grows at its end, so most sides stay,
 * and rows away from the other ones are where they were.
 */
function getChangedOutline(last: Outline, next: Outline): Outline {
  let same = 0;
  while (same < last.length && same < next.length && last[same]!.x === next[same]!.x && last[same]!.y === next[same]!.y) same += 1;
  if (same === 0) return [...last, ...last.slice(0, 1), ...next.slice(0, 1), ...next.slice(1).reverse(), ...next.slice(0, 1), ...last.slice(0, 1)];
  return [...last.slice(same - 1), last[0]!, ...next.slice(same).reverse()];
}
