type NumberView = ArrayBufferView & ArrayLike<number> & { slice(): NumberView };

/** Names of a property of an object, of one of its value, and so on. */
type Path = readonly string[];

/**
 * Replaces arrays of numbers in an object and in the objects that it has. Values that something still has to compute
 * stay that way, unless `paths` lead to them.
 */
function replaceArrays<T extends object>(source: T, replace: (values: NumberView) => NumberView, paths: readonly Path[]): T {
  let changes: PropertyDescriptorMap | null = null;
  const own = Object.getOwnPropertyDescriptors(source) as PropertyDescriptorMap;
  for (const key of new Set([...Object.keys(own), ...paths.flatMap(([first]) => first !== undefined && first in source ? first : [])])) {
    const inner = paths.filter(([first]) => first === key).map(([, ...rest]) => rest);
    const value: unknown = inner.length > 0 ? source[key as keyof T] : own[key]!.value;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const next = ArrayBuffer.isView(value) ? 'slice' in value ? replace(value as NumberView) : value
      : inner.length > 0 || isRecord(value) ? replaceArrays(value, replace, inner) : value;
    if (next !== value) (changes ??= {})[key] = { configurable: true, enumerable: own[key]?.enumerable ?? true, value: next, writable: true };
  }
  if (changes === null) return source;
  return Object.defineProperties({} as T, { ...listInherited(source), ...own, ...changes });
}

/** Getters of the class of an object, which can read what only the object itself has. */
function listInherited(source: object): PropertyDescriptorMap {
  const found: PropertyDescriptorMap = {};
  for (let from = Object.getPrototypeOf(source) as object | null; from !== null && from !== Object.prototype; from = Object.getPrototypeOf(from) as object | null) {
    for (const [key, { get }] of Object.entries(Object.getOwnPropertyDescriptors(from))) {
      if (get !== undefined) found[key] ??= { configurable: true, get: () => source[key as never] as unknown };
    }
  }
  return found;
}

function isRecord(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function listMemory(source: object, paths: readonly Path[]): readonly ArrayBufferLike[] {
  const found: ArrayBufferLike[] = [];
  replaceArrays(source, (values) => {
    if (values.byteLength > 0) found.push(values.buffer);
    return values;
  }, paths);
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

  /** Whether columns and the ones after them have memory in common. `isNeeded` has `take` copy it from now on. `paths` lead to what a picture needs, also behind getters. */
  check(columns: T, next: T, isNeeded: boolean, paths: readonly Path[] = []): boolean {
    const known = new Set(listMemory(columns, paths));
    let [isShared, isSurprise] = [false, false];
    for (const memory of listMemory(next, paths)) {
      if (!known.has(memory)) continue;
      isShared = true;
      if (!isNeeded || this.reused.has(memory)) continue;
      this.reused.add(memory);
      isSurprise = true;
    }
    if (isSurprise) this.surprises += 1;
    return isShared;
  }

  take(columns: T, paths: readonly Path[] = []): T {
    this.originals = new Map();
    const copies = new Map<NumberView, NumberView>();
    const own = replaceArrays(columns, (values) => {
      if (this.surprises < 2 && !this.reused.has(values.buffer)) return values;
      const copy = copies.get(values) ?? values.slice();
      copies.set(values, copy);
      this.originals.set(copy, values);
      return copy;
    }, paths);
    if (own !== columns) this.originals.set(own, columns);
    return own;
  }

  /** Finds what `take` got last by what it returned, also each array, and leaves everything else as it is. Null if it had nothing to copy. Call this once no newer columns wait. */
  giveBack(): (<V>(values: V) => V) | null {
    const { originals } = this;
    if (originals.size === 0 && this.surprises === 0) return null;
    this.reused = new WeakSet();
    this.surprises = 0;
    this.originals = new Map();
    return originals.size === 0 ? null : <V>(values: V) => (originals.get(values) as V | undefined) ?? values;
  }
}
