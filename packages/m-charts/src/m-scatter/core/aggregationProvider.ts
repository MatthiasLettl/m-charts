import type { AggregationWork } from './aggregationRun.js';
import { countBubbleAggregation, countHeatmapAggregation } from './aggregation.js';
import { BubbleCache } from './bubbleCache.js';
import { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT } from './bubbles.js';
import type { FastScatterAggregationRequest, FastScatterPointColumns } from './types.js';

/** Counts heat maps and bubbles for one renderer. Call reset when the data or its filter changes. */
export class ScatterAggregationProvider {
  private bubbles = new BubbleCache();

  reset(): void {
    this.bubbles = new BubbleCache();
  }

  start(columns: FastScatterPointColumns, request: FastScatterAggregationRequest): AggregationWork {
    return request.mode === 'heatmap'
      ? countHeatmapAggregation(columns, request)
      : countBubbleAggregation(columns, request, MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, this.bubbles);
  }
}
