export type NumberColumn =
  | BigInt64Array | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;

/** Longer arrays get longer in place, where the browser can do that. Browsers allow about a hundred of them. */
const MIN_MEMORY_BYTES = 2 ** 25;
/** An array of its own cannot be longer in most browsers. */
const MAX_ARRAY_BYTES = 2 ** 31 - 2 ** 16;
const PAGE_BYTES = 2 ** 16;
/** 4 GB, the largest memory of all browsers. */
const MAX_PAGES = 2 ** 16;

interface Room<T> {
  /** Numbers that fit without another room. */
  readonly end: number;
  /** Null for an array of its own. */
  readonly memory: WebAssembly.Memory | null;
  /** Everything that the room has at the moment. */
  readonly values: T;
}

const show = <T extends NumberColumn>(like: T, buffer: ArrayBufferLike): T =>
  new (like.constructor as new (buffer: ArrayBufferLike, start: number, length: number) => T)(buffer, 0, Math.floor(buffer.byteLength / like.BYTES_PER_ELEMENT));

/** A room for `length` numbers, and for many more in shared memory, whose earlier views stay valid when it grows. */
function createRoom<T extends NumberColumn>(like: T, length: number, isWhole = false): Room<T> {
  const bytes = length * like.BYTES_PER_ELEMENT;
  // All cores can read shared memory. A page that may not share it could no longer send such a column to a worker.
  if (bytes >= MIN_MEMORY_BYTES && (!isWhole || bytes > MAX_ARRAY_BYTES || typeof SharedArrayBuffer !== 'undefined')) {
    const pages = Math.ceil(bytes / PAGE_BYTES);
    const maximum = Math.min(MAX_PAGES, pages * 16);
    try {
      const memory = new WebAssembly.Memory({ initial: pages, maximum, shared: true });
      return { end: Math.floor(maximum * PAGE_BYTES / like.BYTES_PER_ELEMENT), memory, values: show(like, memory.buffer) };
    } catch {
      // Then an array of its own has to do.
    }
  }
  return { end: length, memory: null, values: new (like.constructor as new (length: number) => T)(length) };
}

/**
 * Numbers that arrive in parts, in one array. A short one doubles when it is
 * full, and gets its copy bit by bit from half of the way on, so that no part
 * waits for a copy of everything before it. A long one stays where it is.
 */
export class GrowingColumn<T extends NumberColumn = NumberColumn> {
  /** Numbers per row. */
  readonly width: number;
  private copied = 0;
  private isExpected: boolean;
  private length = 0;
  private longer: Room<T> | null = null;
  private room: Room<T>;

  /** `isExpected` says that the source announced this many rows, so that nothing prepares for more. */
  constructor(like: T, rows: number, { isExpected = false, width = 1 }: { readonly isExpected?: boolean; readonly width?: number } = {}) {
    this.isExpected = isExpected;
    this.room = createRoom(like, rows * width, isExpected);
    this.width = width;
  }

  /** Rows that fit without another step. */
  get capacity(): number {
    return this.room.values.length / this.width;
  }

  append(part: T): void {
    const end = this.length + part.length;
    if (end > this.room.values.length) this.grow(end);
    (this.room.values as Float64Array).set(part as Float64Array, this.length);
    this.length = end;
    if (this.isExpected || end * 2 <= this.room.end) return;
    this.longer ??= createRoom(this.room.values, this.room.end * 2);
    this.copyUntil(this.longer, Math.min(end, this.copied + part.length * 2));
  }

  accepts(values: unknown): values is T {
    return (values as T | undefined)?.constructor === this.room.values.constructor;
  }

  /** The rows from `start` on, without a copy. */
  view(start = 0): T {
    return this.room.values.subarray(start * this.width, this.length) as T;
  }

  private grow(length: number): void {
    const { end, memory, values } = this.room;
    if (memory !== null && length <= end) {
      const bytes = Math.max(length * values.BYTES_PER_ELEMENT, memory.buffer.byteLength * 1.25);
      try {
        memory.grow(Math.ceil((Math.min(bytes, end * values.BYTES_PER_ELEMENT) - memory.buffer.byteLength) / PAGE_BYTES));
        this.room = { end, memory, values: show(values, memory.buffer) };
        return;
      } catch {
        // No room behind it any more.
      }
    }
    let next = Math.max(1, values.length) * 2;
    while (next < length) next *= 2;
    if (this.longer === null || this.longer.values.length < length) {
      this.longer = createRoom(values, next);
      this.copied = 0;
    }
    this.copyUntil(this.longer, this.length);
    this.room = this.longer;
    this.longer = null;
    this.copied = 0;
    this.isExpected = false;
  }

  private copyUntil({ values }: Room<T>, end: number): void {
    (values as Float64Array).set(this.room.values.subarray(this.copied, end) as Float64Array, this.copied);
    this.copied = end;
  }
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
