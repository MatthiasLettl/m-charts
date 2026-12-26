import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { getRowMaskChange, type RowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import type { ParallelBuffers } from './buffers.js';
import type { LineCountRequest } from './lineCounting.js';
import type { AxisSteps } from './lineTables.js';

/** Buffers of a client view, whose masks and columns never change in place. */
export const boundParallelBuffers = new WeakSet<ParallelBuffers>();

/** Fewer rows are counted again as fast as their counts are copied. */
const MIN_KEPT_ROWS = 2 ** 18;
/** Bytes per row that the counts may take while nothing changes. */
const RESTING_BYTES = 2;

interface KeptCounts<T> {
  a: AxisSteps;
  b: AxisSteps;
  bytes: number;
  color: unknown;
  counts: T;
  mask: RowMask;
  valuesA: unknown;
  valuesB: unknown;
}

/**
 * Keeps the counts between two axes from before they were added up, so that a
 * linked brush only adds and removes the rows that it changes.
 */
export class KeptLineCounts<T> {
  private readonly kept = new Map<string, KeptCounts<T>>();

  constructor(private readonly release: (counts: T) => void = () => undefined) {}

  /** Whether the next brush can go on from these counts. */
  follows({ axisA, axisB, layer: { buffers, masks, rows }, motion }: LineCountRequest): boolean {
    return !motion && rows === undefined && masks === undefined && buffers.activeMask !== undefined &&
      buffers.recordCount >= MIN_KEPT_ROWS && boundParallelBuffers.has(buffers) &&
      [buffers.rawValuesByAxis[axisA], buffers.rawValuesByAxis[axisB], buffers.styleBuffers?.color]
        .every((column) => column === undefined || (ArrayBuffer.isView(column) && column.byteOffset % 4 === 0));
  }

  /** Earlier counts and the rows to change in them, or null. The caller gives them back with `keep`. */
  take(request: LineCountRequest): { change: RowMaskChange; counts: T } | null {
    if (!this.follows(request)) return null;
    const key = pairKey(request);
    const entry = this.kept.get(key);
    if (entry === undefined) return null;
    this.kept.delete(key);
    const { buffers } = request.layer;
    const change = sameSteps(entry.a, request.a) && sameSteps(entry.b, request.b) && entry.color === buffers.styleBuffers?.color &&
      entry.valuesA === buffers.rawValuesByAxis[request.axisA] && entry.valuesB === buffers.rawValuesByAxis[request.axisB]
      ? getRowMaskChange(entry.mask, buffers.activeMask!) : null;
    if (change === null) {
      this.release(entry.counts);
      return null;
    }
    return { change, counts: entry.counts };
  }

  keep(request: LineCountRequest, counts: T, bytes: number): void {
    const { a, axisA, axisB, b, layer: { buffers } } = request;
    const key = pairKey(request);
    this.remove(key);
    this.kept.set(key, {
      a, b, bytes, color: buffers.styleBuffers?.color, counts, mask: buffers.activeMask!,
      valuesA: buffers.rawValuesByAxis[axisA], valuesB: buffers.rawValuesByAxis[axisB],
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
      rows = entry.mask.length * 32;
    }
    if (bytes > rows * RESTING_BYTES) this.clear();
  }

  clear(): void {
    for (const key of [...this.kept.keys()]) this.remove(key);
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

function sameSteps(left: AxisSteps, right: AxisSteps): boolean {
  return left.count === right.count && left.high === right.high && left.low === right.low &&
    left.offset === right.offset && left.origin === right.origin && left.scale === right.scale;
}
