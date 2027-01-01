type NumberView = ArrayBufferView & ArrayLike<number> & { slice(): NumberView };

/** Names of a property of an object, of one of its value, and so on. */
type Path = readonly string[];

/**
 * Replaces arrays of numbers in an object and in the objects that it has. Values that something still has to compute
 * stay that way, unless `paths` lead to them. An object inside of itself, one of `outer`, stays as it is.
 */
function replaceArrays<T extends object>(source: T, replace: (values: NumberView) => NumberView, paths: readonly Path[], outer: readonly object[] = []): T {
  if (outer.includes(source)) return source;
  // Columns can have the names that every object has.
  const own = Object.assign(Object.create(null) as PropertyDescriptorMap, Object.getOwnPropertyDescriptors(source));
  const inherited = listInherited(source, own);
  for (const [key] of paths) {
    // Proxies can have columns without describing them.
    const value: unknown = key === undefined || key in own || key in inherited ? undefined : source[key as keyof T];
    if (value !== undefined) inherited[key!] = { configurable: true, enumerable: true, value, writable: true };
  }
  let isChanged = false;
  for (const properties of [own, inherited]) {
    for (const [key, { enumerable = true, value: known }] of Object.entries(properties)) {
      const inner = paths.filter(([first]) => first === key).map(([, ...rest]) => rest);
      const value: unknown = inner.length > 0 ? source[key as keyof T] : known;
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
      const next = ArrayBuffer.isView(value) ? 'slice' in value ? replace(value as NumberView) : value
        : inner.length > 0 || isRecord(value) ? replaceArrays(value, replace, inner, [...outer, source]) : value;
      if (next === value) continue;
      properties[key] = { configurable: true, enumerable, value: next, writable: true };
      isChanged = true;
    }
  }
  if (!isChanged) return source;
  // Styles only count when they belong to the columns themselves, so that the rest stays inherited.
  const parent = Reflect.ownKeys(inherited).length > 0 ? Object.create(Object.prototype, inherited) as object : Object.getPrototypeOf(source) as object | null;
  return Object.create(parent, own) as T;
}

/** What an object inherits besides its own properties. Getters of a class can still read what only the object itself has. */
function listInherited(source: object, own: PropertyDescriptorMap): PropertyDescriptorMap {
  const found = Object.create(null) as PropertyDescriptorMap;
  for (let from = Object.getPrototypeOf(source) as object | null; from !== null && from !== Object.prototype; from = Object.getPrototypeOf(from) as object | null) {
    const properties = Object.getOwnPropertyDescriptors(from) as PropertyDescriptorMap;
    for (const key of Reflect.ownKeys(properties)) {
      const property = properties[key]!;
      if (key in own || key in found) continue;
      found[key] = property.get === undefined ? property : { configurable: true, enumerable: property.enumerable, get: () => source[key as never] as unknown };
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

  /** Whether columns and the ones after them have memory in common. `isNeeded` has `take` copy it from now on. `paths` and `nextPaths` lead to what pictures of them need, also behind getters. */
  check(columns: T, next: T, isNeeded: boolean, paths: readonly Path[] = [], nextPaths = paths): boolean {
    const known = new Set(listMemory(columns, paths));
    let [isShared, isSurprise] = [false, false];
    for (const memory of listMemory(next, nextPaths)) {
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
    // The same rows can come twice, as with another subplot, and have copies already.
    const known = this.originals;
    const originals = this.originals = new Map();
    const remember = <V>(own: V, given: V): V => {
      if (own !== given || known.has(given)) originals.set(own, known.get(given) ?? given);
      return own;
    };
    const copies = new Map<NumberView, NumberView>();
    return remember(replaceArrays(columns, (values) => {
      if (this.surprises < 2 && !this.reused.has(values.buffer)) return remember(values, values);
      const copy = copies.get(values) ?? values.slice();
      copies.set(values, copy);
      return remember(copy, values);
    }, paths), columns);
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
