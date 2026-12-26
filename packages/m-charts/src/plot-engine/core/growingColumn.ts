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
    let capacity = this.values.length * 2;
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

const PAGE_ROWS = 1 << 16;

/** Texts or objects that arrive in parts. In one array, all of them would have to move whenever it grows. */
export class PagedList<T> {
  length = 0;
  private readonly pages: T[][] = [];

  append(items: ArrayLike<T>): void {
    for (let index = 0; index < items.length; index += 1) {
      if ((this.length + index) % PAGE_ROWS === 0) this.pages.push([]);
      this.pages[this.pages.length - 1]!.push(items[index]!);
    }
    this.length += items.length;
  }

  /** The items from `start` on, as an array that later ones do not change. */
  view(start = 0): readonly T[] {
    return createReadonlyArrayView(this.length - start, (index) => this.get(start + index));
  }

  private get(index: number): T | undefined {
    return this.pages[Math.floor(index / PAGE_ROWS)]?.[index % PAGE_ROWS];
  }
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
