/**
 * Settings that the WebGL2 and the WebGPU renderer share. Each pair of
 * neighboring axes counts its lines in a square of bins: one bin per row of
 * pixels or as many as `binResolution` asks for, and three more for missing
 * values and for values below and above the visible range.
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
/** Opacity of each further line in the background, preselected and selected layer. */
export const PARALLEL_DENSITY_BASE_ALPHA = 0.1;
export const PARALLEL_DENSITY_PRESELECTED_ALPHA = 0.24;
export const PARALLEL_DENSITY_SELECTED_ALPHA = 0.92;
/** Unselected layers fade while a selection is active. */
export const PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA = 0.62;
export const PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA = 0.48;
export const PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION = 0.22;
/** Largest 16-bit value of a stored row. WebGPU keeps axis values in these steps. */
export const PARALLEL_DENSITY_VALUE_STEPS = 65_534;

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
  /** Limit for sampled records. Every record has its own line now, so it no longer changes the picture. */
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
