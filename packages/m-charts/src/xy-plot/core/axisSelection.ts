import { RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, createRowMask, rowMaskLength, uniteInto, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { ensureSortedUniqueSelectionSourceIndices, findVisibleRows, limitToValues, mergeRows, type RowShape } from './selection.js';
import { axisToPixel, pixelToAxis } from './transforms.js';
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
    const project = (value: number) => pixelToAxis(axisToPixel(value, from, 0, 1), to, 0, 1);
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

export interface AxisRows {
  visible: Rows;
  /** Links can hide some of the rows and show them again before the next gesture. */
  all: RowMask;
}

/** Reconcile the previous hits with the link's current selection, then add the new hits. */
export function appendAxisRows(
  active: Map<string, AxisRows>, added: ReadonlyMap<string, AxisRows> | undefined, linked: Rows | undefined, count: number,
): void {
  if (active.size && linked) {
    const mask = linked instanceof RowList ? linked.mask : createRowMask(linked, count);
    for (const hit of active.values()) hit.visible = new RowList(combineRowMasks(mask, hit.all, 'intersect'), count);
  }
  for (const [id, hit] of added ?? []) {
    const before = active.get(id);
    if (!before) {
      active.set(id, hit);
      continue;
    }
    const visible = mergeRows(before.visible, hit.visible);
    const same = (entry: AxisRows) => entry.visible instanceof RowList && entry.visible.mask === entry.all;
    const [long, short] = before.all.length > hit.all.length ? [before, hit] : [hit, before];
    const all = visible instanceof RowList && same(before) && same(hit) ? visible.mask : combineRowMasks(long.all, short.all, 'union');
    active.set(id, { all, visible });
  }
}

/** One mask per axis, even if a row has a value in several columns. */
export class AxisHits {
  private readonly hits = new Map<XyAxisShape, RowMask>();

  constructor(private readonly shapes: readonly XyAxisShape[]) {}

  add(shape: XyAxisShape, rows: RowMask): void {
    const known = this.hits.get(shape);
    if (known) uniteInto(known, rows);
    else this.hits.set(shape, rows);
  }

  *visible(columns: XyColumns): RowWork<{ rows: Rows; rowsByAxis?: Map<string, AxisRows>; shapeRows: RowMask }> {
    const byAxis = new Map<string, AxisRows>();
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
      if (shape.yAxisId !== undefined) byAxis.set(shape.yAxisId, { all: hits, visible });
    }
    // A lasso with too few vertices has no searches but still identifies its axes.
    for (const shape of this.shapes) {
      if (shape.yAxisId !== undefined && !this.hits.has(shape)) {
        byAxis.set(shape.yAxisId, { all: new Uint32Array(0), visible: new Uint32Array(0) });
      }
    }
    const shapeRows = combined ?? new Uint32Array(rowMaskLength(columns.x.length));
    const union = this.hits.size === 1 ? visible! : yield* findVisibleRows(shapeRows, columns);
    const rows = this.hits.size > 1 && !(union instanceof RowList) ? ensureSortedUniqueSelectionSourceIndices(union) : union;
    return { rows, shapeRows, ...(byAxis.size && { rowsByAxis: byAxis }) };
  }
}
