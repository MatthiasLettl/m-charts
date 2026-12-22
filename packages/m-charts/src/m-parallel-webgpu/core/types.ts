import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { SharedGpu } from '../../plot-engine-webgpu/core/index.js';
import type { ParallelFastPlotOptions } from '../../m-parallel/engine/index.js';
import type { ParallelFastTheme, ParallelRenderMode } from '../../m-parallel/core/index.js';
import type { WebgpuDeviceLimitsSnapshot } from '../../plot-engine-webgpu/index.js';

export type ParallelWebgpuAggregationBackend = 'auto' | 'rust-wasm' | 'typescript';
export type ParallelWebgpuRenderMode = ParallelRenderMode;

export interface ParallelWebgpuDiagnostics extends GpuInfo {
  aggregationBackend: 'rust-wasm' | 'typescript';
  aggregationBackendPreference: ParallelWebgpuAggregationBackend;
  backend: 'webgpu';
  binCount: number;
  binResolution: number;
  coordinateQuantizationBits: 16;
  refinedCoordinatePrecisionBits: 32;
  densityVisible: boolean;
  directRecordCount: number;
  hoverFallbackCount: number;
  initialized: boolean;
  lastAggregationMs: number;
  lastAggregationPairCount: number;
  lastHoverResolveMs: number;
  lastHoverUsedFullPopulation: boolean;
  hoverSearchRecordCount: number;
  lastRenderMs: number;
  pageCount: number;
  /** Compatibility metric: zoom no longer replaces representatives; always 0. */
  refinedRecordCount: number;
  /** Compatibility metric: zoom does not qualify/filter records; always 0. */
  refinementQualifiedRecordCount: number;
  /** Compatibility metric: zoom does not resample; always 1. */
  refinementStride: number;
  renderMode: 'density' | 'direct' | 'hybrid';
  representativeRecordCount: number;
  residentBytes: number;
  selectedCount: number;
  styleMode: 'continuous-aggregate-plus-representatives' | 'uniform';
  timestampQuerySupported: boolean;
  uploadBytes: number;
  deviceLimits?: WebgpuDeviceLimitsSnapshot;
}

export interface ParallelWebgpuRendererLifecycle {
  onContextLost?(info: GPUDeviceLostInfo): void;
  onContextRestored?(): void;
  onError?(error: unknown): void;
}

export interface ParallelWebgpuRendererOptions {
  aggregationBackend?: ParallelWebgpuAggregationBackend;
  binResolution?: number;
  directSegmentLimit?: number;
  lifecycle?: ParallelWebgpuRendererLifecycle;
  lineOpacityScale?: number;
  onMetrics?: ParallelFastPlotOptions['onMetrics'];
  renderMode?: ParallelWebgpuRenderMode;
  representativeRecordLimit?: number;
  requestTimestampQuery?: boolean;
  /** Share one GPU device and equal columns with other plots. */
  sharedGpu?: SharedGpu;
  theme?: ParallelFastTheme;
}
