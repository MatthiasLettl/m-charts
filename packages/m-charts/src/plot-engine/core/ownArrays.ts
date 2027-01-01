type NumberView = ArrayBufferView & ArrayLike<number> & { slice(): NumberView };

/** Replaces arrays of numbers in an object and in the objects that it has. Values that something still has to compute stay that way, unless `isRead` names them. */
function replaceArrays<T extends object>(source: T, replace: (values: NumberView) => NumberView, isRead: (key: string) => boolean): T {
  let changes: PropertyDescriptorMap | null = null;
  for (const [key, { enumerable = true, ...property }] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
    const isNeeded = isRead(key);
    const value: unknown = isNeeded ? source[key as keyof T] : property.value;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const next = ArrayBuffer.isView(value) ? 'slice' in value ? replace(value as NumberView) : value : isRecord(value) ? replaceArrays(value, replace, () => isNeeded) : value;
    if (next !== value) (changes ??= {})[key] = { configurable: true, enumerable, value: next, writable: true };
  }
  if (changes === null) return source;
  return Object.defineProperties(Object.create(Object.getPrototypeOf(source) as object | null) as T, { ...Object.getOwnPropertyDescriptors(source), ...changes });
}

function isRecord(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function listMemory(source: object, isRead: (key: string) => boolean): readonly ArrayBufferLike[] {
  const found: ArrayBufferLike[] = [];
  replaceArrays(source, (values) => {
    if (values.byteLength > 0) found.push(values.buffer);
    return values;
  }, isRead);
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
  private originals = new Map<unknown, unknown>();
  private readonly isRead: (key: string) => boolean;

  /** `read` names the columns that a picture always needs, so that getters of an application count as well. */
  constructor(read: readonly (keyof T & string)[] = []) {
    this.isRead = (key) => (read as readonly string[]).includes(key);
  }

  /** Whether columns and the ones after them have memory in common. `isNeeded` has `take` copy it from now on. */
  check(columns: T, next: T, isNeeded: boolean): boolean {
    const known = new Set(listMemory(columns, this.isRead));
    let [isShared, isSurprise] = [false, false];
    for (const memory of listMemory(next, this.isRead)) {
      if (!known.has(memory)) continue;
      isShared = true;
      if (!isNeeded || this.reused.has(memory)) continue;
      this.reused.add(memory);
      isSurprise = true;
    }
    if (isSurprise) this.surprises += 1;
    return isShared;
  }

  take(columns: T): T {
    this.originals = new Map();
    const copies = new Map<NumberView, NumberView>();
    const own = replaceArrays(columns, (values) => {
      if (this.surprises < 2 && !this.reused.has(values.buffer)) return values;
      const copy = copies.get(values) ?? values.slice();
      copies.set(values, copy);
      this.originals.set(copy, values);
      return copy;
    }, this.isRead);
    if (own !== columns) this.originals.set(own, columns);
    return own;
  }

  /** Finds what `take` got last by what it returned, also each array, and leaves everything else as it is. Null if it had nothing to copy. Call this once no newer columns wait. */
  giveBack(): (<V>(values: V) => V) | null {
    const { originals } = this;
    this.reused = new WeakSet();
    this.surprises = 0;
    this.originals = new Map();
    return originals.size === 0 ? null : <V>(values: V) => (originals.get(values) as V | undefined) ?? values;
  }
}
