import type {
  WebgpuContext,
  WebgpuContextOptions,
  WebgpuDeviceLimitsSnapshot,
  WebgpuSupportDiagnostic,
} from './types.js';
import { acquireSharedGpu, type SharedGpuLease } from './sharedGpu.js';

export const WEBGPU_UNAVAILABLE_MESSAGE =
  'WebGPU is unavailable in this browser or device. Use a secure context and a browser with WebGPU enabled.';

/** The context that the renderers use. */
export interface LeasedWebgpuContext extends WebgpuContext {
  /** Give the device back. An own device is destroyed, a shared one stays for the other plots. */
  release(): void;
  /** Present on a shared device. */
  shareColumn?: SharedGpuLease['shareColumn'];
}

/** Call `release()` in the end. It destroys the device, unless other plots share it. */
export async function createWebgpuContext(
  options: WebgpuContextOptions,
): Promise<WebgpuContext & { release(): void }> {
  const { shareColumn: _internal, ...context } = await leaseWebgpuContext(options);
  void _internal;
  return context;
}

/** Another device may have the canvas by the time that this one comes. `isWanted` tells whether it still gets it. */
export async function leaseWebgpuContext(options: WebgpuContextOptions, isWanted = () => true): Promise<LeasedWebgpuContext> {
  const gpu = globalThis.navigator?.gpu;
  if (gpu === undefined) {
    throw new Error(WEBGPU_UNAVAILABLE_MESSAGE);
  }

  const powerPreference = options.powerPreference ?? 'high-performance';
  const lease = options.sharedGpu === undefined
    ? undefined
    : await acquireSharedGpu(options.sharedGpu, gpu, powerPreference);
  const adapter = lease?.adapter ?? await gpu.requestAdapter({ powerPreference });
  if (adapter === null) {
    throw new Error(`${WEBGPU_UNAVAILABLE_MESSAGE} No GPU adapter was returned.`);
  }
  let device = lease?.device;
  let canvasContext: GPUCanvasContext | null = null;
  let unwatch: (() => void) | undefined;
  const release = () => {
    // Who gives a device back does not want to hear that it is gone.
    unwatch?.();
    if (lease === undefined) {
      device?.destroy();
      return;
    }
    canvasContext?.unconfigure();
    lease.release();
  };
  try {
    assertBufferRequirements(adapter, options);
    device ??= await requestDevice(adapter, options);
    canvasContext = isWanted() ? options.canvas.getContext('webgpu') : null;
    if (canvasContext === null) {
      throw new Error('The canvas could not create a WebGPU context.');
    }

    // The host of a plot can still be hidden. Browsers refuse a canvas without a size.
    options.canvas.width ||= 1;
    options.canvas.height ||= 1;
    const format = gpu.getPreferredCanvasFormat();
    canvasContext.configure({
      alphaMode: options.alphaMode ?? 'opaque',
      device,
      format,
    });
    unwatch = watchDeviceLoss(device, options.onDeviceLost);

    return {
      adapter,
      canvasContext,
      device,
      format,
      limits: snapshotWebgpuDeviceLimits(device.limits),
      release,
      shareColumn: lease?.shareColumn,
      timestampQuerySupported:
        options.requestTimestampQuery === true && device.features.has('timestamp-query'),
    };
  } catch (error) {
    // Before ownership passes to the renderer, even a failed configure() must
    // release the device so a startup fallback does not strand GPU resources.
    release();
    throw error;
  }
}

/**
 * A shared device can outlive many plots, and its promise keeps every callback.
 * The result drops the listener, and with it the data of a disposed plot.
 */
function watchDeviceLoss(device: GPUDevice, onDeviceLost: WebgpuContextOptions['onDeviceLost']): () => void {
  let listener = onDeviceLost;
  void device.lost.then((info) => listener?.(info));
  return () => { listener = undefined; };
}

function assertBufferRequirements(adapter: GPUAdapter, options: WebgpuContextOptions): void {
  const requestedStorageSize = options.requiredStorageBufferBindingSize;
  const requestedBufferSize = options.requiredBufferSize;
  if (requestedBufferSize !== undefined && requestedBufferSize > adapter.limits.maxBufferSize) {
    throw new Error(
      `The WebGPU dataset requires a ${requestedBufferSize}-byte buffer, but this adapter supports ${adapter.limits.maxBufferSize} bytes.`,
    );
  }
  if (
    requestedStorageSize !== undefined &&
    requestedStorageSize > adapter.limits.maxStorageBufferBindingSize
  ) {
    throw new Error(
      `The WebGPU dataset requires a ${requestedStorageSize}-byte storage binding, but this adapter supports ${adapter.limits.maxStorageBufferBindingSize} bytes.`,
    );
  }
}

/** Optional features the renderers use when the adapter has them. */
export function selectWebgpuFeatures(adapter: GPUAdapter, timestampQuery: boolean): GPUFeatureName[] {
  const features: GPUFeatureName[] = timestampQuery
    ? ['float32-blendable', 'timestamp-query']
    : ['float32-blendable'];
  return features.filter((feature) => adapter.features.has(feature));
}

function requestDevice(adapter: GPUAdapter, options: WebgpuContextOptions): Promise<GPUDevice> {
  return adapter.requestDevice({
    requiredFeatures: selectWebgpuFeatures(adapter, options.requestTimestampQuery === true),
    requiredLimits: selectWebgpuLimits(adapter),
  });
}

/** Later data may have more rows than the first, and a plot more pixels. */
export function selectWebgpuLimits({ limits }: GPUAdapter): Record<string, number> {
  const { maxBufferSize, maxStorageBufferBindingSize, maxTextureDimension2D } = limits;
  return { maxBufferSize, maxStorageBufferBindingSize, maxTextureDimension2D };
}

export async function diagnoseWebgpuSupport(): Promise<WebgpuSupportDiagnostic> {
  const gpu = globalThis.navigator?.gpu;
  if (gpu === undefined) {
    return {
      adapterAvailable: false,
      hasNavigatorGpu: false,
      message: WEBGPU_UNAVAILABLE_MESSAGE,
    };
  }

  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (adapter === null) {
      return {
        adapterAvailable: false,
        hasNavigatorGpu: true,
        message: 'WebGPU is exposed, but no adapter was returned.',
      };
    }

    return {
      adapterAvailable: true,
      hasNavigatorGpu: true,
      limits: snapshotWebgpuDeviceLimits(adapter.limits),
      timestampQuerySupported: adapter.features.has('timestamp-query'),
    };
  } catch (error) {
    return {
      adapterAvailable: false,
      hasNavigatorGpu: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export function snapshotWebgpuDeviceLimits(
  limits: GPUSupportedLimits,
): WebgpuDeviceLimitsSnapshot {
  return {
    maxBufferSize: limits.maxBufferSize,
    maxComputeInvocationsPerWorkgroup: limits.maxComputeInvocationsPerWorkgroup,
    maxComputeWorkgroupStorageSize: limits.maxComputeWorkgroupStorageSize,
    maxComputeWorkgroupsPerDimension: limits.maxComputeWorkgroupsPerDimension,
    maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
    maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
  };
}
