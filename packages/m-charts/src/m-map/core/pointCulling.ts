import type { MapCamera } from './camera.js';
import { BLOCK_ROWS } from './buffers.js';
import { createHiddenPoints, FULL, getRoomySize, MAX_BOXES, MAX_OPEN_BOXES, type HiddenPoints } from './hiddenPoints.js';
import { WORLD_UNITS } from './mercator.js';
import type { RowFlags } from './rowFlags.js';
import type { Blocks } from './spatialOrder.js';

/** Leaving out fewer rows than half of them is not worth it. */
const MIN_ROWS = 4_000_000;
const MAX_SHARE = 0.5;
/** Marks that reach further than this are too few to hide each other. */
const MAX_REACH_PX = 128;
/** Nobody sees what is behind marks that let less than this part of the light through. */
const VISIBLE_SHARE = 1 / 512;
/** Marks between two looks for the areas that they fill. */
const FRESH_MARKS = 8192;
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

/**
 * Finds the points of a flat view that others do not hide, from the front to
 * the back. Every pixel knows how much light the marks in front of it still let
 * through. A mark with all of its pixels behind opaque ones does not show at
 * all. Most marks are not even looked at, since nothing shows in the area with
 * them. So the work depends on the pixels and hardly on the number of rows, and
 * only the marks that can show need a color and a style.
 */
export class PointCuller {
  private count = 0;
  private looks = new Uint32Array(1 << 16);
  private places = new Uint32Array(1 << 16);
  private readonly positions = new Uint32Array(MAX_OPEN_BOXES * BLOCK_ROWS);
  private readonly maxRows: number;
  private readonly work: Generator<undefined, boolean>;
  private hasRoom: boolean | undefined;

  private constructor(private readonly view: PointView, private readonly hidden: HiddenPoints) {
    this.maxRows = Math.max(MIN_ROWS, view.runs.reduce((sum, count, index) => sum + (index & 1) * count, 0) * MAX_SHARE);
    this.work = this.run();
  }

  /** Null when the marks hide too little of each other. */
  static create(view: PointView, hasKernels = true): PointCuller | null {
    const { camera, copy, haloAlpha, haloPx, heightPx, maxRadiusPx, opacity, stepPx, widthPx } = view;
    const reach = Math.ceil((Math.max(1, maxRadiusPx) + haloPx) * Math.max(...REACHES) + 1);
    if (camera.globeness > 0 || reach > MAX_REACH_PX) return null;
    const { mercator: m, near, originX, originY, pxPerUnit } = camera;
    const shift = copy * WORLD_UNITS;
    const rows = [0, 1, 3].map((row) => [m[row]! * pxPerUnit, m[row + 4]! * pxPerUnit, m[row + 12]! + m[row]! * pxPerUnit * shift]);
    const room = 2 * reach;
    const layers = Uint8Array.from({ length: 256 }, (_, byte) => {
      const alpha = Math.min(1, haloAlpha ?? byte / 255 * opacity);
      return Math.min(FULL, Math.floor(Math.log(1 - alpha) / Math.log(VISIBLE_SHARE) * FULL));
    });
    const hidden = createHiddenPoints({
      ...getRoomySize(widthPx, heightPx, reach), covers: COVERS, depths: DEPTHS, haloPx, layers,
      matrix: [0, 1, 2].flatMap((column) => [
        rows[0]![column]! * widthPx / 2 + rows[2]![column]! * (widthPx / 2 + room),
        -rows[1]![column]! * heightPx / 2 + rows[2]![column]! * (heightPx / 2 + room),
        rows[2]![column]!,
      ]),
      near, originX, originY, reach, reaches: REACHES, stepPx,
    }, widthPx, heightPx, hasKernels);
    return new PointCuller(view, hidden);
  }

  /** Goes on for some time. True when there is nothing left to do. */
  advance(budgetMs: number): boolean {
    const endsAt = performance.now() + budgetMs;
    while (this.hasRoom === undefined) {
      const { done, value } = this.work.next();
      if (done === true) this.hasRoom = value;
      else if (performance.now() >= endsAt) return false;
    }
    return true;
  }

  /** Null when too many points show. */
  finish(): ShownPoints | null {
    this.advance(Infinity);
    return this.hasRoom === true ? { count: this.count, looks: this.looks, places: this.places } : null;
  }

  /** False when it gave up. */
  private* run(): Generator<undefined, boolean> {
    const { hidden, view: { blocks, runs } } = this;
    let freshAt = 0;
    for (let run = runs.length - 2; run >= 0; run -= 2) {
      const start = runs[run]!;
      const end = start + runs[run + 1]!;
      const first = Math.floor(start / BLOCK_ROWS);
      for (let to = Math.ceil(end / BLOCK_ROWS); to > first;) {
        const from = Math.max(first, to - MAX_BOXES);
        if (this.count >= freshAt) {
          hidden.findTiles();
          freshAt = this.count + FRESH_MARKS;
        }
        hidden.bounds.set(blocks.subarray(from * 4, to * 4));
        const open = hidden.boxes.slice(0, hidden.findBoxes(to - from, from));
        for (let last = open.length; last > 0; last -= MAX_OPEN_BOXES) {
          this.addRows(open.subarray(Math.max(0, last - MAX_OPEN_BOXES), last), start, end);
          if (this.count > this.maxRows) return false;
          yield;
        }
        to = from;
        if (open.length === 0) yield;
      }
    }
    return true;
  }

  private addRows(open: Uint32Array, start: number, end: number): void {
    const { hidden, positions, view: { flags, haloAlpha, places, readLooks } } = this;
    const { looks, rows, shown, visible } = hidden;
    let count = 0;
    for (const block of open) {
      const [from, to] = [block * BLOCK_ROWS, (block + 1) * BLOCK_ROWS];
      const [low, high] = flags === null ? [0xffff_ffff, 0xffff_ffff] : flags.readBlock(block);
      if ((low | high) === 0) continue;
      shown[count * 2] = low & getBits(start - from, end - from);
      shown[count * 2 + 1] = high & getBits(start - from - 32, end - from - 32);
      hidden.places.set(places.subarray(from * 2, to * 2), count * BLOCK_ROWS * 2);
      open[count++] = block;
    }
    const found = hidden.findRows(count);
    if (found === 0) return;
    for (let index = 0; index < found; index += 1) positions[index] = open[rows[index]! >>> 6]! * BLOCK_ROWS + (rows[index]! & 63);
    readLooks(positions.subarray(0, found), looks);
    // An outline has the same color around every mark.
    if (haloAlpha !== null) for (let index = 0; index < found; index += 1) looks[index * 2] = 0xffff_ffff;
    const kept = hidden.hide(found);
    this.reserve(this.count + kept);
    let at = this.count * 2;
    for (let index = 0; index < kept; index += 1, at += 2) {
      const mark = visible[index]!;
      const position = positions[mark]!;
      this.places[at] = places[position * 2]!;
      this.places[at + 1] = places[position * 2 + 1]!;
      this.looks[at] = looks[mark * 2]!;
      this.looks[at + 1] = looks[mark * 2 + 1]!;
    }
    this.count += kept;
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
