import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { getRows, getRowsCount } from '../../client-data-view/core/rowList.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import { countBubbleAggregation } from './aggregation.js';
import type { FastScatterAggregationRequest, FastScatterBubbleAggregationSet, FastScatterPointColumns } from './types.js';

/** Charts with fewer rows count them before anybody notices. */
const MIN_ROWS = 1_000_000;
const SAMPLED_ROWS = 100_000;

/**
 * Bubbles of a sample, to look at until all rows are counted for the first time.
 * Only for the picture, since the counts are estimates. Null when it is not needed.
 */
export function createBubblePreview(
  columns: FastScatterPointColumns, request: FastScatterAggregationRequest,
): FastScatterBubbleAggregationSet | null {
  const rowCount = columns.x.length;
  if (request.mode !== 'bubble' || rowCount < MIN_ROWS || getRowsCount(getRows(request, 'selectedSourceIndices')) > 0) return null;
  const rowsPerSample = rowCount / SAMPLED_ROWS;
  const rows = Uint32Array.from({ length: SAMPLED_ROWS }, (_, index) => {
    // One row at a different place of every part, so that no pattern in the order of the rows shows.
    const place = (Math.imul(index, 0x9e37_79b1) >>> 0) / 2 ** 32;
    return Math.min(rowCount - 1, Math.floor((index + place) * rowsPerSample));
  });
  const pick = (values: ArrayLike<number>) => Float64Array.from(rows, (row) => values[row]!);
  const preview = runNow(countBubbleAggregation({
    // Rows without a position are left out.
    x: Float64Array.from(rows, (row) => clientRowIsActive(columns.activeMask, row) ? columns.x[row]! : Number.NaN),
    y: Object.fromEntries(request.subplots.flatMap(({ yKey }) => {
      const values = columns.y[yKey];
      return values === undefined ? [] : [[yKey, pick(values)]];
    })),
  }, request, Infinity));
  for (const { counts } of preview.subplots) {
    // A row without another at its place is most likely alone there.
    for (let index = 0; index < counts.length; index += 1) counts[index] = Math.round((counts[index]! - 1) * rowsPerSample) + 1;
  }
  return preview;
}
