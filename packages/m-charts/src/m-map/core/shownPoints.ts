import type { HiddenPoints } from './hiddenPoints.js';

/** Numbers of a chunk. Larger arrays would hold up the page when they grow. */
const CHUNK_SIZE = 2 ** 16;

/** Points with two numbers each, from the front to the back. */
export class PointPairs {
  count = 0;
  private readonly chunks: Uint32Array[] = [];

  add(pairs: Uint32Array): void {
    for (let from = 0, at = this.count * 2; from < pairs.length;) {
      const place = (at + from) % CHUNK_SIZE;
      const part = pairs.subarray(from, from + CHUNK_SIZE - place);
      (this.chunks[(at + from - place) / CHUNK_SIZE] ??= new Uint32Array(CHUNK_SIZE)).set(part, place);
      from += part.length;
    }
    this.count += pairs.length / 2;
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

  add({ foundCount, foundLooks, foundPlaces }: HiddenPoints): void {
    this.places.add(foundPlaces.subarray(0, foundCount * 2));
    this.looks.add(foundLooks.subarray(0, foundCount * 2));
  }
}
