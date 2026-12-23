import { createXyEngine } from '../../xy-plot/engine/createXyEngine.js';
import type { XyChart, XyEngineBackend } from '../../xy-plot/engine/types.js';
import type { XyHoverEvent } from '../../xy-plot/core/types.js';
import type { LineRenderer, LineRendererOptions } from '../core/lineRenderer.js';
import { calculateLineDomain, getLineYKeys, resolveLineSpec, type ResolvedLineSubplotSpec } from '../core/spec.js';
import type { LineColumns, LineHoverEvent } from '../core/types.js';
import type { LinePlotCommands, LineStateSnapshot } from './lineCommands.js';
import type { LineWidthAdjustRequestEvent } from './lineEvents.js';
import type { LineEngineOptions, LinePlotInstance, LinePlotUpdateOptions, LineXyOptions } from './types.js';

export type LineEngineBackend = Omit<XyEngineBackend<LineXyOptions, never, LineRenderer>, 'createRenderer'> & {
  createRenderer(
    options: LineRendererOptions,
    plotOptions: LineXyOptions,
    lifecycle: Parameters<XyEngineBackend<LineXyOptions, never, LineRenderer>['createRenderer']>[2],
  ): LineRenderer;
};

/** Lines and areas on the shared X/Y engine. */
export function createLineEngine(
  hostElement: HTMLElement, options: LineEngineOptions, backend: LineEngineBackend,
): LinePlotInstance {
  const plot = createXyEngine(
    hostElement,
    { ...options, spec: resolveLineSpec(options.spec) } as LineXyOptions,
    backend as unknown as XyEngineBackend<LineXyOptions, LineXyOptions & { canvas: HTMLCanvasElement }, LineRenderer>,
    lineChart,
  );
  const update = plot.update.bind(plot);
  plot.update = (next) => {
    const { spec } = next as LinePlotUpdateOptions;
    if (spec === undefined) {
      update(next);
      return;
    }
    const { getLines } = plot.commands as LinePlotCommands;
    const getLineKeys = () => getLines().map(({ lineId, plotId }) => JSON.stringify([plotId, lineId])).join();
    const before = getLineKeys();
    update({ ...next, spec: resolveLineSpec(spec) });
    // The last hover has the values of lines that are gone.
    if (getLineKeys() !== before) plot.commands.clearHover();
  };
  return plot as unknown as LinePlotInstance;
}

const lineChart: XyChart<LineXyOptions, LineRenderer> = {
  calculateDomain: (columns, spec) => calculateLineDomain(columns as LineColumns, spec as LineXyOptions['spec']),
  commands: (context): Pick<LinePlotCommands, 'getLines' | 'requestLineWidthAdjust'> => ({
    getLines: () => context.getRenderer()?.getLines() ?? [],
    requestLineWidthAdjust({ delta, lineWidthScale, source = 'command' }) {
      if (context.isDisposed()) return;
      const request: LineWidthAdjustRequestEvent = {
        delta, lineWidthScale: lineWidthScale ?? context.getOptions().lineWidthScale ?? 1, source,
      };
      context.emit('linewidthadjustrequest', request);
    },
  }),
  getHoverKey: (hover: XyHoverEvent) => (hover as LineHoverEvent).line.lineId,
  getYKeys: (plot, yKey) => yKey === undefined ? getLineYKeys(plot as ResolvedLineSubplotSpec) : [yKey],
  hoverAtPoint(request, context) {
    const startedAt = performance.now();
    const hover = context.getRenderer()?.lookup(request) ?? null;
    return {
      hover,
      metrics: {
        detail: {
          candidateCount: hover?.candidateCount ?? 0,
          distancePx: hover?.distancePx ?? null,
          lineId: hover?.line.lineId ?? null,
          operation: 'nearest-line-lookup',
          plotId: hover?.point.plotId ?? null,
          sourceIndex: hover?.point.sourceIndex ?? null,
        },
        durationMs: performance.now() - startedAt,
      },
    };
  },
  hoverAtRow: (row, plotId, context) => context.getRenderer()?.getRowHover(row, plotId) ?? null,
  name: 'Line',
  overlayClassName: 'line-plot-engine-overlay',
  stateSnapshot: ({ lineWidthScale = 1, opacityScale = 1, visualizationMode = 'line' }):
  Pick<LineStateSnapshot, 'lineWidthScale' | 'opacityScale' | 'visualizationMode'> =>
    ({ lineWidthScale, opacityScale, visualizationMode }),
  testId: 'line-plot-engine',
};
