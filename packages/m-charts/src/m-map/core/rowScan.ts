import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { isTyped } from './mapKernels.js';
import { unitsToLat, unitsToLon, unpackPoles, WORLD_UNITS } from './mercator.js';
import type { PositionColumns, RowVisitor } from './pointOrder.js';
import { encodePositions } from './positions.js';
import { hasPosition } from './spatialOrder.js';
import type { UnitArea } from './viewport.js';

/** Cells of a grid in each direction. The outermost ones repeat their neighbors, since a row at the end of the grid can get there. */
const GRID_SIZE = 1024;
const INNER_SIZE = GRID_SIZE - 2;
/** The numbers of a cell are rounded, so a row can be this part of a cell outside of it. */
export const ROUNDING = 1 / 8;
const START_ROWS = 2 ** 20;
const MAX_ROWS = 2 ** 26;
/** Time for one step of a scan. */
const SCAN_MS = 3;
const MAX_LONGITUDE = 540;
/** Degrees, about a centimeter. */
const EPSILON = 1e-7;
/** Lines of a grid between two looks at the time. */
const FILLED_LINES = 32;
/** Room for positions, which are rounded to whole steps. */
const MARGIN = 2;
/** Rows whose positions are read together. */
const BATCH_ROWS = 4096;

/** The rows of a table in their own order. */
export interface PointTable extends PositionColumns {
  /** Smallest and largest longitude of the first `rowCount` rows. */
  readonly longitudes: { max: number; min: number; rowCount: number };
  readonly mask: RowMask | undefined;
}

/** A grid over an area in degrees that tells which rows are worth a look. */
export class DegreeGrid {
  readonly cells = new Uint8Array(GRID_SIZE * GRID_SIZE);
  readonly cellHeight: number;
  readonly cellWidth: number;

  constructor(readonly west: number, readonly south: number, east: number, north: number) {
    this.cellHeight = Math.max(1e-9, (north - south) / INNER_SIZE);
    this.cellWidth = Math.max(1e-9, (east - west) / INNER_SIZE);
  }

  /**
   * Gives every cell a new value. `fill` gets the lowest and the highest latitude of a line and its cells, whose first one
   * starts at `west`. Rows of a cell can be up to `ROUNDING` outside of it. Stops from time to time.
   */
  * fill(fillLine: (south: number, north: number, cells: Uint8Array) => void): Generator<undefined, void> {
    const { cellHeight, cells, south } = this;
    for (let line = 1; line <= INNER_SIZE; line += 1) {
      const own = cells.subarray(line * GRID_SIZE, (line + 1) * GRID_SIZE);
      const start = south + (line - 1) * cellHeight;
      fillLine(start - cellHeight * ROUNDING, start + cellHeight * (1 + ROUNDING), own.subarray(1, INNER_SIZE + 1));
      own[0] = own[1]!;
      own[GRID_SIZE - 1] = own[INNER_SIZE]!;
      if (line % FILLED_LINES === 0) yield;
    }
    cells.copyWithin(0, GRID_SIZE, 2 * GRID_SIZE);
    cells.copyWithin((GRID_SIZE - 1) * GRID_SIZE, INNER_SIZE * GRID_SIZE, (INNER_SIZE + 1) * GRID_SIZE);
  }

  /** The same grid with a one for each cell that has this value, and zeros for the others. All of them are from 0 to 3. */
  pick(value: number): DegreeGrid {
    const { cellHeight, cells, cellWidth, south, west } = this;
    const grid = new DegreeGrid(west, south, west + cellWidth * INNER_SIZE, south + cellHeight * INNER_SIZE);
    // Four cells at once.
    const [from, to] = [new Uint32Array(cells.buffer), new Uint32Array(grid.cells.buffer)];
    for (let four = 0; four < from.length; four += 1) {
      const difference = from[four]! ^ value * 0x0101_0101;
      to[four] = ~(difference | difference >>> 1) & 0x0101_0101;
    }
    return grid;
  }
}

