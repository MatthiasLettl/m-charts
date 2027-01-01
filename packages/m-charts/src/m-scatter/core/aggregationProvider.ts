import { getRows, getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { countBubbleAggregation, countHeatmapAggregation } from './aggregation.js';
import { BubbleCache, type BubbleHelp } from './bubbleCache.js';
import type { BubblePlaces } from './bubblePlaces.js';
import { getBubbleSource, prepareBubbleInstances } from './bubbleLayer.js';
import { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, MAX_LIVE_BUBBLES } from './bubbles.js';
import type { CountedHeatmapRows, HeatmapCounter } from './heatmap.js';
import { SelectedRows, type SelectionBits } from './selectionBits.js';
import type {
  FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterBubbleAggregationSet, FastScatterPointColumns,
} from './types.js';

/** What the graphics card can do for the counts. */
export interface ScatterAggregationHelp extends BubbleHelp {
  readonly countHeatmap: HeatmapCounter;
}

/**
 * Counts heat maps and bubbles for one renderer. Call reset when the data changes, append when
 * it only has more rows, and forgetFilter when it only shows other ones.
 */
export class ScatterAggregationProvider {
  private heatmaps = new Map<string, CountedHeatmapRows>();
  private selectedRows = new SelectedRows(true);
  private places = new Map<string, BubblePlaces>();
  private bubbles = new BubbleCache(true, this.selectedRows, this.places);

  reset(): void {
    this.places = new Map();
    this.forgetFilter();
  }

  append(): void {
    this.places = new Map();
    this.bubbles = new BubbleCache(true, this.selectedRows, this.places, this.bubbles);
  }

  forgetFilter(): void {
    this.heatmaps = new Map();
    this.forgetBubbles();
  }

  private forgetBubbles(): void {
    this.selectedRows = new SelectedRows(true);
    this.bubbles = new BubbleCache(true, this.selectedRows, this.places);
  }

  /** Names the same values in other arrays. */
  renameValues(find: <V>(values: V) => V): void {
    this.selectedRows.renameValues(find);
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
      : countBubbles(columns, request, this.bubbles, help);
  }
}

/** One frame, for counts that take no time worth mentioning. */
const FRAME_MS = 16;

/** How long a stream waits for its next picture, so that counting takes a small part of the time. `longMs` is for pictures of many marks. */
export function getStreamPreviewMs(last: FastScatterAggregationSet | null, longMs: number): number {
  if (last === null) return longMs;
  const hasFewMarks = last.kind === 'heatmap' || last.totalAggregateCount <= MAX_LIVE_BUBBLES;
  return Math.max(hasFewMarks ? FRAME_MS : longMs, last.metrics.aggregateBuildMs * 4);
}

function* countBubbles(
  columns: FastScatterPointColumns, request: Extract<FastScatterAggregationRequest, { mode: 'bubble' }>, cache: BubbleCache, help?: BubbleHelp,
): RowWork<FastScatterAggregationSet> {
  const aggregation = yield* countBubbleAggregation(columns, request, MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, cache, help);
  yield* prepareBubbles(aggregation, request);
  return aggregation;
}

/** Writes what a renderer needs to draw them. */
export function* prepareBubbles(
  { subplots }: FastScatterBubbleAggregationSet, request: Extract<FastScatterAggregationRequest, { mode: 'bubble' }>,
): RowWork<void> {
  for (const [index, subplot] of subplots.entries()) {
    const { yRange } = request.subplots[index] ?? { yRange: request.xRange };
    yield* prepareBubbleInstances(getBubbleSource(subplot, request.xRange, yRange));
  }
}
