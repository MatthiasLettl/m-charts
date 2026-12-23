import type { LinePlotInstance, LinePlotOptions } from '../../m-line/engine/types.js';
import type { SharedGpu } from '../../plot-engine-webgpu/core/sharedGpu.js';
import type { LineWebgpuDiagnostics } from '../core/types.js';

export interface LineWebgpuPlotOptions extends LinePlotOptions {
  /** Requests optional GPU timestamp-query support. Creation-only. */
  requestTimestampQuery?: boolean;
  /** Share one GPU device with other plots. Creation-only. */
  sharedGpu?: SharedGpu;
}

export interface LineWebgpuPlotInstance extends LinePlotInstance {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  getWebgpuDiagnostics(): LineWebgpuDiagnostics;
  /** Fence submitted GPU work. */
  waitForGpuIdle(): Promise<void>;
}
