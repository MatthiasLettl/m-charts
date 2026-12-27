/** What the browser reports about the GPU behind a plot. */
export interface GpuInfo {
  /** Name as the browser reports it. Missing when the browser hides it. */
  gpu?: string;
  /** Whether the CPU draws instead of a GPU. Missing until the plot has a renderer. */
  software?: boolean;
}

const SOFTWARE_NAME = /swiftshader|llvmpipe|lavapipe|softpipe|swrast|software|basic render/iu;
const HARDWARE_NAME = /adreno|amd|apple|geforce|immortalis|intel|mali|nvidia|powervr|quadro|qualcomm|radeon|videocore|xclipse/iu;
/** Marks of a tiny picture. Without a GPU it takes 15 to 25 ms, and less than one with it. */
const TRIAL_MARKS = 1024;
const SLOW_TRIAL_MS = 5;
let isSlow: boolean | undefined;

/** Whether a tiny picture takes as long as without a GPU, for a browser that does not name one. The first plot of a page tries it. */
function drawsSlowly(): boolean {
  if (isSlow !== undefined) return isSlow;
  const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
  if (!gl) return false;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 0.01 + float(gl_InstanceID & 63) * 0.01, 0, 1); }'],
    [gl.FRAGMENT_SHADER, 'precision lowp float; out vec4 color; void main() { color = vec4(1); }'],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, `#version 300 es\n${source}`);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  const draw = (count: number) => {
    const startedAt = performance.now();
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    // Waits for the picture.
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return performance.now() - startedAt;
  };
  // The first one waits for the shaders. A GPU can also be busy with something else for a moment.
  draw(1);
  isSlow = [1, 2, 3].every(() => draw(TRIAL_MARKS) > SLOW_TRIAL_MS);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return isSlow;
}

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
  return { ...(name && { gpu: name }), software: SOFTWARE_NAME.test(name) || (!HARDWARE_NAME.test(name) && drawsSlowly()) };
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
