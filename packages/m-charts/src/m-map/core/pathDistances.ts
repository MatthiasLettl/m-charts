import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import type { PathColumns } from './pathTable.js';
import { hasPosition } from './spatialOrder.js';

/** Rows whose positions are read together. */
const STEP_ROWS = 65_536;

/** Steps from the start of its path to every row, for patterns that go on from row to row. */
export class PathDistances {
  /** By path the last position and the distance up to there, which is NaN before the first one. */
  private lengths = new Float64Array(0);
  private rowCount = 0;
  private values = new Uint32Array(0);
  private x = new Uint32Array(0);
  private y = new Uint32Array(0);

  /** Only looks at the rows that are new. */
  read({ points, series, seriesCount }: PathColumns): Uint32Array {
    const { rowCount: start } = this;
    const { rowCount } = points;
    if (rowCount === start) return this.values;
    const known = this.lengths.length;
    if (known < seriesCount) {
      [this.lengths, this.x, this.y] = [this.lengths, this.x, this.y].map((values) => extendColumn(values, seriesCount)) as [Float64Array<ArrayBuffer>, Uint32Array<ArrayBuffer>, Uint32Array<ArrayBuffer>];
      this.lengths.fill(NaN, known);
    }
    const { lengths, x: lastX, y: lastY } = this;
    const values = this.values = extendColumn(this.values, rowCount, start);
    for (let from = start - start % 32; from < rowCount; from += STEP_ROWS) {
      const { valid, x, y } = points.readRange(from, Math.min(rowCount, from + STEP_ROWS));
      for (let row = Math.max(start, from); row < Math.min(rowCount, from + STEP_ROWS); row += 1) {
        if (!hasPosition(valid, row - from)) continue;
        const path = series === undefined ? 0 : series[row]!;
        const [px, py] = [x[row - from]!, y[row - from]!];
        const length = lengths[path]!;
        values[row] = lengths[path] = Number.isNaN(length) ? 0 : length + Math.hypot((px - lastX[path]!) | 0, py - lastY[path]!);
        lastX[path] = px;
        lastY[path] = py;
      }
    }
    this.rowCount = rowCount;
    return values;
  }
}
