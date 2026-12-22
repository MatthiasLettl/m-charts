import { prepareHistogramBinding } from './clientBinding.js';
import { createWebGlContextLifecycle } from '../../plot-engine/core/index.js';
import {
  HistogramWebglRenderer,
  buildHistogramAggregation,
  prepareHistogramAggregationState,
} from '../core/index.js';
import { AutoHistogramAggregationProvider } from './aggregationProvider.js';
import { createHistogramEngine } from './createHistogramEngine.js';
import type { HistogramPlotInstance, HistogramPlotOptions } from './types.js';

const WEBGL_UNAVAILABLE_MESSAGE =
  'WebGL2 is unavailable in this browser. Use a browser or device with WebGL2 enabled.';

export function createHistogramPlot(
  hostElement: HTMLElement,
  options: HistogramPlotOptions,
): HistogramPlotInstance {
  const binding = prepareHistogramBinding(options);
  const aggregationProvider = options.aggregationBackend === undefined
    ? undefined
    : new AutoHistogramAggregationProvider(options.aggregationBackend);
  let renderer: HistogramWebglRenderer | undefined;
  const plot = createHistogramEngine(hostElement, { ...options, ...binding?.initial }, {
    aggregationProvider: aggregationProvider ?? {
      binSizeScope: 'parameter',
      build: buildHistogramAggregation,
      dispose: () => {},
      prepare: prepareHistogramAggregationState,
    },
    assertAvailable(currentOptions) {
      if (currentOptions.forceWebglUnavailable) {
        throw new Error(WEBGL_UNAVAILABLE_MESSAGE);
      }
    },
    attachContextLifecycle(canvas, handlers) {
      return createWebGlContextLifecycle(canvas, {
        onLost: handlers.onLost,
        onRestored: handlers.onRestored,
        preventDefaultOnLost: true,
      });
    },
    canvasClassName: 'histogram-fast-engine-canvas',
    canvasLabel: 'WebGL2 histogram canvas',
    canvasRenderer: 'webgl2-histogram',
    contextLostMessage: 'WebGL2 context lost; waiting for restore.',
    contextRestoreErrorMessage: 'Unknown histogram WebGL2 renderer restore error.',
    createRenderer(rendererOptions, currentOptions) {
      const rendererFactory =
        currentOptions.rendererFactory ??
        ((factoryOptions) => renderer = new HistogramWebglRenderer(factoryOptions));
      return rendererFactory({
        ...rendererOptions,
        preserveDrawingBuffer: currentOptions.preserveDrawingBuffer,
      });
    },
    hostClassName: 'histogram-fast-engine-host',
    setupErrorMessage: 'Unknown histogram WebGL2 renderer setup error.',
  });
  binding?.attach(plot);
  plot.use(() => () => { renderer = undefined; });
  return Object.assign(plot, {
    getGpuInfo: () => renderer?.getGpuInfo() ?? {},
    ...(aggregationProvider && { getAggregationDiagnostics: () => aggregationProvider.getDiagnostics() }),
  });
}
