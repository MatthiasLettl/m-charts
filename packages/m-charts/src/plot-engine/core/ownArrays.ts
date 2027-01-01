type NumberView = ArrayBufferView & ArrayLike<number> & { slice(): NumberView };

/** Names of a property of an object, of one of its value, and so on. */
type Path = readonly string[];

/**
 * Replaces arrays of numbers in an object and in the objects that it has. Values that something still has to compute
 * stay that way, unless `paths` lead to them. An object inside of itself, one of `outer`, stays as it is.
 * `getGiven` tells what an object is a copy of, or itself, and `remember` hears what stands in for it.
 */
function replaceArrays<T extends object>(source: T, { getGiven, outer = [], paths, remember, replace }: {
  readonly getGiven: <V extends object>(source: V) => V; readonly outer?: readonly object[]; readonly paths: readonly Path[];
  readonly remember: (copy: object, source: object) => void; readonly replace: (values: NumberView) => NumberView;
}): T {
  if (outer.includes(source)) return source;
  // Columns can have the names that every object has.
  const own = Object.assign(Object.create(null) as PropertyDescriptorMap, Object.getOwnPropertyDescriptors(source));
  const given = getGiven(source);
  const inherited = listInherited(source, given, own);
  for (const [key] of paths) {
    // Proxies can have columns without describing them.
    const value: unknown = key === undefined || key in own || key in inherited ? undefined : source[key as keyof T];
    if (value !== undefined) inherited[key!] = { configurable: true, enumerable: true, value, writable: true };
  }
  let isChanged = false;
  const isColumns = outer.length > 0 && paths.length > 0;
  for (const properties of [own, inherited]) {
    for (const [key, { enumerable = true, get, value: known }] of Object.entries(properties)) {
      const inner = paths.filter(([first]) => first === key).map(([, ...rest]) => rest);
      const value: unknown = inner.length > 0 ? source[key as keyof T] : known;
      const next = typeof value !== 'object' || value === null || Array.isArray(value) ? value
        : ArrayBuffer.isView(value) ? 'slice' in value ? replace(value as NumberView) : value
          : inner.length > 0 || isRecord(value) ? replaceArrays(value, { getGiven, outer: [...outer, source], paths: inner, remember, replace }) : value;
      if (next !== value) isChanged = true;
      // A proxy can give another column than it describes, once a plot needs it. It is only asked before a copy would hide that.
      const isForwarded = isColumns && source === given && get === undefined && inner.length === 0 && (next === known || source[key as keyof T] !== known);
      if (isForwarded) properties[key] = { configurable: true, enumerable, get: () => given[key as keyof T] };
      else if (next !== known) properties[key] = { configurable: true, enumerable, value: next, writable: true };
    }
  }
  if (!isChanged) {
    remember(source, source);
    return source;
  }
  // Styles only count when they belong to the columns themselves, so that the rest stays inherited. What nothing describes comes from what was given.
  const parent = paths.length > 0 ? given : Object.getPrototypeOf(given) as object | null;
  const copy = Object.create(Reflect.ownKeys(inherited).length > 0 ? Object.create(parent, inherited) as object : parent, own) as T;
  remember(copy, source);
  return copy;
}

/** What an object inherits besides its own properties. Getters of a class can still read what only the object itself has. */
function listInherited(source: object, given: object, own: PropertyDescriptorMap): PropertyDescriptorMap {
  const found = Object.create(null) as PropertyDescriptorMap;
  for (let from = Object.getPrototypeOf(given) as object | null; from !== null && from !== Object.prototype; from = Object.getPrototypeOf(from) as object | null) {
    const properties = Object.getOwnPropertyDescriptors(from) as PropertyDescriptorMap;
    for (const key of Reflect.ownKeys(properties)) {
      const { enumerable, get } = properties[key]!;
      if (key in own || key in found) continue;
      found[key] = { configurable: true, enumerable, ...(get === undefined ? { value: source[key as never], writable: true } : { get: () => given[key as never] as unknown }) };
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
  replaceArrays(source, {
    getGiven: (given) => given, paths, remember: () => {},
    replace: (values) => {
      if (values.byteLength > 0) found.push(values.buffer);
      return values;
    },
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
    const getGiven = <V>(source: V) => (known.get(source) as V | undefined) ?? source;
    const originals = this.originals = new Map();
    const copies = new Map<NumberView, NumberView>();
    const remember = (own: object, source: object) => { if (own !== source || known.has(source)) originals.set(own, getGiven(source)); };
    return replaceArrays(columns, {
      getGiven, paths, remember,
      replace: (values) => {
        const own = this.surprises < 2 && !this.reused.has(values.buffer) ? values : copies.get(values) ?? values.slice();
        copies.set(values, own);
        remember(own, values);
        return own;
      },
    });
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
