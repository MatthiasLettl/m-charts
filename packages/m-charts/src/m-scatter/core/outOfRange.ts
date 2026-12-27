import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { XyOutOfRangeMarker } from '../../xy-plot/core/types.js';
import type {
  FastScatterPlotSpec,
  FastScatterPointColumns,
  FastScatterRange,
  FastScatterViewport,
} from './types.js';
import type { FastScatterPlotRect } from './transforms.js';
import { axisToPixel } from './transforms.js';

export interface FastScatterOutOfRangeInput {
  columns: FastScatterPointColumns;
  spec: FastScatterPlotSpec;
  viewport: FastScatterViewport;
  plotRects: readonly FastScatterPlotRect[];
  maxMarkersPerSide?: number;
  minBinSizeCssPx?: number;
  sampleStride?: number;
}

export type FastScatterOutOfRangeMarker = XyOutOfRangeMarker;

export interface FastScatterOutOfRangeResult {
  candidateCount: number;
  durationMs: number;
  markers: readonly FastScatterOutOfRangeMarker[];
  markerCount: number;
}

/** Rows outside of one side of a plot, by their place along it. */
interface SideBins {
  /** Rows that were read. */
  readonly counts: Uint32Array;
  /** The row that is closest to the side, and how far it is away. */
  readonly distances: Float64Array;
  readonly rows: Float64Array;
}

interface OverflowBin {
  readonly count: number;
  readonly positionCssPx: number;
  readonly sourceIndex: number;
}

const DEFAULT_MAX_MARKERS_PER_SIDE = 32;
const DEFAULT_MIN_BIN_SIZE_CSS_PX = 24;
const EDGE_INSET_CSS_PX = 6;
/** Rows whose values are read together, as numbers of one type. */
const BLOCK_ROWS = 4096;

export function computeFastScatterOutOfRangeMarkers(
  input: FastScatterOutOfRangeInput,
): FastScatterOutOfRangeResult {
  const startedAt = performance.now();
  const maxMarkersPerSide = Math.max(
    0,
    Math.floor(input.maxMarkersPerSide ?? DEFAULT_MAX_MARKERS_PER_SIDE),
  );
  const minBinSizeCssPx = Math.max(1, input.minBinSizeCssPx ?? DEFAULT_MIN_BIN_SIZE_CSS_PX);
  const sampleStride = Math.max(1, Math.floor(input.sampleStride ?? 1));

  if (maxMarkersPerSide === 0 || input.columns.x.length === 0) {
    return {
      candidateCount: 0,
      durationMs: performance.now() - startedAt,
      markerCount: 0,
      markers: [],
    };
  }

  const { columns, spec, viewport } = input;
  const rectByPlotId = new Map(input.plotRects.map((rect) => [rect.id, rect]));
  const plots = spec.plots.flatMap(({ id, yKey }) => {
    const [rect, values, yRange] = [rectByPlotId.get(id), columns.y[yKey], viewport.yByPlot[id]];
    if (rect === undefined || values === undefined || yRange === undefined) return [];
    const [xBinCount, yBinCount] = [createBinCount(rect.widthCssPx, minBinSizeCssPx), createBinCount(rect.heightCssPx, minBinSizeCssPx)];
    return [{
      bottom: createSideBins(xBinCount), id, left: createSideBins(yBinCount), rect, right: createSideBins(yBinCount),
      rowCount: Math.min(columns.x.length, values.length), top: createSideBins(xBinCount), values, yRange,
    }];
  });
  const [xBlock, yBlock] = [new Float64Array(BLOCK_ROWS), new Float64Array(BLOCK_ROWS)];
  const rowCount = plots.reduce((count, plot) => Math.max(count, plot.rowCount), 0);
  for (let start = 0; start < rowCount; start += BLOCK_ROWS * sampleStride) {
    readBlock(columns.x, start, sampleStride, xBlock);
    for (const plot of plots) {
      const count = Math.min(BLOCK_ROWS, Math.ceil((plot.rowCount - start) / sampleStride));
      if (count <= 0) continue;
      readBlock(plot.values, start, sampleStride, yBlock);
      countOutside(plot, viewport.x, xBlock, yBlock, count, start, sampleStride, columns.activeMask);
    }
  }

  const markers: FastScatterOutOfRangeMarker[] = [];
  let candidateCount = 0;
  for (const { bottom, id: plotId, left, rect, right, top } of plots) {
    const { heightCssPx, widthCssPx, xCssPx, yCssPx } = rect;
    const add = (
      side: FastScatterOutOfRangeMarker['side'], bins: SideBins, startCssPx: number, sizeCssPx: number,
      place: (positionCssPx: number) => Pick<FastScatterOutOfRangeMarker, 'xCssPx' | 'yCssPx'>,
    ) => {
      const axis = side === 'top' || side === 'bottom' ? 'y' : 'x';
      const occupied: OverflowBin[] = [];
      bins.counts.forEach((count, index) => {
        if (count === 0) return;
        const row = bins.rows[index]!;
        occupied.push({
          count: count * sampleStride, positionCssPx: startCssPx + ((index + 0.5) / bins.counts.length) * sizeCssPx,
          sourceIndex: columns.sourceIndex?.[row] ?? row,
        });
      });
      candidateCount += occupied.reduce((sum, { count }) => sum + count, 0);
      for (const { count, positionCssPx, sourceIndex } of keepLargest(occupied, maxMarkersPerSide)) {
        markers.push({ axis, count, plotId, side, sourceIndex, ...place(positionCssPx) });
      }
    };
    add('top', top, xCssPx, widthCssPx, (x) => ({ xCssPx: x, yCssPx: yCssPx + EDGE_INSET_CSS_PX }));
    add('bottom', bottom, xCssPx, widthCssPx, (x) => ({ xCssPx: x, yCssPx: yCssPx + heightCssPx - EDGE_INSET_CSS_PX }));
    add('left', left, yCssPx, heightCssPx, (y) => ({ xCssPx: xCssPx + EDGE_INSET_CSS_PX, yCssPx: y }));
    add('right', right, yCssPx, heightCssPx, (y) => ({ xCssPx: xCssPx + widthCssPx - EDGE_INSET_CSS_PX, yCssPx: y }));
  }

  return {
    candidateCount,
    durationMs: performance.now() - startedAt,
    markerCount: markers.length,
    markers,
  };
}

