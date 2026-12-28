import type { MapCamera } from './camera.js';
import { BLOCK_ROWS, PART_ROWS } from './buffers.js';
import { createHiddenPoints, TESTED_BOXES, type HiddenPoints, type HiddenView } from './hiddenPoints.js';
import { WORLD_UNITS } from './mercator.js';
import type { RowFlags } from './rowFlags.js';
import type { PointTable } from './rowScan.js';
import { FoundPoints, type ShownPoints } from './shownPoints.js';
import type { Blocks } from './spatialOrder.js';
import { TablePoints } from './tablePoints.js';

/** Leaving out fewer rows than half of them is not worth it. */
const MIN_ROWS = 4_000_000;
const MAX_SHARE = 0.5;
/** Marks that reach further than this are too few to hide each other. */
const MAX_REACH_PX = 128;
/** Rows of the first step. Later ones have as many as `STEP_MS` is enough for, or as all threads can take. */
const START_ROWS = 2 ** 14;
const STEP_MS = 4;
/** Blocks of one step. Most of them can have no rows that a mask lets through. */
const MAX_PICKED = 2 ** 16;
/** See `HiddenView`. Circle, square, triangle, pin, whose place is at its end, and arrow, which has two parts. */
const COVERS = [1, 1, 0.447, 0, 0.28];
const DEPTHS = [1, 1, 1, 0, 0.1];
const REACHES = [1, 1.4143, 1.4143, 1.8401, 1.0385];

export interface PointSource {
  readonly blocks: Blocks;
  /** X and Y by position. */
  readonly places: Uint32Array;
  /** Instead of the ones above when the rows have no order yet. Then the row is its position. */
  readonly table: PointTable | null;
}

/** What to show. Views with the same values show the same points. */
export interface PointView extends PointSource {
  readonly camera: MapCamera;
  /** Copy of the world. */
  readonly copy: number;
  readonly flags: RowFlags | null;
  /** Of an outline, from 0 to 1. Null for the marks themselves. */
  readonly haloAlpha: number | null;
  readonly haloPx: number;
  readonly heightPx: number;
  /** See `MapPointPart`. */
  readonly looksKey: unknown;
  readonly maxRadiusPx: number;
  /** Of the layer. */
  readonly opacity: number;
  /** Colors and styles for some positions, one after the other. */
  readonly readLooks: (positions: Uint32Array, out: Uint32Array) => void;
  /** Positions from back to front, as first one and number. */
  readonly runs: readonly number[];
  /** Of all points, or null when they can differ. */
  readonly shape: number | null;
  /** Pixels per step of a radius. */
  readonly stepPx: number;
  /** Of the positions. */
  readonly version: number;
  readonly widthPx: number;
}

/** Pixels that the marks of a view can reach, with smooth edges and sizes that are rounded. */
const getReach = ({ haloPx, maxRadiusPx, shape, stepPx }: PointView): number =>
  (Math.max(1, maxRadiusPx + stepPx) + haloPx) * (shape === null ? Math.max(...REACHES) : REACHES[shape]!) + 0.5;

const canCull = (view: PointView | null): view is PointView => view !== null && view.camera.globeness === 0 && getReach(view) <= MAX_REACH_PX;

/**
 * Finds the points of flat views that others do not hide, for layers from the
 * back to the front. Every pixel knows how much light the marks in front of it
 * still let through. A mark with all of its pixels behind opaque ones does not
 * show at all. Most marks are not even looked at, since nothing shows in the
 * area with them. So the work depends on the pixels and hardly on the number of
 * rows, and only the marks that can show need a color and a style. Layers get
 * null when their marks hide too little of each other. Stops after each
 * `budgetMs`.
 */
