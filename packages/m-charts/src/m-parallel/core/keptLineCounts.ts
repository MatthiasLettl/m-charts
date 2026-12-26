import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { getRowMaskChange, type RowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import type { ParallelBrushIntervals, ParallelBuffers } from './buffers.js';
import type { LineCountRequest } from './lineCounting.js';
import { lineColorShift, type AxisSteps } from './lineTables.js';

/** Buffers of a client view, whose masks and columns never change in place. */
export const boundParallelBuffers = new WeakSet<ParallelBuffers>();

/** Fewer rows are counted again as fast as their counts are copied. */
const MIN_KEPT_ROWS = 2 ** 18;
/** So many changed rows are read and counted in a millisecond, and so many take less than a frame. */
const CHANGED_ROWS_PER_MS = 200_000;
const QUICK_ROWS = 2 ** 20;
/** Bytes per row that the counts may take while nothing changes. */
const RESTING_BYTES = 2;

/** The rows that counts have: the ones of a mask, and inside of brushes if there are any. */
export interface CountedRows {
  brushes: ParallelBrushIntervals | undefined;
  mask: RowMask | undefined;
}

interface KeptCounts<T> extends CountedRows {
  a: AxisSteps;
  b: AxisSteps;
  bytes: number;
  colorShift: number;
  counts: T;
  rowCount: number;
  series: object | undefined;
  styles: unknown;
  valuesA: unknown;
  valuesB: unknown;
}

type LineChange = { before: CountedRows; change: RowMaskChange | null } | { from: number };

/**
 * Keeps the counts between two axes from before they were added up, so that a
 * linked brush only adds and removes the rows that it changes, and a stream
 * only adds its new ones.
 */
export class KeptLineCounts<T> {
  private readonly kept = new Map<string, KeptCounts<T>>();

  /** `countMs` estimates how long it takes to count all rows again. */
  constructor(private readonly countMs: (request: LineCountRequest) => number, private readonly release: (counts: T) => void = () => undefined) {}

  /** Whether the next brush or the next rows can go on from these counts. */
  follows({ axisA, axisB, layer: { brushes, buffers, masks, rows, series }, motion, share }: LineCountRequest): boolean {
    if (share !== undefined) return false;
    if (series !== undefined) return !motion && (rows?.length ?? buffers.recordCount) >= MIN_KEPT_ROWS;
    return !motion && rows === undefined && masks === undefined && (buffers.activeMask ?? brushes) !== undefined &&
      buffers.recordCount >= MIN_KEPT_ROWS && boundParallelBuffers.has(buffers) &&
      [buffers.rawValuesByAxis[axisA], buffers.rawValuesByAxis[axisB]].every((column) => column === undefined || ArrayBuffer.isView(column));
  }

  /** Whether there are earlier counts with only a few rows to change. */
  has(request: LineCountRequest): boolean {
    const entry = this.kept.get(pairKey(request));
    if (entry === undefined || !this.follows(request)) return false;
    const change = this.changeSince(entry, request);
    return change !== null && ('from' in change || change.change === null || change.change.count <= QUICK_ROWS);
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
    const { a, axisA, axisB, b, layer: { brushes, buffers, rows, series } } = request;
    const key = pairKey(request);
    this.remove(key);
    this.kept.set(key, {
      a, b, brushes, bytes, colorShift: colorShiftOf(request), counts, mask: buffers.activeMask,
      rowCount: rows?.length ?? buffers.recordCount, series, styles: buffers.styleBuffers, valuesA: buffers.rawValuesByAxis[axisA], valuesB: buffers.rawValuesByAxis[axisB],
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
    const { a, axisA, axisB, b, layer: { brushes, buffers, rows, series } } = request;
    if (!sameSteps(entry.a, a) || !sameSteps(entry.b, b) || entry.series !== series) return null;
    if (series !== undefined) {
      const from = entry.rowCount;
      if (from > (rows?.length ?? buffers.recordCount) || entry.colorShift !== colorShiftOf(request)) return null;
      return rows === undefined ? { from } : { before: entry, change: { added: rows.subarray(from), count: rows.length - from, removed: new Uint32Array(0) } };
    }
    if (entry.styles !== buffers.styleBuffers || entry.valuesA !== buffers.rawValuesByAxis[axisA] ||
      entry.valuesB !== buffers.rawValuesByAxis[axisB]) return null;
    if ((brushes ?? entry.brushes) !== undefined) return { before: entry, change: null };
    const change = getRowMaskChange(entry.mask!, buffers.activeMask!);
    return change !== null && change.count / CHANGED_ROWS_PER_MS < this.countMs(request) ? { before: entry, change } : null;
  }

  private remove(key: string): void {
    const entry = this.kept.get(key);
    if (entry === undefined) return;
    this.kept.delete(key);
    this.release(entry.counts);
  }
}

function pairKey({ axisA, axisB, layer: { layer } }: LineCountRequest): string {
  return `${layer}\n${axisA}\n${axisB}`;
}

function colorShiftOf({ layer: { buffers, styled } }: LineCountRequest): number {
  return styled ? lineColorShift(buffers.recordCount) : 0;
}

function sameSteps(left: AxisSteps, right: AxisSteps): boolean {
  return left.count === right.count && left.high === right.high && left.low === right.low &&
    left.offset === right.offset && left.origin === right.origin && left.scale === right.scale;
}
