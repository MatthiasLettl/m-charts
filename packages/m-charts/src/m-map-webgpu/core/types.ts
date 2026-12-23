import type { MapRendererOptions } from '../../m-map/core/renderer.js';
import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { SharedGpu } from '../../plot-engine-webgpu/core/sharedGpu.js';

export interface MapWebgpuRendererLifecycle {
  readonly onContextLost?: (info: GPUDeviceLostInfo) => void;
  readonly onContextRestored?: () => void;
  readonly onError?: (error: unknown) => void;
}

export interface MapWebgpuRendererOptions extends MapRendererOptions {
  readonly lifecycle?: MapWebgpuRendererLifecycle;
  readonly requestTimestampQuery?: boolean;
  readonly sharedGpu?: SharedGpu;
}

export interface MapWebgpuDiagnostics extends GpuInfo {
  readonly canvasFormat?: GPUTextureFormat;
  readonly initialized: boolean;
  readonly timestampQuerySupported: boolean;
  /** Bytes that the last frame sent to the GPU. */
  readonly uploadBytes: number;
}
