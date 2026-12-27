import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { SharedGpu } from '../../plot-engine-webgpu/core/index.js';
import type {
  FastScatterClientViewEvaluation,
  FastScatterControllerOptions,
  FastScatterDataDomain,
  FastScatterRendererOptions,
} from '../../m-scatter/core/index.js';
import type { FastScatterWebgpuWasmAggregationDiagnostics } from './wasmAggregation.js';

export type FastScatterWebgpuAggregationBackend =
  | 'auto'
  | 'rust-wasm'
  | 'typescript';

export interface FastScatterWebgpuRendererOptions
  extends FastScatterRendererOptions {
  /** Accepted for compatibility. Has no effect: rows are counted without WebAssembly, which is faster. */
  aggregationBackend?: FastScatterWebgpuAggregationBackend;
  /** Optional prepared domain used for stable high-precision column encoding. */
  dataDomain?: FastScatterDataDomain;
  indexedStyle?: boolean;
  lifecycle?: FastScatterWebgpuRendererLifecycle;
  packedStyles?: FastScatterWebgpuPackedStyles;
  /** Optional initial allocation capacity for progressive append sources. */
  pointCapacity?: number;
  requestTimestampQuery?: boolean;
  /** Share one GPU device and equal columns with other plots. */
  sharedGpu?: SharedGpu;
  /** Internal initial client-view projection. */
  initialClientView?: FastScatterClientViewEvaluation;
  /** Internal immutable source columns retained while a client view is active. */
  sourceColumns?: FastScatterControllerOptions['columns'];
}

export interface FastScatterWebgpuRendererLifecycle {
  onContextLost?(info: GPUDeviceLostInfo): void;
  onContextRestored?(): void;
  onError?(error: unknown): void;
  /** Shows data again after an error. */
  onRecovered?(): void;
}

export interface FastScatterWebgpuPackedStylePage {
  readonly data: Uint32Array;
  readonly startPoint: number;
}

export type FastScatterWebgpuPackedStyles = {
  readonly data: Uint32Array;
  readonly maxPointSize: number;
  readonly styleStrideBytes?: 4 | 8 | 12;
} | {
  readonly createPages: () => AsyncIterable<FastScatterWebgpuPackedStylePage>;
  readonly maxPointSize: number;
  readonly pointCount: number;
  readonly styleStrideBytes?: 4 | 8 | 12;
};

export interface FastScatterWebgpuDiagnostics extends GpuInfo {
  adapterInfo?: {
    architecture: string;
    description: string;
    device: string;
    vendor: string;
  };
  aggregationBackend?: 'external' | 'rust-wasm' | 'typescript';
  aggregationBackendPreference?: FastScatterWebgpuAggregationBackend;
  aggregationWasm?: FastScatterWebgpuWasmAggregationDiagnostics;
  backend: 'webgpu';
  cacheBytes: number;
  cacheReady: boolean;
  coalescedFrameCount: number;
  deviceLimits?: {
    maxBufferSize: number;
    maxStorageBufferBindingSize: number;
    maxStorageBuffersPerShaderStage: number;
  };
  estimatedPeakBytes: number;
  /** Compatibility name for first complete settled-frame readiness; inspect settledExact for stride-one rendering. */
  exactReady: boolean;
  interactionCacheOverscan: number;
  interactiveReady: boolean;
  lodPointCount: number;
  lodPointBudget: number;
  lodStride: number;
  overviewRepresentativeCount: number;
  pointCount: number;
  pointCapacity: number;
  ready: boolean;
  residentBytes: number;
  requiredBufferSize: number;
  requiredStorageBufferBindingSize: number;
  selectedPointCount: number;
  selectedStorageBytes: number;
  selectedStorageMode: 'bitset' | 'indices';
  settledExact: boolean;
  settledFrameCount: number;
  settledPointCoverage: number;
  submittedFrameCount: number;
  timestampQuerySupported: boolean;
  /** Compatibility name for the most recent settled-frame GPU duration. */
  lastExactGpuMs?: number;
  lastCachedGpuMs?: number;
  uploadBytes: number;
  clientView?: {
    activePointCount: number;
    evaluationBackend: FastScatterClientViewEvaluation['metrics']['backend'];
    evaluationMs: number;
    /** Latest revision requested by the controller. */
    revision: number;
    /** Last projection installed in GPU buffers, or null during startup. */
    appliedRevision: number | null;
    /** True while the requested projection (including theme changes) is uploading. */
    pending: boolean;
    sourceUploadBytes: number;
    /** Cumulative source-resource uploads, including initial setup and any rebuild. */
    totalSourceUploadBytes: number;
    sourceBufferBuildCount: number;
    styleSource: 'client-composed' | 'client-only' | 'source';
    viewUploadBytes: number;
  };
}

export type FastScatterWebgpuControllerOptions = FastScatterControllerOptions;
