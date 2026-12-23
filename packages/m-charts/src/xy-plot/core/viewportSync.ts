import type {
  XyPlotSpec,
  XyRange,
  XyViewport,
} from './types.js';

export interface XyViewportSyncSummary {
  changedYPlotIds: string[];
  unchangedYPlotIds: string[];
  xChanged: boolean;
}

const RANGE_EPSILON = 1e-9;

export function summarizeXyViewportSync(
  previous: XyViewport,
  next: XyViewport,
  spec: XyPlotSpec,
): XyViewportSyncSummary {
  const changedYPlotIds: string[] = [];
  const unchangedYPlotIds: string[] = [];

  for (const plot of spec.plots) {
    const previousRange = previous.yByPlot[plot.id];
    const nextRange = next.yByPlot[plot.id];

    if (previousRange === undefined || nextRange === undefined) {
      changedYPlotIds.push(plot.id);
      continue;
    }

    if (areXyRangesEqual(previousRange, nextRange)) {
      unchangedYPlotIds.push(plot.id);
    } else {
      changedYPlotIds.push(plot.id);
    }
  }

  return {
    changedYPlotIds,
    unchangedYPlotIds,
    xChanged: !areXyRangesEqual(previous.x, next.x),
  };
}

export function createXyViewportWithSharedX(
  viewport: XyViewport,
  x: XyRange,
): XyViewport {
  return {
    x,
    yByPlot: viewport.yByPlot,
  };
}

export function areXyRangesEqual(
  first: XyRange,
  second: XyRange,
): boolean {
  return (
    Math.abs(first.min - second.min) <= RANGE_EPSILON &&
    Math.abs(first.max - second.max) <= RANGE_EPSILON
  );
}
