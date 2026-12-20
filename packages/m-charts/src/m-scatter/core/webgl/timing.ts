import { createWebglGpuTimer } from '../../../plot-engine/core/webglTimer.js';

export interface FastScatterGpuTimer {
  readonly supported: boolean;
  begin(): void;
  end(): void;
  poll(): FastScatterGpuTimingResult | null;
}

export interface FastScatterGpuTimingResult {
  durationMs: number;
  disjoint: boolean;
}

export function createFastScatterGpuTimer(
  gl: WebGL2RenderingContext,
): FastScatterGpuTimer {
  return createWebglGpuTimer(gl);
}
