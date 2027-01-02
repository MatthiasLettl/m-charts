import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';

/** Membership only, independent of the order or density of external source IDs. */
export type SourceSelection = Pick<ReadonlySet<number>, 'has'>;

type SourceIds = Uint32Array | readonly number[];

/** One bit for every possible ID costs no more than two numbers per selected one. */
const MAX_BITS_PER_ID = 64;

const empty: SourceSelection = { has: () => false };

export function createSourceSelection(ids: SourceIds | undefined, rowCount: number): SourceSelection {
  return runNow(createSourceSelectionInSteps(ids, rowCount));
}

/** The same with pauses in between. */
export function* createSourceSelectionInSteps(ids: SourceIds | undefined, rowCount: number): RowWork<SourceSelection> {
  if (!ids?.length) return empty;

  // A Set of millions of boxed numbers is expensive and can exceed the JS
  // engine's maximum collection size. IDs close to each other need just one bit.
  const limit = Math.max(rowCount, ids.length * MAX_BITS_PER_ID);
  let size = 0;
  let farCount = 0;
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index]!;
    // Non-integer filters still need exact numeric comparison.
    if (!isUint32(id)) return new Set(ids);
    if (id >= limit) farCount += 1;
    else if (id >= size) size = id + 1;
    if (index % ROWS_PER_STEP === 0) yield;
  }
  const bits = new Uint32Array(Math.ceil(size / 32));
  const far = new FarIds(farCount);
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index]!;
    if (id < limit) bits[id >>> 5]! |= 1 << (id & 31);
    // An application can have filled the array again during a pause. A full table would never have a place.
    else if ((farCount -= 1) >= 0) far.add(id);
    if (index % ROWS_PER_STEP === 0) yield;
  }
  return {
    has(id) {
      if (!isUint32(id)) return false;
      if (id < size) return (bits[id >>> 5]! & (1 << (id & 31))) !== 0;
      return id >= limit && far.has(id);
    },
  };
}

/** IDs above zero that are far apart. Every one has a bit at a random place, so that a look at one bit rules out most others. */
class FarIds {
  private readonly bits: Uint32Array;
  private readonly bitCount: number;
  /** An ID is at the first free place from its own one on. */
  private readonly places: Uint32Array;

  constructor(count: number) {
    this.bits = new Uint32Array(Math.max(32, count));
    this.bitCount = this.bits.length * 32;
    this.places = new Uint32Array(count * 2);
  }

  add(id: number): void {
    const bit = this.getBit(id);
    this.bits[bit >>> 5]! |= 1 << (bit & 31);
    this.places[this.findPlace(id, bit)] = id;
  }

  has(id: number): boolean {
    const bit = this.getBit(id);
    return (this.bits[bit >>> 5]! & (1 << (bit & 31))) !== 0 && this.places[this.findPlace(id, bit)] === id;
  }

  /** Every bit of the ID changes about half of the bits of its place. */
  private getBit(id: number): number {
    let mixed = Math.imul(id ^ (id >>> 16), 0x45d9_f3b);
    mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9_f3b);
    return Math.floor(((mixed ^ (mixed >>> 16)) >>> 0) / 2 ** 32 * this.bitCount);
  }

  private findPlace(id: number, bit: number): number {
    const { places } = this;
    let place = Math.floor(bit / this.bitCount * places.length);
    while (places[place] !== 0 && places[place] !== id) place = place + 1 === places.length ? 0 : place + 1;
    return place;
  }
}

function isUint32(value: number): boolean {
  return (value >>> 0) === value;
}
