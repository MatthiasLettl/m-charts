import { diagnoseWebgpuSupport } from '@matthiaslettl/m-charts';
import { useEffect, useState } from 'react';

import type { ResolvedDemoRenderer } from './demoRenderer.ts';

export const ROWS_PARAM = 'points';
const SIZES = [1_000_000, 10_000_000, 25_000_000, 100_000_000];
/** Every WebGPU device binds 128 MiB, which are this many rows with four bytes. */
const ALWAYS_BOUND_ROWS = 2 ** 25;

/** Streamed histograms keep a text and an object for each row. */
export const MAX_HISTOGRAM_STREAM_ROWS = 25_000_000;

/** The sizes that this device has the memory for. */
export function getDemoSizes(limit = Infinity): readonly number[] {
  // Browsers without `deviceMemory` do not tell.
  const { deviceMemory = 8 } = navigator as Navigator & { readonly deviceMemory?: number };
  const isTouch = matchMedia('(pointer: coarse)').matches;
  const isPhone = isTouch && Math.min(screen.width, screen.height) < 600;
  const most = isPhone || deviceMemory < 4 ? 10_000_000 : isTouch || deviceMemory < 8 ? 25_000_000 : 100_000_000;
  return SIZES.filter((size) => size <= Math.min(limit, most));
}

/** How many rows a link asks for, and no more than the device can hold. */
export function parseDemoRows(params: URLSearchParams, limit?: number): number {
  const rows = Number(params.get(ROWS_PARAM));
  return Number.isSafeInteger(rows) && rows > 0 ? Math.min(getDemoSizes(limit).at(-1)!, rows) : SIZES[0]!;
}

/** Whether a renderer has to be asked first if it can draw so many rows. */
const needsRowCheck = (rows: number, renderer: ResolvedDemoRenderer) =>
  rows > (renderer === 'webgpu' ? ALWAYS_BOUND_ROWS : 2048 ** 2);

/** Throws when the renderer cannot draw so many rows on this device. */
export async function checkRows(rows: number, renderer: ResolvedDemoRenderer): Promise<void> {
  if (!needsRowCheck(rows, renderer)) return;
  if (renderer === 'webgl2') return checkWebglRows(rows);
  const { limits } = await diagnoseWebgpuSupport();
  // Without an adapter the chart shows its own message.
  if (limits !== undefined && Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize) < rows * 4) {
    throw new Error(`This device cannot draw ${rows.toLocaleString('en-US')} rows with WebGPU. Choose a smaller dataset.`);
  }
}

/** Scatter and parallel plots read one texture pixel per row. */
function checkWebglRows(rows: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext('webgl2', { powerPreference: 'high-performance' });
  if (gl === null) throw new Error('WebGL2 is unavailable in this browser.');
  const side = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  if (rows > side * side) {
    throw new RangeError(
      `This device supports up to ${(side * side).toLocaleString('en-US')} rows per WebGL2 texture. Choose a smaller dataset or use WebGPU.`,
    );
  }
}

/** Why this device cannot draw `rows` rows, or null when it can. Undefined until the device answers. */
export function useRowCheck(rows: number | null, renderer: ResolvedDemoRenderer): string | null | undefined {
  const key = rows !== null && needsRowCheck(rows, renderer) ? `${renderer}:${rows}` : null;
  const [answer, setAnswer] = useState<{ readonly error: string | null; readonly key: string } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let active = true;
    void checkRows(rows!, renderer).then(() => null, (error: unknown) => (error instanceof Error ? error.message : String(error)))
      .then((error) => { if (active) setAnswer({ error, key }); });
    return () => { active = false; };
  }, [key, renderer, rows]);
  return key === null ? null : answer?.key === key ? answer.error : undefined;
}
