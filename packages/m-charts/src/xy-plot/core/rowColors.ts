import type { RowPainter } from '../../plot-engine/core/rowKernels.js';
import type { XyColumns } from './types.js';

/** Where a client view puts `RowColors` in the columns of a chart. */
const rowColors = Symbol('row colors');

const WINDOW_ROWS = 1024;

/** The colors of many rows as in 0xRRGGBBAA. Only the ones that a chart draws are calculated. */
export class RowColors {
  private first = Infinity;
  private readonly window: Uint32Array;

  constructor(private readonly painter: RowPainter, private readonly length: number) {
    this.window = new Uint32Array(Math.min(WINDOW_ROWS, length));
  }

  /** Quick for rows that are close to the last one. */
  read(row: number): number {
    if (row < this.first || row >= this.first + WINDOW_ROWS) {
      this.first = row - row % WINDOW_ROWS;
      this.painter.paint(this.first, Math.min(this.length, this.first + WINDOW_ROWS), this.window, 0);
    }
    return this.window[row - this.first]!;
  }

  readRows(rows: Uint32Array, out: Uint32Array): void {
    this.painter.paintRows(rows, out);
  }
}

export const setRowColors = (columns: XyColumns, colors: RowColors): XyColumns => Object.assign({ ...columns }, { [rowColors]: colors });

export const getRowColors = (columns: object): RowColors | undefined => (columns as { readonly [rowColors]?: RowColors })[rowColors];
