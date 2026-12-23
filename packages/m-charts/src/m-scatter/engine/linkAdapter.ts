import { createRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { XyLinkShape } from '../../xy-plot/engine/linkAdapter.js';
import { getBinIndex } from '../core/aggregation.js';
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
  const rowCount = columns.x.length;
  const yValues = columns.y[yKeys[0]!]!;
  const rows = new Uint32Array(Math.ceil(rowCount / 32));
  for (let row = 0; row < rowCount; row += 1) {
    const xValue = columns.x[row]!;
    const yValue = yValues[row]!;
    if (!(xValue >= xRange.min && xValue <= xRange.max && yValue >= yRange.min && yValue <= yRange.max)) continue;
    const cell = getBinIndex(yValue, yRange, yBinCount) * xBinCount + getBinIndex(xValue, xRange, xBinCount);
    if (selected[cell] === 1) rows[row >>> 5]! |= 1 << (row & 31);
  }
  return rows;
}
