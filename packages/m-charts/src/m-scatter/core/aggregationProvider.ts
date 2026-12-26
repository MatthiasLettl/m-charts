import { getRows, getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { countBubbleAggregation, countHeatmapAggregation } from './aggregation.js';
import { BubbleCache } from './bubbleCache.js';
import type { BubblePlaces, RepeatedRowFinder } from './bubblePlaces.js';
import { getBubbleSource, prepareBubbleInstances } from './bubbleLayer.js';
import { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT } from './bubbles.js';
import type { CountedHeatmapRows, HeatmapCounter } from './heatmap.js';
import { SelectedRows, type SelectionBits } from './selectionBits.js';
import type { FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterPointColumns } from './types.js';

/** What the graphics card can do for the counts. */
export interface ScatterAggregationHelp {
  readonly countHeatmap: HeatmapCounter;
  readonly findRepeatedRows: RepeatedRowFinder;
}

/**
 * Counts heat maps and bubbles for one renderer. Call reset when the data changes, append when
 * it only has more rows, and forgetFilter when it only shows other ones.
 */
export class ScatterAggregationProvider {
  private heatmaps = new Map<string, CountedHeatmapRows>();
  private selectedRows = new SelectedRows();
  private places = new Map<string, BubblePlaces>();
  private bubbles = new BubbleCache(true, this.selectedRows, this.places);

  reset(): void {
    this.heatmaps = new Map();
    this.append();
  }

  append(): void {
    this.places = new Map();
    this.forgetBubbles();
  }

  forgetFilter(): void {
    this.heatmaps = new Map();
    this.forgetBubbles();
  }

  private forgetBubbles(): void {
    this.selectedRows = new SelectedRows();
    this.bubbles = new BubbleCache(true, this.selectedRows, this.places);
  }

  /** Call this when the selection changes, as its array may be an earlier one with other IDs. */
  forgetSelection(): void {
    this.selectedRows.forget();
  }

  findSelectedRows(ids: Rows, columns: FastScatterPointColumns): RowWork<SelectionBits> {
    return this.selectedRows.find(ids, columns);
  }

  start(columns: FastScatterPointColumns, request: FastScatterAggregationRequest, help?: ScatterAggregationHelp): RowWork<FastScatterAggregationSet> {
    if (getRowsCount(getRows(request, 'selectedSourceIndices')) === 0) this.forgetSelection();
    return request.mode === 'heatmap'
      ? countHeatmapAggregation(columns, request, this.selectedRows, this.heatmaps, help?.countHeatmap)
      : countBubbles(columns, request, this.bubbles, help?.findRepeatedRows);
  }
}

/** How long a stream waits for its next picture, so that counting all rows again takes a small part of the time. */
export const getStreamPreviewMs = (last: FastScatterAggregationSet | null, shortestMs: number): number =>
  Math.max(shortestMs, (last?.metrics.aggregateBuildMs ?? 0) * 4);

function* countBubbles(
  columns: FastScatterPointColumns, request: Extract<FastScatterAggregationRequest, { mode: 'bubble' }>, cache: BubbleCache, finder?: RepeatedRowFinder,
): RowWork<FastScatterAggregationSet> {
  const aggregation = yield* countBubbleAggregation(columns, request, MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, cache, finder);
  for (const [index, subplot] of aggregation.subplots.entries()) {
    const { yRange } = request.subplots[index] ?? { yRange: request.xRange };
    yield* prepareBubbleInstances(getBubbleSource(subplot, request.xRange, yRange));
  }
  return aggregation;
}
