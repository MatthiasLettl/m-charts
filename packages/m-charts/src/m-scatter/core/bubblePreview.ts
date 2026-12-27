import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { getRows, getRowsCount } from '../../client-data-view/core/rowList.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { countBubbleAggregation } from './aggregation.js';
import { prepareBubbles } from './aggregationProvider.js';
import type { FastScatterAggregationRequest, FastScatterBubbleAggregationSet, FastScatterPointColumns } from './types.js';

type BubbleRequest = Extract<FastScatterAggregationRequest, { mode: 'bubble' }>;

/** Charts with fewer rows count them before anybody notices. */
const MIN_ROWS = 1_000_000;
const SAMPLED_ROWS = 100_000;
/** Rows of large charts are far apart in memory, so reading the whole sample could take a second. */
const SAMPLE_MS = 8;
const ROUNDS = 100;

/**
 * Bubbles of a sample, to look at until all rows are counted for the first time.
 * Only for the picture, since the counts are estimates. Null when it is not needed.
 */
export function createBubblePreview(
  columns: FastScatterPointColumns, request: FastScatterAggregationRequest,
): RowWork<FastScatterBubbleAggregationSet> | null {
  return request.mode !== 'bubble' || columns.x.length < MIN_ROWS || getRowsCount(getRows(request, 'selectedSourceIndices')) > 0 ? null
    : countSample(columns, request);
}

function* countSample(columns: FastScatterPointColumns, request: BubbleRequest): RowWork<FastScatterBubbleAggregationSet> {
  const rowCount = columns.x.length;
  const columnsOfPlots = [...new Set(request.subplots.map(({ yKey }) => yKey))].flatMap((yKey) => {
    const values = columns.y[yKey];
    return values === undefined ? [] : [{ sample: new Float64Array(SAMPLED_ROWS), values, yKey }];
  });
  const x = new Float64Array(SAMPLED_ROWS);
  let workMs = 0;
  let count = 0;
  // Every round goes through the whole chart.
  for (let round = 0; round < ROUNDS && (round === 0 || workMs < SAMPLE_MS); round += 1) {
    const startedAt = performance.now();
    for (let index = round; index < SAMPLED_ROWS; index += ROUNDS) {
      // One row at a different place of every part, so that no pattern in the order of the rows shows.
      const place = (Math.imul(index, 0x9e37_79b1) >>> 0) / 2 ** 32;
      const row = Math.min(rowCount - 1, Math.floor((index + place) / SAMPLED_ROWS * rowCount));
      // Rows without a position are left out.
      x[count] = clientRowIsActive(columns.activeMask, row) ? columns.x[row]! : Number.NaN;
      for (const { sample, values } of columnsOfPlots) sample[count] = values[row]!;
      count += 1;
    }
    workMs += performance.now() - startedAt;
    yield;
  }
  const rowsPerSample = rowCount / count;
  const preview = yield* countBubbleAggregation({
    x: x.subarray(0, count), y: Object.fromEntries(columnsOfPlots.map(({ sample, yKey }) => [yKey, sample.subarray(0, count)])),
  }, request, Infinity);
  for (const { counts } of preview.subplots) {
    // A row without another at its place is most likely alone there.
    for (let index = 0; index < counts.length; index += 1) counts[index] = Math.round((counts[index]! - 1) * rowsPerSample) + 1;
  }
  yield* prepareBubbles(preview, request);
  return preview;
}
