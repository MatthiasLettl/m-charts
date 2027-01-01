type NumberView = ArrayBufferView & ArrayLike<number> & { slice(): NumberView };

/** Names of a property of an object, of one of its value, and so on. */
type Path = readonly string[];

/**
 * Replaces arrays of numbers in an object and in the objects that it has. Values that something still has to compute
 * stay that way, unless `paths` lead to them. An object inside of itself, one of `outer`, stays as it is.
 * `getGiven` tells what an object is a copy of, or itself, and `remember` hears what stands in for it. `hasPaths` also
 * counts for objects that no path leads into. `isFree` tells which getters need no object and stay the same functions.
 * `find` leads from an array that was given to its copy. `replace` hears whether an array came from a getter or a proxy.
 */
function replaceArrays<T extends object>(source: T, { find, getGiven, hasPaths, isFree, isLive = false, outer = [], paths, remember, replace }: {
  readonly find: (values: unknown) => unknown; readonly getGiven: <V extends object>(source: V) => V; readonly hasPaths: boolean; readonly isFree: (get: () => unknown) => boolean; readonly isLive?: boolean; readonly outer?: readonly object[]; readonly paths: readonly Path[];
  readonly remember: (copy: object, source: object) => void; readonly replace: (values: NumberView, isLive: boolean) => NumberView;
}): T {
  if (outer.includes(source)) return source;
  // Columns can have the names that every object has.
  const own = Object.assign(Object.create(null) as PropertyDescriptorMap, Object.getOwnPropertyDescriptors(source));
  const given = getGiven(source);
  const inherited = listInherited(source, given, own);
  let isChanged = false;
  const undescribed = new Set<string>();
  for (const [key] of paths) {
    if (key === undefined || key in own || key in inherited) continue;
    // Proxies can have columns without describing them. A copy also keeps that there is none.
    const value: unknown = source[key as keyof T];
    inherited[key] = { configurable: true, enumerable: true, value, writable: true };
    undescribed.add(key);
  }
  for (const properties of [own, inherited]) {
    for (const [key, { enumerable = true, get, value: known }] of Object.entries(properties)) {
      const inner = paths.filter(([first]) => first === key).map(([, ...rest]) => rest);
      const value: unknown = inner.length > 0 && !undescribed.has(key) ? source[key as keyof T] : known;
      // What a getter or a proxy gives can be another array each time.
      const isAsked = inner.length > 0 && (get !== undefined || value !== known || undescribed.has(key));
      const next = typeof value !== 'object' || value === null || Array.isArray(value) ? value
        : ArrayBuffer.isView(value) ? 'slice' in value ? replace(value as NumberView, isLive || isAsked) : value
          : inner.length > 0 || isRecord(value) ? replaceArrays(value, { find, getGiven, hasPaths, isFree, isLive: isLive || isAsked, outer: [...outer, source], paths: inner, remember, replace }) : value;
      if (next !== value || (isAsked && (value !== undefined || !undescribed.has(key)))) isChanged = true;
      if (hasPaths && source === given && inner.length === 0 && (outer.length > 0 || (get !== undefined && !isFree(get)))) {
        // Getters may need the object that was given, and a proxy can give another column than it describes. Both are only asked once a plot needs it.
        const getLater = () => {
          const asked: unknown = given[key as keyof T];
          return asked === known ? next : find(asked);
        };
        properties[key] = { configurable: true, enumerable, get: getLater };
        // Styles are compared by their getters.
        if (get !== undefined) remember(getLater, get);
      } else if (next !== known || (get !== undefined && inner.length > 0)) properties[key] = { configurable: true, enumerable, value: next, writable: true };
    }
  }
  if (!isChanged) {
    remember(source, source);
    return source;
  }
  // Styles only count when they belong to the columns themselves, so that the rest stays inherited. What nothing describes comes from what was given.
  const parent = hasPaths ? given : Object.getPrototypeOf(given) as object | null;
  const copy = Object.create(hasPaths || Reflect.ownKeys(inherited).length > 0 ? Object.create(parent, inherited) as object : parent, own) as T;
  remember(copy, source);
  return copy;
}

