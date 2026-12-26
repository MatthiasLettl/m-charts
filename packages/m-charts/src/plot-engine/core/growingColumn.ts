export type NumberColumn =
  | BigInt64Array | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;

const allocate = <T extends NumberColumn>(like: T, length: number): T => new (like.constructor as new (length: number) => T)(length);

/**
 * Numbers that arrive in parts, in one array that doubles when it is full. The
 * longer array gets its copy bit by bit from half of the way on, so that no
 * part waits for a copy of everything before it.
 */
export class GrowingColumn<T extends NumberColumn = NumberColumn> {
  /** Numbers per row. */
  readonly width: number;
  private copied = 0;
  private isExpected: boolean;
  private length = 0;
  private longer: T | null = null;
  private values: T;

  /** `isExpected` says that the source announced this many rows, so that nothing prepares for more. */
  constructor(like: T, rows: number, { isExpected = false, width = 1 }: { readonly isExpected?: boolean; readonly width?: number } = {}) {
    this.isExpected = isExpected;
    this.values = allocate(like, rows * width);
    this.width = width;
  }

  /** Rows that fit without a longer array. */
  get capacity(): number {
    return this.values.length / this.width;
  }

  append(part: T): void {
    const end = this.length + part.length;
    if (end > this.values.length) this.grow(end);
    (this.values as Float64Array).set(part as Float64Array, this.length);
    this.length = end;
    if (this.isExpected || end * 2 <= this.values.length) return;
    this.longer ??= allocate(this.values, this.values.length * 2);
    this.copyUntil(this.longer, Math.min(end, this.copied + part.length * 2));
  }

  accepts(values: unknown): values is T {
    return (values as T | undefined)?.constructor === this.values.constructor;
  }

  /** The rows from `start` on, without a copy. */
  view(start = 0): T {
    return this.values.subarray(start * this.width, this.length) as T;
  }

  private grow(length: number): void {
    let capacity = Math.max(1, this.values.length) * 2;
    while (capacity < length) capacity *= 2;
    if (this.longer?.length !== capacity) {
      this.longer = allocate(this.values, capacity);
      this.copied = 0;
    }
    this.copyUntil(this.longer, this.length);
    this.values = this.longer;
    this.longer = null;
    this.copied = 0;
    this.isExpected = false;
  }

  private copyUntil(target: T, end: number): void {
    (target as Float64Array).set(this.values.subarray(this.copied, end) as Float64Array, this.copied);
    this.copied = end;
  }
}

/** Numbers that can get more. Those that never do need no longer array. */
export interface GrownValues<T extends NumberColumn> {
  readonly growing?: GrowingColumn<T>;
  readonly values: T;
}

/** The earlier values stay as they are. */
export function appendValues<T extends NumberColumn>({ growing, values }: GrownValues<T>, added: T): GrownValues<T> {
  if (growing === undefined) {
    growing = new GrowingColumn(values, values.length, { isExpected: true });
    growing.append(values);
  }
  growing.append(added);
  return { growing, values: growing.view() };
}

/** Finds the part with a row, among parts that arrive one after the other and stay as they are. */
export class Parts<P> {
  length = 0;
  private current = 0;
  private readonly parts: P[] = [];
  private readonly starts: number[] = [];

  add(part: P, rows: number): void {
    this.parts.push(part);
    this.starts.push(this.length);
    this.length += rows;
  }

  /** The last part has more rows now. */
  extend(rows: number): void {
    this.length += rows;
  }

  read<R>(row: number, readPart: (part: P, row: number) => R): R | undefined {
    if (!(row >= 0 && row < this.length)) return undefined;
    const { starts } = this;
    let index = this.current;
    if (row < starts[index]! || row >= (starts[index + 1] ?? this.length)) {
      let high = starts.length - 1;
      for (index = 0; index < high;) {
        const middle = (index + high + 1) >>> 1;
        if (row < starts[middle]!) high = middle - 1;
        else index = middle;
      }
      this.current = index;
    }
    return readPart(this.parts[index]!, row - starts[index]!);
  }
}

const MAX_JOINED_ITEMS = 1 << 16;

/** Texts or objects that arrive in parts. In one array, all of them would have to move whenever it grows. */
export class PartList<T> {
  private joined: T[] | null = null;
  private readonly parts = new Parts<ArrayLike<T>>();

  get length(): number {
    return this.parts.length;
  }

  /** Copies arrays. A list that makes its items when somebody asks for them stays as it is. */
  append(items: ArrayLike<T>): void {
    if (!Array.isArray(items)) {
      this.parts.add(items, items.length);
      this.joined = null;
    } else if (this.joined !== null && this.joined.length + items.length <= MAX_JOINED_ITEMS) {
      for (const item of items) this.joined.push(item as T);
      this.parts.extend(items.length);
    } else {
      this.joined = items.slice();
      this.parts.add(this.joined, items.length);
    }
  }

  /** The items from `start` on, as an array that later ones do not change. */
  view(start = 0): readonly T[] {
    return createReadonlyArrayView(this.length - start, (index) => this.parts.read(start + index, readItem) as T | undefined);
  }
}

function readItem<T>(items: ArrayLike<T>, index: number): T | undefined {
  return items[index];
}

/** Looks like an array, and reads an item when somebody asks for it. */
export function createReadonlyArrayView<T>(length: number, getValue: (index: number) => T | undefined): readonly T[] {
  return new Proxy({ length }, {
    get(target, property, receiver) {
      if (property === 'length') return target.length;
      if (property === 'toJSON') return () => Array.from(receiver as ArrayLike<T>);
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/u.test(property)) {
        const index = Number(property);
        return index < target.length ? getValue(index) : undefined;
      }
      return Reflect.get(Array.prototype, property, receiver);
    },
    has(target, property) {
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/u.test(property)) {
        return Number(property) < target.length;
      }
      return property === 'length' || property in Array.prototype;
    },
  }) as unknown as readonly T[];
}
