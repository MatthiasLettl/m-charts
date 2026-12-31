import { diagnoseWebgpuSupport } from '@matthiaslettl/m-charts';
import { use, useEffect, useMemo, useState } from 'react';

import { useTexts } from '../intl/LanguageProvider.tsx';
import { getProblemTexts, type ProblemTexts } from '../intl/texts/problems.ts';
import type { ResolvedDemoRenderer } from './demoRenderer.ts';

export const ROWS_PARAM = 'points';
const SIZES = [1_000_000, 10_000_000, 25_000_000, 100_000_000];
/** With compact columns, for the charts that have them. */
const LARGE_SIZES = [250_000_000, 1_000_000_000];
const TOO_LARGE = 'This device does not have the memory for so many rows. Choose a smaller dataset.';
/** Every WebGPU device binds 128 MiB, which are this many rows with four bytes. */
const ALWAYS_BOUND_ROWS = 2 ** 25;

/** The sizes that this device has the memory for. */
export function getDemoSizes(limit = Infinity): readonly number[] {
  // Browsers without `deviceMemory` do not tell.
  const { deviceMemory = 8 } = navigator as Navigator & { readonly deviceMemory?: number };
  const isTouch = matchMedia('(pointer: coarse)').matches;
  const isPhone = isTouch && Math.min(screen.width, screen.height) < 600;
  const most = isPhone || deviceMemory < 4 ? 10_000_000 : isTouch || deviceMemory < 8 ? 25_000_000 : 100_000_000;
  return SIZES.filter((size) => size <= Math.min(limit, most));
}

/** A link can ask for any number of rows, which the choices have to show as well. */
export const withSize = (sizes: readonly number[], rows: number): readonly number[] => [...new Set([...sizes, rows])].sort((left, right) => left - right);

/** Larger tables only for strong computers. A billion rows take 5 to 8 GB in the page, and with some charts as much on the graphics card. */
export function getLargeSizes(): readonly number[] {
  const { deviceMemory = 16, hardwareConcurrency } = navigator as Navigator & { readonly deviceMemory?: number };
  if (getDemoSizes().at(-1) !== SIZES.at(-1) || !('gpu' in navigator) || !globalThis.crossOriginIsolated || hardwareConcurrency < 8) return [];
  return hardwareConcurrency < 10 || deviceMemory < 16 ? LARGE_SIZES.slice(0, 1) : LARGE_SIZES;
}

/** How many bytes a column may have on the graphics card, 0 without WebGPU, and undefined until the browser answers. */
let columnBytes: number | undefined;
let answer: Promise<number> | undefined;
const askForColumnBytes = () => answer ??= diagnoseWebgpuSupport().then(({ limits }) =>
  columnBytes = limits === undefined ? 0 : Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize));

/**
 * Compact columns are for one table on WebGPU, in memory that the page shares with its workers. The largest of them has
 * `rowBytes` per row on the graphics card.
 */
export function useLargeSizes(isPossible: boolean, { limit = Infinity, rowBytes = 2 }: { readonly limit?: number; readonly rowBytes?: number } = {}): readonly number[] {
  const sizes = useMemo(() => (isPossible ? getLargeSizes().filter((size) => size <= limit) : []), [isPossible, limit]);
  const [known, setBytes] = useState(columnBytes);
  const isOpen = sizes.length > 0 && known === undefined;
  let bytes = known;
  // A page that shall show many rows waits for the answer, as it would load fewer rows first. React repeats a render that waited
  // and expects `use` again, so this must not depend on whether the answer has arrived.
  if (isOpen && Number(new URLSearchParams(window.location.search).get(ROWS_PARAM)) > SIZES.at(-2)!) bytes = use(askForColumnBytes());
  useEffect(() => {
    if (!isOpen) return;
    let isActive = true;
    void askForColumnBytes().then((next) => { if (isActive) setBytes(next); });
    return () => { isActive = false; };
  }, [isOpen]);
  return useMemo(() => sizes.filter((size) => size * rowBytes <= (bytes ?? 0)), [bytes, rowBytes, sizes]);
}

/** Whether so many rows need compact columns. */
export const isLargeSize = (rows: number) => rows > SIZES.at(-1)!;

/** How many rows a link asks for, and no more than the device can hold. */
export function parseDemoRows(params: URLSearchParams, largeSizes: readonly number[] = []): number {
  const rows = Number(params.get(ROWS_PARAM));
  return Number.isSafeInteger(rows) && rows > 0 ? Math.min(largeSizes.at(-1) ?? getDemoSizes().at(-1)!, rows) : SIZES[0]!;
}

/** Whether a renderer has to be asked first if it can draw so many rows. */
const needsRowCheck = (rows: number, renderer: ResolvedDemoRenderer) =>
  rows > (renderer === 'webgpu' ? ALWAYS_BOUND_ROWS : 2048 ** 2);

