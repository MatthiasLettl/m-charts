import { prepareLineBinding } from '../../m-line/engine/clientBinding.js';
import { createLineEngine } from '../../m-line/engine/createLineEngine.js';
import { LineWebgpuRenderer } from '../core/renderer.js';
import type { LineWebgpuPlotInstance, LineWebgpuPlotOptions } from './types.js';

/** Lines and filled areas on WebGPU. */
export function createLineWebgpuPlot(hostElement: HTMLElement, options: LineWebgpuPlotOptions): LineWebgpuPlotInstance {
  const {
    clientView: _clientView, preserveDrawingBuffer: _preserveDrawingBuffer, requestTimestampQuery, sharedGpu, ...engineOptions
  } = options;
  void _clientView;
  void _preserveDrawingBuffer;
  const binding = prepareLineBinding(options);
  let renderer: LineWebgpuRenderer | null = null;
  const plot = createLineEngine(hostElement, { ...engineOptions, columns: binding.columns }, {
    asynchronousReady: true,
    canvasClassName: 'line-plot-engine-canvas line-plot-webgpu-canvas',
    canvasLabel: 'WebGPU line chart canvas',
    canvasRenderer: 'webgpu-lines',
    createRenderer(rendererOptions, _plotOptions, lifecycle) {
      const nextRenderer = new LineWebgpuRenderer({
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
    hostClassName: 'line-plot-engine-host line-plot-webgpu-host',
    setupErrorMessage: 'Unknown line WebGPU renderer setup error.',
  });
  if (renderer === null) {
    const { renderStateMessage } = plot.commands.getRenderSnapshot();
    plot.dispose();
    throw new Error(renderStateMessage ?? 'The WebGPU line renderer was not created.');
  }
  const activeRenderer: LineWebgpuRenderer = renderer;
  binding.attach(plot);
  return Object.assign(plot, {
    getWebgpuDiagnostics: () => activeRenderer.getDiagnostics(),
    interactive: activeRenderer.interactive,
    ready: activeRenderer.ready,
    waitForGpuIdle: () => activeRenderer.waitForGpuIdle(),
  });
}