export function* cullPoints(views: readonly (PointView | null)[], budgetMs: number, hasKernels = true): Generator<undefined, readonly (ShownPoints | null)[]> {
  const own = views.filter(canCull);
  const [first] = own;
  if (first === undefined) return views.map(() => null);
  const room = Math.ceil(2 * Math.max(...own.map(getReach))) + 2;
  const hidden = createHiddenPoints(first.widthPx, first.heightPx, room, hasKernels);
  try {
    const found = new Map<PointView, ShownPoints | null>();
    let endsAt = performance.now() + budgetMs;
    for (const view of own.reverse()) {
      const hiddenView = createHiddenView(view, room);
      hidden.setView(hiddenView);
      const work = (view.table === null ? new PointCuller(view, hidden) : new TablePoints(view, view.table, hidden, hiddenView, hasKernels)).run();
      let next = work.next();
      for (; next.done !== true; next = work.next()) {
        if (performance.now() < endsAt) continue;
        yield;
        endsAt = performance.now() + budgetMs;
      }
      found.set(view, next.value);
    }
    return views.map((view) => (view && found.get(view)) ?? null);
  } finally {
    hidden.release();
  }
}

/** From steps around the origin to pixels, which start `room` before the view. */
function getMatrix({ camera: { mercator: m, pxPerUnit }, copy, heightPx, widthPx }: PointView, room: number): number[] {
  const rows = [0, 1, 3].map((row) => [m[row]! * pxPerUnit, m[row + 4]! * pxPerUnit, m[row + 12]! + m[row]! * pxPerUnit * copy * WORLD_UNITS]);
  return [0, 1, 2].flatMap((column) => [
    rows[0]![column]! * widthPx / 2 + rows[2]![column]! * (widthPx / 2 + room),
    -rows[1]![column]! * heightPx / 2 + rows[2]![column]! * (heightPx / 2 + room),
    rows[2]![column]!,
  ]);
}

const createHiddenView = (view: PointView, room: number): HiddenView => {
  const { camera: { near, originX, originY }, haloAlpha, haloPx, opacity, stepPx } = view;
  return {
    covers: COVERS, depths: DEPTHS, haloPx, matrix: getMatrix(view, room), near, opacity: haloAlpha ?? opacity, originX, originY, reach: getReach(view), reaches: REACHES, stepPx,
  };
};

class PointCuller {
  private boxCount = 0;
  private readonly found = new FoundPoints();
  private readonly maxFound: number;
  private looksAtOnce = START_ROWS;
  /** The next blocks and their bounds. */
  private readonly picked = new Uint32Array(TESTED_BOXES);
  private readonly pickedBounds = new Uint32Array(TESTED_BOXES * 4);
  private readonly positions: Uint32Array;
  private rowCount = 0;
  private rowsAtOnce = START_ROWS;

  constructor(private readonly view: PointView, private readonly hidden: HiddenPoints) {
    this.positions = new Uint32Array(hidden.maxRows);
    this.maxFound = Math.max(MIN_ROWS, view.runs.reduce((sum, count, index) => sum + (index & 1) * count, 0) * MAX_SHARE);
  }

  /** Null when it gave up. */
  * run(): Generator<undefined, ShownPoints | null> {
    const { found, hidden, maxFound, picked, view: { flags, runs } } = this;
    if (flags !== null) yield* flags.prepare(runs);
    for (let run = runs.length - 2; run >= 0; run -= 2) {
      const start = runs[run]!;
      const end = start + runs[run + 1]!;
      const first = Math.floor(start / BLOCK_ROWS);
      for (let to = Math.ceil(end / BLOCK_ROWS); to > first;) {
        const { bounds, next } = this.pick(first, to);
        const open = hidden.findOpen(bounds);
        to = next;
        for (let word = Math.ceil(bounds.length / 128) - 1; word >= 0; word -= 1) {
          for (let bits = open[word]!; bits !== 0;) {
            const bit = 31 - Math.clz32(bits);
            bits ^= 1 << bit;
            if (this.rowCount + BLOCK_ROWS > this.rowsAtOnce || this.boxCount === hidden.maxBoxes) yield* this.test();
            this.add(picked[word * 32 + bit]!, start, end);
          }
        }
        if (found.count > maxFound) return null;
        yield;
      }
    }
    yield* this.test();
    return found.count > maxFound ? null : found;
  }

