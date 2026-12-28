import { markAppended } from './appendedRows.js';

export type NumberColumn =
  | BigInt64Array | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;

/** Longer arrays get longer in place. Browsers allow about a hundred of them. */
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

/** Shared memory for `length` numbers and for many more, whose earlier views stay valid when it grows. */
function createMemoryRoom<T extends NumberColumn>(like: T, length: number): Room<T> | null {
  const pages = Math.ceil(length * like.BYTES_PER_ELEMENT / PAGE_BYTES);
  const maximum = Math.min(MAX_PAGES, pages * 16);
  try {
    const memory = new WebAssembly.Memory({ initial: pages, maximum, shared: true });
    return { end: Math.floor(maximum * PAGE_BYTES / like.BYTES_PER_ELEMENT), memory, values: show(like, memory.buffer) };
  } catch {
    return null;
  }
}

function createRoom<T extends NumberColumn>(like: T, length: number, isInternal: boolean): Room<T> {
  const bytes = length * like.BYTES_PER_ELEMENT;
  // All cores can read shared memory. An application could not send such a column to a worker if its page may not share it.
  const hasMemory = bytes >= MIN_MEMORY_BYTES && (isInternal || bytes > MAX_ARRAY_BYTES || typeof SharedArrayBuffer !== 'undefined');
  return (hasMemory ? createMemoryRoom(like, length) : null) ??
    { end: length, memory: null, values: new (like.constructor as new (length: number) => T)(length) };
}

/** Room for `length` numbers in the same memory, or null when it ends before. */
function extendRoom<T extends NumberColumn>(room: Room<T>, length: number): Room<T> | null {
  const { end, memory, values } = room;
  if (length <= values.length) return room;
  if (memory === null || length > end) return null;
  const bytes = Math.max(length * values.BYTES_PER_ELEMENT, memory.buffer.byteLength * 1.25);
  try {
    memory.grow(Math.ceil((Math.min(bytes, end * values.BYTES_PER_ELEMENT) - memory.buffer.byteLength) / PAGE_BYTES));
    return { end, memory, values: show(values, memory.buffer) };
  } catch {
    return null;
  }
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
  private readonly isInternal: boolean;
  private last: T | null = null;
  private length = 0;
  private longer: Room<T> | null = null;
  private room: Room<T>;

  /** `isExpected` says that the source announced this many rows, so that nothing prepares for more, and `isInternal` that applications do not get the column. */
  constructor(like: T, rows: number, { isExpected = false, isInternal = false, width = 1 }: {
    readonly isExpected?: boolean; readonly isInternal?: boolean; readonly width?: number;
  } = {}) {
    this.isExpected = isExpected;
    this.isInternal = isInternal;
    this.room = createRoom(like, rows * width, isInternal);
    this.width = width;
  }

  /** Rows that fit without another step. */
  get capacity(): number {
    return this.room.values.length / this.width;
  }

  /** How many rows there are. */
  get rowCount(): number {
    return this.length / this.width;
  }

  append(part: T): void {
    const start = this.length;
    if (start + part.length > this.room.values.length) this.grow(start + part.length);
    (this.room.values as Float64Array).set(part as Float64Array, start);
    this.setLength(start + part.length, start + part.length);
  }

  /** All rows with room for others up to `rows`. The caller writes the ones from `kept` on. */
  resize(rows: number, kept: number): T {
    const length = rows * this.width;
    if (length > this.room.values.length) this.grow(length);
    this.setLength(length, Math.min(this.length, kept * this.width));
    // Whoever remembers something about an array must not find it for other numbers.
    return kept === rows ? this.view() : this.show(length);
  }

  accepts(values: unknown): values is T {
    return (values as T | undefined)?.constructor === this.room.values.constructor;
  }

  /** The rows from `start` to `end`, without a copy. */
  view(start = 0, end = this.rowCount): T {
    const { last, room: { values }, width } = this;
    const length = end * width;
    // Only rows that follow the ones of the last call continue them.
    if (start > 0 || length < (last?.length ?? 0)) return values.subarray(start * width, length) as T;
    return last?.length === length ? last : this.show(length);
  }

  private show(length: number): T {
    const next = this.room.values.subarray(0, length) as T;
    if (this.last !== null) markAppended(next, this.last);
    return this.last = next;
  }

  /** Numbers before `kept` no longer change. */
  private setLength(length: number, kept: number): void {
    const added = length - this.length;
    this.length = length;
    // What the caller writes again has to be copied again.
    this.copied = Math.min(this.copied, kept);
    const { end, memory, values } = this.room;
    if (this.isExpected || length * 2 <= end || end * 2 * values.BYTES_PER_ELEMENT > MAX_PAGES * PAGE_BYTES) return;
    const next = Math.max(this.copied, Math.min(kept, this.copied + added * 2));
    // Memory grows with what it takes in, so that nobody waits for gigabytes that no row may ever need.
    this.longer = this.longer !== null ? extendRoom(this.longer, next) : memory === null ? createRoom(values, end * 2, this.isInternal) : createMemoryRoom(values, length);
    if (this.longer !== null) return this.copyUntil(this.longer, next);
    this.copied = 0;
    this.isExpected = true;
  }

  private grow(length: number): void {
    const extended = extendRoom(this.room, length);
    if (extended !== null) {
      this.room = extended;
      return;
    }
    const { values } = this.room;
    let next = Math.max(1, values.length) * 2;
    while (next < length) next *= 2;
    this.longer = this.longer && extendRoom(this.longer, length);
    if (this.longer === null) {
      this.longer = createRoom(values, next, this.isInternal);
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

const columns = new WeakMap<NumberColumn, GrowingColumn>();

/**
 * The same numbers with room for others up to `length`. The caller writes the
 * ones from `kept` on. Only the first call for an array copies it, later ones
 * go on with their last result, so that new rows cost nothing for the old ones.
 */
export function extendColumn<T extends NumberColumn>(values: T, length: number, kept = values.length): T {
  let column = columns.get(values) as GrowingColumn<T> | undefined;
  if (column?.rowCount !== values.length) {
    column = new GrowingColumn(values, length, { isInternal: true });
    column.append(values);
  }
  const next = column.resize(length, kept);
  columns.set(next, column);
  markAppended(next, values);
  return next;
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

  /** Reads a single item without the detour of `view`. */
  read(index: number): T | undefined {
    return this.parts.read(index, readItem) as T | undefined;
  }

  /** The items from `start` to `end`, as an array that later ones do not change. */
  view(start = 0, end = this.length): readonly T[] {
    return createReadonlyArrayView(end - start, (index) => this.read(start + index));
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

const lists = new WeakMap<object, PartList<unknown>>();

/** The same items and others after them. Only the first call for a list copies it. */
export function extendList<T>(items: ArrayLike<T>, added: ArrayLike<T>): readonly T[] {
  let list = lists.get(items) as PartList<T> | undefined;
  if (list?.length !== items.length) {
    list = new PartList();
    list.append(items);
  }
  list.append(added);
  const next = list.view();
  lists.set(next, list);
  markAppended(next, items);
  return next;
}
