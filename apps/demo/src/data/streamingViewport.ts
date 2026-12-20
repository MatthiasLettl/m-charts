import type { StreamingViewportController } from '@matthiaslettl/m-charts';

export function getStreamingViewport(plot: object | null): StreamingViewportController<unknown> | null {
  return plot !== null && 'streaming' in plot
    ? plot.streaming as StreamingViewportController<unknown>
    : null;
}
