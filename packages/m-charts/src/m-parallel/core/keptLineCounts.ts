import { getRowMaskCount, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { estimateRowMaskChange, getRowMaskChange, type RowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import { normalizeParallelBrushIntervals, type ParallelBrushIntervals, type ParallelBuffers } from './buffers.js';
import type { LineCountRequest, LineRows } from './lineCounting.js';
import { lineColorShift, type AxisSteps } from './lineTables.js';

/** Buffers of a client view or a stream, whose masks and columns never change in place. */
export const boundParallelBuffers = new WeakSet<ParallelBuffers>();

/** Whether no row is hidden. */
export function showsAllRows(buffers: ParallelBuffers): boolean {
  return buffers.activeMask === undefined || (boundParallelBuffers.has(buffers) && getRowMaskCount(buffers.activeMask) === buffers.recordCount);
}

/**
 * The rows that a table has lines of. Their arrays are only held weakly, as they can be large. Once nobody else has
 * them, nobody can ask for the same rows again either.
 */
export class LineSource {
  private readonly arrays: readonly (WeakRef<object> | undefined)[] | null;
  private readonly brushes: string;
  readonly recordCount: number;
  private readonly version: number;

  constructor(layer: LineRows, private readonly axes: readonly [string, string], readonly bytes: number, readonly isSlow: boolean) {
    this.arrays = sourceArrays(layer, axes)?.map((array) => array && new WeakRef(array)) ?? null;
    this.brushes = brushKey(layer);
    this.recordCount = layer.buffers.recordCount;
    this.version = layer.version;
  }

  /** Whether a layer has the same lines between these axes. */
  matches(layer: LineRows, axes: readonly [string, string]): boolean {
    if (axes[0] !== this.axes[0] || axes[1] !== this.axes[1]) return false;
    if (layer.version === this.version) return true;
    const arrays = sourceArrays(layer, axes);
    return arrays !== null && this.arrays !== null && layer.buffers.recordCount === this.recordCount && brushKey(layer) === this.brushes &&
      arrays.every((array, index) => {
        const own = this.arrays![index];
        return own === undefined ? array === undefined : array !== undefined && own.deref() === array;
      });
  }
}

/** What the lines follow from, or null if an app can change it in place. */
function sourceArrays(layer: LineRows, axes: readonly [string, string]): (object | undefined)[] | null {
  const { buffers, masks, rows, styled } = layer;
  if (!boundParallelBuffers.has(buffers) || masks !== undefined) return null;
  return [
    showsAllRows(buffers) ? undefined : buffers.activeMask, rows, styled ? buffers.styleBuffers : undefined,
    ...axes.map((axis) => buffers.rawValuesByAxis[axis] as object | undefined),
  ];
}

function brushKey({ brushes, buffers }: LineRows): string {
  return brushes === undefined ? '' : JSON.stringify(normalizeParallelBrushIntervals(brushes, buffers.axisOrder));
}

/** Fewer rows are counted again as fast as their counts are copied. */
const MIN_KEPT_ROWS = 2 ** 18;
/** All cores together count all rows in less time than the page counts more than one changed row in so many. */
const THREAD_CHANGED_ROWS = 32;
/** So many changed rows take a few milliseconds, colored ones much longer. */
const QUICK_ROWS = 2 ** 18;
const QUICK_COLORED_ROWS = 2 ** 16;
/** The same for a shader. */
const QUICK_SHADER_ROWS = 2 ** 24;
/** Bytes per row that the counts may take while nothing changes. */
const RESTING_BYTES = 2;

/** The rows that counts have: the ones of a mask, and inside of brushes if there are any. */
export interface CountedRows {
  brushes: ParallelBrushIntervals | undefined;
  mask: RowMask | undefined;
  /** Whether the mask hides nothing. */
  showsAll: boolean;
}

interface KeptCounts<T> extends CountedRows {
  a: AxisSteps;
  b: AxisSteps;
  bytes: number;
  colorShift: number;
  counts: T;
  rowCount: number;
  /** The colors and the values that they come from. */
  sources: readonly (object | null)[];
}

/** Without a `change`, a shader finds the changed rows, about `count` of them if somebody knows. */
type LineChange = { before: CountedRows; change: RowMaskChange | null; count?: number } | { from: number };

/**
 * Keeps the counts between two axes from before they were added up, so that a
 * linked brush only adds and removes the rows that it changes, and a stream
 * only adds its new ones.
 */
export class KeptLineCounts<T> {
  private readonly kept = new Map<string, KeptCounts<T>>();

  /** `usesThreads` tells whether all cores would count the rows again. With `isShader`, nobody needs to list the changed rows. */
  constructor(
    private readonly usesThreads: (request: LineCountRequest) => boolean = () => false, private readonly release: (counts: T) => void = () => undefined,
    private readonly isShader = false,
  ) {}

  /** Whether the next brush or the next rows can go on from these counts. */
  follows({ axisA, axisB, layer: { brushes, buffers, grows, masks, rows }, motion, share }: LineCountRequest): boolean {
    return share === undefined && !motion && rows === undefined && masks === undefined && buffers.recordCount >= MIN_KEPT_ROWS &&
      boundParallelBuffers.has(buffers) && (grows === true || (buffers.activeMask ?? brushes) !== undefined &&
        [axisA, axisB].every((axis) => buffers.rawValuesByAxis[axis] === undefined || ArrayBuffer.isView(buffers.rawValuesByAxis[axis])));
  }

  /** Whether there are earlier counts with at most this many rows to change, only a few unless given. */
  has(request: LineCountRequest, limit = this.isShader ? QUICK_SHADER_ROWS : request.layer.styled ? QUICK_COLORED_ROWS : QUICK_ROWS): boolean {
    const entry = this.kept.get(pairKey(request));
    if (entry === undefined || !this.follows(request)) return false;
    const change = this.changeSince(entry, request);
    return change !== null && ('from' in change || (change.change?.count ?? change.count ?? 0) <= limit);
  }

  /**
   * Earlier counts with the rows that they have, and the ones to change or to add from a first one on, or null.
   * Nobody knows which rows change with a brush that only the graphics card looks at. The caller gives the counts back with `keep`.
   */
  take(request: LineCountRequest): ({ counts: T } & LineChange) | null {
    if (!this.follows(request)) return null;
    const key = pairKey(request);
    const entry = this.kept.get(key);
    if (entry === undefined) return null;
    this.kept.delete(key);
    const { counts } = entry;
    const change = this.changeSince(entry, request);
    if (change !== null) return { ...change, counts };
    this.release(counts);
    return null;
  }

  keep(request: LineCountRequest, counts: T, bytes: number): void {
    const { a, b, layer: { brushes, buffers } } = request;
    const key = pairKey(request);
    this.remove(key);
    this.kept.set(key, {
      a, b, brushes, bytes, colorShift: colorShiftOf(request), counts, mask: buffers.activeMask, showsAll: showsAllRows(buffers),
      rowCount: buffers.recordCount, sources: readSources(request),
    });
    // Pairs that are no longer next to each other go first.
    const known = [...this.kept.keys()].filter((other) => other.startsWith(key.slice(0, key.indexOf('\n') + 1)));
    for (const oldest of known.slice(0, 1 - buffers.axisCount)) this.remove(oldest);
  }

  /** Frees counts that are large for the number of rows. */
  rest(): void {
    let bytes = 0;
    let rows = 0;
    for (const entry of this.kept.values()) {
      bytes += entry.bytes;
      rows = Math.max(rows, entry.rowCount);
    }
    if (bytes > rows * RESTING_BYTES) this.clear();
  }

  clear(): void {
    for (const key of [...this.kept.keys()]) this.remove(key);
  }

  private changeSince(entry: KeptCounts<T>, request: LineCountRequest): LineChange | null {
    const { a, b, layer: { brushes, buffers } } = request;
    if (!sameSteps(entry.a, a) || !sameSteps(entry.b, b)) return null;
    if (buffers.recordCount !== entry.rowCount) {
      const isLonger = buffers.recordCount > entry.rowCount && entry.colorShift === colorShiftOf(request) && (brushes ?? entry.brushes) === undefined &&
        (entry.showsAll && showsAllRows(buffers) || continues(buffers.activeMask ?? null, entry.mask ?? null)) &&
        readSources(request).every((source, index) => continues(source, entry.sources[index]!));
      return isLonger ? { from: entry.rowCount } : null;
    }
    if (readSources(request).some((source, index) => source !== entry.sources[index])) return null;
    if ((brushes ?? entry.brushes) !== undefined) return { before: entry, change: null };
    if (entry.mask === buffers.activeMask) return { from: entry.rowCount };
    if (entry.mask === undefined || buffers.activeMask === undefined) return null;
    if (this.isShader) {
      const count = estimateRowMaskChange(entry.mask, buffers.activeMask);
      return count * 2 < request.layer.count ? { before: entry, change: null, count } : null;
    }
    const change = getRowMaskChange(entry.mask, buffers.activeMask);
    if (change === null || change.count * THREAD_CHANGED_ROWS > entry.rowCount && this.usesThreads(request)) return null;
    return { before: entry, change };
  }

  private remove(key: string): void {
    const entry = this.kept.get(key);
    if (entry === undefined) return;
    this.kept.delete(key);
    this.release(entry.counts);
  }
}

function readSources({ axisA, axisB, layer: { buffers: { rawValuesByAxis, styleBuffers }, styled } }: LineCountRequest): readonly (object | null)[] {
  return [(styled ? styleBuffers : undefined) ?? null, rawValuesByAxis[axisA] ?? null, rawValuesByAxis[axisB] ?? null];
}

function pairKey({ axisA, axisB, layer: { layer } }: LineCountRequest): string {
  return `${layer}\n${axisA}\n${axisB}`;
}

function colorShiftOf({ layer: { buffers, styled } }: LineCountRequest): number {
  return styled ? lineColorShift(buffers.recordCount) : 0;
}

export function sameSteps(left: AxisSteps, right: AxisSteps): boolean {
  return left.count === right.count && left.high === right.high && left.low === right.low &&
    left.offset === right.offset && left.origin === right.origin && left.scale === right.scale;
}