/** What an object inherits besides its own properties. Getters of a class can still read what only the object itself has. Nothing is read here. */
function listInherited(source: object, given: object, own: PropertyDescriptorMap): PropertyDescriptorMap {
  const found = Object.create(null) as PropertyDescriptorMap;
  for (let from = Object.getPrototypeOf(source) as object | null; from !== null && from !== Object.prototype; from = Object.getPrototypeOf(from) as object | null) {
    const properties = Object.getOwnPropertyDescriptors(from) as PropertyDescriptorMap;
    for (const key of Reflect.ownKeys(properties)) {
      const { enumerable, get, value } = properties[key]! as TypedPropertyDescriptor<unknown>;
      if (key in own || key in found) continue;
      // The getters of a copy already lead to what was given.
      found[key] = { configurable: true, enumerable, ...(get === undefined ? { value, writable: true } : { get: source === given ? () => given[key as never] as unknown : get }) };
    }
  }
  return found;
}

function isRecord(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** The memory of the arrays, and whether something that `paths` lead to is computed or looked up each time. */
function listMemory(source: object, paths: readonly Path[]): { readonly found: readonly ArrayBufferLike[]; readonly isLive: boolean } {
  const found: ArrayBufferLike[] = [];
  const isLive = source !== replaceArrays(source, {
    find: (values) => values, getGiven: (given) => given, hasPaths: paths.length > 0, isFree: () => true, paths, remember: () => {},
    replace: (values) => {
      if (values.byteLength > 0) found.push(values.buffer);
      return values;
    },
  });
  return { found, isLive };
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
  /** Getters of styles that stay as they are. */
  private readonly kept = new WeakSet<() => unknown>();

  constructor(private readonly isFree: (get: () => unknown) => boolean = () => false) {}

  /** Whether columns have something in common with the ones after them, as memory or behind getters. `isNeeded` has `take` copy it from now on. `paths` and `nextPaths` lead to what pictures of them need, also behind getters. */
  check(columns: T, next: T, isNeeded: boolean, paths: readonly Path[] = [], nextPaths = paths): boolean {
    const { found, isLive } = listMemory(columns, paths);
    const known = new Set(found);
    // The values of getters can follow data that an application has changed by now.
    let [isShared, isSurprise] = [isLive, isLive && isNeeded && this.surprises === 0];
    for (const memory of listMemory(next, nextPaths).found) {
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

  /** `styles` are columns that are compared by their getters. The picture also needs them as they are now. Each comes with what stands in for it when it gives nothing. */
  take(columns: T, paths: readonly Path[] = [], styles: readonly (readonly string[])[] = []): T {
    if (this.surprises === 0) return columns;
    // The same rows can come twice, as with another subplot, and have copies already.
    const { originals } = this;
    const getGiven = <V extends object>(source: V) => this.getGiven(source);
    const copies = new Map<NumberView, NumberView>();
    const remember = (own: object, source: object) => {
      if (own !== source) originals.set(own, getGiven(source));
    };
    const copy = (values: NumberView) => {
      const own = copies.get(values) ?? values.slice();
      for (const known of [values, getGiven(values), own]) copies.set(known, own);
      remember(own, values);
      return own;
    };
    const find = (values: unknown) => copies.get(values as NumberView) ?? values;
    const taken = replaceArrays(columns, {
      find, getGiven, hasPaths: paths.length > 0, isFree: this.isFree, paths, remember,
      // Later columns need not tell that they have the array behind a getter again.
      replace: (values, isLive) => this.surprises < 2 && !isLive && !this.reused.has(values.buffer) ? values : copy(values),
    });
    // Nothing is copied from what was given, or it has copies already.
    if (getGiven(taken) === taken) return taken;
    this.hasCopies = true;
    const given = getGiven(columns);
    for (const keys of styles) {
      for (const key of keys) {
        // What the columns inherit is one step further.
        const holder = (Object.hasOwn(taken, key) ? taken : Object.getPrototypeOf(taken)) as object;
        const property = Object.getOwnPropertyDescriptor(holder, key);
        const get = property?.get as (() => unknown) | undefined;
        if (get !== undefined && this.isFree(get)) break;
        const known: unknown = get ?? (taken === holder ? Object.getOwnPropertyDescriptor(given, key)?.value : originals.get(property?.value as object) ?? property?.value);
        const asked = get === undefined ? given[key as keyof T] : get();
        // Without a getter, only a proxy gives another column than it describes.
        if (asked !== known && (get === undefined || !this.kept.has(get))) {
          const value = ArrayBuffer.isView(asked) && 'slice' in asked ? copy(asked as NumberView) : asked;
          const getKept = () => value;
          this.kept.add(getKept);
          if (typeof known === 'object' || typeof known === 'function') remember(getKept, known!);
          Object.defineProperty(holder, key, { configurable: true, enumerable: property?.enumerable ?? true, get: getKept });
        }
        if (asked !== undefined && asked !== null) break;
      }
    }
    return taken;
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
