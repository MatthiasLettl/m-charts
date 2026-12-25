import { isSoftwareName } from '../../data/loadTable.ts';

export const IN_SOFTWARE = 'WebGPU would draw in software.';
export const NOT_STARTED = 'WebGPU did not start.';
const UNAVAILABLE = 'WebGPU is unavailable.';

/** What speaks against WebGPU before a chart starts, in the words of the library. Null when nothing does. */
export async function findWebgpuProblem(): Promise<string | null> {
  if (!('gpu' in navigator)) return UNAVAILABLE;
  try {
    // Older browsers have no `info`, or keep the flag on the adapter itself.
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }) as (Partial<Pick<GPUAdapter, 'info'>> & { readonly isFallbackAdapter?: boolean }) | null;
    if (adapter === null) return UNAVAILABLE;
    const { info } = adapter;
    const isSoftware = (info?.isFallbackAdapter ?? adapter.isFallbackAdapter) === true || isSoftwareName([info?.description, info?.vendor, info?.architecture, info?.device].join(' '));
    return isSoftware ? IN_SOFTWARE : null;
  } catch {
    return NOT_STARTED;
  }
}
