import { useEffect, useState } from 'react';

export type WebgpuSupport = 'checking' | 'available' | 'unavailable';

interface NavigatorWithGpu {
  gpu?: { requestAdapter: (options?: { powerPreference?: string }) => Promise<unknown> };
}

let adapterCheck: Promise<boolean> | null = null;
// Settled answer, so remounts (e.g. back navigation) skip the checking state.
let settledSupport: Exclude<WebgpuSupport, 'checking'> | null = null;

function getNavigatorGpu(): NavigatorWithGpu['gpu'] {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as Navigator & NavigatorWithGpu).gpu;
}

function checkAdapter(): Promise<boolean> {
  adapterCheck ??= (async () => {
    try {
      // Same adapter request as the WebGPU routes (plot-engine-webgpu context).
      return (
        (await getNavigatorGpu()?.requestAdapter({ powerPreference: 'high-performance' })) != null
      );
    } catch {
      return false;
    }
  })();
  return adapterCheck;
}

/**
 * Reports whether this browser can run the WebGPU demo routes. Without
 * `navigator.gpu` the answer is immediate; otherwise an adapter request
 * decides (cached for the session).
 */
export function useWebgpuSupport(): WebgpuSupport {
  const [support, setSupport] = useState<WebgpuSupport>(() =>
    settledSupport ?? (getNavigatorGpu() === undefined ? 'unavailable' : 'checking'),
  );
  useEffect(() => {
    if (support !== 'checking') return;
    let active = true;
    void checkAdapter().then((available) => {
      settledSupport = available ? 'available' : 'unavailable';
      if (active) setSupport(settledSupport);
    });
    return () => {
      active = false;
    };
  }, [support]);
  return support;
}
