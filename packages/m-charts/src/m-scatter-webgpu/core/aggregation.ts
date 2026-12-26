import { countBubbleAggregation, snapshotAggregation } from '../../m-scatter/core/aggregation.js';
import { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT, type BubbleColumns } from '../../m-scatter/core/bubbles.js';
import type { FastScatterBubbleAggregationRequest, FastScatterBubbleAggregationSet } from '../../m-scatter/core/types.js';
import { runNow } from '../../plot-engine/core/rowWork.js';

export { MAX_BUBBLE_AGGREGATES_PER_SUBPLOT as FAST_SCATTER_WEBGPU_MAX_BUBBLE_AGGREGATES_PER_SUBPLOT };

/** The bubbles that a chart draws: all of them up to a limit, and past it those that are not at the same pixel. */
export function buildFastScatterWebgpuBubbleAggregation(
  columns: BubbleColumns, request: FastScatterBubbleAggregationRequest,
  maxAggregates = MAX_BUBBLE_AGGREGATES_PER_SUBPLOT,
): FastScatterBubbleAggregationSet {
  const { color, colorFormat } = columns;
  // Places and counts do not need the colors, so a wrong format is no error here.
  const isReadable = color instanceof Uint32Array ? colorFormat === 'rgba32' : colorFormat !== 'rgba32';
  return snapshotAggregation(runNow(countBubbleAggregation(isReadable ? columns : { ...columns, color: undefined }, request, maxAggregates)));
}