const createSideBins = (binCount: number): SideBins => ({
  counts: new Uint32Array(binCount), distances: new Float64Array(binCount).fill(NaN), rows: new Float64Array(binCount),
});

function readBlock(values: ArrayLike<number>, start: number, step: number, block: Float64Array): void {
  if (step === 1 && ArrayBuffer.isView(values)) {
    block.set((values as Float64Array).subarray(start, start + block.length));
    return;
  }
  const count = Math.min(block.length, Math.ceil((values.length - start) / step));
  for (let index = 0; index < count; index += 1) block[index] = values[start + index * step]!;
}

const isNumber = (value: number) => value - value === 0;

interface PlotSides {
  readonly bottom: SideBins;
  readonly left: SideBins;
  readonly rect: FastScatterPlotRect;
  readonly right: SideBins;
  readonly top: SideBins;
  readonly yRange: FastScatterRange;
}

/** A loop over numbers of one type that creates no objects, as it can see a million rows after a gesture. */
function countOutside(
  { bottom, left, rect, right, top, yRange }: PlotSides, xRange: FastScatterRange, xValues: Float64Array, yValues: Float64Array,
  count: number, start: number, step: number, mask: RowMask | undefined,
): void {
  const { heightCssPx, widthCssPx, xCssPx, yCssPx } = rect;
  const [xMin, xMax, yMin, yMax] = [xRange.min, xRange.max, yRange.min, yRange.max];
  const addAlongX = (side: SideBins, x: number, distance: number, row: number) =>
    addRow(side, cssPxToBinIndex(axisToPixel(x, xRange, xCssPx, xCssPx + widthCssPx), xCssPx, widthCssPx, side.counts.length), distance, row);
  const addAlongY = (side: SideBins, y: number, distance: number, row: number) =>
    addRow(side, cssPxToBinIndex(axisToPixel(y, yRange, yCssPx + heightCssPx, yCssPx), yCssPx, heightCssPx, side.counts.length), distance, row);
  for (let index = 0; index < count; index += 1) {
    const x = xValues[index]!;
    const y = yValues[index]!;
    const isInX = x >= xMin && x <= xMax;
    const isInY = y >= yMin && y <= yMax;
    if (isInX === isInY || !isNumber(x) || !isNumber(y)) continue;
    const row = start + index * step;
    if (!clientRowIsActive(mask, row)) continue;
    if (isInX) {
      if (y > yMax) addAlongX(top, x, y - yMax, row);
      else if (y < yMin) addAlongX(bottom, x, yMin - y, row);
    } else if (x < xMin) addAlongY(left, y, xMin - x, row);
    else if (x > xMax) addAlongY(right, y, x - xMax, row);
  }
}

function addRow({ counts, distances, rows }: SideBins, bin: number, distance: number, row: number): void {
  counts[bin]! += 1;
  // Nothing is closer than a number that is not there yet.
  if (!(distance >= distances[bin]!)) {
    distances[bin] = distance;
    rows[bin] = row;
  }
}

function createBinCount(sizeCssPx: number, minBinSizeCssPx: number): number {
  return Math.max(1, Math.ceil(Math.max(1, sizeCssPx) / minBinSizeCssPx));
}

function cssPxToBinIndex(
  cssPx: number,
  minCssPx: number,
  sizeCssPx: number,
  binCount: number,
): number {
  const normalized = sizeCssPx === 0 ? 0 : (cssPx - minCssPx) / sizeCssPx;
  return Math.min(binCount - 1, Math.max(0, Math.floor(normalized * binCount)));
}

/** The bins with the most rows, by their place. */
function keepLargest(bins: readonly OverflowBin[], count: number): readonly OverflowBin[] {
  if (bins.length <= count) return bins;
  return [...bins].sort((left, right) => right.count - left.count || left.positionCssPx - right.positionCssPx).slice(0, count)
    .sort((left, right) => left.positionCssPx - right.positionCssPx);
}
