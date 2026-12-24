import type { MapPlotInstance, MapPlotOptions } from '../../m-map/engine/types.js';
import type { SharedGpu } from '../../plot-engine-webgpu/core/sharedGpu.js';
import type { MapWebgpuDiagnostics } from '../core/types.js';

export interface MapWebgpuPlotOptions extends MapPlotOptions {
  /** Requests optional GPU timestamp-query support. Creation-only. */
  requestTimestampQuery?: boolean;
  /** Share one GPU device with other plots. Creation-only. */
  sharedGpu?: SharedGpu;
}

export interface MapWebgpuPlotInstance extends MapPlotInstance {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  getWebgpuDiagnostics(): MapWebgpuDiagnostics;
  /** Fence submitted GPU work. */
  waitForGpuIdle(): Promise<void>;
}