/** Longitudes of the table for a grid, which can be on another turn around the world. */
export interface GridTurn {
  readonly max: number;
  readonly min: number;
  /** Degrees to add to the ones of the grid. */
  readonly shift: number;
}

/** A part of a flat map, from its center in steps. */
export interface TableGround {
  readonly grid: DegreeGrid;
  readonly minX: number;
  /** The ones around the world that have rows. */
  readonly turns: readonly GridTurn[];
  readonly width: number;
}

/** Null stands for the whole world. */
export function createTableGround(area: UnitArea | null, originX: number, originY: number, { longitudes }: PointTable): TableGround {
  const minX = (area?.minX ?? -WORLD_UNITS / 2) - MARGIN;
  const maxX = Math.min(area?.maxX ?? Infinity, minX + WORLD_UNITS) + 2 * MARGIN;
  const [minY, maxY] = area === null ? [-originY, WORLD_UNITS - originY] : [area.minY - MARGIN, area.maxY + MARGIN];
  // The last steps have everything up to a pole.
  const toLatitude = (y: number) => (y <= 0 ? 90 : y >= WORLD_UNITS - 1 ? -90 : unitsToLat(unpackPoles(y)));
  const [west, east] = [unitsToLon(originX + minX), unitsToLon(originX + maxX)];
  // Rows at the poles and at the antimeridian are close to the end of the grid.
  const grid = new DegreeGrid(west, toLatitude(originY + maxY) - EPSILON, east, toLatitude(originY + minY) + EPSILON);
  const turns = [-720, -360, 0, 360, 720].map((shift): GridTurn => (
    { max: Math.min(MAX_LONGITUDE, east + shift + EPSILON), min: Math.max(-MAX_LONGITUDE, west + shift - EPSILON), shift }
  )).filter(({ max, min }) => min <= max && min <= longitudes.max && max >= longitudes.min);
  return { grid, minX, turns, width: maxX - minX };
}

/** Looks for the smallest and the largest longitude, which `createTableGround` needs. */
export function* measureLongitudes({ longitudes, x }: PointTable, hasKernels = true): Generator<undefined, void> {
  const runner = hasKernels && isTyped(x) ? createRowRunner({ arg: { op: 'all' }, op: 'measure', values: x }) : null;
  const add = (min: number, max: number) => {
    if (min < longitudes.min) longitudes.min = min;
    if (max > longitudes.max) longitudes.max = max;
  };
  for (const { to } of inSteps(Math.floor(longitudes.rowCount / 32) * 32, x.length, (from, end) => {
    if (runner === null) for (let row = from; row < end; row += 1) add(x[row]!, x[row]!);
    else for (const { max, min } of runner.run(from, end).ranges) add(min, max);
  })) {
    longitudes.rowCount = to;
    yield;
  }
}

/** Goes through a table with steps of a few milliseconds. `marks` has a bit for every row from `from`, a multiple of 32, to `to`. */
export function* scanRows(getScan: () => RowScan, rowCount: number): Generator<{ readonly from: number; readonly marks: Uint32Array; readonly to: number }, void> {
  let marks = new Uint32Array(0);
  for (const { from, to } of inSteps(0, rowCount, (start, end) => {
    if (marks.length * 32 < end - start) marks = new Uint32Array(Math.ceil((end - start) / 32));
    getScan().run(start, end, marks);
  })) yield { from, marks, to };
}

/** Does something for the rows from `start` on, as many at once as a few milliseconds are enough for. */
function* inSteps(start: number, end: number, run: (from: number, to: number) => void): Generator<{ readonly from: number; readonly to: number }, void> {
  let count = START_ROWS;
  for (let from = start, to; from < end; from = to) {
    to = Math.min(end, from + count);
    const startedAt = performance.now();
    run(from, to);
    const durationMs = performance.now() - startedAt;
    yield { from, to };
    if (durationMs < SCAN_MS / 2) count = Math.min(MAX_ROWS, count * 2);
    else if (durationMs > SCAN_MS * 2) count = Math.max(START_ROWS, count / 2);
  }
}

