import { RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { rowMaskLength, uniteInto, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { ensureSortedUniqueSelectionSourceIndices, findVisibleRows, limitToValues, type RowShape } from './selection.js';
import type { XyColumns, XySeriesRule, XyViewport } from './types.js';
import { getYRange, seriesRows, type XyAxesSubplot } from './yAxes.js';

/** The same brush, in the coordinates of one axis. */
export interface XyAxisShape extends RowShape {
  readonly yAxisId?: string;
  readonly yKeys: readonly string[];
  readonly seriesByYKey?: Readonly<Record<string, XySeriesRule>>;
}

/** Project the outline itself, not just its bounding box. An explicitly targeted axis already has its own coordinates. */
export function projectYShapes(
  plot: XyAxesSubplot, viewport: XyViewport, shape: RowShape, yAxisId?: string, yKey?: string,
): XyAxisShape[] {
  const from = viewport.yByPlot[plot.id]!;
  return plot.yAxes!.flatMap(({ id, yKeys, seriesByYKey }) => {
    if (yAxisId !== undefined && id !== yAxisId) return [];
    const keys = yKey === undefined ? yKeys : yKeys.filter((key) => key === yKey);
    if (!keys.length) return [];
    const to = getYRange(viewport, plot.id, id)!;
    const project = (value: number) => to.min + (value - from.min) / (from.max - from.min) * (to.max - to.min);
    const { points, x, y } = shape;
    const projected = yAxisId !== undefined || to === from ? shape : {
      x, y: { min: project(y.min), max: project(y.max) },
      ...(points && { points: points.map(({ x, y }) => ({ x, y: project(y) })) }),
    };
    return [{ ...projected, yAxisId: id, yKeys: keys, ...(seriesByYKey && { seriesByYKey }) }];
  });
}

/** All hits, including rows hidden by another linked view. */
export function* axisHits(rows: RowMask, columns: XyColumns, shape: XyAxisShape, yKey: string): RowWork<RowMask> {
  const values = limitToValues(rows, columns, yKey);
  const rule = shape.seriesByYKey?.[yKey];
  return rule ? yield* seriesRows(columns, rule, values) : values;
}

/** One mask per axis, even if a row has a value in several columns. */
export class AxisHits {
  private readonly hits = new Map<XyAxisShape, RowMask>();

  add(shape: XyAxisShape, rows: RowMask): void {
    const known = this.hits.get(shape);
    if (known) uniteInto(known, rows);
    else this.hits.set(shape, rows);
  }

  *visible(columns: XyColumns): RowWork<{ rows: Rows; rowsByAxis?: Map<string, Rows>; shapeRows: RowMask }> {
    const byAxis = new Map<string, Rows>();
    let combined: RowMask | undefined;
    let visible: Rows | undefined;
    for (const [shape, hits] of this.hits) {
      // Keep each mask intact. A RowList backed by it may be read much later.
      if (combined) uniteInto(combined, hits);
      else combined = this.hits.size === 1 ? hits : hits.slice();
      visible = yield* findVisibleRows(hits, columns);
      if (!(visible instanceof RowList) && (shape.yAxisId !== undefined || shape.yKeys.length > 1)) {
        visible = ensureSortedUniqueSelectionSourceIndices(visible);
      }
      if (shape.yAxisId !== undefined) byAxis.set(shape.yAxisId, visible);
    }
    const shapeRows = combined ?? new Uint32Array(rowMaskLength(columns.x.length));
    const union = this.hits.size === 1 ? visible! : yield* findVisibleRows(shapeRows, columns);
    const rows = this.hits.size > 1 && !(union instanceof RowList) ? ensureSortedUniqueSelectionSourceIndices(union) : union;
    return { rows, shapeRows, ...(byAxis.size && { rowsByAxis: byAxis }) };
  }
}