  /** Finds the last blocks before `to` that can have rows. Returns their bounds and where the next ones end. */
  private pick(first: number, to: number): { readonly bounds: Uint32Array; readonly next: number } {
    const { picked, pickedBounds, view: { blocks, flags } } = this;
    const last = Math.max(first, to - (flags === null ? TESTED_BOXES : MAX_PICKED));
    let [at, next] = [TESTED_BOXES, to];
    while (next > last && at > 0) {
      next -= 1;
      if (flags?.mayHaveRows(next) === false) continue;
      at -= 1;
      picked[at] = next;
    }
    const count = TESTED_BOXES - at;
    picked.copyWithin(0, at);
    if (count === to - next) return { bounds: blocks.subarray(next * 4, to * 4), next };
    for (let index = 0; index < count * 4; index += 1) pickedBounds[index] = blocks[picked[index >>> 2]! * 4 + (index & 3)]!;
    return { bounds: pickedBounds.subarray(0, count * 4), next };
  }

  /** Adds the rows of a block between two positions. */
  private add(block: number, start: number, end: number): void {
    const { boxCount, hidden: { bounds, counts, places }, positions, rowCount, view } = this;
    const from = Math.max(start, block * BLOCK_ROWS);
    const to = Math.min(end, (block + 1) * BLOCK_ROWS);
    let count = rowCount;
    if (view.flags === null) {
      places.set(view.places.subarray(from * 2, to * 2), count * 2);
      for (let position = from; position < to; position += 1) positions[count++] = position;
    } else {
      for (const [half, flags] of view.flags.readBlock(block).entries()) {
        for (let bits = flags; bits !== 0; bits &= bits - 1) {
          const position = block * BLOCK_ROWS + half * 32 + 31 - Math.clz32(bits & -bits);
          if (position < from || position >= to) continue;
          positions[count] = position;
          places[count * 2] = view.places[position * 2]!;
          places[count * 2 + 1] = view.places[position * 2 + 1]!;
          count += 1;
        }
      }
    }
    if (count === rowCount) return;
    for (let side = 0; side < 4; side += 1) bounds[boxCount * 4 + side] = view.blocks[block * 4 + side]!;
    counts[boxCount] = count - rowCount;
    this.boxCount += 1;
    this.rowCount = count;
  }

  /** Keeps the rows that show, as many at once as a few milliseconds are enough for. */
  private* test(): Generator<undefined, void> {
    const { boxCount, found, hidden, positions, rowCount, view: { haloAlpha, readLooks } } = this;
    if (rowCount === 0) return;
    for (let from = 0, to; from < rowCount; from = to) {
      to = Math.min(rowCount, from + this.looksAtOnce);
      const startedAt = performance.now();
      readLooks(positions.subarray(from, to), hidden.looks.subarray(from * 2, to * 2));
      this.looksAtOnce = adjust(this.looksAtOnce, to - from, performance.now() - startedAt, PART_ROWS);
      yield;
    }
    // An outline has the same color around every mark.
    if (haloAlpha !== null) for (let index = 0; index < rowCount; index += 1) hidden.looks[index * 2] = 0xffff_ffff;
    const work = hidden.hide(boxCount, rowCount);
    let longestMs = 0;
    for (;;) {
      const startedAt = performance.now();
      const { done, value } = work.next();
      longestMs = Math.max(longestMs, performance.now() - startedAt);
      if (done) {
        found.add(hidden, value, boxCount);
        break;
      }
      yield;
    }
    this.rowsAtOnce = adjust(this.rowsAtOnce, rowCount, longestMs, hidden.maxRows);
    this.boxCount = this.rowCount = 0;
  }
}

/** How many rows to take at once after some of them took so long. */
function adjust(rowsAtOnce: number, rowCount: number, durationMs: number, maxRows: number): number {
  if (durationMs > STEP_MS) return Math.max(BLOCK_ROWS, rowsAtOnce / 2);
  return durationMs < STEP_MS / 2 && rowCount > rowsAtOnce / 2 ? Math.min(maxRows, rowsAtOnce * 2) : rowsAtOnce;
}
