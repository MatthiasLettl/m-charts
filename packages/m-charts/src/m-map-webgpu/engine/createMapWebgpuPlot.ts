import { prepareMapBinding } from '../../m-map/engine/clientBinding.js';
import { createMapEngine } from '../../m-map/engine/createMapEngine.js';
import { MapWebgpuRenderer } from '../core/renderer.js';
import type { MapWebgpuPlotInstance, MapWebgpuPlotOptions } from './types.js';

/** Points, paths and directions on a map with WebGPU. */
export function createMapWebgpuPlot(hostElement: HTMLElement, options: MapWebgpuPlotOptions): MapWebgpuPlotInstance {
  const {
    clientView: _clientView, preserveDrawingBuffer: _preserveDrawingBuffer, requestTimestampQuery, sharedGpu, ...engineOptions
  } = options;
  void _clientView;
  void _preserveDrawingBuffer;
  const binding = prepareMapBinding(options);
  let renderer: MapWebgpuRenderer | null = null;
  const plot = createMapEngine(hostElement, { ...engineOptions, columns: binding.columns }, {
    asynchronousReady: true,
    canvasClassName: 'map-plot-canvas map-plot-webgpu-canvas',
    canvasLabel: 'WebGPU map canvas',
    canvasRenderer: 'webgpu-map',
    createRenderer(rendererOptions, lifecycle) {
      const nextRenderer = new MapWebgpuRenderer({
        ...rendererOptions,
        lifecycle: {
          onContextLost: ({ message, reason }) => lifecycle.onContextLost(JSON.stringify({ backend: 'webgpu', message, reason })),
          onContextRestored: () => lifecycle.onContextRestored(JSON.stringify({ backend: 'webgpu' })),
          onError: lifecycle.onError,
        },
        requestTimestampQuery,
        sharedGpu,
      });
      renderer = nextRenderer;
      // The renderer reports a failed start through its lifecycle.
      void nextRenderer.interactive.then(lifecycle.onReady, () => {});
      return nextRenderer;
    },
    hostClassName: 'map-plot-host map-plot-webgpu-host',
  });
  if (renderer === null) {
    const { renderStateMessage } = plot.commands.getRenderSnapshot();
    plot.dispose();
    throw new Error(renderStateMessage ?? 'The WebGPU map renderer was not created.');
  }
  const activeRenderer: MapWebgpuRenderer = renderer;
  binding.attach(plot);
  return Object.assign(plot, {
    getWebgpuDiagnostics: () => activeRenderer.getDiagnostics(),
    interactive: activeRenderer.interactive,
    ready: activeRenderer.ready,
    waitForGpuIdle: () => activeRenderer.waitForGpuIdle(),
  });
}
