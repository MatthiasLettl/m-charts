type NumberView = ArrayBufferView & ArrayLike<number> & { slice(): NumberView };

/** Replaces arrays of numbers in an object and in the objects that it has. Values that something still has to compute stay that way, and so does an object inside of itself, one of `outer`. */
function replaceArrays<T extends object>(source: T, replace: (values: NumberView) => NumberView, outer: readonly object[] = []): T {
  if (outer.includes(source)) return source;
  let changes: PropertyDescriptorMap | null = null;
  for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
    const value: unknown = property.value;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const next = ArrayBuffer.isView(value) ? 'slice' in value ? replace(value as NumberView) : value : isRecord(value) ? replaceArrays(value, replace, [...outer, source]) : value;
    // Columns can have the names that every object has.
    if (next !== value) (changes ??= Object.create(null) as PropertyDescriptorMap)[key] = { ...property, value: next };
  }
  if (changes === null) return source;
  return Object.defineProperties(Object.create(Object.getPrototypeOf(source) as object | null) as T, { ...Object.getOwnPropertyDescriptors(source), ...changes });
}

function isRecord(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function listMemory(source: object): readonly ArrayBufferLike[] {
  const found: ArrayBufferLike[] = [];
  replaceArrays(source, (values) => {
    if (values.byteLength > 0) found.push(values.buffer);
    return values;
  });
  return found;
}

/**
 * An application may pass new columns with the same arrays, and other values in them. Rows that
 * still wait for their picture then need arrays of their own, or they never get one while the
 * values keep changing. Only arrays that did come again are copied, unless they take turns: then
 * the next rows always bring another one, and all arrays are copied.
 */
export class OwnArrays<T extends object> {
  private reused = new WeakSet<ArrayBufferLike>();
  /** How often arrays came again that had not done so before. */
  private surprises = 0;
  /** What was given, by what stands in for it: each array, and the columns. */
  private originals = new WeakMap<object, object>();
  private hasCopies = false;

  /** Whether columns and the ones after them have memory in common. `isNeeded` has `take` copy it from now on. */
  check(columns: T, next: T, isNeeded: boolean): boolean {
    const known = new Set(listMemory(columns));
    let [isShared, isSurprise] = [false, false];
    for (const memory of listMemory(next)) {
      if (!known.has(memory)) continue;
      isShared = true;
      if (!isNeeded || this.reused.has(memory)) continue;
      this.reused.add(memory);
      isSurprise = true;
    }
    if (isSurprise) this.surprises += 1;
    return isShared;
  }

  /** The same columns came back after others, so that nothing tells what is new in them. Has `take` copy all arrays. */
  copyAll(): void {
    this.surprises = 2;
  }

  /** What something that `take` returned stands for, or itself. */
  getGiven<V extends object>(source: V): V {
    return (this.originals.get(source) as V | undefined) ?? source;
  }

  take(columns: T): T {
    const copies = new Map<NumberView, NumberView>();
    const own = replaceArrays(columns, (values) => {
      if (this.surprises < 2 && !this.reused.has(values.buffer)) return values;
      const copy = copies.get(values) ?? this.copy(values);
      copies.set(values, copy);
      return copy;
    });
    if (own === columns) return own;
    this.originals.set(own, this.getGiven(columns));
    return own;
  }

  /** Copies an array that does not belong to the columns. */
  copy<V extends NumberView>(values: V): V {
    const copy = values.slice() as V;
    // The same rows can come twice, as with another subplot, and have copies already.
    this.originals.set(copy, this.getGiven(values));
    this.hasCopies = true;
    return copy;
  }

  /** Finds what `take` got by what it returned, also each array, and leaves everything else as it is. Null if it had nothing to copy. Call this once no newer columns wait. */
  giveBack(): (<V>(values: V) => V) | null {
    const { hasCopies, originals } = this;
    this.reused = new WeakSet();
    this.surprises = 0;
    this.originals = new WeakMap();
    this.hasCopies = false;
    return hasCopies ? <V>(values: V) => (originals.get(values as object) as V | undefined) ?? values : null;
  }
}
