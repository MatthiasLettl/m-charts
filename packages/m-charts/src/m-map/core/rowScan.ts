import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { isTyped } from './mapKernels.js';
import type { PositionColumns } from './pointOrder.js';
import { hasPosition } from './spatialOrder.js';

/** Cells of a grid in each direction. The outermost ones repeat their neighbors, since a row at the end of the grid can get there. */
const GRID_SIZE = 1024;
const INNER_SIZE = GRID_SIZE - 2;
/** The numbers of a cell are rounded, so a row can be this part of a cell outside of it. */
const ROUNDING = 1 / 8;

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
   * starts at `west`. Rows of a cell can be up to `ROUNDING` outside of it.
   */
  fill(fillLine: (south: number, north: number, cells: Uint8Array) => void): void {
    const { cellHeight, cells, south } = this;
    for (let line = 1; line <= INNER_SIZE; line += 1) {
      const own = cells.subarray(line * GRID_SIZE, (line + 1) * GRID_SIZE);
      const start = south + (line - 1) * cellHeight;
      fillLine(start - cellHeight * ROUNDING, start + cellHeight * (1 + ROUNDING), own.subarray(1, INNER_SIZE + 1));
      own[0] = own[1]!;
      own[GRID_SIZE - 1] = own[INNER_SIZE]!;
    }
    cells.copyWithin(0, GRID_SIZE, 2 * GRID_SIZE);
    cells.copyWithin((GRID_SIZE - 1) * GRID_SIZE, INNER_SIZE * GRID_SIZE, (INNER_SIZE + 1) * GRID_SIZE);
  }
}

/** Longitudes of the table for a grid, which can be on another turn around the world. */
export interface GridTurn {
  readonly max: number;
  readonly min: number;
  /** Degrees to add to the ones of the grid. */
  readonly shift: number;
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
  const north = south + INNER_SIZE * cellHeight;
  const has = (row: number): boolean => {
    const [longitude, latitude] = [x[row]!, y[row]!];
    if (!(latitude >= south && latitude <= north) || !hasPosition(mask ?? null, row)) return false;
    const line = Math.floor((latitude - south) / cellHeight) + 1;
    return turns.some(({ max, min, shift }) => longitude >= min && longitude <= max &&
      cells[line * GRID_SIZE + Math.floor((longitude - shift - west) / cellWidth) + 1] !== 0);
  };
  const runner = hasKernels && isTyped(x) && isTyped(y) ? createRowRunner({
    args: turns.map(({ max, min, shift }): RowKernel => ({
      arg: {
        args: [
          ...(mask === undefined ? [] : [{ mask, op: 'mask' } as const]), { max, min, op: 'range', values: x }, { max: north, min: south, op: 'range', values: y },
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
