import { prepareScatterBinding } from './clientBinding.js';
import { createWebGlContextLifecycle } from '../../plot-engine/core/index.js';
import { FastScatterWebglRenderer } from '../core/index.js';
import { createFastScatterEngine } from './createScatterEngine.js';
import type {
  FastScatterEngineOptions,
  FastScatterPlotInstance,
  FastScatterPlotOptions,
} from './types.js';

const WEBGL_UNAVAILABLE_MESSAGE =
  'WebGL2 is unavailable in this browser. Use a browser or device with WebGL2 enabled.';

export function createFastScatterPlot(
  hostElement: HTMLElement,
  options: FastScatterPlotOptions,
): FastScatterPlotInstance {
  return createScatterGlWithStyles(hostElement, options, options.columns);
}

/** @internal Keep the original column identity when styles arrive separately. */
export function createScatterGlWithStyles(
  hostElement: HTMLElement,
  options: FastScatterPlotOptions,
  styledColumns: FastScatterPlotOptions['columns'],
): FastScatterPlotInstance {
  const binding = prepareScatterBinding(options, styledColumns);
  // The functions below stay as long as the plot. All options would keep its first rows.
  const { aggregationBackend, columns } = options;
  let renderer: FastScatterWebglRenderer | undefined;
  const plot = createFastScatterEngine(hostElement, binding ? {
    ...options, columns: binding.initial.interactionColumns, ...binding.initialOptions,
  } : { ...options, columns: styledColumns }, {
    assertAvailable(currentOptions) {
      if ((currentOptions as FastScatterPlotOptions).forceWebglUnavailable) {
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
    canvasClassName: 'scatter-fast-engine-canvas',
    canvasLabel: 'WebGL2 scatter-fast point canvas',
    canvasRenderer: 'webgl2-points',
    contextLostMessage: 'WebGL2 context lost; waiting for restore.',
    contextRestoreErrorMessage: 'Unknown scatter-fast WebGL2 renderer restore error.',
    createRenderer(rendererOptions, currentOptions: FastScatterEngineOptions) {
      const webglOptions = currentOptions as FastScatterPlotOptions;
      const rendererFactory =
        webglOptions.rendererFactory ??
        ((factoryOptions) => renderer = new FastScatterWebglRenderer(factoryOptions));
      return rendererFactory({
        ...rendererOptions,
        aggregationBackend,
        preserveDrawingBuffer: webglOptions.preserveDrawingBuffer,
      });
    },
    hostClassName: 'scatter-fast-engine-host',
    setupErrorMessage: 'Unknown scatter-fast WebGL2 renderer setup error.',
  });
  binding?.attach(plot);
  if (!binding && styledColumns !== columns) {
    const update = plot.update.bind(plot);
    const styled = new WeakMap([[columns, styledColumns]]);
    plot.update = (next) => update(next.columns !== undefined && styled.has(next.columns) ? { ...next, columns: styled.get(next.columns) } : next);
  }
  plot.use(() => () => { renderer = undefined; });
  return Object.assign(plot, {
    getAggregationDiagnostics: () => renderer?.getAggregationDiagnostics(),
    getGpuInfo: () => renderer?.getGpuInfo() ?? {},
  });
}
