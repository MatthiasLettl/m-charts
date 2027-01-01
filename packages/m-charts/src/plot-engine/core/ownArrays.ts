type NumberView = ArrayBufferView & ArrayLike<number> & { slice(): NumberView };

/** Replaces arrays of numbers in an object and in the objects that it has. Values that something still has to compute stay that way. */
function replaceArrays<T extends object>(source: T, replace: (values: NumberView) => NumberView): T {
  let changes: PropertyDescriptorMap | null = null;
  for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
    const value: unknown = property.value;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const next = ArrayBuffer.isView(value) ? 'slice' in value ? replace(value as NumberView) : value : isRecord(value) ? replaceArrays(value, replace) : value;
    if (next !== value) (changes ??= {})[key] = { ...property, value: next };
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
 * values keep changing. Only arrays that did come again are copied.
 */
export class OwnArrays<T extends object> {
  private reused = new WeakSet<ArrayBufferLike>();
  private originals = new Map<unknown, NumberView>();
  private given: T | null = null;

  /** Whether columns and the ones after them have memory in common. `isNeeded` has `take` copy it from now on. */
  check(columns: T, next: T, isNeeded: boolean): boolean {
    const known = new Set(listMemory(columns));
    let isShared = false;
    for (const memory of listMemory(next)) {
      if (!known.has(memory)) continue;
      isShared = true;
      if (isNeeded) this.reused.add(memory);
    }
    return isShared;
  }

  take(columns: T): T {
    this.originals = new Map();
    const own = replaceArrays(columns, (values) => {
      if (!this.reused.has(values.buffer)) return values;
      const copy = values.slice();
      this.originals.set(copy, values);
      return copy;
    });
    this.given = own === columns ? null : columns;
    return own;
  }

  /** What `take` got last, unless it had nothing to copy. Call this once no newer columns wait. */
  giveBack(): { readonly columns: T; readonly find: <V>(values: V) => V } | null {
    const { given, originals } = this;
    this.reused = new WeakSet();
    this.originals = new Map();
    this.given = null;
    return given && { columns: given, find: <V>(values: V) => (originals.get(values) as V | undefined) ?? values };
  }
}
