import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { getRowMaskChange, type RowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import type { ParallelBuffers } from './buffers.js';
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

interface KeptCounts<T> {
  a: AxisSteps;
  b: AxisSteps;
  bytes: number;
  color: unknown;
  colorShift: number;
  counts: T;
  mask: RowMask | undefined;
  rowCount: number;
  series: object | undefined;
  valuesA: unknown;
  valuesB: unknown;
}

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
  follows({ axisA, axisB, layer: { buffers, masks, rows, series }, motion, share }: LineCountRequest): boolean {
    if (share !== undefined) return false;
    if (series !== undefined) return !motion && (rows?.length ?? buffers.recordCount) >= MIN_KEPT_ROWS;
    return !motion && rows === undefined && masks === undefined && buffers.activeMask !== undefined &&
      buffers.recordCount >= MIN_KEPT_ROWS && boundParallelBuffers.has(buffers) &&
      [buffers.rawValuesByAxis[axisA], buffers.rawValuesByAxis[axisB], buffers.styleBuffers?.color]
        .every((column) => column === undefined || (ArrayBuffer.isView(column) && column.byteOffset % 4 === 0));
  }

  /** Whether there are earlier counts with only a few rows to change. */
  has(request: LineCountRequest): boolean {
    const entry = this.kept.get(pairKey(request));
    if (entry === undefined || !this.follows(request)) return false;
    const change = this.changeSince(entry, request);
    return change !== null && ('from' in change || change.change.count <= QUICK_ROWS);
  }

  /** Earlier counts and the rows to change in them or to add from a first one on, or null. The caller gives them back with `keep`. */
  take(request: LineCountRequest): { change: RowMaskChange; counts: T } | { counts: T; from: number } | null {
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
    const { a, axisA, axisB, b, layer: { buffers, rows, series } } = request;
    const key = pairKey(request);
    this.remove(key);
    this.kept.set(key, {
      a, b, bytes, color: buffers.styleBuffers?.color, colorShift: colorShiftOf(request), counts, mask: buffers.activeMask,
      rowCount: rows?.length ?? buffers.recordCount, series, valuesA: buffers.rawValuesByAxis[axisA], valuesB: buffers.rawValuesByAxis[axisB],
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

  private changeSince(entry: KeptCounts<T>, request: LineCountRequest): { change: RowMaskChange } | { from: number } | null {
    const { a, axisA, axisB, b, layer: { buffers, rows, series } } = request;
    if (!sameSteps(entry.a, a) || !sameSteps(entry.b, b) || entry.series !== series) return null;
    if (series !== undefined) {
      const from = entry.rowCount;
      if (from > (rows?.length ?? buffers.recordCount) || entry.colorShift !== colorShiftOf(request)) return null;
      return rows === undefined ? { from } : { change: { added: rows.subarray(from), count: rows.length - from, removed: new Uint32Array(0) } };
    }
    if (entry.color !== buffers.styleBuffers?.color || entry.valuesA !== buffers.rawValuesByAxis[axisA] ||
      entry.valuesB !== buffers.rawValuesByAxis[axisB]) return null;
    const change = getRowMaskChange(entry.mask!, buffers.activeMask!);
    return change !== null && change.count / CHANGED_ROWS_PER_MS < this.countMs(request) ? { change } : null;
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
