import type { MapCamera } from './camera.js';
import { BLOCK_ROWS } from './buffers.js';
import { createHiddenPoints, MAX_BOXES, type HiddenPoints } from './hiddenPoints.js';
import { WORLD_UNITS } from './mercator.js';
import type { RowFlags } from './rowFlags.js';
import type { Blocks } from './spatialOrder.js';

/** Leaving out fewer rows than half of them is not worth it. */
const MIN_ROWS = 4_000_000;
const MAX_SHARE = 0.5;
/** Marks that reach further than this are too few to hide each other. */
const MAX_REACH_PX = 128;
/** See `HiddenView`. Circle, square, triangle, pin, whose place is at its end, and arrow, which has two parts. */
const COVERS = [1, 1, 0.447, 0, 0.28];
const DEPTHS = [1, 1, 1, 0, 0.1];
const REACHES = [1, 1.4143, 1.4143, 1.8401, 1.0385];

export interface PointSource {
  readonly blocks: Blocks;
  /** X and Y by position. */
  readonly places: Uint32Array;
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

/** The points that show, from the front to the back, with X and Y, and color and style. */
export interface ShownPoints {
  readonly count: number;
  readonly looks: Uint32Array;
  readonly places: Uint32Array;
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
  const found = new Map<PointView, ShownPoints | null>();
  let endsAt = performance.now() + budgetMs;
  for (const view of own.reverse()) {
    const work = new PointCuller(view, hidden, room).run();
    let next = work.next();
    for (; next.done !== true; next = work.next()) {
      if (performance.now() < endsAt) continue;
      yield;
      endsAt = performance.now() + budgetMs;
    }
    found.set(view, next.value);
  }
  return views.map((view) => (view && found.get(view)) ?? null);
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

class PointCuller {
  private count = 0;
  private looks = new Uint32Array(1 << 16);
  private places = new Uint32Array(1 << 16);
  private readonly positions = new Uint32Array(BLOCK_ROWS);

  constructor(private readonly view: PointView, private readonly hidden: HiddenPoints, private readonly room: number) {}

  /** Null when it gave up. */
  * run(): Generator<undefined, ShownPoints | null> {
    const { hidden, view } = this;
    const { blocks, camera: { near, originX, originY }, flags, haloAlpha, haloPx, opacity, runs, stepPx } = view;
    const maxRows = Math.max(MIN_ROWS, runs.reduce((sum, count, index) => sum + (index & 1) * count, 0) * MAX_SHARE);
    hidden.setView({
      covers: COVERS, depths: DEPTHS, haloPx, matrix: getMatrix(view, this.room), near, opacity: haloAlpha ?? opacity, originX, originY, reach: getReach(view), reaches: REACHES, stepPx,
    });
    for (let run = runs.length - 2; run >= 0; run -= 2) {
      const start = runs[run]!;
      const end = start + runs[run + 1]!;
      const first = Math.floor(start / BLOCK_ROWS);
      for (let to = Math.ceil(end / BLOCK_ROWS); to > first;) {
        const from = Math.max(first, to - MAX_BOXES);
        hidden.bounds.set(blocks.subarray(from * 4, to * 4));
        hidden.shown.fill(0xffff_ffff);
        hidden.shown.set([getBits(start - from * BLOCK_ROWS, BLOCK_ROWS), getBits(start - from * BLOCK_ROWS - 32, BLOCK_ROWS)]);
        for (const word of [0, 1]) hidden.shown[(to - from - 1) * 2 + word]! &= getBits(0, end - (to - 1) * BLOCK_ROWS - word * 32);
        hidden.start(to - from);
        let hasFlags = flags === null;
        let rowCount = 0;
        for (let count = hidden.hide(0); count > 0; count = hidden.hide(rowCount)) {
          if (hasFlags) rowCount = this.readRows(from, count - 1);
          else {
            for (let box = 0; box < to - from; box += 1) {
              const [low, high] = flags!.readBlock(from + box);
              hidden.shown[box * 2]! &= low;
              hidden.shown[box * 2 + 1]! &= high;
            }
            hasFlags = true;
          }
          yield;
        }
        this.addFound();
        if (this.count > maxRows) return null;
        yield;
        to = from;
      }
    }
    return { count: this.count, looks: this.looks, places: this.places };
  }

  /** Reads the rows of a box, and returns how many there are. */
  private readRows(firstBlock: number, box: number): number {
    const { hidden: { looks, places, shown }, positions, view } = this;
    let count = 0;
    for (let word = box * 2; word < box * 2 + 2; word += 1) {
      for (let bits = shown[word]!; bits !== 0; bits &= bits - 1) {
        const position = firstBlock * BLOCK_ROWS + word * 32 + 31 - Math.clz32(bits & -bits);
        positions[count] = position;
        places[count * 2] = view.places[position * 2]!;
        places[count * 2 + 1] = view.places[position * 2 + 1]!;
        count += 1;
      }
    }
    view.readLooks(positions.subarray(0, count), looks);
    // An outline has the same color around every mark.
    if (view.haloAlpha !== null) for (let index = 0; index < count; index += 1) looks[index * 2] = 0xffff_ffff;
    return count;
  }

  private addFound(): void {
    const { foundCount, foundLooks, foundPlaces } = this.hidden;
    this.reserve(this.count + foundCount);
    this.places.set(foundPlaces.subarray(0, foundCount * 2), this.count * 2);
    this.looks.set(foundLooks.subarray(0, foundCount * 2), this.count * 2);
    this.count += foundCount;
  }

  private reserve(count: number): void {
    if (count * 2 <= this.looks.length) return;
    const [looks, places] = [new Uint32Array(count * 4), new Uint32Array(count * 4)];
    looks.set(this.looks);
    places.set(this.places);
    [this.looks, this.places] = [looks, places];
  }
}

/** The bits of a word from one to another one, which can be outside of it. */
function getBits(from: number, to: number): number {
  if (from >= 32 || to <= 0) return 0;
  return (0xffff_ffff << Math.max(0, from)) & (0xffff_ffff >>> Math.max(0, 32 - to));
}
