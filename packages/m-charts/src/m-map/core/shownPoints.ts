import type { HiddenPoints } from './hiddenPoints.js';

/** Numbers of a chunk. Larger arrays would hold up the page when they grow. */
const CHUNK_SIZE = 2 ** 16;

/** Points with two numbers each, from the front to the back. */
export class PointPairs {
  count = 0;
  private readonly chunks: Uint32Array[] = [];

  /** The pairs with a bit in `found` from groups with so many of them. The last one of each group comes first. */
  add(pairs: Uint32Array, found: Uint32Array, counts: Uint8Array): void {
    let at = this.count * 2;
    let chunk!: Uint32Array;
    for (let group = 0, start = 0; group < counts.length; group += 1) {
      const end = start + counts[group]!;
      for (let pair = end - 1; pair >= start; pair -= 1) {
        if ((found[pair >>> 5]! >>> (pair & 31) & 1) === 0) continue;
        const place = at % CHUNK_SIZE;
        if (chunk === undefined || place === 0) chunk = this.chunks[Math.floor(at / CHUNK_SIZE)] ??= new Uint32Array(CHUNK_SIZE);
        chunk[place] = pairs[pair * 2]!;
        chunk[place + 1] = pairs[pair * 2 + 1]!;
        at += 2;
      }
      start = end;
    }
    this.count = at / 2;
  }

  /** Some of them in the order of the GPU, from the back to the front. */
  readonly writeFromBack = (start: number, count: number, out: Uint32Array): void => {
    for (let index = 0, at = (this.count - 1 - start) * 2; index < count * 2; index += 2, at -= 2) {
      const chunk = this.chunks[Math.floor(at / CHUNK_SIZE)]!;
      out[index] = chunk[at % CHUNK_SIZE]!;
      out[index + 1] = chunk[at % CHUNK_SIZE + 1]!;
    }
  };
}

/** The points that show, with X and Y, and color and style. */
export interface ShownPoints {
  readonly count: number;
  readonly looks: PointPairs;
  readonly places: PointPairs;
}

export class FoundPoints implements ShownPoints {
  readonly looks = new PointPairs();
  readonly places = new PointPairs();

  get count(): number {
    return this.places.count;
  }

  /** The marks that `HiddenPoints.hide` has found in some boxes. */
  add({ counts, looks, places }: HiddenPoints, found: Uint32Array, boxCount: number): void {
    const own = counts.subarray(0, boxCount);
    this.places.add(places, found, own);
    this.looks.add(looks, found, own);
  }
}
