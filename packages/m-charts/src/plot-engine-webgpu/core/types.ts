import type { SharedGpu, SharedGpuLease } from './sharedGpu.js';

export interface WebgpuDeviceLimitsSnapshot {
  maxBufferSize: number;
  maxComputeInvocationsPerWorkgroup: number;
  maxComputeWorkgroupStorageSize: number;
  maxComputeWorkgroupsPerDimension: number;
  maxStorageBufferBindingSize: number;
  maxStorageBuffersPerShaderStage: number;
}

export interface WebgpuContextOptions {
  alphaMode?: GPUCanvasAlphaMode;
  canvas: HTMLCanvasElement;
  onDeviceLost?: (info: GPUDeviceLostInfo) => void;
  powerPreference?: GPUPowerPreference;
  requiredBufferSize?: number;
  requiredStorageBufferBindingSize?: number;
  requestTimestampQuery?: boolean;
  /** Use the device behind this handle instead of an own one. */
  sharedGpu?: SharedGpu;
}

export interface WebgpuContext {
  adapter: GPUAdapter;
  canvasContext: GPUCanvasContext;
  device: GPUDevice;
  format: GPUTextureFormat;
  limits: WebgpuDeviceLimitsSnapshot;
  /** Give the device back. An own device is destroyed, a shared one stays for the other plots. */
  release(): void;
  /** @internal Present on a shared device. */
  shareColumn?: SharedGpuLease['shareColumn'];
  timestampQuerySupported: boolean;
}

export interface WebgpuSupportDiagnostic {
  adapterAvailable: boolean;
  hasNavigatorGpu: boolean;
  limits?: WebgpuDeviceLimitsSnapshot;
  message?: string;
  timestampQuerySupported?: boolean;
}
