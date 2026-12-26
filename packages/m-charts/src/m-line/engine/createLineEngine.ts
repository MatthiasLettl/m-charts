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
    { ...lineChart, getHoverKey: createHoverKeys() },
  );
  const update = plot.update.bind(plot);
  plot.update = (next) => {
    const { columns, hoverSourceIndex, spec } = next as LinePlotUpdateOptions;
    const { getLines, getStateSnapshot } = plot.commands as LinePlotCommands;
    // The last hover has the values of its lines, which can be different or gone afterwards.
    const isHovered = (spec !== undefined || columns !== undefined) && hoverSourceIndex === undefined &&
      getStateSnapshot().hoverSourceIndex != null;
    const getLineKeys = () => isHovered ? JSON.stringify(getLines().map(({ lineId, plotId }) => [plotId, lineId])) : '';
    const before = getLineKeys();
    update(spec === undefined ? next : { ...next, spec: resolveLineSpec(spec) });
    if (!isHovered) return;
    if (getLineKeys() === before) plot.commands.setHoverSourceIndex(getStateSnapshot().hoverSourceIndex);
    else plot.commands.clearHover();
  };
  return plot as unknown as LinePlotInstance;
}

/** Two hovers in a row have the same key when they show the same. A text with the values of thousands of lines takes much longer. */
function createHoverKeys(): (hover: XyHoverEvent) => string {
  let last: LineHoverEvent | null = null;
  let key = 0;
  return (hover) => {
    const next = hover as LineHoverEvent;
    if (last !== next && (last === null || !isSameHover(last, next))) key += 1;
    last = next;
    return String(key);
  };
}

function isSameHover(left: LineHoverEvent, right: LineHoverEvent): boolean {
  return left.line.lineId === right.line.lineId && left.values.length === right.values.length && left.values.every((value, index) => {
    const { color, label, lineId, plotId, x, y } = right.values[index]!;
    return value.x === x && value.y === y && value.lineId === lineId && value.plotId === plotId && value.label === label &&
      (value.color === color || value.color.every((channel, at) => channel === color[at]));
  });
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