/** Keeps the number apart from the text, so that a page can tell it in its language. */
class RowsError extends RangeError {
  constructor(readonly text: Extract<Parameters<ProblemTexts>[0], `This device ${string}$count${string}`>, readonly count: number) {
    super(getProblemTexts('en')(text, { count }));
  }
}

/** Throws when the renderer cannot draw so many rows on this device. */
export async function checkRows(rows: number, renderer: ResolvedDemoRenderer): Promise<void> {
  if (!needsRowCheck(rows, renderer)) return;
  if (renderer === 'webgl2') return checkWebglRows(rows);
  const { limits } = await diagnoseWebgpuSupport();
  // Without an adapter the chart shows its own message.
  if (limits !== undefined && Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize) < rows * 4) {
    throw new RowsError('This device cannot draw {$count :number} rows with WebGPU. Choose a smaller dataset.', rows);
  }
}

/** Asks the graphics card for the memory of so many rows, and gives it back. */
export async function hasGpuMemory(rows: number, rowBytes: readonly number[]): Promise<boolean> {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const size = rows * Math.max(...rowBytes);
  if (adapter === null || Math.min(adapter.limits.maxBufferSize, adapter.limits.maxStorageBufferBindingSize) < size) return false;
  const device = await adapter.requestDevice({ requiredLimits: { maxBufferSize: size, maxStorageBufferBindingSize: size } });
  device.pushErrorScope('out-of-memory');
  for (const bytes of rowBytes) device.createBuffer({ size: Math.ceil(rows * bytes / 4) * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
  const error = await device.popErrorScope();
  // Its buffers go with it.
  device.destroy();
  return error === null;
}

/** The same with WebGL2, where a column is a texture. */
export async function hasWebglMemory(rows: number, rowBytes: readonly (1 | 2)[]): Promise<boolean> {
  const gl = createWebgl();
  const side = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
  try {
    if (rows > side * side) return false;
    for (const bytes of rowBytes) {
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texStorage2D(gl.TEXTURE_2D, 1, bytes === 2 ? gl.R16UI : gl.R8UI, side, Math.ceil(rows / side));
    }
    // Also waits until the graphics card has them.
    gl.finish();
    return gl.getError() === gl.NO_ERROR;
  } finally {
    // The textures go with it.
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/**
 * With how many rows a chart can give each one its own look, next to columns with `rowBytes`. That takes 8 bytes per row on the
 * graphics card, and as many again while the look changes.
 */
export async function getStyledRows(rowBytes: readonly number[]): Promise<number> {
  const rows = LARGE_SIZES[0]!;
  return getLargeSizes().length === LARGE_SIZES.length && await hasGpuMemory(rows, [...rowBytes, 4, 4, 4, 4]) ? rows : SIZES.at(-1)!;
}

/**
 * Loads so many rows in compact columns, or throws in words that everyone understands. `rowBytes` are the bytes that each
 * column takes on the graphics card. Lines, histograms and tables keep none there.
 */
export async function loadLargeRows<Rows>(rows: number, rowBytes: readonly number[], load: () => Promise<Rows>): Promise<Rows> {
  try {
    if (rowBytes.length > 0 && !await hasGpuMemory(rows, rowBytes)) throw new RangeError(TOO_LARGE);
    return await load();
  } catch (error) {
    // The browser has words of its own when it cannot allocate an array.
    throw error instanceof RangeError ? new Error(TOO_LARGE, { cause: error }) : error;
  }
}

function createWebgl(): WebGL2RenderingContext {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext('webgl2', { powerPreference: 'high-performance' });
  if (gl === null) throw new Error('WebGL2 is unavailable in this browser.');
  return gl;
}

/** Scatter and parallel plots read one texture pixel per row. */
function checkWebglRows(rows: number) {
  const gl = createWebgl();
  const side = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  if (rows > side * side) {
    throw new RowsError('This device supports up to {$count :number} rows per WebGL2 texture. Choose a smaller dataset or use WebGPU.', side * side);
  }
}

/** Why this device cannot draw `rows` rows, in the language of the page, or null when it can. Undefined until the device answers. */
export function useRowCheck(rows: number | null, renderer: ResolvedDemoRenderer): string | null | undefined {
  const key = rows !== null && needsRowCheck(rows, renderer) ? `${renderer}:${rows}` : null;
  const t = useTexts(getProblemTexts);
  const [answer, setAnswer] = useState<{ readonly error: unknown; readonly key: string } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let active = true;
    void checkRows(rows!, renderer).then(() => null, (error: unknown) => error).then((error) => { if (active) setAnswer({ error, key }); });
    return () => { active = false; };
  }, [key, renderer, rows]);
  if (key === null) return null;
  if (answer?.key !== key) return undefined;
  const { error } = answer;
  return error === null ? null : error instanceof RowsError ? t(error.text, { count: error.count }) : t.known(error instanceof Error ? error.message : String(error));
}
