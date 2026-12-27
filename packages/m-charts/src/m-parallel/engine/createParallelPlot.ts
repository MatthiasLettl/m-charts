import type { ParallelBuffers } from '../core/buffers.js';
import { prepareParallelBinding } from './clientBinding.js';
import {
  createWebGlContextLifecycle,
} from '../../plot-engine/core/index.js';
import { hasRowKernels } from '../../plot-engine/core/rowKernels.js';
import {
  ParallelWebgl2HoverOverlayRenderer,
  ParallelWebgl2SegmentRenderer,
  type ParallelWebgl2DensityDiagnostics,
} from '../core/index.js';
import { createParallelEngine } from './createParallelEngine.js';
import type {
  ParallelFastPlotInstance,
  ParallelFastPlotOptions,
} from './types.js';

const WEBGL_UNAVAILABLE_MESSAGE =
  'WebGL2 is unavailable in this browser. Use a browser or device with WebGL2 enabled.';

const firstPictures = new WeakMap<ParallelFastPlotInstance, () => Promise<void> | undefined>();

export function createParallelFastPlot(
  hostElement: HTMLElement,
  options: ParallelFastPlotOptions,
): ParallelFastPlotInstance {
  return createParallelGl(hostElement, options, 'legacy');
}

/** @internal Expanded legacy buffers use the original nearest-record bindings until zoomed. */
export function createParallelGl(
  hostElement: HTMLElement,
  options: ParallelFastPlotOptions,
  inspection: 'legacy' | 'overlap',
): ParallelFastPlotInstance {
  const binding = prepareParallelBinding(options);
  // Keep the base and hover canvases on the same routing convention. The
  // neutral entry uses adjacent axes even when given legacy expanded buffers.
  // Density counts adjacent axes on either entry.
  const drawsDensity = () => renderer !== null && renderer.renderMode !== 'direct';
  const drawable = (buffers: ParallelBuffers, adjacent = inspection === 'overlap') => adjacent && buffers.webglSegmentBuffers
    ? { ...buffers, webglSegmentBuffers: undefined }
    : buffers;
  let renderer: ParallelWebgl2SegmentRenderer | null = null;
  // The functions below stay as long as the plot. All options would keep its first rows.
  const { aggregationBackend = 'typescript', binResolution, directSegmentLimit, forceWebglUnavailable, renderMode, rendererFactory, representativeRecordLimit } = options;
  const plot = createParallelEngine(
    hostElement,
    {
      ...options,
      buffers: binding?.initial ?? options.buffers,
      baseCanvasClassName:
        options.baseCanvasClassName ??
        'parallel-fast-webgl-canvas parallel-fast-webgl-canvas-base',
      baseCanvasLabel:
        options.baseCanvasLabel ??
        'WebGL2 parallel coordinate segment canvas',
      baseCanvasRenderer: options.baseCanvasRenderer ?? 'webgl2-segments',
      hoverCanvasClassName:
        options.hoverCanvasClassName ??
        'parallel-fast-webgl-canvas parallel-fast-webgl-hover-canvas',
      hoverVisualMode:
        options.hoverVisualMode ?? 'webgl2-hover-overlay-canvas',
      rendererKind: options.rendererKind ?? 'webgl2-segments',
    },
    {
      useLegacyInspection: () => inspection === 'legacy' && !binding && !rendererFactory && !drawsDensity(),
      attachContextLifecycle(canvas, callbacks) {
        return createWebGlContextLifecycle(canvas, {
          onLost(event) {
            renderer = null;
            callbacks.onLost(event);
          },
          onRestored: callbacks.onRestored,
          preventDefaultOnLost: true,
        });
      },
      hoverRendererFactory(canvas, buffers, rendererOptions) {
        return new ParallelWebgl2HoverOverlayRenderer(
          canvas, drawable(buffers, inspection === 'overlap' || drawsDensity()), rendererOptions);
      },
      rendererFactory(canvas, buffers, rendererOptions) {
        if (forceWebglUnavailable) {
          throw new Error(WEBGL_UNAVAILABLE_MESSAGE);
        }
        renderer = new ParallelWebgl2SegmentRenderer(canvas, drawable(buffers), {
          ...rendererOptions, binResolution, directSegmentLimit, renderMode, representativeRecordLimit,
        });
        return renderer;
      },
    },
  );
  binding?.attach(plot);
  plot.use(() => () => { renderer = null; });
  const result = Object.assign(plot, {
    getAggregationDiagnostics: () => ({
      backend: aggregationBackend !== 'typescript' && hasRowKernels() ? 'rust-wasm' as const : 'typescript' as const,
    }),
    getGpuInfo: () => renderer?.getGpuInfo() ?? {},
    getDensityDiagnostics: (): ParallelWebgl2DensityDiagnostics => renderer?.getDensityDiagnostics() ?? {
      // No renderer, for example while the context is lost.
      backend: 'webgl2', binCount: 0, binResolution: 0, densityVisible: false, directRecordCount: 0,
      lastAggregationMs: 0, lastAggregationPairCount: 0, renderMode: 'direct', representativeRecordCount: 0,
    },
  });
  firstPictures.set(result, () => renderer?.interactive);
  return result;
}

/** @internal Like the other renderers, resolves with a plot that shows its data already, unless it is hidden. */
export async function mountParallelGl(hostElement: HTMLElement, options: ParallelFastPlotOptions): Promise<ParallelFastPlotInstance> {
  const plot = createParallelGl(hostElement, options, 'overlap');
  // Animation frames do not run in background tabs.
  plot.commands.render();
  await firstPictures.get(plot)!();
  return plot;
}

export const createParallelPlot = createParallelFastPlot;
