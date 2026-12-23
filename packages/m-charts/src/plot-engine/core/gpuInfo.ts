/** What the browser reports about the GPU behind a plot. */
export interface GpuInfo {
  /** Name as the browser reports it. Missing when the browser hides it. */
  gpu?: string;
  /** Whether the CPU draws instead of a GPU. Missing until the plot has a renderer. */
  software?: boolean;
}

const SOFTWARE_NAME = /swiftshader|llvmpipe|lavapipe|softpipe|swrast|software|basic render/iu;

/** @internal */
export function readWebglGpuInfo(gl: WebGL2RenderingContext): GpuInfo {
  // A lost context answers every query with null.
  if (gl.isContextLost()) return {};
  let name = String(gl.getParameter(gl.RENDERER) ?? '');
  // Firefox names the GPU here and warns about the extension that others need.
  if (/^(webkit webgl|mozilla)?$/iu.test(name)) {
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    name = String((extension && gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) ?? '');
  }
  return { ...(name && { gpu: name }), software: SOFTWARE_NAME.test(name) };
}

/**
 * The parts of `GPUAdapter` that name the GPU. Copies of the WebGL2 source
 * compile without the WebGPU types, so this file must not use them.
 */
interface GpuAdapterLike {
  readonly info?: {
    readonly architecture?: string;
    readonly description?: string;
    readonly device?: string;
    readonly isFallbackAdapter?: boolean;
    readonly vendor?: string;
  };
}

/** @internal */
export function readWebgpuGpuInfo(adapter: GpuAdapterLike | undefined): GpuInfo {
  if (!adapter) return {};
  // Older browsers have no `info`, or keep the flag on the adapter itself.
  const { info } = adapter;
  const name = info?.description ||
    [info?.vendor, info?.architecture, info?.device].filter(Boolean).join(' ');
  const fallback = info?.isFallbackAdapter ??
    (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter ?? false;
  return { ...(name && { gpu: name }), software: fallback || SOFTWARE_NAME.test(name) };
}

/** @internal Whether this browser draws WebGL2 on a GPU. */
export function hasHardwareWebgl2(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2', {
    failIfMajorPerformanceCaveat: true, powerPreference: 'high-performance',
  });
  if (!gl) return false;
  const { software } = readWebglGpuInfo(gl);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return software === false;
}
