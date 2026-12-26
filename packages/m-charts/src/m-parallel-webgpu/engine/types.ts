import type { SharedGpu } from '../../plot-engine-webgpu/core/index.js';
import type { ParallelClientViewBinding } from '../../m-parallel/core/index.js';
import type { ClientDataViewEvaluation } from '../../client-data-view/index.js';
import type {
  ParallelFastPlotInstance,
  ParallelFastPlotOptions,
} from '../../m-parallel/engine/index.js';
import type {
  ParallelWebgpuAggregationBackend,
  ParallelWebgpuDiagnostics,
  ParallelWebgpuRenderMode,
} from '../core/index.js';

export interface ParallelWebgpuPlotOptions extends ParallelFastPlotOptions {
  /** Optional creation-bound client pipeline; source data remains immutable. */
  clientView?: ParallelClientViewBinding;
  /** Exact CPU finalization preference. Rust/WASM falls back to TypeScript. */
  aggregationBackend?: ParallelWebgpuAggregationBackend;
  /** Bins along each axis in the density modes. Default: one per row of pixels. Creation-only. */
  binResolution?: number;
  /** Maximum directly rendered adjacent-axis segments. Creation-only. */
  directSegmentLimit?: number;
  /** Controls automatic direct/density selection. Creation-only. */
  renderMode?: ParallelWebgpuRenderMode;
  /** Without effect on the picture, because the counts hold every row. Creation-only. */
  representativeRecordLimit?: number;
  /** Requests optional GPU timestamp-query support. Creation-only. */
  requestTimestampQuery?: boolean;
  /** Share one GPU device with other plots. Creation-only. */
  sharedGpu?: SharedGpu;
}

export type ParallelWebgpuPlotUpdateOptions = Partial<Omit<
  ParallelWebgpuPlotOptions,
  | 'clientView'
  | 'aggregationBackend'
  | 'binResolution'
  | 'directSegmentLimit'
  | 'renderMode'
  | 'representativeRecordLimit'
  | 'requestTimestampQuery'
  | 'sharedGpu'
>>;

export interface ParallelWebgpuPlotInstance extends ParallelFastPlotInstance {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  /** Fence submitted GPU work; settle pending client-view updates before calling. */
  waitForGpuIdle(): Promise<void>;
  getWebgpuDiagnostics(): ParallelWebgpuDiagnostics & { clientView?: ClientDataViewEvaluation['metrics'] & { pending: boolean; sourceUploadBytes: number; totalSourceUploadBytes: number; sourceBufferBuildCount: number; viewUploadBytes: number; revision: number; sourceStyleMode: 'preserve' | 'ignore' } };
  update(options: ParallelWebgpuPlotUpdateOptions): void;
}

export type ParallelFastWebgpuPlotOptions = ParallelWebgpuPlotOptions;
export type ParallelFastWebgpuPlotInstance = ParallelWebgpuPlotInstance;