/** Visits the rows that a scan finds, with their positions. */
export function* visitScan({ x, y }: PositionColumns, scan: RowScan, visit: RowVisitor): Generator<undefined, void> {
  const rows = new Uint32Array(BATCH_ROWS);
  const [longitudes, latitudes] = [new Float64Array(BATCH_ROWS), new Float64Array(BATCH_ROWS)];
  let count = 0;
  const visitBatch = () => {
    const positions = encodePositions(longitudes.subarray(0, count), latitudes.subarray(0, count));
    for (let index = 0; index < count; index += 1) {
      if (hasPosition(positions.valid, index)) visit(rows[index]!, positions.x[index]!, positions.y[index]!);
    }
    count = 0;
  };
  for (const { from, marks, to } of scanRows(() => scan, x.length)) {
    for (let word = 0; word * 32 < to - from; word += 1) {
      for (let bits = marks[word]!; bits !== 0; bits &= bits - 1) {
        const row = from + word * 32 + 31 - Math.clz32(bits & -bits);
        rows[count] = row;
        longitudes[count] = x[row]!;
        latitudes[count] = y[row]!;
        count += 1;
        if (count < BATCH_ROWS) continue;
        visitBatch();
        yield;
      }
    }
    yield;
  }
  visitBatch();
}

/** Finds the rows of a mask in the cells of a grid that are not zero. Close to the edge of a cell it can also be the one next to it. */
export interface RowScan {
  has(row: number): boolean;
  /** Marks the rows from `from`, a multiple of 32, to `to` in `out`, whose first bit is the one of `from`. */
  run(from: number, to: number, out: Uint32Array): void;
}

export function createRowScan(
  { x, y }: PositionColumns, mask: RowMask | undefined, grid: DegreeGrid, turns: readonly GridTurn[], hasKernels = true,
): RowScan {
  const { cellHeight, cells, cellWidth, south, west } = grid;
  const [min, max] = [Math.max(-90, south), Math.min(90, south + INNER_SIZE * cellHeight)];
  const has = (row: number): boolean => {
    const [longitude, latitude] = [x[row]!, y[row]!];
    if (!(latitude >= min && latitude <= max) || !hasPosition(mask ?? null, row)) return false;
    const line = Math.floor((latitude - south) / cellHeight) + 1;
    return turns.some(({ max: east, min: from, shift }) => longitude >= from && longitude <= east &&
      cells[line * GRID_SIZE + Math.floor((longitude - shift - west) / cellWidth) + 1] !== 0);
  };
  const runner = hasKernels && isTyped(x) && isTyped(y) ? createRowRunner({
    args: turns.map(({ max: east, min: from, shift }): RowKernel => ({
      arg: {
        args: [
          ...(mask === undefined ? [] : [{ mask, op: 'mask' } as const]), { max: east, min: from, op: 'range', values: x }, { max, min, op: 'range', values: y },
        ],
        op: 'and',
      },
      op: 'polygon',
      polygon: {
        cellHeight, cells, cellWidth, minX: west + shift - cellWidth, minY: south - cellHeight,
        // No cell needs a closer look.
        outline: { cellHeight: 1, minY: 0, sides: new Float64Array(0), starts: new Uint32Array(1), startsAtLast: false },
        size: GRID_SIZE,
      },
      x, y,
    })),
    op: 'or',
  }) : null;
  return {
    has,
    run(from, to, out) {
      if (runner !== null) {
        runner.run(from, to, out, 0);
        return;
      }
      out.fill(0, 0, Math.ceil((to - from) / 32));
      for (let row = from; row < to; row += 1) if (has(row)) out[(row - from) >>> 5]! |= 1 << (row - from & 31);
    },
  };
}
