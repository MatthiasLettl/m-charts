import type { HiddenPoints } from './hiddenPoints.js';

/** The points that show, from the front to the back, with X and Y, and color and style. */
export interface ShownPoints {
  readonly count: number;
  readonly looks: Uint32Array;
  readonly places: Uint32Array;
}

/** A list of them that grows. */
export class FoundPoints implements ShownPoints {
  count = 0;
  looks = new Uint32Array(1 << 16);
  places = new Uint32Array(1 << 16);

  add({ foundCount, foundLooks, foundPlaces }: HiddenPoints): void {
    const { count } = this;
    this.count += foundCount;
    if (this.count * 2 > this.looks.length) {
      const { looks, places } = this;
      [this.looks, this.places] = [new Uint32Array(this.count * 4), new Uint32Array(this.count * 4)];
      this.looks.set(looks);
      this.places.set(places);
    }
    this.places.set(foundPlaces.subarray(0, foundCount * 2), count * 2);
    this.looks.set(foundLooks.subarray(0, foundCount * 2), count * 2);
  }
}
