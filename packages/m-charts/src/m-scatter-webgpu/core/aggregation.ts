import { countBubbleAggregation, snapshotAggregation } from '../../m-scatter/core/aggregation.js';
import { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, type BubbleColumns } from '../../m-scatter/core/bubbles.js';
import type {
  FastScatterBubbleAggregationRequest, FastScatterBubbleAggregationSet, FastScatterPointColumns,
} from '../../m-scatter/core/types.js';
import { runNow } from '../../plot-engine/core/rowWork.js';

export { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT as FAST_SCATTER_WEBGPU_MAX_BUBBLE_AGGREGATES_PER_SUBPLOT };

/** The bubbles that a chart draws: all of them up to a limit, and past it those that are not at the same pixel. */
export function buildFastScatterWebgpuBubbleAggregation(
  columns: BubbleColumns & Pick<FastScatterPointColumns, 'xOrder'>, request: FastScatterBubbleAggregationRequest,
  maxAggregates = MAX_BUBBLE_AGGREGATES_PER_SUBPLOT,
): FastScatterBubbleAggregationSet {
  return snapshotAggregation(runNow(countBubbleAggregation(columns, request, maxAggregates)));
}
