import { createRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { limitToValues } from '../../xy-plot/core/selection.js';
import type { XyLinkShape } from '../../xy-plot/engine/linkAdapter.js';
import { findRowsInCells } from '../core/heatmapCells.js';
import {
  isFastScatterPointInPolygon, type FastScatterHeatmapSubplotAggregation, type FastScatterPointColumns,
} from '../core/index.js';
import type { FastScatterPlotInstance } from './types.js';

type Grid = Pick<
  FastScatterHeatmapSubplotAggregation, 'xBinCount' | 'xBinSize' | 'xRange' | 'yBinCount' | 'yBinSize' | 'yRange'
>;

/** @internal A heat map can have other cells by the time the rows are needed. */
export function readHeatmapShape(
  plot: FastScatterPlotInstance, columns: FastScatterPointColumns, shape: XyLinkShape,
): (() => RowMask) | null {
  const aggregation = plot.commands.getAggregation();
  if (aggregation?.kind !== 'heatmap') return null;
  const cells = aggregation.subplots.find(({ plotId }) => plotId === shape.plotId);
  if (cells === undefined) return () => createRowMask([], columns.x.length);
  // Without the counts of the cells, which would stay in memory.
  const { xBinCount, xBinSize, xRange, yBinCount, yBinSize, yRange } = cells;
  return () => selectCells(columns, { xBinCount, xBinSize, xRange, yBinCount, yBinSize, yRange }, shape);
}

/** A heat map selects the whole cells whose center is inside the shape. */
function selectCells(columns: FastScatterPointColumns, cells: Grid, { points, x, y, yKeys }: XyLinkShape): RowMask {
  const { xBinCount, xBinSize, xRange, yBinCount, yBinSize, yRange } = cells;
  const selected = Uint8Array.from({ length: xBinCount * yBinCount }, (_, cell) => {
    const center = {
      x: xRange.min + (cell % xBinCount + 0.5) * xBinSize,
      y: yRange.min + (Math.floor(cell / xBinCount) + 0.5) * yBinSize,
    };
    const inside = points === undefined
      ? center.x >= x.min && center.x <= x.max && center.y >= y.min && center.y <= y.max
      : isFastScatterPointInPolygon(center, points);
    return inside ? 1 : 0;
  });
  const yKey = yKeys[0]!;
  return limitToValues(findRowsInCells({ columns: { x: columns.x }, grid: cells, yValues: columns.y[yKey]! }, selected), columns, yKey);
}
