import { createWebGlContextLifecycle } from '../../plot-engine/core/index.js';
import { LineWebglRenderer } from '../core/webglRenderer.js';
import { prepareLineBinding } from './clientBinding.js';
import { createLineEngine } from './createLineEngine.js';
import type { LinePlotInstance, LinePlotOptions } from './types.js';

/**
 * Lines and filled areas on WebGL2. `createLinePlot` of `m-charts/plots` picks
 * the renderer instead.
 */
export function createLinePlot(hostElement: HTMLElement, options: LinePlotOptions): LinePlotInstance {
  const { clientView: _clientView, preserveDrawingBuffer, ...engineOptions } = options;
  void _clientView;
  const binding = prepareLineBinding(options);
  let renderer: LineWebglRenderer | undefined;
  const plot = createLineEngine(hostElement, { ...engineOptions, columns: binding.columns }, {
    attachContextLifecycle: (canvas, handlers) => createWebGlContextLifecycle(canvas, {
      onLost: handlers.onLost,
      onRestored: handlers.onRestored,
      preventDefaultOnLost: true,
    }),
    canvasClassName: 'line-plot-engine-canvas',
    canvasLabel: 'WebGL2 line chart canvas',
    canvasRenderer: 'webgl2-lines',
    contextLostMessage: 'WebGL2 context lost; waiting for restore.',
    contextRestoreErrorMessage: 'Unknown line WebGL2 renderer restore error.',
    createRenderer: (rendererOptions) =>
      renderer = new LineWebglRenderer({ ...rendererOptions, preserveDrawingBuffer }),
    hostClassName: 'line-plot-engine-host',
    setupErrorMessage: 'Unknown line WebGL2 renderer setup error.',
  });
  binding.attach(plot);
  plot.use(() => () => { renderer = undefined; });
  return Object.assign(plot, { getGpuInfo: () => renderer?.getGpuInfo() ?? {} });
}
