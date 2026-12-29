import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import {
  countLinesLater, type KernelEntries, type KernelNumbers, type LineCounter, type LineCounting, type RowPainting,
} from '../../plot-engine/core/rowKernels.js';
import { hasThreads, MIN_THREAD_ROWS } from '../../plot-engine/core/rowKernelThreads.js';
import { QuickSteps, type RowWork } from '../../plot-engine/core/rowWork.js';
import { estimateLargestShare } from './densityOverview.js';
import { toMaskKernel } from './heatmapCells.js';
import type { FastScatterPointColumns, FastScatterRange } from './types.js';

/** The pixels of the density, one cell for each. */
export interface DensityCells {
  readonly height: number;
  readonly width: number;
  readonly xRange: FastScatterRange;
  readonly yRange: FastScatterRange;
}

export interface DensityRows {
  readonly columns: FastScatterPointColumns;
  readonly end: number;
  /** Only rows that all of them have. */
  readonly masks: readonly RowMask[];
  /** For the sums of colors instead of counts. */
  readonly painting: RowPainting | null;
  readonly start: number;
  readonly yKey: string;
}

/** Rows by cell. */
export interface DensityCounts {
  /** One count, or sums of red, green, blue and alpha, whose colors are multiplied by their alpha. */
  readonly channels: 1 | 4;
  /** With cells for the rows outside of the pixels, see `DENSITY_BORDER`. Another count can overwrite it. */
  readonly table: Uint32Array;
  /** What the number one stands for, as a share of a whole color. */
  readonly unit: number;
}

/** Cells before the first pixel of a line and of a column. Behind the last one is one for values on the upper bound, then one for all others. */
export const DENSITY_BORDER = 3;
const BORDERS = DENSITY_BORDER + 2;
export const getDensityTableSize = ({ height, width }: Pick<DensityCells, 'height' | 'width'>) => ({ height: height + BORDERS, width: width + BORDERS });

/** Every step adds the tables of all threads. */
const THREAD_STEP_ROWS = 2 ** 25;
/** Opaque rows whose colors fit into the sums of one cell. */
const MAX_COLORED_ROWS = 2 ** 24;

function toEntries(values: KernelNumbers, { max, min }: FastScatterRange, count: number): KernelEntries {
  const scale = count / (max - min);
  // Values have to lose their origin first: a time in microseconds has no digits left for the pixels.
  return { above: count + DENSITY_BORDER + 1, high: (max - min) * scale + DENSITY_BORDER, low: DENSITY_BORDER, offset: DENSITY_BORDER, origin: min, scale, values };
}

/** How many bits the sums lose so that they fit. The share is an estimate with room for what it can miss. */
function getColorShift(rowCount: number, getLargestShare: () => number): number {
  if (rowCount <= MAX_COLORED_ROWS) return 0;
  return Math.max(0, Math.ceil(Math.log2(rowCount * Math.min(1, getLargestShare() * 1.1 + 0.015) / MAX_COLORED_ROWS)));
}

/**
 * Counts rows by pixel with the processor. With `waits`, other threads do it while the page goes on.
 * Null when these columns or this browser need the GPU.
 */
export function* countDensity(
  cells: DensityCells, { columns, end, masks, painting, start, yKey }: DensityRows, counter: LineCounter, waits: boolean,
): RowWork<DensityCounts | null> {
  const { x, y: { [yKey]: y } } = columns;
  const { xRange, yRange } = cells;
  if (!isNumberArray(x) || !isNumberArray(y) || !(xRange.max > xRange.min && yRange.max > yRange.min)) return null;
  const { height, width } = getDensityTableSize(cells);
  const from = start - start % 32;
  const shift = painting === null ? 0 : getColorShift(end - from, () => estimateLargestShare(columns, yKey, cells));
  const rows = masks.map((mask) => toMaskKernel(mask, x.length));
  const lines: LineCounting = {
    a: toEntries(x, xRange, cells.width), b: toEntries(y, yRange, cells.height), ...(painting && { colors: { shift, values: painting } }),
    rows: rows.length === 0 ? { op: 'all' } : { args: rows, op: 'and' }, width,
  };
  const channels = painting === null ? 1 : 4;
  const toCounts = ({ buffer, byteOffset, length }: Int32Array): DensityCounts =>
    ({ channels, table: new Uint32Array(buffer, byteOffset, length), unit: 2 ** shift / 255 });
  const later = waits && end - from >= MIN_THREAD_ROWS ? countLinesLater(lines, width * height * channels, from, end) : null;
  if (later !== null) {
    try {
      yield later.settled;
      if (later.state === 'done') return toCounts(later.table);
    } finally {
      later.cancel();
    }
  }
  const count = counter.prepare(lines);
  if (count === null) return null;
  const table = counter.clear(width * height, channels);
  const steps = hasThreads([x, y]) ? new QuickSteps(THREAD_STEP_ROWS, THREAD_STEP_ROWS) : new QuickSteps();
  for (let row = from; row < end;) {
    const next = Math.min(end, row + steps.rows);
    steps.run(() => { count(row, next); });
    row = next;
    yield;
  }
  counter.finish();
  return toCounts(table);
}
