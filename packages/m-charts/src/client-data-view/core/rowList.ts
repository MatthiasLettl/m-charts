import { countRowMask, rowMaskToIndices, type RowMask } from './rowMask.js';

/** The rows of a mask that no longer changes. The list of them is only written when something reads it. */
export class RowList {
  readonly count: number;
  private list: Uint32Array | null = null;

  constructor(readonly mask: RowMask, readonly rowCount: number) {
    this.count = countRowMask(mask);
  }

  getFirstRows(limit: number): Uint32Array {
    const rows = new Uint32Array(Math.min(limit, this.count));
    for (let index = 0, count = 0; count < rows.length; index += 1) {
      for (let word = this.mask[index]!; word !== 0 && count < rows.length; word &= word - 1) {
        rows[count++] = index * 32 + 31 - Math.clz32(word & -word);
      }
    }
    return rows;
  }

  readonly read = (): Uint32Array => this.list ??= rowMaskToIndices(this.mask);

  /** Whether `read` gave out this list. */
  gave(list: unknown): boolean {
    return this.list !== null && this.list === list;
  }
}

/** Rows as a mask, or a list of source indices that an application or a chart made. */
export type Rows = RowList | Uint32Array;

const listsByGetter = new WeakMap<() => unknown, RowList>();

/** Sets a property to the list of these rows. Only `extendWithRows` copies it without writing the list. */
export function defineRows<T extends object, K extends string>(target: T, key: K, rows: Rows): T & Record<K, Uint32Array> {
  if (rows instanceof RowList) listsByGetter.set(rows.read, rows);
  return Object.defineProperty(target, key, {
    configurable: true, enumerable: true, ...(rows instanceof RowList ? { get: rows.read } : { value: rows, writable: true }),
  }) as T & Record<K, Uint32Array>;
}

/** What `defineRows` got, or else the value of the property. */
export function getRows(source: object, key: string): Rows | undefined {
  const property = Object.getOwnPropertyDescriptor(source, key);
  const rows = property?.get && listsByGetter.get(property.get);
  return rows ?? (source as Record<string, Uint32Array | undefined>)[key];
}

/** `{ ...target, ...changes }` that keeps rows as they are. */
export function extendWithRows<T extends object, U extends object>(target: T, changes: U): T & U {
  const result = {};
  for (const source of [target, changes]) {
    for (const key of Object.keys(source)) {
      const get = Object.getOwnPropertyDescriptor(source, key)?.get;
      Object.defineProperty(result, key, {
        configurable: true, enumerable: true,
        ...(get !== undefined && listsByGetter.has(get) ? { get } : { value: source[key as never], writable: true }),
      });
    }
  }
  return result as T & U;
}

export function getRowsCount(rows: Rows | undefined): number {
  return rows instanceof RowList ? rows.count : rows?.length ?? 0;
}

export function listRows(rows: Rows): Uint32Array {
  return rows instanceof RowList ? rows.read() : rows;
}

export function hasSameRows(left: Rows | undefined, right: Rows | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || getRowsCount(left) !== getRowsCount(right)) return false;
  const isMask = left instanceof RowList && right instanceof RowList;
  const [one, other] = isMask ? [left.mask, right.mask] : [listRows(left), listRows(right)];
  // Equal numbers of rows leave none for the rest of a longer mask.
  for (let index = Math.min(one.length, other.length) - 1; index >= 0; index -= 1) if (one[index] !== other[index]) return false;
  return true;
}
