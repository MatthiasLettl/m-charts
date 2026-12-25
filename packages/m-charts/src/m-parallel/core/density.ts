import {
  PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
} from './buffers.js';

/**
 * Shared pairwise screen-bin density model of the WebGL2 and WebGPU parallel
 * renderers. Each adjacent axis pair owns a square of bins: the special bins
 * 0 (missing), 1 (below the axis viewport) and `resolution + 2` (above it),
 * and `resolution` value bins in between. A bin pair draws one segment whose
 * opacity grows with the number of records it holds.
 */
export type ParallelRenderMode = 'auto' | 'density' | 'direct';
export type ParallelResolvedRenderMode = 'density' | 'direct' | 'hybrid';

export const PARALLEL_DENSITY_DEFAULT_BIN_RESOLUTION = 256;
export const PARALLEL_DENSITY_DEFAULT_DIRECT_SEGMENT_LIMIT = 2_000_000;
export const PARALLEL_DENSITY_DEFAULT_REPRESENTATIVE_RECORD_LIMIT = 120_000;
export const PARALLEL_DENSITY_SPECIAL_BIN_COUNT = 3;
/** Opacity of one line in the direct mode. */
export const PARALLEL_DIRECT_LINE_ALPHA = 0.055;
/** Added for the first line on a pixel, so that lone lines stay visible. */
export const PARALLEL_LONE_LINE_ALPHA = 0.12;
/** Per-record opacity of background, preselected and selected bin segments. */
export const PARALLEL_DENSITY_BASE_ALPHA = 0.1;
export const PARALLEL_DENSITY_PRESELECTED_ALPHA = 0.24;
export const PARALLEL_DENSITY_SELECTED_ALPHA = 0.92;
/** Unselected layers fade while a selection is active. */
export const PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA = 0.62;
export const PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA = 0.48;
export const PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION = 0.22;
/** Exact representative lines drawn between the density layers in hybrid mode. */
export const PARALLEL_DENSITY_REPRESENTATIVE_ALPHA = 0.12;
export const PARALLEL_DENSITY_REPRESENTATIVE_FOCUS_ALPHA = 0.42;

/** Largest 16-bit normalized value; WebGPU stores axis values in these steps before binning. */
export const PARALLEL_DENSITY_VALUE_STEPS = 65_534;

/** Display coordinates below this value fall into the missing-value bin. */
export const PARALLEL_DENSITY_MISSING_BIN_DISPLAY_LIMIT =
  (PARALLEL_MISSING_AXIS_DISPLAY_VALUE + PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE) / 2;

/** Render-mode diagnostics both parallel renderers report. */
export interface ParallelDensityDiagnostics {
  /** Bins of all adjacent axis pairs, including the special bins. */
  binCount: number;
  binResolution: number;
  /** True once the density bins hold the current data and are drawn. */
  densityVisible: boolean;
  /** Records `auto` would still draw directly. */
  directRecordCount: number;
  renderMode: ParallelResolvedRenderMode;
  /** Exact records drawn over the density in hybrid mode. */
  representativeRecordCount: number;
}

export interface ParallelDensityModeOptions {
  directSegmentLimit?: number;
  renderMode?: ParallelRenderMode;
}

export function normalizeParallelDensityBinResolution(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return PARALLEL_DENSITY_DEFAULT_BIN_RESOLUTION;
  }
  return Math.max(32, Math.min(1024, Math.round(value)));
}

/** Records drawn directly before automatic mode switches to density. */
export function resolveParallelDirectRecordCount(
  recordCount: number,
  axisCount: number,
  limit = PARALLEL_DENSITY_DEFAULT_DIRECT_SEGMENT_LIMIT,
): number {
  const pairCount = Math.max(1, axisCount - 1);
  return Math.min(recordCount, Math.floor(Math.max(0, limit) / pairCount));
}

export function resolveParallelRepresentativeRecordCount(
  recordCount: number,
  limit = PARALLEL_DENSITY_DEFAULT_REPRESENTATIVE_RECORD_LIMIT,
): number {
  const normalizedLimit = Number.isFinite(limit)
    ? Math.max(0, Math.floor(limit))
    : PARALLEL_DENSITY_DEFAULT_REPRESENTATIVE_RECORD_LIMIT;
  return Math.min(recordCount, normalizedLimit);
}

/** Direct up to `directSegmentLimit` adjacent-axis segments, hybrid above it. */
export function resolveParallelRenderMode(
  recordCount: number,
  axisCount: number,
  options: ParallelDensityModeOptions,
): ParallelResolvedRenderMode {
  if (options.renderMode === 'density') return 'density';
  if (options.renderMode === 'direct') return 'direct';
  const pairCount = Math.max(1, axisCount - 1);
  const directRecordLimit = Math.floor(
    Math.max(0, options.directSegmentLimit ?? PARALLEL_DENSITY_DEFAULT_DIRECT_SEGMENT_LIMIT) /
    pairCount,
  );
  return recordCount <= directRecordLimit ? 'direct' : 'hybrid';
}

export interface ParallelDensityBinLayout {
  /** Bins along each axis of a pair, including the special bins. */
  logicalResolution: number;
  /** Pair tiles per texture row. */
  tileColumns: number;
  width: number;
  height: number;
  binCount: number;
}

/** Tiles each pair's bin square into one 2D texture, or null if it cannot fit. */
export function createParallelDensityBinLayout(
  pairCount: number,
  resolution: number,
  maxTextureSize: number,
): ParallelDensityBinLayout | null {
  const logicalResolution = resolution + PARALLEL_DENSITY_SPECIAL_BIN_COUNT;
  const pairs = Math.max(1, pairCount);
  const maxColumns = Math.floor(maxTextureSize / logicalResolution);
  if (maxColumns < 1) return null;
  const tileColumns = Math.min(pairs, maxColumns);
  const tileRows = Math.ceil(pairs / tileColumns);
  const height = tileRows * logicalResolution;
  if (height > maxTextureSize) return null;
  return {
    binCount: Math.max(0, pairCount) * logicalResolution * logicalResolution,
    height,
    logicalResolution,
    tileColumns,
    width: tileColumns * logicalResolution,
  };
}

/**
 * One record's density style: 4 bits per 8-bit channel, truncated. Any visible
 * record keeps at least one alpha step, so faint lines stay in the density.
 */
export function packParallelDensityStyle(red: number, green: number, blue: number, alpha: number): number {
  const nibble = (value: number) => (value * 15 / 255) & 15;
  return nibble(red) | (nibble(green) << 4) | (nibble(blue) << 8) |
    ((alpha > 0 ? Math.max(1, nibble(alpha)) : 0) << 12);
}

/**
 * The uniform line color, quantized like the packed per-record density
 * styles, with alpha in the 1/127 steps the bins sum up.
 */
export function quantizeParallelDensityColor(
  color: readonly [number, number, number, number],
): [number, number, number, number] {
  const byte = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 255);
  const packed = packParallelDensityStyle(byte(color[0]), byte(color[1]), byte(color[2]), byte(color[3]));
  const alpha = Math.floor(((packed >>> 12) * 127) / 15) / 127;
  return [(packed & 15) / 15, ((packed >>> 4) & 15) / 15, ((packed >>> 8) & 15) / 15, alpha];
}
