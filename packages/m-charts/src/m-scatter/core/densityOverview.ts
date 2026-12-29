import type { FastScatterPointColumns, FastScatterRange, FastScatterViewport } from './types.js';
import { getXRevision } from './xOrder.js';

/**
 * How a scatter plot shows more than a million visible points. `points` draws
 * the glyphs of all points over each other. `density` counts the points per CSS
 * pixel and colors by the average color and the count, with glyphs for points
 * without neighbors.
 */
export type FastScatterOverviewMode = 'density' | 'points';

export const SCATTER_DENSITY_MIN_POINTS = 1_000_000;
/** Opacity of a pixel with a single point. */
export const SCATTER_DENSITY_MIN_ALPHA = 0.35;
/**
 * Without neighbors a point also shows its glyph, as a single pixel is easy to
 * miss. Points that are closer share the area of one glyph, so that places with
 * few points never look fuller than places with many. To find neighbors, points
 * are counted in blocks whose sides are this many times the radius of a glyph.
 */
const BLOCK_RADII = 10;
export const SCATTER_DENSITY_MIN_BLOCK_SIZE = 8;
const MAX_BLOCK_SIZE = 32;
/** Selected points must stand out where they are few among many. */
export const SCATTER_DENSITY_MIN_SELECTED_ALPHA = 0.6;

/** Side of a block in CSS pixels, for glyphs with this radius. */
export function getScatterDensityBlockSize(radiusCssPx: number): number {
  return Math.min(MAX_BLOCK_SIZE, Math.max(SCATTER_DENSITY_MIN_BLOCK_SIZE, Math.ceil(radiusCssPx * BLOCK_RADII)));
}

/** Random rows are slow to read, and every frame needs this number. */
const SAMPLE_ROWS = 16_384;
const GOLDEN_RATIO = 0.618_033_988_749_895;
/** A half float cannot add ones past 2048. */
const MAX_FULL_COUNT = 2048;

let sampleRows = new Uint32Array(0);
let sampledRowCount = 0;

/** Steps of the golden ratio spread evenly without a period that data could share. */
function getSampleRows(rowCount: number): Uint32Array {
  if (rowCount !== sampledRowCount) {
    sampleRows = Uint32Array.from({ length: SAMPLE_ROWS }, (_, sample) => Math.floor((sample * GOLDEN_RATIO) % 1 * rowCount));
    sampledRowCount = rowCount;
  }
  return sampleRows;
}

/** By the revisions of X and Y, as an app can write other values into the same arrays. */
const samplesByRevision = new WeakMap<object, WeakMap<object, Float64Array>>();

/** Next to each other, as every frame reads them. */
function getSamples(x: FastScatterPointColumns['x'], column: ArrayLike<number>): Float64Array {
  const revision = getXRevision(x);
  let samples = samplesByRevision.get(revision);
  if (samples === undefined) samplesByRevision.set(revision, samples = new WeakMap());
  const columnRevision = getXRevision(column as FastScatterPointColumns['x']);
  let values = samples.get(columnRevision);
  if (values === undefined) samples.set(columnRevision, values = Float64Array.from(getSampleRows(x.length), (row) => column[row]!));
  return values;
}

/** Estimates how many rows a plot shows. The same rows are tested every time. */
export function estimateVisibleScatterPoints(
  { activeMask, x, y }: Pick<FastScatterPointColumns, 'activeMask' | 'x'> & { readonly y: Readonly<Record<string, ArrayLike<number>>> },
  yKey: string,
  xRange: FastScatterRange,
  yRange: FastScatterRange,
): number {
  const values = y[yKey];
  const rowCount = x.length;
  if (values === undefined) return 0;
  // Few rows can still get other values.
  const isSampled = rowCount > SAMPLE_ROWS;
  const [xs, ys] = isSampled ? [getSamples(x, x), getSamples(x, values)] : [x, values];
  const rows = isSampled && activeMask !== undefined ? getSampleRows(rowCount) : null;
  const samples = Math.min(rowCount, SAMPLE_ROWS);
  let visible = 0;
  for (let sample = 0; sample < samples; sample += 1) {
    const xValue = xs[sample]!;
    const yValue = ys[sample]!;
    if (!(xValue >= xRange.min && xValue <= xRange.max && yValue >= yRange.min && yValue <= yRange.max)) continue;
    const row = rows === null ? sample : rows[sample]!;
    if (activeMask === undefined || ((activeMask[row >>> 5] ?? 0) & (1 << (row & 31))) !== 0) visible += 1;
  }
  return visible * rowCount / Math.max(1, samples);
}

/** About the largest share of all rows that one pixel has. */
export function estimateLargestShare(
  { x, y }: Pick<FastScatterPointColumns, 'x' | 'y'>, yKey: string,
  { height, width, xRange, yRange }: { readonly height: number; readonly width: number; readonly xRange: FastScatterRange; readonly yRange: FastScatterRange },
): number {
  const [xs, ys] = [getSamples(x, x), getSamples(x, y[yKey]!)];
  const place = (value: number, { max, min }: FastScatterRange, count: number) => Math.min(count - 1, Math.floor((value - min) / (max - min) * count));
  const cells = Uint32Array.from(xs, (xValue, sample) => {
    const [column, line] = [place(xValue, xRange, width), place(ys[sample]!, yRange, height)];
    return column >= 0 && line >= 0 ? line * width + column + 1 : 0;
  }).sort();
  let largest = 0;
  for (let start = 0, end = 0; start < cells.length; start = end) {
    while (end < cells.length && cells[end] === cells[start]) end += 1;
    if (cells[start] !== 0) largest = Math.max(largest, end - start);
  }
  return largest / Math.max(1, cells.length);
}

export interface ScatterDensityOverview {
  /** Whether the frame shows counts instead of glyphs. */
  readonly active: boolean;
  /** Per plot, the count per CSS pixel from which on a pixel is opaque. */
  readonly fullCounts: readonly number[];
  /** Estimated points of the fullest plot. */
  readonly visibleCount: number;
}

/** The decision for one frame, equal on both renderers, or null without `density`. */
export function resolveScatterDensityOverview(
  columns: FastScatterPointColumns,
  viewport: FastScatterViewport,
  overviewMode: FastScatterOverviewMode | undefined,
  plots: readonly { readonly areaCssPx: number; readonly plotId: string; readonly yKey: string }[],
): ScatterDensityOverview | null {
  if (overviewMode !== 'density') return null;
  const counts = plots.map(({ plotId, yKey }) => {
    const yRange = viewport.yByPlot[plotId];
    return yRange === undefined ? 0 : estimateVisibleScatterPoints(columns, yKey, viewport.x, yRange);
  });
  const visibleCount = Math.max(0, ...counts);
  return {
    active: visibleCount > SCATTER_DENSITY_MIN_POINTS,
    // Leave room above the average, as points gather in a part of the plot.
    fullCounts: plots.map(({ areaCssPx }, index) =>
      Math.min(MAX_FULL_COUNT, Math.max(16, 32 * counts[index]! / Math.max(1, areaCssPx)))),
    visibleCount,
  };
}
