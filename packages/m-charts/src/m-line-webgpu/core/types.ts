import type { LineRendererOptions } from '../../m-line/core/lineRenderer.js';
import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { SharedGpu } from '../../plot-engine-webgpu/core/sharedGpu.js';

export interface LineWebgpuRendererLifecycle {
  readonly onContextLost?: (info: GPUDeviceLostInfo) => void;
  readonly onContextRestored?: () => void;
  readonly onError?: (error: unknown) => void;
}

export interface LineWebgpuRendererOptions extends LineRendererOptions {
  readonly lifecycle?: LineWebgpuRendererLifecycle;
  readonly requestTimestampQuery?: boolean;
  readonly sharedGpu?: SharedGpu;
}

export interface LineWebgpuDiagnostics extends GpuInfo {
  readonly canvasFormat?: GPUTextureFormat;
  readonly initialized: boolean;
  readonly timestampQuerySupported: boolean;
  /** Bytes of the last drawn points. */
  readonly uploadBytes: number;
}
