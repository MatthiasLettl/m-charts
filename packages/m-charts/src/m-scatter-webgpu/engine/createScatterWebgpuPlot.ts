import { createFastScatterEngine } from '../../m-scatter/engine/createScatterEngine.js';
import { prepareScatterBinding } from '../../m-scatter/engine/clientBinding.js';
import {
  FastScatterWebgpuRenderer,
  unpackFastScatterWebgpuStyleColumns,
} from '../core/index.js';
import type {
  FastScatterWebgpuPlotInstance,
  FastScatterWebgpuPlotOptions,
} from './types.js';

export function createFastScatterWebgpuPlot(
  hostElement: HTMLElement,
  options: FastScatterWebgpuPlotOptions,
): FastScatterWebgpuPlotInstance {
  let renderer: FastScatterWebgpuRenderer | null = null;
  const {
    aggregationBackend,
    clientView,
    forceWebglUnavailable: _forceWebglUnavailable,
    indexedStyle,
    packedStyles,
    pointCapacity,
    preserveDrawingBuffer: _preserveDrawingBuffer,
    requestTimestampQuery,
    rendererFactory: _rendererFactory,
    sharedGpu,
    ...scatterOptions
  } = options;
  void _forceWebglUnavailable;
  void _preserveDrawingBuffer;
  void _rendererFactory;
  const sourceColumns = scatterOptions.columns;
  const clientViewSourceColumns = clientView === undefined ? sourceColumns :
    resolveScatterStyleColumns(sourceColumns, packedStyles, indexedStyle);
  const binding = prepareScatterBinding({ ...scatterOptions, clientView }, clientViewSourceColumns);
  // The functions below stay as long as the plot, and would keep the first rows after others have replaced them.
  const boundColumns = binding && sourceColumns;
  const plot = createFastScatterEngine(hostElement, {
    ...scatterOptions,
    columns: binding?.initial.interactionColumns ?? sourceColumns,
    ...binding?.initialOptions,
    visualizationMode: scatterOptions.visualizationMode ?? 'points',
  }, {
    asynchronousReady: true,
    canvasClassName: 'scatter-fast-engine-canvas scatter-fast-webgpu-canvas',
    canvasLabel: 'WebGPU high-performance scatter canvas',
    canvasRenderer: `webgpu-${scatterOptions.visualizationMode ?? 'points'}`,
    createRenderer(rendererOptions, _plotOptions, lifecycle) {
      const nextRenderer = new FastScatterWebgpuRenderer({
        ...rendererOptions,
        aggregationBackend,
        dataDomain: _plotOptions.dataDomain,
        indexedStyle,
        initialClientView: binding?.initial,
        lifecycle: {
          onContextLost: (info) => lifecycle.onContextLost(JSON.stringify({
            backend: 'webgpu',
            message: info.message,
            reason: info.reason,
          })),
          onContextRestored: () => lifecycle.onContextRestored(JSON.stringify({
            backend: 'webgpu',
          })),
          onError: (error) => lifecycle.onError(error),
          onRecovered: () => lifecycle.onReady(),
        },
        packedStyles,
        pointCapacity,
        requestTimestampQuery,
        sharedGpu,
        sourceColumns: boundColumns,
      });
      renderer = nextRenderer;
      void nextRenderer.interactive.then(
        () => lifecycle.onReady(),
        (error: unknown) => lifecycle.onError(error),
      );
      return nextRenderer;
    },
    hostClassName: 'scatter-fast-engine-host scatter-fast-webgpu-host',
    setupErrorMessage: 'Unknown scatter WebGPU renderer setup error.',
  });

  if (renderer === null) {
    plot.dispose();
    throw new Error('The WebGPU scatter renderer was not created.');
  }
  const activeRenderer: FastScatterWebgpuRenderer = renderer;
  binding?.attach(plot, (evaluation) => { void activeRenderer.applyClientView(evaluation); });
  return Object.assign(plot, {
    waitForGpuIdle: () => activeRenderer.waitForGpuIdle(),
    getWebgpuDiagnostics: () => activeRenderer.getDiagnostics(),
    interactive: activeRenderer.interactive,
    ready: activeRenderer.ready,
  });
}

export const createScatterWebgpuPlot = createFastScatterWebgpuPlot;
export const createFastScatterPlot = createFastScatterWebgpuPlot;
export const createScatterPlot = createFastScatterWebgpuPlot;

/** @internal Resolve the same base styles for client composition or WebGL2. */
export function resolveScatterStyleColumns(
  sourceColumns: FastScatterWebgpuPlotOptions['columns'],
  packedStyles: FastScatterWebgpuPlotOptions['packedStyles'],
  indexedStyle?: boolean,
) {
  const expandedPackedStyles = packedStyles !== undefined &&
    'data' in packedStyles
    ? unpackFastScatterWebgpuStyleColumns(packedStyles, sourceColumns.x.length)
    : undefined;
  const indexedBase = indexedStyle === true && packedStyles === undefined &&
    sourceColumns.color === undefined && sourceColumns.opacity === undefined && sourceColumns.rotation === undefined && sourceColumns.rotationRadians === undefined && sourceColumns.shape === undefined && sourceColumns.size === undefined
    ? createIndexedClientBase(sourceColumns.x.length) : undefined;
  return indexedBase !== undefined ? { ...sourceColumns, ...indexedBase } : expandedPackedStyles !== undefined
    ? {
        ...sourceColumns,
        ...expandedPackedStyles,
      }
    : sourceColumns;
}

function createIndexedClientBase(count: number) {
  return {
    color: Uint32Array.from({ length: count }, (_, i) => (((35 + (i * 17) % 190) << 24) | ((55 + (i * 29) % 170) << 16) | ((75 + (i * 43) % 160) << 8) | 235) >>> 0),
    colorFormat: 'rgba32' as const,
    opacity: Float32Array.from({ length: count }, (_, i) => 0.36 + (i % 5) * 0.13),
    shape: Uint8Array.from({ length: count }, (_, i) => i % 5),
    rotation: Float32Array.from({ length: count }, (_, i) => (i % 360) / 180 * Math.PI),
    size: Float32Array.from({ length: count }, (_, i) => 2 + (i % 7) * 0.5),
  };
}
