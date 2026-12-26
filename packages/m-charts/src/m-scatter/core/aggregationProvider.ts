import { getRows, getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { countBubbleAggregation, countHeatmapAggregation } from './aggregation.js';
import { BubbleCache } from './bubbleCache.js';
import { getBubbleSource, prepareBubbleInstances } from './bubbleLayer.js';
import { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT } from './bubbles.js';
import { SelectedRows, type SelectionBits } from './selectionBits.js';
import type { FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterPointColumns } from './types.js';

/** Counts heat maps and bubbles for one renderer. Call reset when the data or its filter changes. */
export class ScatterAggregationProvider {
  private selectedRows = new SelectedRows();
  private bubbles = new BubbleCache(true, this.selectedRows);

  reset(): void {
    this.selectedRows = new SelectedRows();
    this.bubbles = new BubbleCache(true, this.selectedRows);
  }

  /** Call this when the selection changes, as its array may be an earlier one with other IDs. */
  forgetSelection(): void {
    this.selectedRows.forget();
  }

  findSelectedRows(ids: Rows, columns: FastScatterPointColumns): RowWork<SelectionBits> {
    return this.selectedRows.find(ids, columns);
  }

  start(columns: FastScatterPointColumns, request: FastScatterAggregationRequest): RowWork<FastScatterAggregationSet> {
    if (getRowsCount(getRows(request, 'selectedSourceIndices')) === 0) this.forgetSelection();
    return request.mode === 'heatmap'
      ? countHeatmapAggregation(columns, request, this.selectedRows)
      : countBubbles(columns, request, this.bubbles);
  }
}

function* countBubbles(
  columns: FastScatterPointColumns, request: Extract<FastScatterAggregationRequest, { mode: 'bubble' }>, cache: BubbleCache,
): RowWork<FastScatterAggregationSet> {
  const aggregation = yield* countBubbleAggregation(columns, request, MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, cache);
  for (const [index, subplot] of aggregation.subplots.entries()) {
    const { yRange } = request.subplots[index] ?? { yRange: request.xRange };
    yield* prepareBubbleInstances(getBubbleSource(subplot, request.xRange, yRange));
  }
  return aggregation;
}
