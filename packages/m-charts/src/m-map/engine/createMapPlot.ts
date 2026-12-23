import { createWebGlContextLifecycle } from '../../plot-engine/core/index.js';
import { MapWebglRenderer } from '../core/webglRenderer.js';
import { prepareMapBinding } from './clientBinding.js';
import { createMapEngine } from './createMapEngine.js';
import type { MapPlotInstance, MapPlotOptions } from './types.js';

/**
 * Points, paths and directions on a map with WebGL2. `createMapPlot` of
 * `m-charts/plots` picks the renderer instead.
 */
export function createMapPlot(hostElement: HTMLElement, options: MapPlotOptions): MapPlotInstance {
  const { clientView: _clientView, preserveDrawingBuffer, ...engineOptions } = options;
  void _clientView;
  const binding = prepareMapBinding(options);
  let renderer: MapWebglRenderer | undefined;
  const plot = createMapEngine(hostElement, { ...engineOptions, columns: binding.columns }, {
    attachContextLifecycle: (canvas, { onLost, onRestored }) =>
      createWebGlContextLifecycle(canvas, { onLost, onRestored, preventDefaultOnLost: true }),
    canvasClassName: 'map-plot-canvas',
    canvasLabel: 'WebGL2 map canvas',
    canvasRenderer: 'webgl2-map',
    contextLostMessage: 'WebGL2 context lost; waiting for restore.',
    createRenderer: (rendererOptions) => renderer = new MapWebglRenderer({ ...rendererOptions, preserveDrawingBuffer }),
    hostClassName: 'map-plot-host',
  });
  binding.attach(plot);
  plot.use(() => () => { renderer = undefined; });
  return Object.assign(plot, { getGpuInfo: () => renderer?.getGpuInfo() ?? {} });
}
